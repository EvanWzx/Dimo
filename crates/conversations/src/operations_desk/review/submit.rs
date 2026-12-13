//! Strict three-phase review submission pipeline, idempotent delivery retry,
//! and the `ops_desk.artifact.review` compatibility adapter.
//!
//! Phase boundaries are contractual (plan §1.5): pure validation first, then
//! target resolution plus all snapshot/PNG disk writes outside any database
//! transaction, then exactly one `WritePool(1)` ledger transaction, and only
//! after its commit the delivery attempt. Delivery failure never rolls back the
//! immutable review ledger.

use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
};

use api_types::{
    ReviewAnnotation, ReviewAnnotationState, ReviewArtifactResult, ReviewAttachmentKind,
    ReviewDecision, ReviewSubmission, ReviewSubmissionResult, ReviewTargetKind, ReworkMode,
    WorkItemArtifactApprovalState, WorkItemStatus,
};
use sqlx::{Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

use super::{
    ConversationDeliveryRequest, GroupSpaceDeliveryRequest, ReviewRuntimeDeps,
    annotations::query_annotations,
    baseline::{CapturedFileSnapshot, capture_round_snapshots_at},
    limits::{
        LEGACY_REVIEW_ATTACHMENTS_DIR_NAME, MAX_INSTRUCTION_CHARS, REVIEW_SNAPSHOTS_DIR_NAME,
        SPACE_REVIEW_COLLECTION_SUBDIR, ValidatedPngAttachment,
        decode_and_validate_png_attachments,
    },
    payload::{RenderedAttachmentPaths, ReviewPayloadInput, render_rework_payload_markdown},
};
use crate::{
    collaboration::{dimo_team_spaces_root_dir, space_collection_dir},
    operations_desk::{
        OperationsDeskError, OperationsDeskService, db_err, normalize_non_empty, now_utc_iso,
        parse_legacy_session_work_item_id,
        provenance::{ReviewArtifactRequest, ensure_stage_group_space},
        queries::load_persisted_work_item,
        transition_work_item_in_tx, verify_member_project_isolation,
    },
};

/// Request payload for `ops_desk.review.submit`.
#[derive(Debug, Clone)]
pub struct SubmitReviewRequest {
    pub work_item_id: String,
    pub expected_round: u32,
    pub decision: ReviewDecision,
    pub rework_mode: Option<ReworkMode>,
    pub target_kind: Option<ReviewTargetKind>,
    pub target_member_id: Option<String>,
    pub instruction: Option<String>,
    pub attachments: Vec<api_types::ReviewSubmitAttachmentInput>,
}

/// Explicit storage roots used by the testable `_at` submit variant. Production
/// leaves `space_collection_dir_override` empty and derives the canonical
/// collection directory from the ensured `space_id`; tests inject all three
/// directories without mutating process-global environment variables.
#[derive(Debug, Clone)]
pub(in crate::operations_desk) struct ReviewSubmitStorageDirs {
    pub snapshots_dir: PathBuf,
    pub legacy_attachments_dir: PathBuf,
    pub space_collection_dir_override: Option<PathBuf>,
}

impl ReviewSubmitStorageDirs {
    fn production() -> Self {
        let team_root = dimo_team_spaces_root_dir();
        Self {
            snapshots_dir: team_root.join(REVIEW_SNAPSHOTS_DIR_NAME),
            legacy_attachments_dir: team_root.join(LEGACY_REVIEW_ATTACHMENTS_DIR_NAME),
            space_collection_dir_override: None,
        }
    }
}

struct ValidatedSubmit {
    work_item_id: String,
    expected_round: u32,
    decision: ReviewDecision,
    rework_mode: Option<ReworkMode>,
    target_kind: Option<ReviewTargetKind>,
    target_member_id: Option<String>,
    instruction: String,
    attachments: Vec<ValidatedPngAttachment>,
}

fn validate_submit_request(
    req: SubmitReviewRequest,
) -> Result<ValidatedSubmit, OperationsDeskError> {
    let work_item_id = normalize_non_empty(&req.work_item_id, "work_item_id")?;
    if req.expected_round == 0 {
        return Err(OperationsDeskError::invalid_argument(
            "expected_round must be at least 1",
        ));
    }
    let raw_instruction = req.instruction.unwrap_or_default();
    if raw_instruction.chars().count() > MAX_INSTRUCTION_CHARS {
        return Err(OperationsDeskError::invalid_argument(format!(
            "review instruction exceeds {MAX_INSTRUCTION_CHARS} characters"
        )));
    }
    let instruction = raw_instruction.trim().to_string();

    match req.decision {
        ReviewDecision::Approve | ReviewDecision::Archive => {
            if req.rework_mode.is_some()
                || req.target_kind.is_some()
                || req.target_member_id.is_some()
                || !req.attachments.is_empty()
            {
                return Err(OperationsDeskError::invalid_argument(
                    "approve/archive submissions must not carry rework fields or attachments",
                ));
            }
        }
        ReviewDecision::RequestChanges => {
            if req.rework_mode.is_none() || req.target_kind.is_none() {
                return Err(OperationsDeskError::invalid_argument(
                    "request_changes requires rework_mode and target_kind",
                ));
            }
            match req.target_kind {
                Some(ReviewTargetKind::Bot) => {
                    let valid_member = req
                        .target_member_id
                        .as_deref()
                        .map(str::trim)
                        .is_some_and(|value| !value.is_empty());
                    if !valid_member {
                        return Err(OperationsDeskError::invalid_argument(
                            "target_kind 'bot' requires target_member_id",
                        ));
                    }
                }
                Some(ReviewTargetKind::Desk | ReviewTargetKind::Conversation) => {
                    if req.target_member_id.is_some() {
                        return Err(OperationsDeskError::invalid_argument(
                            "desk/conversation targets must not carry target_member_id",
                        ));
                    }
                }
                None => {}
            }
        }
    }

    let attachments = decode_and_validate_png_attachments(&req.attachments)?;
    validate_attachment_shape(&attachments)?;
    let target_member_id = req
        .target_member_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok(ValidatedSubmit {
        work_item_id,
        expected_round: req.expected_round,
        decision: req.decision,
        rework_mode: req.rework_mode,
        target_kind: req.target_kind,
        target_member_id,
        instruction,
        attachments,
    })
}

fn validate_attachment_shape(
    attachments: &[ValidatedPngAttachment],
) -> Result<(), OperationsDeskError> {
    let mut overview_count = 0usize;
    let mut crop_annotation_ids = HashSet::new();
    for attachment in attachments {
        match attachment.kind {
            ReviewAttachmentKind::Overview => {
                overview_count += 1;
                if overview_count > 1 {
                    return Err(OperationsDeskError::invalid_argument(
                        "review submit accepts at most one overview attachment",
                    ));
                }
            }
            ReviewAttachmentKind::Crop => {
                let Some(annotation_id) = attachment.annotation_id.as_deref() else {
                    return Err(OperationsDeskError::invalid_argument(
                        "crop attachments require annotation_id",
                    ));
                };
                if !crop_annotation_ids.insert(annotation_id.to_string()) {
                    return Err(OperationsDeskError::invalid_argument(
                        "each annotation may carry at most one crop attachment",
                    ));
                }
            }
        }
    }
    Ok(())
}

type SubmitWorkItemTuple = (String, String, Option<String>, Option<String>, String);

#[derive(Debug, Clone)]
struct SubmitWorkItemRow {
    id: String,
    project_id: String,
    desk_stage_id: Option<String>,
    legacy_session_id: Option<String>,
    status: WorkItemStatus,
}

fn parse_work_item_status(
    raw: &str,
    work_item_id: &str,
) -> Result<WorkItemStatus, OperationsDeskError> {
    WorkItemStatus::parse(raw).ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "corrupt work_item status '{raw}' for {work_item_id}"
        ))
    })
}

