//! Production runtime adapters for the Review Studio (`I8`) domain surface.
//!
//! The `conversations` crate defines the dependency-inversion seams
//! (`ReviewGitBaseResolver`, `ReviewCommitFence`, `ReviewDeliverySink`); this
//! module implements them against the server's real git, database and
//! conversation-dispatch infrastructure and is injected by
//! `execute_operations_desk_command` for every review command.
//!
//! Workspace-to-repo path mapping mirrors `LocalContainer::stream_diff`
//! exactly: per repo the worktree path comes from
//! `services::workspace_paths::workspace_repo_path`, the base commit is the
//! merge-base of the workspace branch against the repo's target branch, and
//! diff paths are re-rooted onto the workspace root by the worktree path's
//! position inside it — which is the `repo.name` prefix the Diffs panel uses
//! in the standard container layout, and no prefix at all when the workspace
//! root itself is the checkout (`use_worktree = false`, direct-checkout
//! containers, or an `agent_working_dir` pinning the root). The review surface
//! reads files through `resolve_inside(workspace_root, file_path)`, so the
//! re-rooted path must match the physical layout; the diff stream's
//! unconditional `repo.name` prefix would not.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use agents::ConversationInputPayload;
use conversations::operations_desk::{
    ConversationDeliveryRequest, GroupSpaceDeliveryRequest, MAX_IMAGE_FILE_BYTES,
    OperationsDeskError, OperationsDeskService, ReviewCommitFence, ReviewDeliverySink, ReviewGitBaseResolver,
    ReviewGitFileDiff, ReviewRuntimeDeps,
};
use conversations::{
    ConversationContext, ConversationInputControl, ConversationSessionService,
    ScopedConversationControl, SubmitConversationInput,
    collaboration::{PostToSpace, post_to_space_with},
};
use db::models::conversation::DbConversationSummary;
use git::{DiffTarget, GitService};
use sqlx::SqlitePool;
use utils::path::validate_readable_relative_path;
use uuid::Uuid;

/// Production `ReviewGitBaseResolver`: resolves each linked repo's worktree
/// path inside the workspace container, diffs it against the Diffs-panel base
/// commit, re-roots paths onto the workspace root, and reads base blob bytes
/// straight from git object storage (the `get_diffs` inline contents are
/// `String`-only and drop binary files, which the image/binary review panes
/// need as raw bytes).
pub(crate) struct ServerReviewGitBaseResolver {
    read_pool: SqlitePool,
    git: GitService,
}

/// Production `ReviewCommitFence`. The hook pipeline's own
/// `db::CommitVisibilityFence` instance is created inside `DBService`
/// construction and never exposed; the fence is only an `OnceLock<WritePool>`
/// holder, so a fresh fence bound to the very same process-wide single-connection
/// write pool has identical wait semantics (acquire + release one writer
/// connection, proving the originating commit is visible).
pub(crate) struct ServerReviewCommitFence {
    fence: db::CommitVisibilityFence,
}

/// Production `ReviewDeliverySink`: group-space delivery goes through the
/// collaboration `post_to_space` pipeline (the same path member check-ins
/// use); conversation delivery enqueues one durable input through
/// `ConversationInputControl` with `operation_id = submission.id` and then
/// kicks the exact queue dispatch user input uses
/// (`ConversationSessionService::dispatch_next_queued_input`).
pub(crate) struct ServerReviewDeliverySink {
    write_pool: SqlitePool,
    conversations: ConversationContext,
}

/// Bundle of the three production adapters with one constructor, so the
/// domain layer can build `ReviewRuntimeDeps` in a single borrow.
pub(crate) struct ServerReviewRuntime {
    pub(crate) git_base: ServerReviewGitBaseResolver,
    pub(crate) commit_fence: ServerReviewCommitFence,
    pub(crate) delivery: ServerReviewDeliverySink,
}

