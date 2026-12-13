//! Project-scoped `OperationsDesk` domain service (`WorkItem`, multi-`Bot`
//! concurrent assignment, `Artifact` aggregation, and legacy `SessionStatus`
//! compatibility projection) — Iteration I4.

use api_types::{
    AssignmentClaimState, OperationsDeskSnapshot, WorkItemArtifactSourceKind, WorkItemStatus,
    WorkItemView, WriteAccess,
};
use chrono::{SecondsFormat, Utc};
use serde_json::{Value, json};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

mod master_talk;
mod provenance;
mod queries;
mod review;
#[cfg(test)]
mod tests;
mod topology;
#[cfg(test)]
mod topology_tests;
mod work;

pub use master_talk::CreateMasterTalkRequest;
// Re-exported for the server-layer domain adapter (`crates/server/src/domains/
// operations_desk_review*.rs`): the review module itself stays crate-private so
// its persistence internals do not leak, while the dependency-inversion seams
// and request types the server injects/constructs remain reachable.
pub use review::{
    ConversationDeliveryRequest, CreateReviewAnnotationRequest, GroupSpaceDeliveryRequest,
    ListReviewAnnotationsRequest, MAX_IMAGE_FILE_BYTES, ReviewCommitFence, ReviewDeliverySink,
    ReviewFileBlobRequest, ReviewGitBaseResolver, ReviewGitFileDiff, ReviewRuntimeDeps,
    SubmitReviewRequest, UpdateReviewAnnotationRequest,
};
pub use provenance::{ProvenanceAccessScope, ReviewArtifactRequest};
pub use work::CreateWorkRequest;

pub(super) const LEGACY_SESSION_WORK_ITEM_PREFIX: &str = "legacy-session:";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OperationsDeskError {
    pub code: &'static str,
    pub message: String,
}

impl OperationsDeskError {
    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self {
            code: "invalid_argument",
            message: message.into(),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self {
            code: "not_found",
            message: message.into(),
        }
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self {
            code: "conflict",
            message: message.into(),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self {
            code: "internal",
            message: message.into(),
        }
    }
}

impl std::fmt::Display for OperationsDeskError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for OperationsDeskError {}

pub(super) fn db_err(err: sqlx::Error) -> OperationsDeskError {
    OperationsDeskError::internal(format!("operations_desk database error: {err}"))
}

fn now_utc_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(super) fn normalize_project_id(raw: &str) -> Result<String, OperationsDeskError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(OperationsDeskError::invalid_argument(
            "project_id must not be empty",
        ));
    }
    if let Ok(uuid) = Uuid::parse_str(trimmed) {
        Ok(uuid.to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

pub(super) fn normalize_non_empty(raw: &str, field: &str) -> Result<String, OperationsDeskError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(OperationsDeskError::invalid_argument(format!(
            "{field} must not be empty"
        )));
    }
    Ok(trimmed.to_string())
}

fn sanitize_string_list(items: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() || out.iter().any(|existing: &String| existing == trimmed) {
            continue;
        }
        out.push(trimmed.to_string());
    }
    out
}

fn normalize_relative_path(raw: &str) -> Result<String, OperationsDeskError> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty() {
        return Err(OperationsDeskError::invalid_argument(
            "relative_path must not be empty",
        ));
    }
    if normalized.chars().any(char::is_control) {
        return Err(OperationsDeskError::invalid_argument(
            "relative_path must not contain control characters",
        ));
    }
    let bytes = normalized.as_bytes();
    let is_windows_drive = bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes.len() == 2 || bytes[2] == b'/');
    if normalized.starts_with('/') || is_windows_drive || normalized.contains("://") {
        return Err(OperationsDeskError::invalid_argument(
            "relative_path must be project-relative rather than an absolute path or URL",
        ));
    }
    if normalized.split('/').any(|seg| seg == "..") {
        return Err(OperationsDeskError::invalid_argument(
            "relative_path must not contain '..' traversal segments",
        ));
    }
    Ok(normalized)
}

/// Validates legal `WorkItemStatus` state-machine transitions.
pub fn validate_work_item_transition(
    from: WorkItemStatus,
    to: WorkItemStatus,
) -> Result<(), OperationsDeskError> {
    if from == to {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item is already in '{}' status",
            from.as_str()
        )));
    }
    let allowed = match from {
        WorkItemStatus::Queued => {
            matches!(to, WorkItemStatus::Active | WorkItemStatus::Archived)
        }
        WorkItemStatus::Active => matches!(
            to,
            WorkItemStatus::PendingApproval | WorkItemStatus::Queued | WorkItemStatus::Archived
        ),
        WorkItemStatus::PendingApproval => matches!(
            to,
            WorkItemStatus::Completed | WorkItemStatus::ChangesRequested | WorkItemStatus::Archived
        ),
        WorkItemStatus::ChangesRequested => matches!(
            to,
            WorkItemStatus::Active
                | WorkItemStatus::PendingApproval
                | WorkItemStatus::Queued
                | WorkItemStatus::Archived
        ),
        WorkItemStatus::Completed => matches!(
            to,
            WorkItemStatus::Archived | WorkItemStatus::ChangesRequested
        ),
        WorkItemStatus::Archived => matches!(to, WorkItemStatus::Queued),
    };
    if !allowed {
        return Err(OperationsDeskError::invalid_argument(format!(
            "cannot transition WorkItem from '{}' to '{}'",
            from.as_str(),
            to.as_str()
        )));
    }
    Ok(())
}

