//! `review_annotations` CRUD with strict project isolation, the `sent` read-only
//! hard stop, closed-round immutability, and legacy first-write materialization.
//!
//! Read paths (`list`) never materialize a legacy virtual id — they return an
//! empty list at round 1 until the first write (`create`) materializes the
//! session through [`OperationsDeskService::materialize_or_find_in_tx`] inside
//! the same write transaction (plan §1.3, `docs/refactors/06-review-studio.md` §6/§9).

use std::collections::HashMap;

use api_types::{
    DeleteReviewAnnotationResult, ReviewAnnotation, ReviewAnnotationAnchor,
    ReviewAnnotationAnchorKind, ReviewAnnotationListResponse, ReviewAnnotationMutationResult,
    ReviewAnnotationState, ReviewArtifactAnchor,
};
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use super::limits::{validate_annotation_anchor, validate_annotation_body};
use crate::operations_desk::{
    OperationsDeskError, OperationsDeskService, db_err, normalize_non_empty, now_utc_iso,
    parse_legacy_session_work_item_id,
};

/// Request payload for `ops_desk.review_annotation.list`.
#[derive(Debug, Clone)]
pub struct ListReviewAnnotationsRequest {
    pub work_item_id: String,
    pub review_round: Option<u32>,
    pub state: Option<ReviewAnnotationState>,
}

/// Request payload for `ops_desk.review_annotation.create`.
#[derive(Debug, Clone)]
pub struct CreateReviewAnnotationRequest {
    pub work_item_id: String,
    pub artifact_id: Option<String>,
    pub anchor_kind: ReviewAnnotationAnchorKind,
    pub anchor: ReviewAnnotationAnchor,
    pub body: String,
}

/// Request payload for `ops_desk.review_annotation.update`.
#[derive(Debug, Clone)]
pub struct UpdateReviewAnnotationRequest {
    pub annotation_id: String,
    pub body: Option<String>,
    pub state: Option<ReviewAnnotationState>,
    pub anchor: Option<ReviewAnnotationAnchor>,
}

#[derive(FromRow)]
pub(super) struct AnnotationRow {
    id: String,
    pub(super) work_item_id: String,
    artifact_id: Option<String>,
    pub(super) review_round: i64,
    pub(super) anchor_kind: String,
    pub(super) anchor_json: String,
    body: String,
    state: String,
    submission_id: Option<String>,
    created_at: String,
    updated_at: String,
}

fn row_into_annotation(row: AnnotationRow) -> Result<ReviewAnnotation, OperationsDeskError> {
    let anchor_kind = ReviewAnnotationAnchorKind::parse(&row.anchor_kind).ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "corrupt review annotation anchor_kind '{}' on {}",
            row.anchor_kind, row.id
        ))
    })?;
    let state = ReviewAnnotationState::parse(&row.state).ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "corrupt review annotation state '{}' on {}",
            row.state, row.id
        ))
    })?;
    let anchor: ReviewAnnotationAnchor = serde_json::from_str(&row.anchor_json).map_err(|err| {
        OperationsDeskError::internal(format!(
            "corrupt review annotation anchor_json on {}: {err}",
            row.id
        ))
    })?;
    let variant_matches = matches!(
        (anchor_kind, &anchor),
        (
            ReviewAnnotationAnchorKind::Artifact,
            ReviewAnnotationAnchor::Artifact(_)
        ) | (
            ReviewAnnotationAnchorKind::TextRange,
            ReviewAnnotationAnchor::TextRange(_)
        ) | (
            ReviewAnnotationAnchorKind::ImageRegion,
            ReviewAnnotationAnchor::ImageRegion(_)
        )
    );
    if !variant_matches {
        return Err(OperationsDeskError::internal(format!(
            "review annotation {} anchor variant contradicts anchor_kind '{}'",
            row.id, row.anchor_kind
        )));
    }
    Ok(ReviewAnnotation {
        id: row.id,
        work_item_id: row.work_item_id,
        artifact_id: row.artifact_id,
        review_round: u32::try_from(row.review_round).unwrap_or(u32::MAX),
        anchor_kind,
        anchor,
        body: row.body,
        state,
        submission_id: row.submission_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

async fn current_round_for<'a>(
    executor: impl sqlx::SqliteExecutor<'a>,
    work_item_id: &str,
) -> Result<u32, OperationsDeskError> {
    let round: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(review_round), 0) + 1 FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(work_item_id)
    .fetch_one(executor)
    .await
    .map_err(db_err)?;
    Ok(u32::try_from(round).unwrap_or(u32::MAX))
}

