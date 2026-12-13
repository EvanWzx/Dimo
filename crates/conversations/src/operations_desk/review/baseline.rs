//! Workspace baseline resolution, review-set file loading, lazy blob reads, and
//! content-addressed snapshot capture for the Review Studio (`I8`).
//!
//! Contract (`docs/refactors/06-review-studio.md` §8):
//! - the workspace root comes from the `WorkItem`'s own workspace (assignment
//!   `workspace_id`; legacy sessions use the session workspace) and **never falls
//!   back to the project repository root** — when no workspace resolves, the
//!   response sets `workspace_missing = true` and only artifact-level annotation
//!   is possible;
//! - the diff base resolves in three tiers (`last_review` snapshot, then
//!   `branch_base` from the git resolver, then `empty`); a snapshot that cannot
//!   be read is an explicit per-file error, never a silent downgrade;
//! - every file read is size-checked before loading and runs inside
//!   `spawn_blocking`, guarded by [`resolve_inside`].

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

use api_types::{
    ReviewBaseLabel, ReviewDecision, ReviewFileBlobResponse, ReviewFileEntry, ReviewFileKind,
    ReviewFilesResponse, ReviewSide, ReviewSubmission, ReviewTargetKind, ReworkMode,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use utils::path::{resolve_inside, validate_readable_relative_path};
use uuid::Uuid;

use super::{
    ReviewGitBaseResolver,
    limits::{
        MAX_IMAGE_FILE_BYTES, MAX_REVIEW_FILES_COUNT, MAX_REVIEW_FILES_RESPONSE_TEXT_BYTES,
        MAX_TEXT_FILE_BYTES, REVIEW_SNAPSHOTS_DIR_NAME,
    },
};
use crate::{
    collaboration::dimo_team_spaces_root_dir,
    operations_desk::{
        OperationsDeskError, db_err, legacy_display_title, normalize_non_empty,
        normalize_relative_path, parse_legacy_session_work_item_id,
    },
};

/// How many leading bytes of a file are sampled for binary/text classification.
const CLASSIFY_SAMPLE_BYTES: usize = 8192;

/// Request payload for `ops_desk.review.file_blob` (lazy single-file content load).
#[derive(Debug, Clone)]
pub struct ReviewFileBlobRequest {
    pub work_item_id: String,
    pub file_path: String,
    pub side: ReviewSide,
}

/// Metadata of one file snapshot captured at submit time; the content itself
/// lives at `review_snapshots/<content_sha256>` below the team spaces root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedFileSnapshot {
    pub file_path: String,
    pub content_sha256: String,
    pub byte_size: i64,
    pub media_type: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn lossy_text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn join_err(err: tokio::task::JoinError) -> OperationsDeskError {
    OperationsDeskError::internal(format!("review file IO task failed: {err}"))
}

/// Classifies one review file into its pane kind and media type.
///
/// `.svg` is always `(ReviewFileKind::Text, "image/svg+xml")` — SVG is never
/// rendered inline as an image. Raster images are extension/magic sniffed,
/// everything else falls back to a NUL-byte binary probe on the sample.
pub fn classify_review_file_kind(
    file_path: &str,
    sample: Option<&[u8]>,
) -> (ReviewFileKind, String) {
    let ext = Path::new(file_path)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase);
    if ext.as_deref() == Some("svg") {
        return (ReviewFileKind::Text, "image/svg+xml".to_string());
    }
    if let Some(media) = match ext.as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        Some("avif") => Some("image/avif"),
        Some("ico") => Some("image/vnd.microsoft.icon"),
        Some("tif") | Some("tiff") => Some("image/tiff"),
        Some("heic") => Some("image/heic"),
        Some("heif") => Some("image/heif"),
        _ => None,
    } {
        return (ReviewFileKind::Image, media.to_string());
    }
    if let Some(media) = sniff_image_magic(sample) {
        return (ReviewFileKind::Image, media.to_string());
    }

    let binary = sample
        .map(|bytes| {
            bytes
                .iter()
                .take(CLASSIFY_SAMPLE_BYTES)
                .any(|byte| *byte == 0)
        })
        .unwrap_or_else(|| ext_is_probably_binary(ext.as_deref()));
    if binary {
        let media = match ext.as_deref() {
            Some("pdf") => "application/pdf",
            Some("zip") => "application/zip",
            Some("mp4") => "video/mp4",
            Some("webm") => "video/webm",
            Some("mov") => "video/quicktime",
            _ => "application/octet-stream",
        };
        return (ReviewFileKind::Binary, media.to_string());
    }
    let media = match ext.as_deref() {
        Some("md") | Some("markdown") => "text/markdown",
        Some("json") => "application/json",
        Some("html") | Some("htm") => "text/html",
        Some("css") => "text/css",
        Some("csv") => "text/csv",
        Some("xml") => "text/xml",
        Some("yaml") | Some("yml") => "application/yaml",
        _ => "text/plain",
    };
    (ReviewFileKind::Text, media.to_string())
}