/// Request payload for creating a `WorkItem` (optionally assigning initial `Bot`s).
#[derive(Debug, Clone, Default)]
pub struct CreateWorkItemRequest {
    pub project_id: String,
    pub title: String,
    pub summary: String,
    pub desk_stage_id: Option<String>,
    pub created_by: Option<String>,
    pub initial_member_ids: Vec<String>,
    pub auto_activate: bool,
}

/// Request payload for advancing or rejecting a `WorkItem`.
#[derive(Debug, Clone)]
pub struct TransitionWorkItemRequest {
    pub work_item_id: String,
    pub target_status: WorkItemStatus,
    pub approval_note: Option<String>,
}

/// Request payload for claiming/assigning a `Bot` onto a `WorkItem`.
#[derive(Debug, Clone)]
pub struct AssignWorkItemBotRequest {
    pub work_item_id: String,
    pub member_id: String,
    pub agent_session_id: Option<String>,
    pub agent_task_id: Option<String>,
    pub workspace_id: Option<String>,
    pub override_skills: Vec<String>,
    pub override_mcps: Vec<String>,
    pub write_access: Option<WriteAccess>,
    pub auto_activate: bool,
}

/// Request payload for attaching an aggregated deliverable (`Artifact`, `Collection`, `Diff`, `File`).
#[derive(Debug, Clone)]
pub struct AddWorkItemArtifactRequest {
    pub work_item_id: String,
    pub desk_stage_id: Option<String>,
    pub source_kind: WorkItemArtifactSourceKind,
    pub title: String,
    pub relative_path: String,
    pub source_member_id: Option<String>,
}

/// Service owning `OperationsDesk` persistence, `WorkItemStatus` state machine,
/// multi-`Bot` concurrent claiming, deliverable aggregation, and legacy `SessionStatus` projection.
#[derive(Clone)]
pub struct OperationsDeskService {
    read_pool: SqlitePool,
    write_pool: SqlitePool,
}

impl OperationsDeskService {
    /// Constructs a service using one pool for both reads and writes (convenient for in-memory tests).
    pub fn new(pool: SqlitePool) -> Self {
        Self {
            read_pool: pool.clone(),
            write_pool: pool,
        }
    }

    /// Constructs a service separating `read_pool` and `write_pool` (ADR-0091).
    pub fn with_pools(read_pool: SqlitePool, write_pool: SqlitePool) -> Self {
        Self {
            read_pool,
            write_pool,
        }
    }

    /// Loads the complete `OperationsDesk` board snapshot for a project.
    pub async fn get_snapshot(
        &self,
        project_id: &str,
        include_archived: bool,
    ) -> Result<OperationsDeskSnapshot, OperationsDeskError> {
        queries::load_snapshot(&self.read_pool, project_id, include_archived).await
    }

    /// Loads the cross-project human Approval & Archive Inbox (`ops_desk.inbox.list`, I7).
    pub async fn list_cross_project_inbox(
        &self,
        project_id: Option<&str>,
        include_completed: bool,
    ) -> Result<api_types::OperationsDeskInboxResponse, OperationsDeskError> {
        queries::load_cross_project_inbox(&self.read_pool, project_id, include_completed).await
    }

    /// Loads the `Offices` topology snapshot (canvas stages + edges + multi-run Gantt).
    pub async fn get_topology(
        &self,
        project_id: &str,
    ) -> Result<api_types::OfficeTopologySnapshot, OperationsDeskError> {
        topology::load_topology_snapshot(&self.read_pool, project_id).await
    }

    /// Creates one business `Work` instance and initializes the project's
    /// `DeskStage` topology from a `FlowBlueprint` in a single transaction.
    pub async fn create_work(
        &self,
        req: CreateWorkRequest,
    ) -> Result<api_types::WorkCreateResult, OperationsDeskError> {
        work::create_work(&self.read_pool, &self.write_pool, req).await
    }

    /// Read-only deliverable provenance lookup (Desk `GroupSpace` messages +
    /// Bot `agent_session_id` / `agent_task_id` trace + linked `Talk` IDs),
    /// strictly enforcing project isolation when `expected_project_id` is given.
    pub async fn inspect_artifact_provenance(
        &self,
        artifact_id: &str,
        expected_project_id: Option<&str>,
    ) -> Result<api_types::ArtifactProvenanceView, OperationsDeskError> {
        provenance::inspect_artifact_provenance(&self.read_pool, artifact_id, expected_project_id)
            .await
    }