/// Resolves a real persisted work item id for annotation reads, never
/// materializing. Returns `Ok(None)` for a not-yet-materialized legacy virtual id.
async fn find_real_work_item_id(
    read_pool: &SqlitePool,
    raw_work_item_id: &str,
) -> Result<Option<String>, OperationsDeskError> {
    let raw_id = normalize_non_empty(raw_work_item_id, "work_item_id")?;
    if let Some(legacy_uuid) = parse_legacy_session_work_item_id(&raw_id)? {
        let existing: Option<String> =
            sqlx::query_scalar("SELECT id FROM work_items WHERE legacy_session_id = ? LIMIT 1")
                .bind(&legacy_uuid)
                .fetch_optional(read_pool)
                .await
                .map_err(db_err)?;
        return Ok(existing);
    }
    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM work_items WHERE id = ? LIMIT 1")
            .bind(&raw_id)
            .fetch_optional(read_pool)
            .await
            .map_err(db_err)?;
    match exists {
        Some(id) => Ok(Some(id)),
        None => Err(OperationsDeskError::not_found(format!(
            "work item '{raw_id}' not found"
        ))),
    }
}

const ANNOTATION_COLUMNS: &str = "id, work_item_id, artifact_id, review_round, anchor_kind,
       anchor_json, body, state, submission_id, created_at, updated_at";

/// Lists annotations of one work item (`ops_desk.review_annotation.list`).
/// Strictly read-only: a legacy virtual id that was never materialized yields
/// an empty list at round 1 instead of inserting a `work_items` row.
pub async fn list_annotations(
    read_pool: &SqlitePool,
    req: ListReviewAnnotationsRequest,
) -> Result<ReviewAnnotationListResponse, OperationsDeskError> {
    let Some(real_id) = find_real_work_item_id(read_pool, &req.work_item_id).await? else {
        return Ok(ReviewAnnotationListResponse {
            work_item_id: normalize_non_empty(&req.work_item_id, "work_item_id")?,
            current_round: 1,
            annotations: Vec::new(),
            image_regions: Some(Vec::new()),
        });
    };
    let mut tx = read_pool.begin().await.map_err(db_err)?;
    let current_round = current_round_for(&mut *tx, &real_id).await?;
    let annotations = query_annotations(&mut *tx, &real_id, req.review_round, req.state).await?;
    let image_regions = super::image_regions::list(&mut tx, &real_id, req.review_round).await?;
    tx.commit().await.map_err(db_err)?;
    Ok(ReviewAnnotationListResponse {
        work_item_id: real_id,
        current_round,
        annotations,
        image_regions: Some(image_regions),
    })
}

pub(super) async fn query_annotations<'e>(
    executor: impl sqlx::SqliteExecutor<'e>,
    work_item_id: &str,
    review_round: Option<u32>,
    state: Option<ReviewAnnotationState>,
) -> Result<Vec<ReviewAnnotation>, OperationsDeskError> {
    let mut sql = format!(
        "SELECT {ANNOTATION_COLUMNS} FROM review_annotation_anchors WHERE work_item_id = ?"
    );
    if review_round.is_some() {
        sql.push_str(" AND review_round = ?");
    }
    if state.is_some() {
        sql.push_str(" AND state = ?");
    }
    sql.push_str(" ORDER BY review_round ASC, created_at ASC, id ASC");
    let mut query = sqlx::query_as::<_, AnnotationRow>(&sql);
    query = query.bind(work_item_id);
    if let Some(round) = review_round {
        query = query.bind(i64::from(round));
    }
    if let Some(state) = state {
        query = query.bind(state.as_str());
    }
    let rows = query.fetch_all(executor).await.map_err(db_err)?;
    let mut annotations = Vec::with_capacity(rows.len());
    for row in rows {
        annotations.push(row_into_annotation(row)?);
    }
    Ok(annotations)
}