fn sniff_image_magic(sample: Option<&[u8]>) -> Option<&'static str> {
    let bytes = sample?;
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    None
}

/// Extensions that are binary even when no content sample is available.
fn ext_is_probably_binary(ext: Option<&str>) -> bool {
    matches!(
        ext,
        Some(
            "pdf"
                | "zip"
                | "gz"
                | "tar"
                | "mp4"
                | "webm"
                | "mov"
                | "mp3"
                | "wav"
                | "exe"
                | "dll"
                | "so"
                | "dylib"
                | "bin"
                | "dat"
                | "db"
                | "sqlite"
                | "woff"
                | "woff2"
                | "ttf"
                | "otf"
                | "class"
                | "jar"
                | "doc"
                | "docx"
                | "xls"
                | "xlsx"
                | "ppt"
                | "pptx"
        )
    )
}

/// The subject of one review surface: a persisted `work_items` row or a
/// read-only legacy session projection that must never be materialized by reads.
struct ReviewSubject {
    /// Identifier echoed back in responses — the real id when materialized,
    /// otherwise the untouched `legacy-session:<uuid>` virtual id.
    response_work_item_id: String,
    /// Present once the legacy session has a real `work_items` row.
    real_work_item_id: Option<String>,
    project_id: String,
    desk_stage_id: Option<String>,
    legacy_session_id: Option<String>,
    is_legacy_projected: bool,
    /// Session workspace for not-yet-materialized legacy projections.
    legacy_workspace_id: Option<Uuid>,
    legacy_session_label: Option<String>,
}

async fn load_legacy_session_label(read_pool: &SqlitePool, legacy_uuid: &str) -> Option<String> {
    let session_uuid = Uuid::parse_str(legacy_uuid).ok()?;
    let row: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT s.name AS session_name, t.title AS task_title
         FROM sessions s
         LEFT JOIN workspaces w ON w.id = s.workspace_id
         LEFT JOIN tasks t ON t.id = w.task_id
         WHERE s.id = ? AND s.deleted_at IS NULL
         LIMIT 1",
    )
    .bind(session_uuid)
    .fetch_optional(read_pool)
    .await
    .ok()?;
    row.map(|(session_name, task_title)| {
        legacy_display_title(session_name.as_deref(), task_title.as_deref(), legacy_uuid)
    })
}

async fn resolve_review_subject(
    read_pool: &SqlitePool,
    raw_work_item_id: &str,
) -> Result<ReviewSubject, OperationsDeskError> {
    let raw_id = normalize_non_empty(raw_work_item_id, "work_item_id")?;
    if let Some(legacy_uuid) = parse_legacy_session_work_item_id(&raw_id)? {
        let materialized: Option<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT id, project_id, desk_stage_id FROM work_items WHERE legacy_session_id = ? LIMIT 1",
        )
        .bind(&legacy_uuid)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?;
        if let Some((id, project_id, desk_stage_id)) = materialized {
            let label = load_legacy_session_label(read_pool, &legacy_uuid).await;
            return Ok(ReviewSubject {
                response_work_item_id: id.clone(),
                real_work_item_id: Some(id),
                project_id,
                desk_stage_id,
                legacy_session_id: Some(legacy_uuid),
                is_legacy_projected: false,
                legacy_workspace_id: None,
                legacy_session_label: label,
            });
        }

        let session_uuid = Uuid::parse_str(&legacy_uuid)
            .map_err(|_| OperationsDeskError::invalid_argument("invalid legacy session UUID"))?;
        // (workspace_id, workspace project_id, task project_id, session_name, task_title)
        type LegacySessionRow = (
            Option<Uuid>,
            Option<Uuid>,
            Option<Uuid>,
            Option<String>,
            Option<String>,
        );
        let row: Option<LegacySessionRow> = sqlx::query_as(
            "SELECT
                s.workspace_id AS workspace_id,
                w.project_id AS project_id,
                t.project_id AS task_project_id,
                s.name AS session_name,
                t.title AS task_title
             FROM sessions s
             LEFT JOIN workspaces w ON w.id = s.workspace_id
             LEFT JOIN tasks t ON t.id = w.task_id
             WHERE s.id = ? AND s.deleted_at IS NULL
             LIMIT 1",
        )
        .bind(session_uuid)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?;
        let Some((workspace_id, project_id, task_project_id, session_name, task_title)) = row
        else {
            return Err(OperationsDeskError::not_found(format!(
                "legacy session '{legacy_uuid}' not found"
            )));
        };
        let project_id = project_id
            .or(task_project_id)
            .map(|id| id.to_string())
            .unwrap_or_default();
        return Ok(ReviewSubject {
            response_work_item_id: raw_id,
            real_work_item_id: None,
            project_id,
            desk_stage_id: None,
            legacy_session_id: Some(legacy_uuid.clone()),
            is_legacy_projected: true,
            legacy_workspace_id: workspace_id,
            legacy_session_label: Some(legacy_display_title(
                session_name.as_deref(),
                task_title.as_deref(),
                &legacy_uuid,
            )),
        });
    }

    let row: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT project_id, desk_stage_id, legacy_session_id FROM work_items WHERE id = ? LIMIT 1",
    )
    .bind(&raw_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;
    let Some((project_id, desk_stage_id, legacy_session_id)) = row else {
        return Err(OperationsDeskError::not_found(format!(
            "work item '{raw_id}' not found"
        )));
    };
    let label = match legacy_session_id.as_deref() {
        Some(legacy_uuid) => load_legacy_session_label(read_pool, legacy_uuid).await,
        None => None,
    };
    Ok(ReviewSubject {
        response_work_item_id: raw_id.clone(),
        real_work_item_id: Some(raw_id),
        project_id,
        desk_stage_id,
        legacy_session_id,
        is_legacy_projected: false,
        legacy_workspace_id: None,
        legacy_session_label: label,
    })
}