async fn load_submit_work_item(
    pool: &SqlitePool,
    work_item_id: &str,
) -> Result<SubmitWorkItemRow, OperationsDeskError> {
    let row: Option<SubmitWorkItemTuple> = sqlx::query_as(
        "SELECT id, project_id, desk_stage_id, legacy_session_id, status
         FROM work_items WHERE id = ? LIMIT 1",
    )
    .bind(work_item_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;
    let (id, project_id, desk_stage_id, legacy_session_id, status) = row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("work item '{work_item_id}' not found"))
    })?;
    let status = parse_work_item_status(&status, &id)?;
    Ok(SubmitWorkItemRow {
        id,
        project_id,
        desk_stage_id,
        legacy_session_id,
        status,
    })
}

async fn materialize_submit_subject(
    service: &OperationsDeskService,
    raw_work_item_id: &str,
) -> Result<(String, bool), OperationsDeskError> {
    if parse_legacy_session_work_item_id(raw_work_item_id)?.is_none() {
        return Ok((raw_work_item_id.to_string(), false));
    }
    let mut tx = service.write_pool.begin().await.map_err(db_err)?;
    let (real_work_item_id, _project_id) = service
        .materialize_or_find_in_tx(&mut tx, raw_work_item_id)
        .await?;
    tx.commit().await.map_err(db_err)?;
    Ok((real_work_item_id, true))
}

pub(super) async fn load_current_round(
    pool: &SqlitePool,
    work_item_id: &str,
) -> Result<u32, OperationsDeskError> {
    let round: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(review_round), 0) + 1 FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(work_item_id)
    .fetch_one(pool)
    .await
    .map_err(db_err)?;
    Ok(u32::try_from(round).unwrap_or(u32::MAX))
}

enum DeliveryTarget {
    GroupSpace { space_id: String },
    Conversation { conversation_id: String },
}

async fn validate_target_member(
    read_pool: &SqlitePool,
    member_id: &str,
    project_id: &str,
) -> Result<(), OperationsDeskError> {
    let member_project: Option<Option<String>> =
        sqlx::query_scalar("SELECT project_id FROM collaboration_members WHERE id = ? LIMIT 1")
            .bind(member_id)
            .fetch_optional(read_pool)
            .await
            .map_err(db_err)?;
    let Some(member_project) = member_project else {
        return Err(OperationsDeskError::not_found(format!(
            "target Bot '{member_id}' does not exist"
        )));
    };
    verify_member_project_isolation(member_id, member_project.as_deref(), project_id)
}

async fn ensure_conversation_target(
    read_pool: &SqlitePool,
    legacy_session_id: &str,
) -> Result<String, OperationsDeskError> {
    let session_uuid = Uuid::parse_str(legacy_session_id).map_err(|_| {
        OperationsDeskError::invalid_argument(format!(
            "legacy session id '{legacy_session_id}' is not a valid UUID"
        ))
    })?;
    let exists: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE id = ? AND deleted_at IS NULL LIMIT 1")
            .bind(session_uuid)
            .fetch_optional(read_pool)
            .await
            .map_err(db_err)?;
    if exists.is_none() {
        return Err(OperationsDeskError::not_found(format!(
            "legacy conversation '{legacy_session_id}' not found"
        )));
    }
    Ok(session_uuid.to_string())
}

