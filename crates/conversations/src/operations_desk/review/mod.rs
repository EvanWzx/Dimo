//! Review Studio (`I8`) backend: read-only baseline/file surface,
//! `ReviewAnnotation` CRUD, and the strict three-phase submission pipeline.
//!
//! Runtime concerns outside the persistence boundary are dependency-inversion
//! traits injected by the server; unit tests substitute fakes.
//! `docs/refactors/06-review-studio.md` §8–§11 is the authoritative contract.

use api_types::{
    DeleteReviewAnnotationResult, ReviewAnnotationListResponse, ReviewAnnotationMutationResult,
    ReviewArtifactResult, ReviewDecision, ReviewFileBlobResponse, ReviewFilesResponse,
    ReviewImageRegionMutation, ReviewImageRegionMutationResult, ReviewSubmission,
    ReviewSubmissionResult, ReviewTargetKind, ReworkMode, WorkItemStatus, WorkItemView,
};
use uuid::Uuid;

use super::{
    OperationsDeskError, OperationsDeskService, ReviewArtifactRequest, TransitionWorkItemRequest,
};

mod annotations;
mod baseline;
mod image_regions;
mod limits;
mod payload;
mod submit;
#[cfg(test)]
mod submit_tests;
#[cfg(test)]
mod tests;

pub(in crate::operations_desk) use annotations::load_inbox_review_metrics;
pub use annotations::{
    CreateReviewAnnotationRequest, ListReviewAnnotationsRequest, UpdateReviewAnnotationRequest,
};
pub use baseline::ReviewFileBlobRequest;
pub use limits::MAX_IMAGE_FILE_BYTES;
pub use submit::SubmitReviewRequest;
pub(in crate::operations_desk) use submit::review_artifact_compat_without_deps;

/// One worktree-diff file as seen by the review baseline resolver.
///
/// `file_path` is relative to the workspace root passed to
/// [`ReviewGitBaseResolver::list_worktree_diffs`], forward-slash separated.
/// `base_bytes` is the file content at the `branch_base` tier — the same base
/// commit definition the Diffs panel uses — when the file exists there.
#[derive(Debug, Clone)]
pub struct ReviewGitFileDiff {
    pub file_path: String,
    pub base_bytes: Option<Vec<u8>>,
    pub head_exists_in_worktree: bool,
}

/// Dependency-inversion seam for git baseline computation. The production
/// implementation is injected by the server layer (`crates/git` `get_diffs` with
/// the Diffs panel base-commit definition); unit tests substitute fakes.
#[async_trait::async_trait]
pub trait ReviewGitBaseResolver: Send + Sync {
    async fn list_worktree_diffs(
        &self,
        workspace_id: Uuid,
        workspace_root: &std::path::Path,
    ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError>;
}

/// Dependency-inversion seam for the server's commit-visibility fence. Phase 2
/// waits on it after committing the ledger and before any delivery side effect.
#[async_trait::async_trait]
pub trait ReviewCommitFence: Send + Sync {
    async fn wait_visible(&self) -> Result<(), OperationsDeskError>;
}

/// One structured-feedback delivery into a `Desk` `GroupSpace`.
#[derive(Debug, Clone, PartialEq)]
pub struct GroupSpaceDeliveryRequest {
    pub space_id: String,
    /// Delivery idempotency key, always equal to `submission.id`.
    pub operation_id: String,
    pub target_kind: ReviewTargetKind,
    pub target_member_id: Option<String>,
    pub payload_markdown: String,
}

/// One structured-feedback delivery directly into a legacy conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationDeliveryRequest {
    /// Legacy session UUID in the same TEXT encoding as `work_items.legacy_session_id`.
    pub conversation_id: String,
    /// Delivery idempotency key, always equal to `submission.id`.
    pub operation_id: String,
    pub payload_markdown: String,
}