    /// Agent/MCP-facing read-only deliverable provenance lookup with fail-closed
    /// caller scope resolution (Master supervisor across workspace projects vs
    /// project-bound Bot strictly isolated to its own project; unbound non-supervisors rejected).
    pub async fn inspect_artifact_provenance_for_caller(
        &self,
        artifact_id: &str,
        caller_id: Uuid,
        explicit_project_id: Option<&str>,
    ) -> Result<api_types::ArtifactProvenanceView, OperationsDeskError> {
        provenance::inspect_artifact_provenance_for_caller(
            &self.read_pool,
            artifact_id,
            caller_id,
            explicit_project_id,
        )
        .await
    }

    /// Updates a deliverable's approval state (`approved` | `changes_requested`)
    /// and optionally advances the owning `WorkItem`.
    pub async fn review_artifact(
        &self,
        req: ReviewArtifactRequest,
    ) -> Result<api_types::ReviewArtifactResult, OperationsDeskError> {
        provenance::review_artifact(self, &self.write_pool, req).await
    }

    /// Idempotently links a `DeskStage` to a real `collaboration_spaces` group chat.
    pub async fn ensure_stage_group_space(
        &self,
        project_id: &str,
        stage_key: &str,
        preferred_workspace_id: Option<&str>,
    ) -> Result<api_types::EnsureStageGroupSpaceResult, OperationsDeskError> {
        provenance::ensure_stage_group_space(
            &self.read_pool,
            &self.write_pool,
            project_id,
            stage_key,
            preferred_workspace_id,
        )
        .await
    }

    /// Lists isolated Master Talks for a workspace.
    pub async fn list_master_talks(
        &self,
        workspace_id: &str,
        include_archived: bool,
    ) -> Result<Vec<api_types::MasterTalkSummary>, OperationsDeskError> {
        master_talk::list_master_talks(&self.read_pool, workspace_id, include_archived).await
    }

    /// Creates a new isolated Master Talk backed by a dedicated `collaboration_spaces` thread.
    pub async fn create_master_talk(
        &self,
        req: CreateMasterTalkRequest,
    ) -> Result<api_types::MasterTalkSummary, OperationsDeskError> {
        master_talk::create_master_talk(&self.read_pool, &self.write_pool, req).await
    }

    /// Renames a Master Talk and its backing space.
    pub async fn rename_master_talk(
        &self,
        talk_id: &str,
        title: &str,
    ) -> Result<api_types::MasterTalkSummary, OperationsDeskError> {
        master_talk::rename_master_talk(&self.read_pool, &self.write_pool, talk_id, title).await
    }

    /// Archives or restores a Master Talk.
    pub async fn set_master_talk_archived(
        &self,
        talk_id: &str,
        archived: bool,
    ) -> Result<api_types::MasterTalkSummary, OperationsDeskError> {
        master_talk::set_master_talk_archived(&self.read_pool, &self.write_pool, talk_id, archived)
            .await
    }

    /// Permanently deletes a Master Talk and its backing space messages/seats.
    pub async fn delete_master_talk(&self, talk_id: &str) -> Result<(), OperationsDeskError> {
        master_talk::delete_master_talk(&self.write_pool, talk_id).await
    }

    /// Lists `WorkItem`s for a project with optional status filter.
    pub async fn list_work_items(
        &self,
        project_id: &str,
        status_filter: Option<WorkItemStatus>,
        include_archived: bool,
    ) -> Result<Vec<WorkItemView>, OperationsDeskError> {
        let canonical_project_id = normalize_project_id(project_id)?;
        let include_archived =
            include_archived || matches!(status_filter, Some(WorkItemStatus::Archived));
        let mut items = queries::load_project_work_items(
            &self.read_pool,
            &canonical_project_id,
            include_archived,
        )
        .await?;
        if let Some(status) = status_filter {
            items.retain(|item| item.status == status);
        }
        Ok(items)
    }

    /// Loads a single `WorkItem` by canonical ID or virtual `legacy-session:<uuid>`.
    pub async fn get_work_item(&self, id: &str) -> Result<WorkItemView, OperationsDeskError> {
        queries::load_single_work_item(&self.read_pool, id).await
    }

    /// Creates a new `WorkItem` and optionally assigns initial `Bot`s in one transaction.
    pub async fn create_work_item(
        &self,
        req: CreateWorkItemRequest,
    ) -> Result<WorkItemView, OperationsDeskError> {
        let project_id = normalize_project_id(&req.project_id)?;
        let title = normalize_non_empty(&req.title, "title")?;
        let summary = req.summary.trim().to_string();
        let desk_stage_id = req
            .desk_stage_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let created_by = req
            .created_by
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "user".to_string());
        let initial_members = sanitize_string_list(req.initial_member_ids);
        let status = if req.auto_activate {
            WorkItemStatus::Active
        } else {
            WorkItemStatus::Queued
        };