async fn resolve_delivery_target(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    subject: &SubmitWorkItemRow,
    target_kind: ReviewTargetKind,
    target_member_id: Option<&str>,
) -> Result<DeliveryTarget, OperationsDeskError> {
    if let Some(stage_id) = subject.desk_stage_id.as_deref() {
        if !matches!(target_kind, ReviewTargetKind::Desk | ReviewTargetKind::Bot) {
            return Err(OperationsDeskError::invalid_argument(
                "desk-bound work items only accept desk/bot rework targets",
            ));
        }
        if target_kind == ReviewTargetKind::Bot {
            let member_id = target_member_id.ok_or_else(|| {
                OperationsDeskError::invalid_argument("target_kind 'bot' requires target_member_id")
            })?;
            validate_target_member(read_pool, member_id, &subject.project_id).await?;
        }
        let stage_key: Option<String> = sqlx::query_scalar(
            "SELECT stage_key FROM desk_stages WHERE id = ? AND project_id = ? LIMIT 1",
        )
        .bind(stage_id)
        .bind(&subject.project_id)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?;
        let stage_key = stage_key.ok_or_else(|| {
            OperationsDeskError::not_found(format!(
                "desk stage '{stage_id}' not found in project '{}'",
                subject.project_id
            ))
        })?;
        let preferred_workspace_id: Option<String> = sqlx::query_scalar(
            "SELECT workspace_id FROM work_item_assignments
             WHERE work_item_id = ? AND workspace_id IS NOT NULL AND claim_state != 'released'
             ORDER BY created_at DESC LIMIT 1",
        )
        .bind(&subject.id)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?;
        let ensured = ensure_stage_group_space(
            read_pool,
            write_pool,
            &subject.project_id,
            &stage_key,
            preferred_workspace_id.as_deref(),
        )
        .await?;
        return Ok(DeliveryTarget::GroupSpace {
            space_id: ensured.group_space_id,
        });
    }

    if let Some(legacy_session_id) = subject.legacy_session_id.as_deref() {
        if target_kind != ReviewTargetKind::Conversation {
            return Err(OperationsDeskError::invalid_argument(
                "legacy work items only accept target_kind 'conversation'",
            ));
        }
        let conversation_id = ensure_conversation_target(read_pool, legacy_session_id).await?;
        return Ok(DeliveryTarget::Conversation { conversation_id });
    }

    Err(OperationsDeskError::invalid_argument(format!(
        "work item '{}' has neither desk_stage_id nor a resolvable conversation target; request_changes is not available",
        subject.id
    )))
}

fn safe_path_segment(raw: &str) -> String {
    raw.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                ch
            } else {
                '-'
            }
        })
        .collect()
}

struct AttachmentWritePlan {
    annotation_id: Option<String>,
    kind: ReviewAttachmentKind,
    file_name: String,
    bytes: Vec<u8>,
}

fn validate_crop_references(
    attachments: &[ValidatedPngAttachment],
    open_annotations: &[api_types::ReviewAnnotation],
) -> Result<(), OperationsDeskError> {
    let open_ids: HashSet<&str> = open_annotations
        .iter()
        .map(|annotation| annotation.id.as_str())
        .collect();
    for attachment in attachments {
        if attachment.kind != ReviewAttachmentKind::Crop {
            continue;
        }
        let annotation_id = attachment.annotation_id.as_deref().ok_or_else(|| {
            OperationsDeskError::invalid_argument("crop attachments require annotation_id")
        })?;
        if !open_ids.contains(annotation_id) {
            return Err(OperationsDeskError::invalid_argument(format!(
                "crop attachment references annotation '{annotation_id}' that is not open in this round"
            )));
        }
    }
    Ok(())
}

fn attachment_write_plans(
    attachments: Vec<ValidatedPngAttachment>,
    open_annotations: &[api_types::ReviewAnnotation],
) -> Vec<AttachmentWritePlan> {
    attachments
        .into_iter()
        .map(|attachment| {
            let file_name = match attachment.kind {
                ReviewAttachmentKind::Overview => "overview.png".to_string(),
                ReviewAttachmentKind::Crop => {
                    let ordinal = attachment
                        .annotation_id
                        .as_deref()
                        .and_then(|annotation_id| {
                            open_annotations
                                .iter()
                                .position(|annotation| annotation.id == annotation_id)
                        })
                        .map(|index| index + 1)
                        .unwrap_or(1);
                    format!("crop-{ordinal}.png")
                }
            };
            AttachmentWritePlan {
                annotation_id: attachment.annotation_id,
                kind: attachment.kind,
                file_name,
                bytes: attachment.bytes,
            }
        })
        .collect()
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), OperationsDeskError> {
    let parent = path.parent().ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "review attachment path {} has no parent directory",
            path.display()
        ))
    })?;
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| {
            OperationsDeskError::internal(format!(
                "review attachment path {} has no valid file name",
                path.display()
            ))
        })?;
    let tmp = parent.join(format!(".tmp-{file_name}-{}", Uuid::new_v4()));
    std::fs::write(&tmp, bytes).map_err(|err| {
        OperationsDeskError::internal(format!(
            "review attachment {} could not be written: {err}",
            path.display()
        ))
    })?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(OperationsDeskError::internal(format!(
            "review attachment {} could not be committed: {err}",
            path.display()
        )));
    }
    Ok(())
}