/// Dependency-inversion seam for post-commit delivery. Production is injected
/// by the server; unit tests substitute recording fakes.
#[async_trait::async_trait]
pub trait ReviewDeliverySink: Send + Sync {
    /// Delivers to a group space, returning the resulting `group_message_id`.
    async fn deliver_to_group_space(
        &self,
        req: GroupSpaceDeliveryRequest,
    ) -> Result<String, OperationsDeskError>;

    /// Delivers the payload as one user input into the original conversation.
    async fn deliver_to_conversation(
        &self,
        req: ConversationDeliveryRequest,
    ) -> Result<(), OperationsDeskError>;
}

/// Runtime dependencies injected by the server layer for submit/retry/compat.
pub struct ReviewRuntimeDeps<'a> {
    pub git_base: &'a dyn ReviewGitBaseResolver,
    pub commit_fence: &'a dyn ReviewCommitFence,
    pub delivery: &'a dyn ReviewDeliverySink,
}

impl OperationsDeskService {
    /// Read-only review surface for one `WorkItem` (`ops_desk.review.files`).
    /// Never materializes a legacy virtual id.
    pub async fn list_review_files(
        &self,
        git_base: &dyn ReviewGitBaseResolver,
        work_item_id: &str,
    ) -> Result<ReviewFilesResponse, OperationsDeskError> {
        baseline::load_review_files(&self.read_pool, git_base, work_item_id).await
    }

    /// Lazy raw-content load of one side of one file in the review set
    /// (`ops_desk.review.file_blob`). Never materializes a legacy virtual id.
    pub async fn get_review_file_blob(
        &self,
        git_base: &dyn ReviewGitBaseResolver,
        req: ReviewFileBlobRequest,
    ) -> Result<ReviewFileBlobResponse, OperationsDeskError> {
        baseline::load_review_file_blob(&self.read_pool, git_base, req).await
    }

    /// Lists persisted annotations of one work item
    /// (`ops_desk.review_annotation.list`). Strictly read-only for legacy virtual ids.
    pub async fn list_review_annotations(
        &self,
        req: ListReviewAnnotationsRequest,
    ) -> Result<ReviewAnnotationListResponse, OperationsDeskError> {
        annotations::list_annotations(&self.read_pool, req).await
    }

    /// Creates one annotation (`ops_desk.review_annotation.create`); the first
    /// write on a legacy virtual id materializes it in the same write transaction.
    pub async fn create_review_annotation(
        &self,
        req: CreateReviewAnnotationRequest,
    ) -> Result<ReviewAnnotationMutationResult, OperationsDeskError> {
        annotations::create_annotation(self, &self.write_pool, req, None).await
    }

    /// Updates one annotation (`ops_desk.review_annotation.update`); `sent`
    /// annotations and annotations of closed rounds are rejected.
    pub async fn update_review_annotation(
        &self,
        req: UpdateReviewAnnotationRequest,
    ) -> Result<ReviewAnnotationMutationResult, OperationsDeskError> {
        annotations::update_annotation(&self.write_pool, req).await
    }

    pub async fn create_review_annotation_on_region(
        &self,
        req: CreateReviewAnnotationRequest,
        region_id: &str,
    ) -> Result<ReviewAnnotationMutationResult, OperationsDeskError> {
        annotations::create_annotation(self, &self.write_pool, req, Some(region_id)).await
    }

    pub async fn mutate_review_image_region(
        &self,
        work_item_id: &str,
        mutation: ReviewImageRegionMutation,
    ) -> Result<ReviewImageRegionMutationResult, OperationsDeskError> {
        image_regions::mutate(self, &self.write_pool, work_item_id, mutation).await
    }

    /// Deletes one annotation (`ops_desk.review_annotation.delete`); `sent`
    /// annotations and annotations of closed rounds are rejected.
    pub async fn delete_review_annotation(
        &self,
        annotation_id: &str,
    ) -> Result<DeleteReviewAnnotationResult, OperationsDeskError> {
        annotations::delete_annotation(&self.write_pool, annotation_id).await
    }