impl ServerReviewRuntime {
    pub(crate) fn new(
        read_pool: SqlitePool,
        write_pool: SqlitePool,
        conversations: ConversationContext,
        git: GitService,
        writer: db::WritePool,
    ) -> Self {
        let fence = db::CommitVisibilityFence::default();
        fence.bind(writer);
        Self {
            git_base: ServerReviewGitBaseResolver { read_pool, git },
            commit_fence: ServerReviewCommitFence { fence },
            delivery: ServerReviewDeliverySink {
                write_pool,
                conversations,
            },
        }
    }

    pub(crate) async fn recover_pending(&self, events: &crate::HostEventBus) {
        let service = OperationsDeskService::with_pools(
            self.git_base.read_pool.clone(),
            self.delivery.write_pool.clone(),
        );
        match service.recover_pending_review_deliveries(&self.deps()).await {
            Ok(submissions) => {
                for submission in submissions {
                    if let Ok(item) = service.get_work_item(&submission.work_item_id).await {
                        super::operations_desk::emit_ops_desk_changed(
                            events, &item.project_id, Some(&item.id),
                        );
                    }
                }
            }
            Err(error) => tracing::warn!(%error, "could not recover pending review deliveries"),
        }
    }

    pub(crate) fn deps(&self) -> ReviewRuntimeDeps<'_> {
        ReviewRuntimeDeps {
            git_base: &self.git_base,
            commit_fence: &self.commit_fence,
            delivery: &self.delivery,
        }
    }
}

/// Workspace row fields the resolver path math needs.
struct WorkspacePathRow {
    branch: String,
    use_worktree: bool,
    agent_working_dir: Option<String>,
    container_ref: Option<String>,
}

/// One repo linked to the workspace with its review-relevant metadata.
struct RepoRow {
    path: String,
    name: String,
    target_branch: Option<String>,
}

/// Recomputes the workspace root exactly the way
/// `operations_desk::review::baseline::resolve_review_workspace` does, so a
/// caller-passed root that does not belong to this workspace is rejected
/// instead of silently diffing an arbitrary directory.
fn expected_workspace_root(
    row: &WorkspacePathRow,
    repo_paths: &[String],
) -> Option<PathBuf> {
    let container_root = row
        .container_ref
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    if row.use_worktree {
        container_root
    } else {
        match repo_paths {
            [single] if !single.trim().is_empty() => Some(PathBuf::from(single.trim())),
            _ => container_root,
        }
    }
}

/// Joins a diff path (relative to the repo worktree) onto the workspace root
/// using the worktree's own position inside that root, returning a
/// forward-slash workspace-root-relative path. Returns `None` when the diff
/// path is empty, absolute, or would escape the workspace root.
fn reroot_diff_path(workspace_root: &Path, worktree_path: &Path, diff_path: &str) -> Option<String> {
    let diff_path = diff_path.trim().replace('\\', "/");
    if diff_path.is_empty() || diff_path.starts_with('/') {
        return None;
    }
    let mut segments: Vec<String> = Vec::new();
    if let Ok(relative) = worktree_path.strip_prefix(workspace_root) {
        for component in relative.components() {
            segments.push(component.as_os_str().to_string_lossy().to_string());
        }
    } else {
        return None;
    }
    for segment in diff_path.split('/') {
        match segment {
            "" | "." => continue,
            ".." => {
                // Popping past the workspace root is an escape: reject.
                segments.pop()?;
            }
            other => segments.push(other.to_string()),
        }
    }
    if segments.is_empty() {
        return None;
    }
    Some(segments.join("/"))
}

/// Reads the raw blob bytes of `path` at `base` in the repository checked out
/// at `worktree_path`, capped at `MAX_IMAGE_FILE_BYTES` (the same budget the
/// review pane enforces; larger blobs cannot be rendered anyway).
fn read_base_blob_bytes(
    worktree_path: &Path,
    base: git2::Oid,
    path: &str,
) -> Option<Vec<u8>> {
    validate_readable_relative_path(Path::new(path)).ok()?;
    let repo = git2::Repository::open(worktree_path).ok()?;
    let commit = repo.find_commit(base).ok()?;
    let tree = commit.tree().ok()?;
    let entry = tree.get_path(Path::new(path)).ok()?;
    let blob = repo.find_blob(entry.id()).ok()?;
    if u64::try_from(blob.size()).unwrap_or(u64::MAX) > MAX_IMAGE_FILE_BYTES {
        return None;
    }
    Some(blob.content().to_vec())
}