fn write_attachments_blocking(
    attachment_dir: &Path,
    plans: &[AttachmentWritePlan],
) -> Result<(), OperationsDeskError> {
    std::fs::create_dir_all(attachment_dir).map_err(|err| {
        OperationsDeskError::internal(format!(
            "review attachment directory {} could not be created: {err}",
            attachment_dir.display()
        ))
    })?;
    for plan in plans {
        atomic_write(&attachment_dir.join(&plan.file_name), &plan.bytes)?;
    }
    Ok(())
}

async fn write_attachments(
    attachment_dir: PathBuf,
    plans: Vec<AttachmentWritePlan>,
) -> Result<RenderedAttachmentPaths, OperationsDeskError> {
    let mut rendered = RenderedAttachmentPaths {
        overview_path: None,
        crop_paths_by_annotation_id: BTreeMap::new(),
    };
    for plan in &plans {
        let path = attachment_dir.join(&plan.file_name).display().to_string();
        match plan.kind {
            ReviewAttachmentKind::Overview => rendered.overview_path = Some(path),
            ReviewAttachmentKind::Crop => {
                if let Some(annotation_id) = plan.annotation_id.as_deref() {
                    rendered
                        .crop_paths_by_annotation_id
                        .insert(annotation_id.to_string(), path);
                }
            }
        }
    }
    if plans.is_empty() {
        return Ok(rendered);
    }
    tokio::task::spawn_blocking(move || write_attachments_blocking(&attachment_dir, &plans))
        .await
        .map_err(|err| {
            OperationsDeskError::internal(format!("review attachment IO task failed: {err}"))
        })??;
    Ok(rendered)
}

struct PreparedRework {
    rework_mode: ReworkMode,
    target_kind: ReviewTargetKind,
    target_member_id: Option<String>,
    target_conversation_id: Option<String>,
    space_id: Option<String>,
    payload_markdown: String,
    snapshots: Vec<CapturedFileSnapshot>,
    annotations: Vec<ReviewAnnotation>,
    attachment_dir: Option<PathBuf>,
}

async fn prepare_rework_phase_one(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    validated: &ValidatedSubmit,
    subject: &SubmitWorkItemRow,
    subject_pool: &SqlitePool,
    storage: &ReviewSubmitStorageDirs,
    submission_id: &str,
) -> Result<PreparedRework, OperationsDeskError> {
    let target_kind = validated.target_kind.ok_or_else(|| {
        OperationsDeskError::invalid_argument("request_changes requires target_kind")
    })?;
    let rework_mode = validated.rework_mode.ok_or_else(|| {
        OperationsDeskError::invalid_argument("request_changes requires rework_mode")
    })?;
    let delivery_target = resolve_delivery_target(
        &service.read_pool,
        &service.write_pool,
        subject,
        target_kind,
        validated.target_member_id.as_deref(),
    )
    .await?;

    let annotations = query_annotations(
        subject_pool,
        &subject.id,
        Some(validated.expected_round),
        Some(ReviewAnnotationState::Open),
    )
    .await?;
    validate_crop_references(&validated.attachments, &annotations)?;

    let snapshots = capture_round_snapshots_at(
        subject_pool,
        deps.git_base,
        &subject.id,
        &storage.snapshots_dir,
    )
    .await?;

    let plans = attachment_write_plans(validated.attachments.clone(), &annotations);
    let work_item_dir = safe_path_segment(&subject.id);
    let round_dir = format!("round-{}", validated.expected_round);
    let (space_id, target_conversation_id, attachment_dir) = match delivery_target {
        DeliveryTarget::GroupSpace { space_id } => {
            let collection_dir = storage
                .space_collection_dir_override
                .clone()
                .unwrap_or_else(|| space_collection_dir(&space_id));
            let dir = collection_dir
                .join(SPACE_REVIEW_COLLECTION_SUBDIR)
                .join(&work_item_dir)
                .join(&round_dir);
            (Some(space_id), None, dir)
        }
        DeliveryTarget::Conversation { conversation_id } => {
            let dir = storage
                .legacy_attachments_dir
                .join(&work_item_dir)
                .join(&round_dir);
            (None, Some(conversation_id), dir)
        }
    };
    let attachment_dir = attachment_dir.join(submission_id);
    let attachment_paths = match write_attachments(attachment_dir.clone(), plans).await {
        Ok(paths) => paths,
        Err(error) => {
            discard_attachments(&attachment_dir).await;
            return Err(error);
        }
    };
    let payload_markdown = render_rework_payload_markdown(&ReviewPayloadInput {
        review_round: validated.expected_round,
        rework_mode,
        instruction: &validated.instruction,
        annotations: &annotations,
        attachments: &attachment_paths,
    });

    Ok(PreparedRework {
        rework_mode,
        target_kind,
        target_member_id: validated.target_member_id.clone(),
        target_conversation_id,
        space_id,
        payload_markdown,
        snapshots,
        annotations,
        attachment_dir: Some(attachment_dir),
    })
}

async fn discard_attachments(path: &Path) {
    if let Err(error) = tokio::fs::remove_dir_all(path).await
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(%error, path = %path.display(), "could not discard uncommitted review attachments");
    }
}