    /// Submits one immutable review decision (`ops_desk.review.submit`) using
    /// the strict three-phase pipeline of plan §1.5.
    pub async fn submit_review(
        &self,
        deps: &ReviewRuntimeDeps<'_>,
        req: SubmitReviewRequest,
    ) -> Result<ReviewSubmissionResult, OperationsDeskError> {
        submit::submit_review(self, deps, req).await
    }

    /// Retries a failed post-commit delivery (`ops_desk.review.retry_delivery`)
    /// with `submission.id` as the delivery idempotency key.
    pub async fn retry_review_delivery(
        &self,
        deps: &ReviewRuntimeDeps<'_>,
        submission_id: &str,
    ) -> Result<ReviewSubmission, OperationsDeskError> {
        submit::retry_delivery(self, deps, submission_id).await
    }

    /// Resumes deliveries interrupted before a receipt was recorded.
    pub async fn recover_pending_review_deliveries(
        &self,
        deps: &ReviewRuntimeDeps<'_>,
    ) -> Result<Vec<ReviewSubmission>, OperationsDeskError> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM review_submissions
             WHERE decision = 'request_changes'
               AND delivered_at IS NULL AND delivery_error IS NULL
               AND (target_group_space_id IS NOT NULL OR target_conversation_id IS NOT NULL)
             ORDER BY created_at, id",
        )
        .fetch_all(&self.read_pool)
        .await
        .map_err(super::db_err)?;
        let mut recovered = Vec::new();
        for id in ids {
            match self.retry_review_delivery(deps, &id).await {
                Ok(submission) => recovered.push(submission),
                Err(error) => {
                    tracing::warn!(%error, submission_id = %id, "review delivery recovery failed")
                }
            }
        }
        Ok(recovered)
    }

    /// Compatibility entry for the Host status command. Review decisions must
    /// commit through the same ledger and delivery path as Review Studio.
    pub async fn transition_work_item_with_review(
        &self,
        deps: &ReviewRuntimeDeps<'_>,
        req: TransitionWorkItemRequest,
    ) -> Result<WorkItemView, OperationsDeskError> {
        if !matches!(
            req.target_status,
            WorkItemStatus::Completed | WorkItemStatus::ChangesRequested | WorkItemStatus::Archived
        ) {
            return self.transition_work_item(req).await;
        }
        let item = self.get_work_item(&req.work_item_id).await?;
        let decision = match req.target_status {
            WorkItemStatus::Completed => ReviewDecision::Approve,
            WorkItemStatus::ChangesRequested => ReviewDecision::RequestChanges,
            WorkItemStatus::Archived if item.status == WorkItemStatus::Completed => {
                ReviewDecision::Archive
            }
            _ => return self.transition_work_item(req).await,
        };
        let target_kind = if decision != ReviewDecision::RequestChanges {
            None
        } else if item.desk_stage_id.is_some() {
            Some(ReviewTargetKind::Desk)
        } else if item.legacy_session_id.is_some() {
            Some(ReviewTargetKind::Conversation)
        } else {
            return Err(OperationsDeskError::invalid_argument(
                "request_changes requires a Desk or original conversation",
            ));
        };
        let expected_round = if item.is_legacy_projected {
            1
        } else {
            submit::load_current_round(&self.read_pool, &item.id).await?
        };
        let result = self
            .submit_review(
                deps,
                SubmitReviewRequest {
                    work_item_id: item.id,
                    expected_round,
                    decision,
                    rework_mode: target_kind.map(|_| ReworkMode::Refine),
                    target_kind,
                    target_member_id: None,
                    instruction: req.approval_note,
                    attachments: Vec::new(),
                },
            )
            .await?;
        Ok(result.work_item)
    }

    /// Dependency-injected compatibility implementation of the legacy
    /// `ops_desk.artifact.review` command.
    pub async fn review_artifact_with_deps(
        &self,
        deps: &ReviewRuntimeDeps<'_>,
        req: ReviewArtifactRequest,
    ) -> Result<ReviewArtifactResult, OperationsDeskError> {
        submit::review_artifact_compat(self, deps, req).await
    }
}