/// Resolved on-disk root of the workspace the review reads from.
struct ReviewWorkspaceRoot {
    workspace_id: Uuid,
    root: PathBuf,
    use_worktree: bool,
}

/// Resolves the workspace root for the review subject. Never falls back to the
/// project repository root: a project-root workspace (`use_worktree = false`)
/// legitimately *is* the repository root, but when no workspace row or directory
/// can be resolved the review simply has no workspace.
async fn resolve_review_workspace(
    read_pool: &SqlitePool,
    subject: &ReviewSubject,
) -> Result<Option<ReviewWorkspaceRoot>, OperationsDeskError> {
    let mut workspace_id: Option<Uuid> = if subject.is_legacy_projected {
        subject.legacy_workspace_id
    } else if let Some(real_id) = subject.real_work_item_id.as_deref() {
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT workspace_id FROM work_item_assignments
             WHERE work_item_id = ? AND workspace_id IS NOT NULL AND claim_state != 'released'
             ORDER BY created_at DESC",
        )
        .bind(real_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?;
        rows.iter().find_map(|raw| Uuid::parse_str(raw.trim()).ok())
    } else {
        None
    };
    // A legacy session materialized into a `work_items` row still has no
    // assignment row linking it back to its execution workspace. Keep the same
    // workspace authority by falling back to the originating session; without
    // this, first-write materialization would make the legacy review surface
    // and submit-time snapshots silently disappear.
    if workspace_id.is_none()
        && let Some(legacy_uuid) = subject.legacy_session_id.as_deref()
        && let Ok(session_uuid) = Uuid::parse_str(legacy_uuid)
    {
        workspace_id = sqlx::query_scalar(
            "SELECT workspace_id FROM sessions WHERE id = ? AND deleted_at IS NULL LIMIT 1",
        )
        .bind(session_uuid)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?
        .flatten();
    }
    let Some(workspace_id) = workspace_id else {
        return Ok(None);
    };

    let row: Option<(Option<String>, bool)> =
        sqlx::query_as("SELECT container_ref, use_worktree FROM workspaces WHERE id = ? LIMIT 1")
            .bind(workspace_id)
            .fetch_optional(read_pool)
            .await
            .map_err(db_err)?;
    let Some((container_ref, use_worktree)) = row else {
        return Ok(None);
    };
    if !crate::operations_desk::workspace_belongs_to_project(
        read_pool,
        workspace_id,
        &subject.project_id,
    )
    .await?
    {
        return Err(OperationsDeskError::invalid_argument(
            "review workspace must belong to the WorkItem project",
        ));
    }
    let container_root = container_ref
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);

    let root = if use_worktree {
        container_root
    } else {
        // A project-root workspace legitimately lives inside the project's own
        // repository checkout — that is its definition, not a fallback guess.
        // Mirroring `host.rs` `workspace_base_path`: the single linked repo's
        // path is the root; zero or multiple linked repos keep the container.
        let repo_paths: Vec<String> = sqlx::query_scalar(
            "SELECT r.path FROM workspace_repos wr
             JOIN repos r ON r.id = wr.repo_id
             WHERE wr.workspace_id = ?
             ORDER BY wr.created_at ASC",
        )
        .bind(workspace_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?;
        match repo_paths.as_slice() {
            [single] if !single.trim().is_empty() => Some(PathBuf::from(single.trim())),
            _ => container_root,
        }
    };
    Ok(root.map(|root| ReviewWorkspaceRoot {
        workspace_id,
        root,
        use_worktree,
    }))
}

async fn load_current_review_round(
    read_pool: &SqlitePool,
    real_work_item_id: Option<&str>,
) -> Result<u32, OperationsDeskError> {
    let Some(real_id) = real_work_item_id else {
        return Ok(1);
    };
    let round: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(review_round), 0) + 1 FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(real_id)
    .fetch_one(read_pool)
    .await
    .map_err(db_err)?;
    Ok(u32::try_from(round).unwrap_or(u32::MAX))
}