        let work_item_id = Uuid::new_v4().to_string();
        let now = now_utc_iso();
        let mut tx = self.write_pool.begin().await.map_err(db_err)?;
        if let Ok(project_uuid) = Uuid::parse_str(&project_id) {
            let row: Option<(bool, Option<String>)> =
                sqlx::query_as("SELECT hidden, archived_at FROM projects WHERE id = ? LIMIT 1")
                    .bind(project_uuid)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(db_err)?;
            match row {
                Some((true, _)) => {
                    return Err(OperationsDeskError::not_found(format!(
                        "project '{project_id}' not found"
                    )));
                }
                Some((false, Some(_))) => {
                    return Err(OperationsDeskError::conflict(format!(
                        "project '{project_id}' is archived; restore it before creating new work item"
                    )));
                }
                _ => {}
            }
        }
        if let Some(stage_id) = desk_stage_id.as_deref() {
            verify_desk_stage_project_isolation_in_tx(&mut tx, stage_id, &project_id).await?;
        }

        // A work item born `active` has by definition already started.
        let started_at = if status == WorkItemStatus::Active {
            Some(now.clone())
        } else {
            None
        };

        sqlx::query(
            "INSERT INTO work_items (
                id, project_id, desk_stage_id, title, summary, status,
                legacy_session_id, approval_note, created_by, created_at, updated_at,
                started_at
             ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)",
        )
        .bind(&work_item_id)
        .bind(&project_id)
        .bind(&desk_stage_id)
        .bind(&title)
        .bind(&summary)
        .bind(status.as_str())
        .bind(&created_by)
        .bind(&now)
        .bind(&now)
        .bind(&started_at)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

        for member_id in initial_members {
            self.insert_assignment_in_tx(
                &mut tx,
                &work_item_id,
                &project_id,
                &member_id,
                None,
                None,
                None,
                Vec::new(),
                Vec::new(),
                None,
                &now,
            )
            .await?;
        }

        tx.commit().await.map_err(db_err)?;
        queries::load_persisted_work_item(&self.write_pool, &work_item_id).await
    }

    /// Advances, approves, or requests changes on a `WorkItem` (materializing legacy sessions on first action).
    pub async fn transition_work_item(
        &self,
        req: TransitionWorkItemRequest,
    ) -> Result<WorkItemView, OperationsDeskError> {
        let raw_id = normalize_non_empty(&req.work_item_id, "work_item_id")?;
        let approval_note = req
            .approval_note
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let mut tx = self.write_pool.begin().await.map_err(db_err)?;
        let (work_item_id, _) = self.materialize_or_find_in_tx(&mut tx, &raw_id).await?;
        let now = now_utc_iso();
        transition_work_item_in_tx(
            &mut tx,
            &work_item_id,
            req.target_status,
            approval_note.as_deref(),
            true,
            &now,
        )
        .await?;

        tx.commit().await.map_err(db_err)?;
        queries::load_persisted_work_item(&self.write_pool, &work_item_id).await
    }

    /// Assigns/claims a `WorkItem` for a `Bot` (enforcing project ownership & `read_only` locks).
    pub async fn assign_bot(
        &self,
        req: AssignWorkItemBotRequest,
    ) -> Result<WorkItemView, OperationsDeskError> {
        let raw_id = normalize_non_empty(&req.work_item_id, "work_item_id")?;
        let member_id = normalize_non_empty(&req.member_id, "member_id")?;
        let now = now_utc_iso();

        let mut tx = self.write_pool.begin().await.map_err(db_err)?;
        let (work_item_id, item_project_id) =
            self.materialize_or_find_in_tx(&mut tx, &raw_id).await?;
        ensure_work_item_mutable_in_tx(&mut tx, &work_item_id).await?;

        self.insert_assignment_in_tx(
            &mut tx,
            &work_item_id,
            &item_project_id,
            &member_id,
            req.agent_session_id.as_deref(),
            req.agent_task_id.as_deref(),
            req.workspace_id.as_deref(),
            req.override_skills,
            req.override_mcps,
            req.write_access,
            &now,
        )
        .await?;

        if req.auto_activate {
            sqlx::query(
                "UPDATE work_items
                 SET status = 'active', started_at = COALESCE(started_at, ?), updated_at = ?
                 WHERE id = ? AND status = 'queued'",
            )
            .bind(&now)
            .bind(&now)
            .bind(&work_item_id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        } else {
            sqlx::query("UPDATE work_items SET updated_at = ? WHERE id = ?")
                .bind(&now)
                .bind(&work_item_id)
                .execute(&mut *tx)
                .await
                .map_err(db_err)?;
        }

        tx.commit().await.map_err(db_err)?;
        queries::load_persisted_work_item(&self.write_pool, &work_item_id).await
    }

    /// Releases a `Bot` assignment from a `WorkItem` (`claim_state = 'released'`).
    pub async fn release_bot(
        &self,
        work_item_id: &str,
        member_id: &str,
    ) -> Result<WorkItemView, OperationsDeskError> {
        let work_item_id = normalize_non_empty(work_item_id, "work_item_id")?;
        let member_id = normalize_non_empty(member_id, "member_id")?;
        let now = now_utc_iso();

        let mut tx = self.write_pool.begin().await.map_err(db_err)?;
        let (resolved_id, _) = self
            .materialize_or_find_in_tx(&mut tx, &work_item_id)
            .await?;
        ensure_work_item_mutable_in_tx(&mut tx, &resolved_id).await?;

        let result = sqlx::query(
            "UPDATE work_item_assignments
             SET claim_state = 'released', updated_at = ?
             WHERE work_item_id = ? AND member_id = ? AND claim_state != 'released'",
        )
        .bind(&now)
        .bind(&resolved_id)
        .bind(&member_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

        if result.rows_affected() == 0 {
            return Err(OperationsDeskError::not_found(format!(
                "active assignment for Bot '{member_id}' on work item '{resolved_id}' not found"
            )));
        }

        sqlx::query("UPDATE work_items SET updated_at = ? WHERE id = ?")
            .bind(&now)
            .bind(&resolved_id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;

        tx.commit().await.map_err(db_err)?;
        queries::load_persisted_work_item(&self.write_pool, &resolved_id).await
    }

    /// Registers a deliverable (`artifact`, `collection`, `diff`, `file`) onto a `WorkItem`.
    pub async fn add_artifact(
        &self,
        req: AddWorkItemArtifactRequest,
    ) -> Result<WorkItemView, OperationsDeskError> {
        let raw_id = normalize_non_empty(&req.work_item_id, "work_item_id")?;
        let title = normalize_non_empty(&req.title, "title")?;
        let relative_path = normalize_relative_path(&req.relative_path)?;
        let desk_stage_id = req
            .desk_stage_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let source_member_id = req
            .source_member_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let now = now_utc_iso();

        let mut tx = self.write_pool.begin().await.map_err(db_err)?;
        let (work_item_id, item_project_id) =
            self.materialize_or_find_in_tx(&mut tx, &raw_id).await?;
        ensure_work_item_accepts_artifacts_in_tx(&mut tx, &work_item_id).await?;
        if let Some(stage_id) = desk_stage_id.as_deref() {
            verify_desk_stage_project_isolation_in_tx(&mut tx, stage_id, &item_project_id).await?;
        }

        if let Some(member_id) = &source_member_id {
            let member_project: Option<Option<String>> = sqlx::query_scalar(
                "SELECT project_id FROM collaboration_members WHERE id = ? LIMIT 1",
            )
            .bind(member_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_err)?;

            let Some(member_project) = member_project else {
                return Err(OperationsDeskError::not_found(format!(
                    "source Bot '{member_id}' does not exist"
                )));
            };
            verify_member_project_isolation(
                member_id,
                member_project.as_deref(),
                &item_project_id,
            )?;
        }

        let artifact_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO work_item_artifacts (
                id, work_item_id, desk_stage_id, source_kind, title,
                relative_path, source_member_id, approval_state, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
        )
        .bind(&artifact_id)
        .bind(&work_item_id)
        .bind(&desk_stage_id)
        .bind(req.source_kind.as_str())
        .bind(&title)
        .bind(&relative_path)
        .bind(&source_member_id)
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

        sqlx::query("UPDATE work_items SET updated_at = ? WHERE id = ?")
            .bind(&now)
            .bind(&work_item_id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;

        tx.commit().await.map_err(db_err)?;
        queries::load_persisted_work_item(&self.write_pool, &work_item_id).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn insert_assignment_in_tx(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        work_item_id: &str,
        item_project_id: &str,
        member_id: &str,
        agent_session_id: Option<&str>,
        agent_task_id: Option<&str>,
        workspace_id: Option<&str>,
        override_skills: Vec<String>,
        override_mcps: Vec<String>,
        requested_write_access: Option<WriteAccess>,
        now: &str,
    ) -> Result<(), OperationsDeskError> {
        let member_row: Option<(Option<String>, String)> = sqlx::query_as(
            "SELECT project_id, write_access FROM collaboration_members WHERE id = ? LIMIT 1",
        )
        .bind(member_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db_err)?;

        let (member_project, raw_write_access) = match member_row {
            Some(row) => row,
            None => {
                return Err(OperationsDeskError::not_found(format!(
                    "Bot '{member_id}' was not found"
                )));
            }
        };

        verify_member_project_isolation(member_id, member_project.as_deref(), item_project_id)?;

        // Fail closed to read_only if write_access column is unrecognized.
        let member_write_access =
            WriteAccess::parse(&raw_write_access).unwrap_or(WriteAccess::ReadOnly);

        let effective_write_access = match requested_write_access {
            Some(requested) => {
                if member_write_access == WriteAccess::ReadOnly
                    && requested != WriteAccess::ReadOnly
                {
                    return Err(OperationsDeskError::invalid_argument(format!(
                        "Bot '{member_id}' is locked read_only and cannot be granted '{}'",
                        requested.as_str()
                    )));
                }
                requested
            }
            None => member_write_access,
        };

        let session_opt = agent_session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let task_opt = agent_task_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let ws_opt = if let Some(raw) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
            let workspace_id = Uuid::parse_str(raw).map_err(|_| {
                OperationsDeskError::invalid_argument("workspace_id must be a UUID")
            })?;
            if !workspace_belongs_to_project(&mut **tx, workspace_id, item_project_id).await? {
                return Err(OperationsDeskError::invalid_argument(
                    "assignment workspace must belong to the WorkItem project",
                ));
            }
            Some(workspace_id.to_string())
        } else {
            None
        };
        let skills_json =
            serde_json::to_string(&sanitize_string_list(override_skills)).map_err(|err| {
                OperationsDeskError::internal(format!("serialize override_skills: {err}"))
            })?;
        let mcps_json =
            serde_json::to_string(&sanitize_string_list(override_mcps)).map_err(|err| {
                OperationsDeskError::internal(format!("serialize override_mcps: {err}"))
            })?;

        let existing_state: Option<(String, String)> = sqlx::query_as(
            "SELECT id, claim_state FROM work_item_assignments
             WHERE work_item_id = ? AND member_id = ? LIMIT 1",
        )
        .bind(work_item_id)
        .bind(member_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db_err)?;

        if let Some((existing_id, state)) = existing_state {
            if state != AssignmentClaimState::Released.as_str() {
                return Err(OperationsDeskError::conflict(format!(
                    "Bot '{member_id}' is already assigned to work item '{work_item_id}'"
                )));
            }
            sqlx::query(
                "UPDATE work_item_assignments
                 SET claim_state = 'claimed',
                     agent_session_id = COALESCE(?, agent_session_id),
                     agent_task_id = COALESCE(?, agent_task_id),
                     workspace_id = COALESCE(?, workspace_id),
                     override_skills_json = ?,
                     override_mcps_json = ?,
                     write_access = ?,
                     updated_at = ?
                 WHERE id = ?",
            )
            .bind(&session_opt)
            .bind(&task_opt)
            .bind(&ws_opt)
            .bind(&skills_json)
            .bind(&mcps_json)
            .bind(effective_write_access.as_str())
            .bind(now)
            .bind(&existing_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
            return Ok(());
        }

        let assignment_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO work_item_assignments (
                id, work_item_id, member_id, agent_session_id, agent_task_id, workspace_id,
                override_skills_json, override_mcps_json, write_access,
                claim_state, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'claimed', ?, ?)",
        )
        .bind(&assignment_id)
        .bind(work_item_id)
        .bind(member_id)
        .bind(&session_opt)
        .bind(&task_opt)
        .bind(&ws_opt)
        .bind(&skills_json)
        .bind(&mcps_json)
        .bind(effective_write_access.as_str())
        .bind(now)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(db_err)?;

        Ok(())
    }

    async fn materialize_or_find_in_tx(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        raw_id: &str,
    ) -> Result<(String, String), OperationsDeskError> {
        if let Some(legacy_uuid) = parse_legacy_session_work_item_id(raw_id)? {
            if let Some((existing_id, project_id)) = sqlx::query_as::<_, (String, String)>(
                "SELECT id, project_id FROM work_items WHERE legacy_session_id = ? LIMIT 1",
            )
            .bind(&legacy_uuid)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db_err)?
            {
                return Ok((existing_id, project_id));
            }

            let session_uuid = Uuid::parse_str(&legacy_uuid).map_err(|_| {
                OperationsDeskError::invalid_argument("invalid legacy session UUID")
            })?;

            #[derive(FromRow)]
            struct LegacyMaterializeRow {
                project_id: Option<Uuid>,
                task_project_id: Option<Uuid>,
                session_name: Option<String>,
                task_title: Option<String>,
                initial_prompt: Option<String>,
                task_description: Option<String>,
                status: String,
                created_at: String,
                updated_at: String,
            }

            let row: Option<LegacyMaterializeRow> = sqlx::query_as(
                "SELECT
                    w.project_id AS project_id,
                    t.project_id AS task_project_id,
                    s.name AS session_name,
                    t.title AS task_title,
                    s.initial_prompt AS initial_prompt,
                    t.description AS task_description,
                    s.status AS status,
                    s.created_at AS created_at,
                    s.updated_at AS updated_at
                 FROM sessions s
                 LEFT JOIN workspaces w ON w.id = s.workspace_id
                 LEFT JOIN tasks t ON t.id = w.task_id
                 WHERE s.id = ? AND s.deleted_at IS NULL
                 LIMIT 1",
            )
            .bind(session_uuid)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db_err)?;

            let row = row.ok_or_else(|| {
                OperationsDeskError::not_found(format!("legacy session '{legacy_uuid}' not found"))
            })?;
            let project_id = row
                .project_id
                .or(row.task_project_id)
                .map(|id| id.to_string())
                .ok_or_else(|| {
                    OperationsDeskError::invalid_argument(format!(
                        "legacy session '{legacy_uuid}' is not attached to a project"
                    ))
                })?;
            let mapped_status = WorkItemStatus::from_legacy_session_status(&row.status)
                .unwrap_or(WorkItemStatus::Queued);
            let title = legacy_display_title(
                row.session_name.as_deref(),
                row.task_title.as_deref(),
                &legacy_uuid,
            );
            let summary = legacy_display_summary(
                row.initial_prompt.as_deref(),
                row.task_description.as_deref(),
            );
            let work_item_id = Uuid::new_v4().to_string();

            sqlx::query(
                "INSERT INTO work_items (
                    id, project_id, desk_stage_id, title, summary, status,
                    legacy_session_id, approval_note, created_by, created_at, updated_at
                 ) VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, 'legacy_session_projection', ?, ?)",
            )
            .bind(&work_item_id)
            .bind(&project_id)
            .bind(&title)
            .bind(&summary)
            .bind(mapped_status.as_str())
            .bind(&legacy_uuid)
            .bind(&row.created_at)
            .bind(&row.updated_at)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;

            return Ok((work_item_id, project_id));
        }

        let found: Option<(String, String)> =
            sqlx::query_as("SELECT id, project_id FROM work_items WHERE id = ? LIMIT 1")
                .bind(raw_id)
                .fetch_optional(&mut **tx)
                .await
                .map_err(db_err)?;
        found.ok_or_else(|| {
            OperationsDeskError::not_found(format!("work item '{raw_id}' not found"))
        })
    }
}