#[allow(clippy::too_many_arguments)]
async fn insert_submission_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    submission_id: &str,
    work_item_id: &str,
    review_round: u32,
    decision: ReviewDecision,
    instruction: &str,
    prepared: Option<&PreparedRework>,
    now: &str,
) -> Result<(), OperationsDeskError> {
    sqlx::query(
        "INSERT INTO review_submissions (
            id, work_item_id, review_round, decision, rework_mode, target_kind,
            target_member_id, target_conversation_id, instruction, payload_markdown,
            target_group_space_id, delivered_at, group_message_id, delivery_error, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)",
    )
    .bind(submission_id)
    .bind(work_item_id)
    .bind(i64::from(review_round))
    .bind(decision.as_str())
    .bind(prepared.map(|value| value.rework_mode.as_str()))
    .bind(prepared.map(|value| value.target_kind.as_str()))
    .bind(prepared.and_then(|value| value.target_member_id.as_deref()))
    .bind(prepared.and_then(|value| value.target_conversation_id.as_deref()))
    .bind(instruction)
    .bind(prepared.map_or("", |value| value.payload_markdown.as_str()))
    .bind(prepared.and_then(|value| value.space_id.as_deref()))
    .bind(now)
    .execute(&mut **tx)
    .await
    .map_err(db_err)?;
    Ok(())
}

async fn insert_snapshot_rows_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
    review_round: u32,
    snapshots: &[CapturedFileSnapshot],
    now: &str,
) -> Result<(), OperationsDeskError> {
    for snapshot in snapshots {
        sqlx::query(
            "INSERT INTO review_file_snapshots (
                id, work_item_id, review_round, file_path, content_sha256,
                byte_size, media_type, captured_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(work_item_id)
        .bind(i64::from(review_round))
        .bind(&snapshot.file_path)
        .bind(&snapshot.content_sha256)
        .bind(snapshot.byte_size)
        .bind(&snapshot.media_type)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(db_err)?;
    }
    Ok(())
}

async fn status_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
) -> Result<WorkItemStatus, OperationsDeskError> {
    let raw: String = sqlx::query_scalar("SELECT status FROM work_items WHERE id = ? LIMIT 1")
        .bind(work_item_id)
        .fetch_one(&mut **tx)
        .await
        .map_err(db_err)?;
    parse_work_item_status(&raw, work_item_id)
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

async fn load_submission(
    pool: &SqlitePool,
    submission_id: &str,
) -> Result<ReviewSubmission, OperationsDeskError> {
    let row: Option<SubmissionTuple> = sqlx::query_as(
        "SELECT id, work_item_id, review_round, decision, rework_mode, target_kind,
                target_member_id, target_conversation_id, instruction, payload_markdown,
                delivered_at, group_message_id, delivery_error, created_at
         FROM review_submissions WHERE id = ? LIMIT 1",
    )
    .bind(submission_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;
    let row = row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("review submission '{submission_id}' not found"))
    })?;
    submission_from_tuple(row)
}

async fn mark_delivery_success(
    write_pool: &SqlitePool,
    submission_id: &str,
    group_message_id: Option<&str>,
) -> Result<(), OperationsDeskError> {
    sqlx::query(
        "UPDATE review_submissions
         SET delivered_at = ?, group_message_id = ?, delivery_error = NULL
         WHERE id = ?",
    )
    .bind(now_utc_iso())
    .bind(group_message_id)
    .bind(submission_id)
    .execute(write_pool)
    .await
    .map_err(db_err)?;
    Ok(())
}

async fn mark_delivery_failure(
    write_pool: &SqlitePool,
    submission_id: &str,
    error: &OperationsDeskError,
) -> Result<(), OperationsDeskError> {
    let message = format!("{}: {}", error.code, error.message);
    sqlx::query(
        "UPDATE review_submissions SET delivery_error = ? WHERE id = ? AND delivered_at IS NULL",
    )
    .bind(message)
    .bind(submission_id)
    .execute(write_pool)
    .await
    .map_err(db_err)?;
    Ok(())
}

async fn deliver_prepared(
    deps: &ReviewRuntimeDeps<'_>,
    submission_id: &str,
    prepared: &PreparedRework,
) -> Result<Option<String>, OperationsDeskError> {
    match prepared.target_kind {
        ReviewTargetKind::Desk | ReviewTargetKind::Bot => {
            let space_id = prepared.space_id.clone().ok_or_else(|| {
                OperationsDeskError::internal("prepared group-space delivery is missing space_id")
            })?;
            let message_id = deps
                .delivery
                .deliver_to_group_space(GroupSpaceDeliveryRequest {
                    space_id,
                    operation_id: submission_id.to_string(),
                    target_kind: prepared.target_kind,
                    target_member_id: prepared.target_member_id.clone(),
                    payload_markdown: prepared.payload_markdown.clone(),
                })
                .await?;
            Ok(Some(message_id))
        }
        ReviewTargetKind::Conversation => {
            let conversation_id = prepared.target_conversation_id.clone().ok_or_else(|| {
                OperationsDeskError::internal(
                    "prepared conversation delivery is missing target_conversation_id",
                )
            })?;
            deps.delivery
                .deliver_to_conversation(ConversationDeliveryRequest {
                    conversation_id,
                    operation_id: submission_id.to_string(),
                    payload_markdown: prepared.payload_markdown.clone(),
                })
                .await?;
            Ok(None)
        }
    }
}