/// Creates one annotation (`ops_desk.review_annotation.create`). The first write
/// on a legacy virtual id materializes the session inside the same write
/// transaction and the response carries the real `work_item_id`.
pub async fn create_annotation(
    service: &OperationsDeskService,
    write_pool: &SqlitePool,
    req: CreateReviewAnnotationRequest,
    region_id: Option<&str>,
) -> Result<ReviewAnnotationMutationResult, OperationsDeskError> {
    let raw_id = normalize_non_empty(&req.work_item_id, "work_item_id")?;
    validate_annotation_body(&req.body)?;
    validate_annotation_anchor(req.anchor_kind, &req.anchor)?;
    let artifact_id = req
        .artifact_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let (stored_kind, stored_anchor) = match &req.anchor {
        ReviewAnnotationAnchor::ImageRegion(anchor) => (
            ReviewAnnotationAnchorKind::Artifact,
            ReviewAnnotationAnchor::Artifact(ReviewArtifactAnchor {
                v: 1,
                file_path: Some(anchor.file_path.clone()),
            }),
        ),
        _ => (req.anchor_kind, req.anchor.clone()),
    };
    let anchor_json = serde_json::to_string(&stored_anchor)
        .map_err(|err| OperationsDeskError::internal(format!("serialize review anchor: {err}")))?;

    let mut tx = write_pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(db_err)?;
    let (work_item_id, project_id) = service.materialize_or_find_in_tx(&mut tx, &raw_id).await?;

    // Project isolation: a referenced artifact must belong to this very work item,
    // which makes cross-project references impossible by construction.
    if let Some(artifact_id) = artifact_id.as_deref() {
        let owner: Option<String> =
            sqlx::query_scalar("SELECT work_item_id FROM work_item_artifacts WHERE id = ? LIMIT 1")
                .bind(artifact_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_err)?;
        match owner {
            None => {
                return Err(OperationsDeskError::not_found(format!(
                    "artifact '{artifact_id}' not found"
                )));
            }
            Some(owner) if owner != work_item_id => {
                return Err(OperationsDeskError::invalid_argument(format!(
                    "artifact '{artifact_id}' does not belong to work item '{work_item_id}'"
                )));
            }
            _ => {}
        }
    }

    let round: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(review_round), 0) + 1 FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(&work_item_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_err)?;

    let annotation_id = Uuid::new_v4().to_string();
    let now = now_utc_iso();
    sqlx::query(
        "INSERT INTO review_annotations (
            id, work_item_id, artifact_id, review_round, anchor_kind, anchor_json,
            body, state, submission_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)",
    )
    .bind(&annotation_id)
    .bind(&work_item_id)
    .bind(artifact_id.as_deref())
    .bind(round)
    .bind(stored_kind.as_str())
    .bind(&anchor_json)
    .bind(&req.body)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;
    if let ReviewAnnotationAnchor::ImageRegion(anchor) = req.anchor {
        if region_id.is_some() {
            return Err(OperationsDeskError::invalid_argument(
                "use a file anchor to link an existing region",
            ));
        }
        super::image_regions::insert_annotation_regions(
            &mut tx,
            &work_item_id,
            u32::try_from(round).unwrap_or(u32::MAX),
            &annotation_id,
            anchor,
        )
        .await?;
    }
    if let Some(region_id) = region_id {
        super::image_regions::link_annotation(
            &mut tx,
            &annotation_id,
            &work_item_id,
            region_id,
            true,
        )
        .await?;
    }
    let annotation = load_projected_annotation(&mut tx, &annotation_id).await?;
    tx.commit().await.map_err(db_err)?;
    Ok(ReviewAnnotationMutationResult {
        work_item_id,
        project_id,
        annotation,
    })
}

fn conflict_readonly(reason: String) -> OperationsDeskError {
    OperationsDeskError::conflict(reason)
}