fn git_err(context: &str, err: impl std::fmt::Display) -> OperationsDeskError {
    OperationsDeskError::internal(format!("{context}: {err}"))
}

impl ServerReviewGitBaseResolver {
    async fn list_diffs_inner(
        &self,
        workspace_id: Uuid,
        workspace_root: &Path,
    ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError> {
        let row: Option<(String, bool, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT branch, use_worktree, agent_working_dir, container_ref
             FROM workspaces WHERE id = ? LIMIT 1",
        )
        .bind(workspace_id)
        .fetch_optional(&self.read_pool)
        .await
        .map_err(|err| git_err("load workspace for review baseline", err))?;
        let Some((branch, use_worktree, agent_working_dir, container_ref)) = row else {
            return Err(OperationsDeskError::not_found(format!(
                "workspace '{workspace_id}' not found"
            )));
        };
        let workspace_row = WorkspacePathRow {
            branch,
            use_worktree,
            agent_working_dir,
            container_ref,
        };

        let repo_rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
            "SELECT r.path, r.name, wr.target_branch
             FROM workspace_repos wr
             JOIN repos r ON r.id = wr.repo_id
             WHERE wr.workspace_id = ?
             ORDER BY wr.created_at ASC",
        )
        .bind(workspace_id)
        .fetch_all(&self.read_pool)
        .await
        .map_err(|err| git_err("load workspace repos for review baseline", err))?;
        let repos: Vec<RepoRow> = repo_rows
            .into_iter()
            .map(|(path, name, target_branch)| RepoRow {
                path,
                name,
                target_branch,
            })
            .collect();
        let repo_paths: Vec<String> = repos.iter().map(|repo| repo.path.clone()).collect();

        let expected = expected_workspace_root(&workspace_row, &repo_paths);
        let root_matches = expected
            .as_deref()
            .map(|expected_root| expected_root == workspace_root)
            .unwrap_or(false);
        if !root_matches {
            return Err(OperationsDeskError::invalid_argument(format!(
                "workspace root '{}' does not match the recorded root of workspace '{workspace_id}'; refusing to diff outside the workspace",
                workspace_root.display()
            )));
        }
        if repos.is_empty() {
            return Ok(Vec::new());
        }

        let git = self.git.clone();
        let workspace_root = workspace_root.to_path_buf();
        let diffs = tokio::task::spawn_blocking(move || {
            let mut files: Vec<ReviewGitFileDiff> = Vec::new();
            let mut seen: HashMap<String, ()> = HashMap::new();
            let root_is_checkout = workspace_root.join(".git").exists();
            for repo in &repos {
                let Some(target_branch) = repo
                    .target_branch
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                else {
                    tracing::warn!(
                        "skipping review baseline for repo {}: no target branch configured",
                        repo.name
                    );
                    continue;
                };
                let worktree_path = services::services::workspace_paths::workspace_repo_path(
                    &workspace_root,
                    workspace_row.use_worktree,
                    workspace_row.agent_working_dir.as_deref(),
                    &repo.name,
                    root_is_checkout,
                );
                let base_commit = match git.get_base_commit(
                    Path::new(&repo.path),
                    &workspace_row.branch,
                    target_branch,
                ) {
                    Ok(commit) => commit,
                    Err(err) => {
                        tracing::warn!(
                            "skipping review baseline for repo {}: base commit failed: {}",
                            repo.name,
                            err
                        );
                        continue;
                    }
                };
                let diffs = match git.get_diffs(
                    DiffTarget::Worktree {
                        worktree_path: &worktree_path,
                        base_commit: &base_commit,
                    },
                    None,
                ) {
                    Ok(diffs) => diffs,
                    Err(err) => {
                        tracing::warn!(
                            "skipping review baseline for repo {}: worktree diff failed: {}",
                            repo.name,
                            err
                        );
                        continue;
                    }
                };
                for diff in &diffs {
                    let raw_path = GitService::diff_path(diff);
                    let Some(file_path) =
                        reroot_diff_path(&workspace_root, &worktree_path, &raw_path)
                    else {
                        tracing::warn!(
                            "skipping review file '{}' of repo {}: path escapes the workspace root",
                            raw_path,
                            repo.name
                        );
                        continue;
                    };
                    if validate_readable_relative_path(Path::new(&file_path)).is_err()
                        || seen.insert(file_path.clone(), ()).is_some()
                    {
                        continue;
                    }
                    let base_bytes = if matches!(
                        diff.change,
                        utils::diff::DiffChangeKind::Added
                    ) {
                        None
                    } else {
                        diff.old_path
                            .as_deref()
                            .or(diff.new_path.as_deref())
                            .and_then(|old_path| {
                                read_base_blob_bytes(
                                    &worktree_path,
                                    base_commit.as_oid(),
                                    old_path,
                                )
                            })
                    };
                    files.push(ReviewGitFileDiff {
                        file_path,
                        base_bytes,
                        head_exists_in_worktree: !matches!(
                            diff.change,
                            utils::diff::DiffChangeKind::Deleted
                        ),
                    });
                }
            }
            files
        })
        .await
        .map_err(|err| git_err("review baseline git task", err))?;
        Ok(diffs)
    }
}