async fn commit_review_ledger(
    service: &OperationsDeskService,
    validated: &ValidatedSubmit,
    subject: &SubmitWorkItemRow,
    submission_id: &str,
    prepared: Option<&PreparedRework>,
) -> Result<(), OperationsDeskError> {
    let now = now_utc_iso();
    let mut tx = service
        .write_pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(db_err)?;
    let tx_round: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(review_round), 0) + 1 FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(&subject.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_err)?;
    if u32::try_from(tx_round).unwrap_or(u32::MAX) != validated.expected_round {
        return Err(OperationsDeskError::conflict(format!(
            "review round conflict: expected {}, current {}",
            validated.expected_round, tx_round
        )));
    }

    if let Some(prepared) = prepared {
        let current_annotations = query_annotations(
            &mut *tx,
            &subject.id,
            Some(validated.expected_round),
            Some(ReviewAnnotationState::Open),
        )
        .await?;
        if current_annotations != prepared.annotations {
            return Err(OperationsDeskError::conflict(
                "review annotations changed during submission; reload the review and try again",
            ));
        }
    }

    let target_status = match validated.decision {
        ReviewDecision::Approve => WorkItemStatus::Completed,
        ReviewDecision::RequestChanges => WorkItemStatus::ChangesRequested,
        ReviewDecision::Archive => {
            let current_status = status_in_tx(&mut tx, &subject.id).await?;
            if current_status != WorkItemStatus::Completed {
                return Err(OperationsDeskError::invalid_argument(format!(
                    "archive requires the work item to be completed; current status is '{}'",
                    current_status.as_str()
                )));
            }
            WorkItemStatus::Archived
        }
    };

    insert_submission_in_tx(
        &mut tx,
        submission_id,
        &subject.id,
        validated.expected_round,
        validated.decision,
        &validated.instruction,
        prepared,
        &now,
    )
    .await?;
    let approval_note = if validated.instruction.is_empty() {
        None
    } else {
        Some(validated.instruction.as_str())
    };
    transition_work_item_in_tx(
        &mut tx,
        &subject.id,
        target_status,
        approval_note,
        true,
        &now,
    )
    .await?;
    sqlx::query(
        "UPDATE review_annotations
         SET state = 'sent', submission_id = ?, updated_at = ?
         WHERE work_item_id = ? AND review_round = ? AND state = 'open'",
    )
    .bind(submission_id)
    .bind(&now)
    .bind(&subject.id)
    .bind(i64::from(validated.expected_round))
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;
    if let Some(prepared) = prepared {
        insert_snapshot_rows_in_tx(
            &mut tx,
            &subject.id,
            validated.expected_round,
            &prepared.snapshots,
            &now,
        )
        .await?;
    }
    tx.commit().await.map_err(db_err)?;
    Ok(())
}

/// Production entry point using the canonical app-data snapshot/attachment roots.
pub async fn submit_review(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    req: SubmitReviewRequest,
) -> Result<ReviewSubmissionResult, OperationsDeskError> {
    let storage = ReviewSubmitStorageDirs::production();
    submit_review_at(service, deps, req, &storage).await
}

/// Testable core of [`submit_review`] with explicit storage directories.
pub(in crate::operations_desk) async fn submit_review_at(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    req: SubmitReviewRequest,
    storage: &ReviewSubmitStorageDirs,
) -> Result<ReviewSubmissionResult, OperationsDeskError> {
    // Phase 0: pure validation only — no database, filesystem, or runtime I/O.
    let validated = validate_submit_request(req)?;

    // Phase 1: first-write legacy materialization in one short transaction,
    // target validation, then all snapshot/PNG disk writes outside the ledger tx.
    let (real_work_item_id, materialized) =
        materialize_submit_subject(service, &validated.work_item_id).await?;
    let subject_pool = if materialized {
        &service.write_pool
    } else {
        &service.read_pool
    };
    let subject = load_submit_work_item(subject_pool, &real_work_item_id).await?;
    let current_round = load_current_round(subject_pool, &subject.id).await?;
    if current_round != validated.expected_round {
        return Err(OperationsDeskError::conflict(format!(
            "review round conflict: expected {}, current {}",
            validated.expected_round, current_round
        )));
    }
    // Fail invalid archive requests before any request-changes disk preparation;
    // Phase 2 repeats this check inside the authoritative write transaction.
    if validated.decision == ReviewDecision::Archive && subject.status != WorkItemStatus::Completed
    {
        return Err(OperationsDeskError::invalid_argument(format!(
            "archive requires the work item to be completed; current status is '{}'",
            subject.status.as_str()
        )));
    }

    let submission_id = Uuid::new_v4().to_string();
    let prepared = if validated.decision == ReviewDecision::RequestChanges {
        Some(
            prepare_rework_phase_one(
                service,
                deps,
                &validated,
                &subject,
                subject_pool,
                storage,
                &submission_id,
            )
            .await?,
        )
    } else {
        None
    };

    // Phase 2: the single WritePool(1) ledger transaction.
    if let Err(error) = commit_review_ledger(
        service,
        &validated,
        &subject,
        &submission_id,
        prepared.as_ref(),
    )
    .await
    {
        if error.code == "conflict"
            && let Some(path) = prepared
                .as_ref()
                .and_then(|value| value.attachment_dir.as_deref())
        {
            discard_attachments(path).await;
        }
        return Err(error);
    }
    deps.commit_fence.wait_visible().await?;

    // Phase 3: post-commit delivery. Failure is ledger metadata, never a rollback.
    if let Some(prepared) = prepared.as_ref() {
        match deliver_prepared(deps, &submission_id, prepared).await {
            Ok(group_message_id) => {
                mark_delivery_success(
                    &service.write_pool,
                    &submission_id,
                    group_message_id.as_deref(),
                )
                .await?;
            }
            Err(err) => {
                mark_delivery_failure(&service.write_pool, &submission_id, &err).await?;
            }
        }
    }

    let submission = load_submission(&service.write_pool, &submission_id).await?;
    let work_item = load_persisted_work_item(&service.write_pool, &subject.id).await?;
    Ok(ReviewSubmissionResult {
        work_item_id: subject.id.clone(),
        project_id: subject.project_id.clone(),
        submission,
        work_item,
    })
}