/// Guards one annotation row against mutation: `sent` annotations are permanently
/// read-only, and once their round carries any `review_submissions` row the round
/// is closed — no annotation of that round (including `resolved` ones) can be
/// updated or deleted again (plan §7.2 item 3).
pub(super) async fn ensure_annotation_mutable_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    row: &AnnotationRow,
) -> Result<(), OperationsDeskError> {
    if row.state == ReviewAnnotationState::Sent.as_str() {
        return Err(conflict_readonly(format!(
            "review annotation '{}' was already sent and is read-only",
            row.id
        )));
    }
    let round_closed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM review_submissions WHERE work_item_id = ? AND review_round = ?)",
    )
    .bind(&row.work_item_id)
    .bind(row.review_round)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_err)?;
    if round_closed {
        return Err(conflict_readonly(format!(
            "review round {} of work item '{}' is closed; annotation '{}' is read-only",
            row.review_round, row.work_item_id, row.id
        )));
    }
    Ok(())
}

pub(super) async fn load_annotation_row_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    annotation_id: &str,
) -> Result<AnnotationRow, OperationsDeskError> {
    let sql = format!("SELECT {ANNOTATION_COLUMNS} FROM review_annotations WHERE id = ? LIMIT 1");
    let row: Option<AnnotationRow> = sqlx::query_as(&sql)
        .bind(annotation_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db_err)?;
    row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("review annotation '{annotation_id}' not found"))
    })
}

pub(super) async fn project_id_of_work_item_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    work_item_id: &str,
) -> Result<String, OperationsDeskError> {
    let project_id: Option<String> =
        sqlx::query_scalar("SELECT project_id FROM work_items WHERE id = ? LIMIT 1")
            .bind(work_item_id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db_err)?;
    project_id.ok_or_else(|| {
        OperationsDeskError::not_found(format!("work item '{work_item_id}' not found"))
    })
}

async fn load_projected_annotation(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    annotation_id: &str,
) -> Result<ReviewAnnotation, OperationsDeskError> {
    let sql = format!("SELECT {ANNOTATION_COLUMNS} FROM review_annotation_anchors WHERE id = ?");
    let row = sqlx::query_as(&sql)
        .bind(annotation_id)
        .fetch_one(&mut **tx)
        .await
        .map_err(db_err)?;
    row_into_annotation(row)
}

/// Updates one annotation's body and/or `open`/`resolved` state
/// (`ops_desk.review_annotation.update`). `sent` is terminal and can never be
/// assigned through this command.
pub async fn update_annotation(
    write_pool: &SqlitePool,
    req: UpdateReviewAnnotationRequest,
) -> Result<ReviewAnnotationMutationResult, OperationsDeskError> {
    let annotation_id = normalize_non_empty(&req.annotation_id, "annotation_id")?;
    if let Some(body) = req.body.as_deref() {
        validate_annotation_body(body)?;
    }
    if let Some(state) = req.state
        && state == ReviewAnnotationState::Sent
    {
        return Err(OperationsDeskError::invalid_argument(
            "annotation state 'sent' is assigned by review submissions only",
        ));
    }
    if req.body.is_none() && req.state.is_none() && req.anchor.is_none() {
        return Err(OperationsDeskError::invalid_argument(
            "update requires at least one of body, state, or anchor",
        ));
    }

    let mut tx = write_pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(db_err)?;
    let row = load_annotation_row_in_tx(&mut tx, &annotation_id).await?;
    ensure_annotation_mutable_in_tx(&mut tx, &row).await?;
    let project_id = project_id_of_work_item_in_tx(&mut tx, &row.work_item_id).await?;

    let anchor_json = if let Some(anchor) = req.anchor.as_ref() {
        let kind = ReviewAnnotationAnchorKind::parse(&row.anchor_kind).ok_or_else(|| {
            OperationsDeskError::internal(format!(
                "corrupt review annotation anchor_kind '{}' on {}",
                row.anchor_kind, row.id
            ))
        })?;
        validate_annotation_anchor(kind, anchor)?;
        if matches!(anchor, ReviewAnnotationAnchor::ImageRegion(_)) {
            return Err(OperationsDeskError::invalid_argument(
                "edit image geometry through the image region command",
            ));
        }
        let linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM review_image_region_links WHERE annotation_id = ?)",
        )
        .bind(&annotation_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_err)?;
        if linked {
            return Err(OperationsDeskError::conflict(
                "unlink the image regions before changing the note anchor",
            ));
        }
        serde_json::to_string(anchor).map_err(|err| {
            OperationsDeskError::internal(format!("serialize review anchor: {err}"))
        })?
    } else {
        row.anchor_json.clone()
    };
    let body = req.body.clone().unwrap_or_else(|| row.body.clone());
    let state = req
        .state
        .map(|state| state.as_str().to_string())
        .unwrap_or_else(|| row.state.clone());
    let now = now_utc_iso();
    sqlx::query(
        "UPDATE review_annotations SET anchor_json = ?, body = ?, state = ?, updated_at = ? WHERE id = ?",
    )
        .bind(&anchor_json)
        .bind(&body)
        .bind(&state)
        .bind(&now)
        .bind(&annotation_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    let annotation = load_projected_annotation(&mut tx, &annotation_id).await?;
    tx.commit().await.map_err(db_err)?;
    Ok(ReviewAnnotationMutationResult {
        work_item_id: annotation.work_item_id.clone(),
        project_id,
        annotation,
    })
}