#[async_trait::async_trait]
impl ReviewGitBaseResolver for ServerReviewGitBaseResolver {
    async fn list_worktree_diffs(
        &self,
        workspace_id: Uuid,
        workspace_root: &Path,
    ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError> {
        self.list_diffs_inner(workspace_id, workspace_root).await
    }
}

#[async_trait::async_trait]
impl ReviewCommitFence for ServerReviewCommitFence {
    async fn wait_visible(&self) -> Result<(), OperationsDeskError> {
        self.fence.wait_for_commit().await;
        Ok(())
    }
}

fn collaboration_err(err: conversations::collaboration::CollaborationError) -> OperationsDeskError {
    let message = err.message.clone();
    match err.code {
        "not_found" => OperationsDeskError::not_found(message),
        "operation_conflict" | "delivery_in_progress" => OperationsDeskError::conflict(message),
        "invalid_argument" | "invalid_space_for_direct_chat" => {
            OperationsDeskError::invalid_argument(message)
        }
        _ => OperationsDeskError::internal(message),
    }
}

impl ServerReviewDeliverySink {
    /// Resolves the seat conversation of `member_id` inside `space_id` so the
    /// mention lands on the bot's seat in exactly this group space. Seat
    /// member ids are random per seat, so the only exact key back from the
    /// collaboration member id is the `(thread, member)` conversation binding.
    async fn seat_conversation_for_member(
        pool: &SqlitePool,
        space_id: &str,
        member_id: &str,
    ) -> Result<Option<String>, OperationsDeskError> {
        let raw: Option<String> = sqlx::query_scalar(
            "SELECT conversation_id FROM collaboration_thread_members
             WHERE thread_id = ? AND member_id = ? AND status = 'active'
             LIMIT 1",
        )
        .bind(space_id)
        .bind(member_id)
        .fetch_optional(pool)
        .await
        .map_err(|err| git_err("resolve review delivery seat", err))?;
        Ok(raw.and_then(|value| Uuid::parse_str(value.trim()).ok().map(|_| value)))
    }
}

#[async_trait::async_trait]
impl ReviewDeliverySink for ServerReviewDeliverySink {
    async fn deliver_to_group_space(
        &self,
        req: GroupSpaceDeliveryRequest,
    ) -> Result<String, OperationsDeskError> {
        let operation_id = Uuid::parse_str(req.operation_id.trim()).map_err(|_| {
            OperationsDeskError::invalid_argument(format!(
                "delivery operation id '{}' is not a valid UUID",
                req.operation_id
            ))
        })?;
        let to = match req.target_kind {
            api_types::ReviewTargetKind::Desk => vec!["everyone".to_string()],
            api_types::ReviewTargetKind::Bot => {
                let member_id = req.target_member_id.as_deref().ok_or_else(|| {
                    OperationsDeskError::invalid_argument(
                        "bot-targeted delivery requires target_member_id",
                    )
                })?;
                let seat = Self::seat_conversation_for_member(
                    &self.write_pool,
                    &req.space_id,
                    member_id,
                )
                .await?;
                let Some(seat) = seat else {
                    return Err(OperationsDeskError::not_found(format!(
                        "target member '{member_id}' has no seat in space '{}'; seat the bot in the Desk group chat before retrying delivery",
                        req.space_id
                    )));
                };
                vec![seat]
            }
            api_types::ReviewTargetKind::Conversation => {
                return Err(OperationsDeskError::internal(
                    "conversation-targeted delivery must use deliver_to_conversation",
                ));
            }
        };
        let delivery = ScopedConversationControl::new(self.conversations.clone())
            .delivery_context();
        let result = post_to_space_with(
            &self.write_pool,
            PostToSpace {
                caller_id: None,
                space_id: req.space_id,
                content: req.payload_markdown,
                summary: None,
                to,
                in_reply_to: None,
                operation_id,
            },
            &delivery,
        )
        .await
        .map_err(collaboration_err)?;
        Ok(result.message_id)
    }