/// Retries delivery of one persisted `request_changes` submission. The delivery
/// operation id is always `submission.id`, and an already delivered submission
/// returns without invoking the sink again.
pub async fn retry_delivery(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    submission_id: &str,
) -> Result<ReviewSubmission, OperationsDeskError> {
    let submission_id = normalize_non_empty(submission_id, "submission_id")?;
    let submission = load_submission(&service.read_pool, &submission_id).await?;
    if submission.decision != ReviewDecision::RequestChanges {
        return Err(OperationsDeskError::invalid_argument(
            "only request_changes submissions have a delivery to retry",
        ));
    }
    if submission.delivered_at.is_some() {
        return Ok(submission);
    }

    let target_kind = submission.target_kind.ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "request_changes submission '{}' is missing target_kind",
            submission.id
        ))
    })?;
    let space_id: Option<String> =
        sqlx::query_scalar("SELECT target_group_space_id FROM review_submissions WHERE id = ?")
            .bind(&submission.id)
            .fetch_one(&service.read_pool)
            .await
            .map_err(db_err)?;
    if matches!(target_kind, ReviewTargetKind::Desk | ReviewTargetKind::Bot) && space_id.is_none() {
        let error = OperationsDeskError::conflict(
            "the original Desk group for this review was not recorded and cannot be retried safely",
        );
        mark_delivery_failure(&service.write_pool, &submission.id, &error).await?;
        return load_submission(&service.write_pool, &submission.id).await;
    }
    if target_kind == ReviewTargetKind::Bot
        && let Some(member_id) = submission.target_member_id.as_deref()
    {
        let subject = load_submit_work_item(&service.read_pool, &submission.work_item_id).await?;
        if let Err(error) =
            validate_target_member(&service.read_pool, member_id, &subject.project_id).await
        {
            mark_delivery_failure(&service.write_pool, &submission.id, &error).await?;
            return load_submission(&service.write_pool, &submission.id).await;
        }
    }

    let prepared = PreparedRework {
        rework_mode: submission.rework_mode.unwrap_or(ReworkMode::Refine),
        target_kind,
        target_member_id: submission.target_member_id.clone(),
        target_conversation_id: submission.target_conversation_id.clone(),
        space_id,
        payload_markdown: submission.payload_markdown.clone(),
        snapshots: Vec::new(),
        annotations: Vec::new(),
        attachment_dir: None,
    };
    match deliver_prepared(deps, &submission.id, &prepared).await {
        Ok(group_message_id) => {
            mark_delivery_success(
                &service.write_pool,
                &submission.id,
                group_message_id.as_deref(),
            )
            .await?;
        }
        Err(err) => {
            mark_delivery_failure(&service.write_pool, &submission.id, &err).await?;
        }
    }
    load_submission(&service.write_pool, &submission.id).await
}

struct ArtifactReviewContext {
    artifact_id: String,
    work_item_id: String,
    status: WorkItemStatus,
    desk_stage_id: Option<String>,
    legacy_session_id: Option<String>,
}

async fn load_artifact_review_context(
    read_pool: &SqlitePool,
    artifact_id: &str,
) -> Result<ArtifactReviewContext, OperationsDeskError> {
    let row: Option<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT a.work_item_id, wi.status, wi.desk_stage_id, wi.legacy_session_id
         FROM work_item_artifacts a
         JOIN work_items wi ON wi.id = a.work_item_id
         WHERE a.id = ? LIMIT 1",
    )
    .bind(artifact_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;
    let (work_item_id, status, desk_stage_id, legacy_session_id) = row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("artifact '{artifact_id}' not found"))
    })?;
    let status = parse_work_item_status(&status, &work_item_id)?;
    Ok(ArtifactReviewContext {
        artifact_id: artifact_id.to_string(),
        work_item_id,
        status,
        desk_stage_id,
        legacy_session_id,
    })
}

async fn artifact_review_result(
    service: &OperationsDeskService,
    artifact_id: &str,
    work_item_id: &str,
) -> Result<ReviewArtifactResult, OperationsDeskError> {
    let work_item = service.get_work_item(work_item_id).await?;
    let artifact = work_item
        .artifacts
        .iter()
        .find(|item| item.id == artifact_id)
        .cloned()
        .ok_or_else(|| {
            OperationsDeskError::not_found(format!("artifact '{artifact_id}' not found"))
        })?;
    Ok(ReviewArtifactResult {
        artifact,
        work_item,
    })
}