/// One `review_file_snapshots` row of the previous round, keyed by file path.
struct SnapshotRowRef {
    content_sha256: String,
    byte_size: i64,
}

async fn load_previous_round_snapshots(
    read_pool: &SqlitePool,
    real_work_item_id: Option<&str>,
    current_round: u32,
) -> Result<HashMap<String, SnapshotRowRef>, OperationsDeskError> {
    let mut map = HashMap::new();
    let (Some(real_id), true) = (real_work_item_id, current_round >= 2) else {
        return Ok(map);
    };
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT file_path, content_sha256, byte_size FROM review_file_snapshots
         WHERE work_item_id = ? AND review_round = ?",
    )
    .bind(real_id)
    .bind(i64::from(current_round - 1))
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;
    for (file_path, content_sha256, byte_size) in rows {
        map.insert(
            file_path,
            SnapshotRowRef {
                content_sha256,
                byte_size,
            },
        );
    }
    Ok(map)
}

async fn load_latest_submission(
    read_pool: &SqlitePool,
    real_work_item_id: Option<&str>,
) -> Result<Option<ReviewSubmission>, OperationsDeskError> {
    let Some(real_id) = real_work_item_id else {
        return Ok(None);
    };
    let row: Option<SubmissionTuple> = sqlx::query_as(
        "SELECT id, work_item_id, review_round, decision, rework_mode, target_kind,
                target_member_id, target_conversation_id, instruction, payload_markdown,
                delivered_at, group_message_id, delivery_error, created_at
         FROM review_submissions
         WHERE work_item_id = ?
         ORDER BY review_round DESC
         LIMIT 1",
    )
    .bind(real_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;
    row.map(submission_from_tuple).transpose()
}

type SubmissionTuple = (
    String,
    String,
    i64,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
);

fn submission_from_tuple(row: SubmissionTuple) -> Result<ReviewSubmission, OperationsDeskError> {
    let (
        id,
        work_item_id,
        review_round,
        decision,
        rework_mode,
        target_kind,
        target_member_id,
        target_conversation_id,
        instruction,
        payload_markdown,
        delivered_at,
        group_message_id,
        delivery_error,
        created_at,
    ) = row;
    let decision = ReviewDecision::parse(&decision).ok_or_else(|| {
        OperationsDeskError::internal(format!("corrupt review submission decision '{decision}'"))
    })?;
    let rework_mode = rework_mode
        .map(|raw| {
            ReworkMode::parse(&raw).ok_or_else(|| {
                OperationsDeskError::internal(format!("corrupt review rework_mode '{raw}'"))
            })
        })
        .transpose()?;
    let target_kind = target_kind
        .map(|raw| {
            ReviewTargetKind::parse(&raw).ok_or_else(|| {
                OperationsDeskError::internal(format!("corrupt review target_kind '{raw}'"))
            })
        })
        .transpose()?;
    Ok(ReviewSubmission {
        id,
        work_item_id,
        review_round: u32::try_from(review_round).unwrap_or(u32::MAX),
        decision,
        rework_mode,
        target_kind,
        target_member_id,
        target_conversation_id,
        instruction,
        payload_markdown,
        delivered_at,
        group_message_id,
        delivery_error,
        created_at,
    })
}

fn allowed_review_targets(
    desk_stage_id: Option<&str>,
    legacy_session_id: Option<&str>,
) -> Vec<ReviewTargetKind> {
    if desk_stage_id.is_some() {
        return vec![ReviewTargetKind::Desk, ReviewTargetKind::Bot];
    }
    if legacy_session_id.is_some() {
        return vec![ReviewTargetKind::Conversation];
    }
    Vec::new()
}

/// Input bundle for the blocking per-file processing pass.
struct FileProcessInput {
    file_path: String,
    artifact_id: Option<String>,
    git_base_bytes: Option<Vec<u8>>,
    head_exists: bool,
    snapshot: Option<SnapshotRowRef>,
}

/// Reads head bytes / base bytes / hashes for every file in one blocking pass and
/// assembles final entries, applying the aggregate text budget in file order.
fn process_review_files(
    workspace_root: &Path,
    snapshots_dir: &Path,
    inputs: Vec<FileProcessInput>,
) -> Vec<ReviewFileEntry> {
    let mut budget = MAX_REVIEW_FILES_RESPONSE_TEXT_BYTES;
    inputs
        .into_iter()
        .map(|input| process_one_file(workspace_root, snapshots_dir, input, &mut budget))
        .collect()
}

fn process_one_file(
    workspace_root: &Path,
    snapshots_dir: &Path,
    input: FileProcessInput,
    budget: &mut usize,
) -> ReviewFileEntry {
    // 1. Head content: guarded, size-checked before loading, hashed when read.
    let mut head_bytes: Option<Vec<u8>> = None;
    let mut head_size: u64 = 0;
    let mut head_sha256: Option<String> = None;
    if input.head_exists
        && let Ok(path) = resolve_inside(workspace_root, &input.file_path)
        && let Ok(metadata) = std::fs::metadata(&path)
    {
        head_size = metadata.len();
        if head_size <= MAX_IMAGE_FILE_BYTES
            && let Ok(bytes) = std::fs::read(&path)
        {
            head_sha256 = Some(sha256_hex(&bytes));
            head_bytes = Some(bytes);
        }
    }

    // 2. Three-tier base resolution. A snapshot row pins the `last_review` tier:
    //    read failures surface explicitly and never downgrade to `branch_base`.
    let mut base_label = ReviewBaseLabel::Empty;
    let mut base_bytes: Option<Vec<u8>> = None;
    let mut base_size: Option<u64> = None;
    let mut snapshot_error: Option<String> = None;
    if let Some(snapshot) = &input.snapshot {
        base_label = ReviewBaseLabel::LastReview;
        base_size = Some(snapshot.byte_size.max(0) as u64);
        if snapshot.byte_size as u64 <= MAX_IMAGE_FILE_BYTES {
            let snapshot_path = snapshots_dir.join(&snapshot.content_sha256);
            match std::fs::read(&snapshot_path) {
                Ok(bytes) => {
                    if sha256_hex(&bytes) == snapshot.content_sha256 {
                        base_size = Some(bytes.len() as u64);
                        base_bytes = Some(bytes);
                    } else {
                        snapshot_error = Some(format!(
                            "review snapshot {} is corrupt (sha256 mismatch)",
                            snapshot.content_sha256
                        ));
                        base_size = None;
                    }
                }
                Err(err) => {
                    snapshot_error = Some(format!(
                        "review snapshot {} could not be read: {err}",
                        snapshot.content_sha256
                    ));
                    base_size = None;
                }
            }
        }
    } else if let Some(bytes) = input.git_base_bytes {
        base_label = ReviewBaseLabel::BranchBase;
        base_size = Some(bytes.len() as u64);
        base_bytes = Some(bytes);
    }

    // 3. Kind classification from whichever content is available.
    let sample: Option<&[u8]> = head_bytes
        .as_deref()
        .or(base_bytes.as_deref())
        .map(|bytes| &bytes[..bytes.len().min(CLASSIFY_SAMPLE_BYTES)]);
    let (kind, media_type) = classify_review_file_kind(&input.file_path, sample);

    // 4. Size degradation. `too_large` describes the head review surface.
    let size_limit = match kind {
        ReviewFileKind::Text => MAX_TEXT_FILE_BYTES,
        ReviewFileKind::Image | ReviewFileKind::Binary => MAX_IMAGE_FILE_BYTES,
    };
    let too_large = input.head_exists && head_size > size_limit;

    // 5. Inline text within the aggregate response budget, both sides or neither.
    let mut base_text = None;
    let mut head_text = None;
    let mut content_omitted_by_budget = false;
    if kind == ReviewFileKind::Text {
        let head_candidate = (!too_large)
            .then_some(head_bytes.as_deref())
            .flatten()
            .filter(|bytes| bytes.len() as u64 <= MAX_TEXT_FILE_BYTES);
        let base_candidate = base_bytes
            .as_deref()
            .filter(|bytes| bytes.len() as u64 <= MAX_TEXT_FILE_BYTES);
        let needed = head_candidate.map_or(0, <[u8]>::len) + base_candidate.map_or(0, <[u8]>::len);
        if needed > 0 {
            if needed <= *budget {
                *budget -= needed;
                head_text = head_candidate.map(lossy_text);
                base_text = base_candidate.map(lossy_text);
            } else {
                content_omitted_by_budget = true;
            }
        }
    }

    ReviewFileEntry {
        file_path: input.file_path,
        artifact_id: input.artifact_id,
        kind,
        media_type,
        base_label,
        byte_size: if input.head_exists { head_size } else { 0 },
        base_byte_size: base_size,
        head_sha256,
        too_large,
        content_omitted_by_budget,
        snapshot_error,
        base_text,
        head_text,
    }
}

fn snapshot_dir_from_team_root() -> PathBuf {
    dimo_team_spaces_root_dir().join(REVIEW_SNAPSHOTS_DIR_NAME)
}

fn normalize_diff_file_path(raw: &str) -> String {
    raw.trim().replace('\\', "/")
}

/// Everything the per-file pass needs assembled up front, shared by
/// `load_review_files` and `capture_round_snapshots`.
struct ReviewSetContext {
    workspace: ReviewWorkspaceRoot,
    diffs: Vec<super::ReviewGitFileDiff>,
    artifacts_by_path: HashMap<String, String>,
    snapshots: HashMap<String, SnapshotRowRef>,
}

async fn load_artifacts_by_path(
    read_pool: &SqlitePool,
    real_work_item_id: Option<&str>,
) -> Result<HashMap<String, String>, OperationsDeskError> {
    let mut map = HashMap::new();
    let Some(real_id) = real_work_item_id else {
        return Ok(map);
    };
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, relative_path FROM work_item_artifacts WHERE work_item_id = ? ORDER BY created_at ASC",
    )
    .bind(real_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;
    for (artifact_id, relative_path) in rows {
        map.entry(normalize_diff_file_path(&relative_path))
            .or_insert(artifact_id);
    }
    Ok(map)
}

/// Resolves subject, workspace, and the resolver diff list. Returns `None` when
/// the workspace is missing or its directory does not exist on disk.
async fn resolve_review_set(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    raw_work_item_id: &str,
) -> Result<(ReviewSubject, u32, Option<ReviewSetContext>), OperationsDeskError> {
    let subject = resolve_review_subject(read_pool, raw_work_item_id).await?;
    let current_round =
        load_current_review_round(read_pool, subject.real_work_item_id.as_deref()).await?;
    let Some(workspace) = resolve_review_workspace(read_pool, &subject).await? else {
        return Ok((subject, current_round, None));
    };
    let root_is_dir = tokio::fs::metadata(&workspace.root)
        .await
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false);
    if !root_is_dir {
        return Ok((subject, current_round, None));
    }
    let diffs = git_base
        .list_worktree_diffs(workspace.workspace_id, &workspace.root)
        .await?
        .into_iter()
        .filter(|diff| {
            let path = normalize_diff_file_path(&diff.file_path);
            !path.is_empty() && validate_readable_relative_path(Path::new(&path)).is_ok()
        })
        .collect();
    let artifacts_by_path =
        load_artifacts_by_path(read_pool, subject.real_work_item_id.as_deref()).await?;
    let snapshots = load_previous_round_snapshots(
        read_pool,
        subject.real_work_item_id.as_deref(),
        current_round,
    )
    .await?;
    Ok((
        subject,
        current_round,
        Some(ReviewSetContext {
            workspace,
            diffs,
            artifacts_by_path,
            snapshots,
        }),
    ))
}