pub(super) async fn transition_work_item_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
    target_status: WorkItemStatus,
    approval_note: Option<&str>,
    cascade_artifacts: bool,
    now: &str,
) -> Result<WorkItemStatus, OperationsDeskError> {
    let current_status_raw: String =
        sqlx::query_scalar("SELECT status FROM work_items WHERE id = ? LIMIT 1")
            .bind(work_item_id)
            .fetch_one(&mut **tx)
            .await
            .map_err(db_err)?;
    let current_status = WorkItemStatus::parse(&current_status_raw).ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "corrupt work_item status '{current_status_raw}' for {work_item_id}"
        ))
    })?;

    validate_work_item_transition(current_status, target_status)?;

    sqlx::query(
        "UPDATE work_items
         SET status = ?, approval_note = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(target_status.as_str())
    .bind(approval_note)
    .bind(now)
    .bind(work_item_id)
    .execute(&mut **tx)
    .await
    .map_err(db_err)?;

    // Gantt timing hooks: `started_at` freezes the first activation and
    // `completed_at` tracks the latest delivery (cleared again when the boss
    // sends the item back for changes).
    if target_status == WorkItemStatus::Active {
        sqlx::query("UPDATE work_items SET started_at = COALESCE(started_at, ?) WHERE id = ?")
            .bind(now)
            .bind(work_item_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
    } else if target_status == WorkItemStatus::Completed {
        sqlx::query("UPDATE work_items SET completed_at = ? WHERE id = ?")
            .bind(now)
            .bind(work_item_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
    } else if target_status == WorkItemStatus::ChangesRequested {
        sqlx::query("UPDATE work_items SET completed_at = NULL WHERE id = ?")
            .bind(work_item_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
    }

    if cascade_artifacts {
        if target_status == WorkItemStatus::PendingApproval {
            sqlx::query(
                "UPDATE work_item_artifacts
                 SET approval_state = 'pending', updated_at = ?
                 WHERE work_item_id = ? AND approval_state = 'changes_requested'",
            )
            .bind(now)
            .bind(work_item_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
        } else if target_status == WorkItemStatus::Completed
            && current_status == WorkItemStatus::PendingApproval
        {
            sqlx::query(
                "UPDATE work_item_artifacts
                 SET approval_state = 'approved', updated_at = ?
                 WHERE work_item_id = ? AND approval_state != 'approved'",
            )
            .bind(now)
            .bind(work_item_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
        } else if target_status == WorkItemStatus::ChangesRequested
            && matches!(
                current_status,
                WorkItemStatus::PendingApproval | WorkItemStatus::Completed
            )
        {
            sqlx::query(
                "UPDATE work_item_artifacts
                 SET approval_state = 'changes_requested', updated_at = ?
                 WHERE work_item_id = ? AND approval_state != 'changes_requested'",
            )
            .bind(now)
            .bind(work_item_id)
            .execute(&mut **tx)
            .await
            .map_err(db_err)?;
        }
    }

    Ok(current_status)
}

async fn workspace_belongs_to_project<'e>(
    executor: impl sqlx::SqliteExecutor<'e>,
    workspace_id: Uuid,
    project_id: &str,
) -> Result<bool, OperationsDeskError> {
    let project_id = Uuid::parse_str(project_id)
        .map_err(|_| OperationsDeskError::invalid_argument("project_id must be a UUID"))?;
    sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM workspaces w
            LEFT JOIN tasks t ON t.id = w.task_id
            WHERE w.id = ? AND COALESCE(w.project_id, t.project_id) = ?
        )",
    )
    .bind(workspace_id)
    .bind(project_id)
    .fetch_one(executor)
    .await
    .map_err(db_err)
}

fn verify_member_project_isolation(
    member_id: &str,
    member_project_raw: Option<&str>,
    target_project_id: &str,
) -> Result<(), OperationsDeskError> {
    let Some(member_project) = member_project_raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let canonical_member_project = normalize_project_id(member_project)?;
    let canonical_target_project = normalize_project_id(target_project_id)?;
    if canonical_member_project != canonical_target_project {
        return Err(OperationsDeskError::invalid_argument(format!(
            "Bot '{member_id}' belongs to project '{canonical_member_project}' and cannot be assigned to project '{canonical_target_project}'"
        )));
    }
    Ok(())
}

async fn ensure_work_item_mutable_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
) -> Result<(), OperationsDeskError> {
    let status: String = sqlx::query_scalar("SELECT status FROM work_items WHERE id = ? LIMIT 1")
        .bind(work_item_id)
        .fetch_one(&mut **tx)
        .await
        .map_err(db_err)?;
    if status == WorkItemStatus::Archived.as_str() {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item '{work_item_id}' is archived; restore it to 'queued' before assigning Bots or attaching deliverables"
        )));
    }
    Ok(())
}