async fn update_partial_artifact_review(
    service: &OperationsDeskService,
    req: &ReviewArtifactRequest,
) -> Result<ReviewArtifactResult, OperationsDeskError> {
    let now = now_utc_iso();
    let note = req
        .approval_note
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let mut tx = service.write_pool.begin().await.map_err(db_err)?;
    let context_row: Option<(String, String)> = sqlx::query_as(
        "SELECT a.work_item_id, wi.status
         FROM work_item_artifacts a
         JOIN work_items wi ON wi.id = a.work_item_id
         WHERE a.id = ? LIMIT 1",
    )
    .bind(&req.artifact_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;
    let (work_item_id, status_raw) = context_row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("artifact '{}' not found", req.artifact_id))
    })?;
    let status = parse_work_item_status(&status_raw, &work_item_id)?;
    if status == WorkItemStatus::Archived {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item '{work_item_id}' is archived; restore it before reviewing deliverables"
        )));
    }
    sqlx::query("UPDATE work_item_artifacts SET approval_state = ?, updated_at = ? WHERE id = ?")
        .bind(req.decision.as_str())
        .bind(&now)
        .bind(&req.artifact_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    if let Some(note) = note.as_deref() {
        sqlx::query("UPDATE work_items SET approval_note = ?, updated_at = ? WHERE id = ?")
            .bind(note)
            .bind(&now)
            .bind(&work_item_id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    tx.commit().await.map_err(db_err)?;
    artifact_review_result(service, &req.artifact_id, &work_item_id).await
}

async fn full_compat_submit_request(
    service: &OperationsDeskService,
    context: &ArtifactReviewContext,
    req: &ReviewArtifactRequest,
) -> Result<Option<SubmitReviewRequest>, OperationsDeskError> {
    if !req.transition_work_item {
        return Ok(None);
    }
    let instruction = req
        .approval_note
        .clone()
        .unwrap_or_default()
        .trim()
        .to_string();
    match req.decision {
        WorkItemArtifactApprovalState::Approved => {
            if context.status != WorkItemStatus::PendingApproval {
                return Ok(None);
            }
            let remaining_unapproved: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM work_item_artifacts
                 WHERE work_item_id = ? AND id != ? AND approval_state != 'approved'",
            )
            .bind(&context.work_item_id)
            .bind(&context.artifact_id)
            .fetch_one(&service.read_pool)
            .await
            .map_err(db_err)?;
            if remaining_unapproved != 0 {
                return Ok(None);
            }
            let expected_round =
                load_current_round(&service.read_pool, &context.work_item_id).await?;
            Ok(Some(SubmitReviewRequest {
                work_item_id: context.work_item_id.clone(),
                expected_round,
                decision: ReviewDecision::Approve,
                rework_mode: None,
                target_kind: None,
                target_member_id: None,
                instruction: Some(instruction),
                attachments: Vec::new(),
            }))
        }
        WorkItemArtifactApprovalState::ChangesRequested => {
            if !matches!(
                context.status,
                WorkItemStatus::PendingApproval | WorkItemStatus::Completed
            ) {
                return Ok(None);
            }
            let target_kind = if context.desk_stage_id.is_some() {
                ReviewTargetKind::Desk
            } else if context.legacy_session_id.is_some() {
                ReviewTargetKind::Conversation
            } else {
                return Err(OperationsDeskError::invalid_argument(format!(
                    "work item '{}' has neither desk_stage_id nor a resolvable conversation target; request_changes is not available",
                    context.work_item_id
                )));
            };
            let expected_round =
                load_current_round(&service.read_pool, &context.work_item_id).await?;
            Ok(Some(SubmitReviewRequest {
                work_item_id: context.work_item_id.clone(),
                expected_round,
                decision: ReviewDecision::RequestChanges,
                rework_mode: Some(ReworkMode::Refine),
                target_kind: Some(target_kind),
                target_member_id: None,
                instruction: Some(instruction),
                attachments: Vec::new(),
            }))
        }
        WorkItemArtifactApprovalState::Pending => Ok(None),
    }
}

async fn review_artifact_compat_inner(
    service: &OperationsDeskService,
    deps: Option<&ReviewRuntimeDeps<'_>>,
    req: ReviewArtifactRequest,
) -> Result<ReviewArtifactResult, OperationsDeskError> {
    let artifact_id = normalize_non_empty(&req.artifact_id, "artifact_id")?;
    if !matches!(
        req.decision,
        WorkItemArtifactApprovalState::Approved | WorkItemArtifactApprovalState::ChangesRequested
    ) {
        return Err(OperationsDeskError::invalid_argument(
            "decision must be 'approved' or 'changes_requested'",
        ));
    }
    let mut req = req;
    req.artifact_id = artifact_id.clone();
    let context = load_artifact_review_context(&service.read_pool, &artifact_id).await?;
    if context.status == WorkItemStatus::Archived {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item '{}' is archived; restore it before reviewing deliverables",
            context.work_item_id
        )));
    }

    if let Some(submit_req) = full_compat_submit_request(service, &context, &req).await? {
        let deps = deps.ok_or_else(|| {
            OperationsDeskError::internal(
                "review artifact runtime dependencies are not injected; use review_artifact_with_deps",
            )
        })?;
        let result = submit_review(service, deps, submit_req).await?;
        let artifact = result
            .work_item
            .artifacts
            .iter()
            .find(|item| item.id == artifact_id)
            .cloned()
            .ok_or_else(|| {
                OperationsDeskError::not_found(format!("artifact '{artifact_id}' not found"))
            })?;
        return Ok(ReviewArtifactResult {
            artifact,
            work_item: result.work_item,
        });
    }

    update_partial_artifact_review(service, &req).await
}

/// Dependency-injected compatibility entry used by the new review facade.
pub async fn review_artifact_compat(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    req: ReviewArtifactRequest,
) -> Result<ReviewArtifactResult, OperationsDeskError> {
    review_artifact_compat_inner(service, Some(deps), req).await
}

/// Compatibility path for the pre-S4 public `OperationsDeskService::review_artifact`
/// signature. Partial artifact updates need no runtime dependencies and still
/// work; whole-item submissions fail honestly until the server injects the S4
/// production dependencies instead of silently dropping delivery.
pub(in crate::operations_desk) async fn review_artifact_compat_without_deps(
    service: &OperationsDeskService,
    req: ReviewArtifactRequest,
) -> Result<ReviewArtifactResult, OperationsDeskError> {
    review_artifact_compat_inner(service, None, req).await
}