/// Loads the full review surface for one `WorkItem` (`ops_desk.review.files`).
pub async fn load_review_files(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    work_item_id: &str,
) -> Result<ReviewFilesResponse, OperationsDeskError> {
    load_review_files_at(
        read_pool,
        git_base,
        work_item_id,
        &snapshot_dir_from_team_root(),
    )
    .await
}

/// Testable core of [`load_review_files`] with an explicit snapshot directory.
pub(in crate::operations_desk) async fn load_review_files_at(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    work_item_id: &str,
    snapshots_dir: &Path,
) -> Result<ReviewFilesResponse, OperationsDeskError> {
    let (subject, current_round, context) =
        resolve_review_set(read_pool, git_base, work_item_id).await?;

    let mut files = Vec::new();
    let mut includes_non_bot_changes = false;
    let workspace_missing = context.is_none();
    if let Some(context) = context {
        includes_non_bot_changes = !context.workspace.use_worktree;
        let mut inputs = Vec::new();
        for diff in context.diffs.into_iter().take(MAX_REVIEW_FILES_COUNT) {
            let file_path = normalize_diff_file_path(&diff.file_path);
            if file_path.is_empty() {
                continue;
            }
            let artifact_id = context.artifacts_by_path.get(&file_path).cloned();
            let snapshot = context.snapshots.get(&file_path).map(|row| SnapshotRowRef {
                content_sha256: row.content_sha256.clone(),
                byte_size: row.byte_size,
            });
            inputs.push(FileProcessInput {
                file_path,
                artifact_id,
                git_base_bytes: diff.base_bytes,
                head_exists: diff.head_exists_in_worktree,
                snapshot,
            });
        }
        let root = context.workspace.root.clone();
        let snapshots_dir = snapshots_dir.to_path_buf();
        files = tokio::task::spawn_blocking(move || {
            process_review_files(&root, &snapshots_dir, inputs)
        })
        .await
        .map_err(join_err)?;
    }

    let allowed_target_kinds = allowed_review_targets(
        subject.desk_stage_id.as_deref(),
        subject.legacy_session_id.as_deref(),
    );
    let default_target_member_id = load_default_target_member(
        read_pool,
        subject.real_work_item_id.as_deref(),
        subject.desk_stage_id.as_deref(),
    )
    .await?;
    let legacy_session_label = if allowed_target_kinds == [ReviewTargetKind::Conversation] {
        subject.legacy_session_label.clone()
    } else {
        None
    };
    let latest_submission =
        load_latest_submission(read_pool, subject.real_work_item_id.as_deref()).await?;

    Ok(ReviewFilesResponse {
        work_item_id: subject.response_work_item_id.clone(),
        project_id: subject.project_id.clone(),
        is_legacy_projected: subject.is_legacy_projected,
        current_round,
        workspace_missing,
        includes_non_bot_changes,
        allowed_target_kinds,
        default_target_member_id,
        legacy_session_label,
        files,
        latest_submission,
    })
}