async fn ensure_work_item_accepts_artifacts_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
) -> Result<(), OperationsDeskError> {
    let status: String = sqlx::query_scalar("SELECT status FROM work_items WHERE id = ? LIMIT 1")
        .bind(work_item_id)
        .fetch_one(&mut **tx)
        .await
        .map_err(db_err)?;
    if status == WorkItemStatus::Archived.as_str() {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item '{work_item_id}' is archived; restore it to 'queued' before attaching deliverables"
        )));
    }
    if status == WorkItemStatus::Completed.as_str() {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item '{work_item_id}' is already completed; reopen it to 'changes_requested' before attaching new deliverables"
        )));
    }
    Ok(())
}

async fn verify_desk_stage_project_isolation_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    desk_stage_id: &str,
    target_project_id: &str,
) -> Result<(), OperationsDeskError> {
    let stage_project: String =
        sqlx::query_scalar("SELECT project_id FROM desk_stages WHERE id = ? LIMIT 1")
            .bind(desk_stage_id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db_err)?
            .ok_or_else(|| {
                OperationsDeskError::not_found(format!("desk_stage '{desk_stage_id}' not found"))
            })?;
    let canonical_stage_project = normalize_project_id(&stage_project)?;
    let canonical_target_project = normalize_project_id(target_project_id)?;
    if canonical_stage_project != canonical_target_project {
        return Err(OperationsDeskError::invalid_argument(format!(
            "desk_stage '{desk_stage_id}' belongs to project '{canonical_stage_project}' and cannot be attached to project '{canonical_target_project}'"
        )));
    }
    Ok(())
}