/// Deletes one annotation (`ops_desk.review_annotation.delete`). `sent`
/// annotations and annotations of a closed round are rejected.
pub async fn delete_annotation(
    write_pool: &SqlitePool,
    annotation_id: &str,
) -> Result<DeleteReviewAnnotationResult, OperationsDeskError> {
    let annotation_id = normalize_non_empty(annotation_id, "annotation_id")?;
    let mut tx = write_pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(db_err)?;
    let row = load_annotation_row_in_tx(&mut tx, &annotation_id).await?;
    ensure_annotation_mutable_in_tx(&mut tx, &row).await?;
    let project_id = project_id_of_work_item_in_tx(&mut tx, &row.work_item_id).await?;
    sqlx::query("DELETE FROM review_image_region_links WHERE annotation_id = ?")
        .bind(&annotation_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM review_annotations WHERE id = ?")
        .bind(&annotation_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;
    Ok(DeleteReviewAnnotationResult {
        id: annotation_id,
        work_item_id: row.work_item_id,
        project_id,
        deleted: true,
    })
}

/// Batched `(open_annotation_count, current_review_round)` per work item for the
/// cross-project inbox — one grouped query regardless of inbox size, never a
/// per-row lookup. Work items without any rows simply absent from the map; legacy
/// virtual ids (which are not `work_items` rows at all) never match.
pub(in crate::operations_desk) async fn load_inbox_review_metrics(
    read_pool: &SqlitePool,
    work_item_ids: &[String],
) -> Result<HashMap<String, (u32, u32)>, OperationsDeskError> {
    let mut metrics = HashMap::new();
    if work_item_ids.is_empty() {
        return Ok(metrics);
    }
    let placeholders = vec!["?"; work_item_ids.len()].join(", ");
    let sql = format!(
        "SELECT wi.id AS work_item_id,
                COALESCE(a.open_count, 0) AS open_count,
                COALESCE(s.max_round, 0) + 1 AS current_round
         FROM work_items wi
         LEFT JOIN (
             SELECT work_item_id, COUNT(*) AS open_count
             FROM review_annotations
             WHERE state = 'open'
             GROUP BY work_item_id
         ) a ON a.work_item_id = wi.id
         LEFT JOIN (
             SELECT work_item_id, MAX(review_round) AS max_round
             FROM review_submissions
             GROUP BY work_item_id
         ) s ON s.work_item_id = wi.id
         WHERE wi.id IN ({placeholders})"
    );
    let mut query = sqlx::query_as::<_, (String, i64, i64)>(&sql);
    for id in work_item_ids {
        query = query.bind(id);
    }
    let rows = query.fetch_all(read_pool).await.map_err(db_err)?;
    for (work_item_id, open_count, current_round) in rows {
        metrics.insert(
            work_item_id,
            (
                u32::try_from(open_count).unwrap_or(u32::MAX),
                u32::try_from(current_round).unwrap_or(u32::MAX),
            ),
        );
    }
    Ok(metrics)
}