async fn load_default_target_member(
    read_pool: &SqlitePool,
    real_work_item_id: Option<&str>,
    desk_stage_id: Option<&str>,
) -> Result<Option<String>, OperationsDeskError> {
    let (Some(real_id), true) = (real_work_item_id, desk_stage_id.is_some()) else {
        return Ok(None);
    };
    let member_id: Option<String> = sqlx::query_scalar(
        "SELECT member_id FROM work_item_assignments
         WHERE work_item_id = ? AND claim_state != 'released'
         ORDER BY created_at DESC
         LIMIT 1",
    )
    .bind(real_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;
    Ok(member_id)
}

/// Lazily loads the raw content of one side of one file in the review set
/// (`ops_desk.review.file_blob`). The requested path must belong to the current
/// review set; anything outside it is rejected.
pub async fn load_review_file_blob(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    req: ReviewFileBlobRequest,
) -> Result<ReviewFileBlobResponse, OperationsDeskError> {
    load_review_file_blob_at(read_pool, git_base, req, &snapshot_dir_from_team_root()).await
}

/// Testable core of [`load_review_file_blob`] with an explicit snapshot directory.
pub(in crate::operations_desk) async fn load_review_file_blob_at(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    req: ReviewFileBlobRequest,
    snapshots_dir: &Path,
) -> Result<ReviewFileBlobResponse, OperationsDeskError> {
    let file_path = normalize_relative_path(&req.file_path)?;
    validate_readable_relative_path(Path::new(&file_path))
        .map_err(|err| OperationsDeskError::invalid_argument(err.to_string()))?;
    let (subject, _current_round, context) =
        resolve_review_set(read_pool, git_base, &req.work_item_id).await?;
    let Some(context) = context else {
        return Err(OperationsDeskError::not_found(format!(
            "file '{file_path}' is not part of the review set"
        )));
    };
    let diff = context
        .diffs
        .iter()
        .find(|diff| normalize_diff_file_path(&diff.file_path) == file_path)
        .ok_or_else(|| {
            OperationsDeskError::not_found(format!(
                "file '{file_path}' is not part of the review set"
            ))
        })?;
    let head_exists = diff.head_exists_in_worktree;
    let git_base_bytes = diff.base_bytes.clone();
    let snapshot = context.snapshots.get(&file_path).map(|row| SnapshotRowRef {
        content_sha256: row.content_sha256.clone(),
        byte_size: row.byte_size,
    });

    let root = context.workspace.root.clone();
    let snapshots_dir = snapshots_dir.to_path_buf();
    let side = req.side;
    let file_path_for_blocking = file_path.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, String), OperationsDeskError> {
        let bytes = match side {
            ReviewSide::New => {
                if !head_exists {
                    return Err(OperationsDeskError::not_found(format!(
                        "file '{file_path_for_blocking}' has no worktree version"
                    )));
                }
                let path = resolve_inside(&root, &file_path_for_blocking).map_err(|err| {
                    OperationsDeskError::invalid_argument(format!(
                        "file '{file_path_for_blocking}' is not readable inside the workspace: {err}"
                    ))
                })?;
                let size = std::fs::metadata(&path)
                    .map_err(|err| {
                        OperationsDeskError::not_found(format!(
                            "file '{file_path_for_blocking}' could not be stat'ed: {err}"
                        ))
                    })?
                    .len();
                if size > MAX_IMAGE_FILE_BYTES {
                    return Err(OperationsDeskError::invalid_argument(format!(
                        "file '{file_path_for_blocking}' exceeds the review size limit"
                    )));
                }
                std::fs::read(&path).map_err(|err| {
                    OperationsDeskError::internal(format!(
                        "file '{file_path_for_blocking}' could not be read: {err}"
                    ))
                })?
            }
            ReviewSide::Old => {
                if let Some(snapshot) = &snapshot {
                    // Snapshot rows pin the `last_review` tier: failures are loud,
                    // never a silent downgrade to `branch_base`.
                    if snapshot.byte_size as u64 > MAX_IMAGE_FILE_BYTES {
                        return Err(OperationsDeskError::invalid_argument(format!(
                            "base snapshot of '{file_path_for_blocking}' exceeds the review size limit"
                        )));
                    }
                    let snapshot_path = snapshots_dir.join(&snapshot.content_sha256);
                    let bytes = std::fs::read(&snapshot_path).map_err(|err| {
                        OperationsDeskError::internal(format!(
                            "review snapshot {} for '{file_path_for_blocking}' could not be read: {err}",
                            snapshot.content_sha256
                        ))
                    })?;
                    if sha256_hex(&bytes) != snapshot.content_sha256 {
                        return Err(OperationsDeskError::internal(format!(
                            "review snapshot {} for '{file_path_for_blocking}' is corrupt (sha256 mismatch)",
                            snapshot.content_sha256
                        )));
                    }
                    bytes
                } else if let Some(bytes) = git_base_bytes {
                    if bytes.len() as u64 > MAX_IMAGE_FILE_BYTES {
                        return Err(OperationsDeskError::invalid_argument(format!(
                            "base version of '{file_path_for_blocking}' exceeds the review size limit"
                        )));
                    }
                    bytes
                } else {
                    return Err(OperationsDeskError::invalid_argument(format!(
                        "file '{file_path_for_blocking}' has no base version (new file)"
                    )));
                }
            }
        };
        let media_sample = &bytes[..bytes.len().min(CLASSIFY_SAMPLE_BYTES)];
        let (_kind, media_type) = classify_review_file_kind(&file_path_for_blocking, Some(media_sample));
        Ok((bytes, media_type))
    })
    .await
    .map_err(join_err)??;

    let (bytes, media_type) = outcome;
    Ok(ReviewFileBlobResponse {
        work_item_id: subject.response_work_item_id.clone(),
        file_path,
        side,
        media_type,
        byte_size: bytes.len() as u64,
        content_sha256: Some(sha256_hex(&bytes)),
        content_base64: BASE64.encode(&bytes),
    })
}