    async fn deliver_to_conversation(
        &self,
        req: ConversationDeliveryRequest,
    ) -> Result<(), OperationsDeskError> {
        let conversation_id = Uuid::parse_str(req.conversation_id.trim()).map_err(|_| {
            OperationsDeskError::invalid_argument(format!(
                "delivery conversation id '{}' is not a valid UUID",
                req.conversation_id
            ))
        })?;
        let operation_id = Uuid::parse_str(req.operation_id.trim()).map_err(|_| {
            OperationsDeskError::invalid_argument(format!(
                "delivery operation id '{}' is not a valid UUID",
                req.operation_id
            ))
        })?;
        let summary = DbConversationSummary::find_by_id(&self.write_pool, conversation_id)
            .await
            .map_err(|err| git_err("load conversation for review delivery", err))?
            .ok_or_else(|| {
                OperationsDeskError::not_found(format!(
                    "conversation '{conversation_id}' not found"
                ))
            })?;
        let agent_id = summary.agent_id.clone().ok_or_else(|| {
            OperationsDeskError::conflict(format!(
                "conversation '{conversation_id}' has no agent; cannot deliver review feedback"
            ))
        })?;
        let inputs = ConversationInputControl::with_publisher(
            self.write_pool.clone(),
            self.conversations.event_publisher.clone(),
        );
        inputs
            .submit(SubmitConversationInput {
                conversation_id,
                operation_id,
                payload: ConversationInputPayload {
                    continuation_policy: None,
                    expected_binding_revision: None,
                    agent_id,
                    workspace_id: summary.workspace_id,
                    executor_profile_id: None,
                    text: req.payload_markdown,
                    display_text: None,
                    images: Vec::new(),
                    mode_override: None,
                    config_overrides: Vec::new(),
                    workflow_refs: Vec::new(),
                    file_refs: Vec::new(),
                    internal_prompt_contributions: Vec::new(),
                    collaboration_origin: None,
                    provider_instance_id: None,
                },
                principal: serde_json::json!({
                    "kind": "ops_desk_review",
                    "source": "review_delivery",
                }),
            })
            .await
            .map_err(|err| {
                OperationsDeskError::internal(format!("queue review delivery input: {err}"))
            })?;
        // Kick the same queue dispatch user input uses; a busy conversation
        // simply keeps the input queued until the active turn finishes.
        if let Err(error) = ConversationSessionService::new(self.conversations.clone())
            .dispatch_next_queued_input(conversation_id)
            .await
        {
            tracing::warn!(%error, %conversation_id, "review delivery idle dispatch failed");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use sqlx::{
        SqlitePool,
        sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    };

    use super::*;

    async fn setup_test_pool() -> SqlitePool {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")
            .expect("sqlite options")
            .foreign_keys(false);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("connect sqlite");
        sqlx::migrate!("../db/migrations")
            .run(&pool)
            .await
            .expect("run migrations");
        // Several migrations re-enable `PRAGMA foreign_keys`; the seeded test
        // rows intentionally reference not-yet-created parents (tasks), so the
        // harness keeps enforcement off like the sibling adapter tests do.
        sqlx::query("PRAGMA foreign_keys = OFF")
            .execute(&pool)
            .await
            .expect("disable foreign keys");
        pool
    }

    /// Initializes one real git repository with a `main` base branch and a
    /// workspace branch carrying one committed file; returns the tempdir, the
    /// repo path and the workspace branch name.
    fn seed_git_repo(dir: &tempfile::TempDir) -> PathBuf {
        let repo_path = dir.path().join("repo");
        std::fs::create_dir_all(&repo_path).expect("create repo dir");
        let repo = git2::Repository::init(&repo_path).expect("git init");
        let sig = git2::Signature::now("Review Test", "review@test").expect("sig");
        std::fs::write(repo_path.join("tracked.txt"), "base content\n").expect("write base");
        let mut index = repo.index().expect("index");
        index
            .add_path(Path::new("tracked.txt"))
            .expect("add tracked");
        index.write().expect("write index");
        let tree_id = index.write_tree().expect("write tree");
        let tree = repo.find_tree(tree_id).expect("find tree");
        repo.commit(Some("refs/heads/main"), &sig, &sig, "base", &tree, &[])
            .expect("base commit");
        repo.set_head("refs/heads/main").expect("set head");
        repo.branch("feature-branch", &repo.head().expect("head").peel_to_commit().expect("commit"), false)
            .expect("create branch");
        repo.set_head("refs/heads/feature-branch")
            .expect("checkout branch");
        // Worktree modification: tracked.txt changes relative to the base.
        std::fs::write(repo_path.join("tracked.txt"), "modified content\n").expect("modify");
        // New untracked file: exists in worktree, has no base.
        std::fs::write(repo_path.join("added.txt"), "brand new\n").expect("write added");
        repo_path
    }

    async fn seed_workspace_rows(
        pool: &SqlitePool,
        workspace_id: Uuid,
        repo_path: &Path,
        container_root: &Path,
    ) {
        let project_id = Uuid::new_v4();
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
            .bind(project_id)
            .bind("Review Runtime Project")
            .execute(pool)
            .await
            .expect("insert project");
        sqlx::query(
            "INSERT INTO workspaces (id, project_id, task_id, branch, container_ref, use_worktree)
             VALUES (?, ?, ?, 'feature-branch', ?, 1)",
        )
        .bind(workspace_id)
        .bind(project_id)
        .bind(Uuid::new_v4())
        .bind(container_root.to_string_lossy().to_string())
        .execute(pool)
        .await
        .expect("insert workspace");
        let repo_id = Uuid::new_v4();
        sqlx::query("INSERT INTO repos (id, path, name, display_name) VALUES (?, ?, ?, ?)")
            .bind(repo_id)
            .bind(repo_path.to_string_lossy().to_string())
            .bind("repo")
            .bind("repo")
            .execute(pool)
            .await
            .expect("insert repo");
        sqlx::query(
            "INSERT INTO workspace_repos (id, workspace_id, repo_id, target_branch)
             VALUES (?, ?, ?, 'main')",
        )
        .bind(Uuid::new_v4())
        .bind(workspace_id)
        .bind(repo_id)
        .execute(pool)
        .await
        .expect("insert workspace repo");
    }

    /// Layout of the seeded fixture: the workspace container holds the repo
    /// checkout at `<container>/repo`, the standard worktree layout.
    async fn seed_fixture() -> (SqlitePool, tempfile::TempDir, Uuid, PathBuf) {
        let pool = setup_test_pool().await;
        let dir = tempfile::tempdir().expect("tempdir");
        let repo_path = seed_git_repo(&dir);
        // Move the checkout under a container root like a real worktree layout:
        // <container>/repo.
        let container = dir.path().join("container");
        std::fs::create_dir_all(&container).expect("create container");
        let nested = container.join("repo");
        std::fs::rename(&repo_path, &nested).expect("move repo into container");
        let workspace_id = Uuid::new_v4();
        seed_workspace_rows(&pool, workspace_id, &nested, &container).await;
        (pool, dir, workspace_id, container)
    }

    #[tokio::test]
    async fn git_resolver_reports_base_bytes_and_worktree_state() {
        let (pool, _dir, workspace_id, container) = seed_fixture().await;
        let resolver = ServerReviewGitBaseResolver {
            read_pool: pool,
            git: GitService::new(),
        };

        let diffs = resolver
            .list_worktree_diffs(workspace_id, &container)
            .await
            .expect("list worktree diffs");
        let by_path: HashMap<_, _> = diffs
            .iter()
            .map(|diff| (diff.file_path.as_str(), diff))
            .collect();

        let modified = by_path
            .get("repo/tracked.txt")
            .expect("modified file present under the repo prefix");
        assert_eq!(
            modified.base_bytes.as_deref(),
            Some(b"base content\n".as_slice()),
            "modified file returns the base-commit bytes"
        );
        assert!(modified.head_exists_in_worktree);

        let added = by_path
            .get("repo/added.txt")
            .expect("untracked file present under the repo prefix");
        assert!(
            added.base_bytes.is_none(),
            "new file has no base content"
        );
        assert!(
            added.head_exists_in_worktree,
            "new file reports exists-in-worktree"
        );
    }

    #[tokio::test]
    async fn git_resolver_rejects_root_outside_workspace() {
        let (pool, dir, workspace_id, _container) = seed_fixture().await;
        let resolver = ServerReviewGitBaseResolver {
            read_pool: pool,
            git: GitService::new(),
        };
        let foreign = dir.path().join("foreign");
        std::fs::create_dir_all(&foreign).expect("create foreign dir");

        let err = resolver
            .list_worktree_diffs(workspace_id, &foreign)
            .await
            .expect_err("path escape must be rejected");
        assert_eq!(err.code, "invalid_argument");
    }

    #[test]
    fn reroot_diff_path_prefixes_and_rejects_escapes() {
        let root = Path::new("/ws");
        let nested = Path::new("/ws/repo");
        assert_eq!(
            reroot_diff_path(root, nested, "src/main.rs"),
            Some("repo/src/main.rs".to_string())
        );
        assert_eq!(
            reroot_diff_path(root, root, "src/main.rs"),
            Some("src/main.rs".to_string()),
            "no prefix when the root itself is the checkout"
        );
        assert_eq!(
            reroot_diff_path(root, nested, "../evil.rs"),
            Some("evil.rs".to_string()),
            "a '..' that stays inside the workspace root collapses normally"
        );
        assert_eq!(reroot_diff_path(root, nested, "../../evil.rs"), None);
        assert_eq!(reroot_diff_path(root, nested, "/abs.rs"), None);
        assert_eq!(reroot_diff_path(root, nested, ""), None);
    }

    #[tokio::test]
    async fn commit_fence_waits_on_writer_pool() {
        let pool = setup_test_pool().await;
        let fence = db::CommitVisibilityFence::default();
        fence.bind(db::WritePool::from_pool_for_tests(pool.clone()));
        let adapter = ServerReviewCommitFence { fence };
        adapter.wait_visible().await.expect("fence wait completes");
    }
}