pub(super) fn parse_legacy_session_work_item_id(
    raw: &str,
) -> Result<Option<String>, OperationsDeskError> {
    if let Some(rest) = raw.strip_prefix(LEGACY_SESSION_WORK_ITEM_PREFIX) {
        let uuid = Uuid::parse_str(rest.trim()).map_err(|_| {
            OperationsDeskError::invalid_argument(format!(
                "invalid legacy session work item id '{raw}'"
            ))
        })?;
        return Ok(Some(uuid.to_string()));
    }
    Ok(None)
}

pub(super) fn legacy_display_title(
    session_name: Option<&str>,
    task_title: Option<&str>,
    legacy_uuid: &str,
) -> String {
    session_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| task_title.map(str::trim).filter(|s| !s.is_empty()))
        .map(str::to_string)
        .unwrap_or_else(|| format!("历史会话 {}", &legacy_uuid[..8.min(legacy_uuid.len())]))
}

pub(super) fn sanitize_legacy_prompt_preview(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty()
        || crate::session_info::is_host_history_prompt(trimmed)
        || trimmed.contains(crate::collaboration::PRIVATE_BOOTSTRAP_OPEN_TAG)
        || trimmed.contains(crate::collaboration::PRIVATE_BOOTSTRAP_CLOSE_TAG)
        || trimmed.contains("[协作空间")
        || trimmed.contains("[Space 身份与协作规则]")
    {
        return None;
    }
    Some(trimmed.to_string())
}

pub(super) fn legacy_display_summary(
    initial_prompt: Option<&str>,
    task_description: Option<&str>,
) -> String {
    sanitize_legacy_prompt_preview(initial_prompt)
        .or_else(|| sanitize_legacy_prompt_preview(task_description))
        .unwrap_or_default()
}

/// Builds a canonical invalidation event payload for `dimo://operations-desk-changed`.
pub fn operations_desk_changed_payload(project_id: &str, work_item_id: Option<&str>) -> Value {
    json!({
        "project_id": project_id,
        "work_item_id": work_item_id,
    })
}