/// Captures the current worktree content of every reviewable file in the set,
/// writing content-addressed copies below `review_snapshots/<sha256>` (atomic
/// tmp-write + rename, deduplicated by hash). Returns the metadata rows the
/// submit transaction persists into `review_file_snapshots`. Files the path
/// guard rejects, oversize files, and files without worktree content are not
/// captured — they simply never become `last_review` rows.
// Only tests exercise this in the read/annotation slice; the submit slice wires
// it into the three-phase `submit_review` pipeline.
#[allow(dead_code)]
pub(super) async fn capture_round_snapshots(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    work_item_id: &str,
) -> Result<Vec<CapturedFileSnapshot>, OperationsDeskError> {
    capture_round_snapshots_at(
        read_pool,
        git_base,
        work_item_id,
        &snapshot_dir_from_team_root(),
    )
    .await
}

/// Testable core of [`capture_round_snapshots`] with an explicit snapshot directory.
pub(in crate::operations_desk) async fn capture_round_snapshots_at(
    read_pool: &SqlitePool,
    git_base: &dyn ReviewGitBaseResolver,
    work_item_id: &str,
    snapshots_dir: &Path,
) -> Result<Vec<CapturedFileSnapshot>, OperationsDeskError> {
    let (_subject, _current_round, context) =
        resolve_review_set(read_pool, git_base, work_item_id).await?;
    let Some(context) = context else {
        return Ok(Vec::new());
    };
    let mut entries: Vec<(String, bool)> = Vec::new();
    for diff in context.diffs.iter().take(MAX_REVIEW_FILES_COUNT) {
        let file_path = normalize_diff_file_path(&diff.file_path);
        if !file_path.is_empty() {
            entries.push((file_path, diff.head_exists_in_worktree));
        }
    }
    let root = context.workspace.root.clone();
    let snapshots_dir = snapshots_dir.to_path_buf();
    tokio::task::spawn_blocking(move || capture_files_blocking(&root, &snapshots_dir, &entries))
        .await
        .map_err(join_err)?
}

fn capture_files_blocking(
    workspace_root: &Path,
    snapshots_dir: &Path,
    entries: &[(String, bool)],
) -> Result<Vec<CapturedFileSnapshot>, OperationsDeskError> {
    std::fs::create_dir_all(snapshots_dir).map_err(|err| {
        OperationsDeskError::internal(format!(
            "review snapshot directory {} could not be created: {err}",
            snapshots_dir.display()
        ))
    })?;
    let mut captured = Vec::new();
    for (file_path, head_exists) in entries {
        if !head_exists {
            continue;
        }
        let Ok(path) = resolve_inside(workspace_root, file_path) else {
            continue;
        };
        let Ok(metadata) = std::fs::metadata(&path) else {
            continue;
        };
        if metadata.len() > MAX_IMAGE_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let sha256 = sha256_hex(&bytes);
        let target = snapshots_dir.join(&sha256);
        if !target.exists() {
            let tmp = snapshots_dir.join(format!(".tmp-{sha256}-{}", Uuid::new_v4()));
            std::fs::write(&tmp, &bytes).map_err(|err| {
                OperationsDeskError::internal(format!(
                    "review snapshot {sha256} could not be written: {err}"
                ))
            })?;
            if let Err(err) = std::fs::rename(&tmp, &target) {
                let _ = std::fs::remove_file(&tmp);
                // A concurrent capture of identical content may win the rename;
                // losing it is only an error when the target never appeared.
                if !target.exists() {
                    return Err(OperationsDeskError::internal(format!(
                        "review snapshot {sha256} could not be committed: {err}"
                    )));
                }
            }
        }
        let media_sample = &bytes[..bytes.len().min(CLASSIFY_SAMPLE_BYTES)];
        let (_kind, media_type) = classify_review_file_kind(file_path, Some(media_sample));
        captured.push(CapturedFileSnapshot {
            file_path: file_path.clone(),
            content_sha256: sha256,
            byte_size: bytes.len() as i64,
            media_type,
        });
    }
    Ok(captured)
}
