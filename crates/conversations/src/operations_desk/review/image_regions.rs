use api_types::{
    ReviewAnnotationAnchor, ReviewAnnotationAnchorKind, ReviewImageRegion, ReviewImageRegionAnchor,
    ReviewImageRegionMutation, ReviewImageRegionMutationResult, ReviewImageSubRegion,
};
use sqlx::{FromRow, Sqlite, SqliteConnection, SqlitePool, Transaction};
use uuid::Uuid;

use super::{
    annotations::{
        ensure_annotation_mutable_in_tx, load_annotation_row_in_tx, project_id_of_work_item_in_tx,
    },
    limits::{MAX_IMAGE_EXTRA_REGIONS, validate_annotation_anchor},
};
use crate::operations_desk::{
    OperationsDeskError, OperationsDeskService, db_err, normalize_non_empty,
};

#[derive(FromRow)]
struct RegionRow {
    id: String,
    work_item_id: String,
    review_round: u32,
    revision: u32,
    anchor_json: String,
    annotation_ids: String,
}

const REGION_COLUMNS: &str = "r.id, r.work_item_id, r.review_round, r.revision, r.anchor_json,
    (SELECT json_group_array(annotation_id) FROM review_image_region_links WHERE region_id = r.id)
    AS annotation_ids";

impl RegionRow {
    fn into_region(self) -> Result<ReviewImageRegion, OperationsDeskError> {
        Ok(ReviewImageRegion {
            id: self.id,
            review_round: self.review_round,
            revision: self.revision,
            anchor: serde_json::from_str(&self.anchor_json).map_err(json_error)?,
            annotation_ids: serde_json::from_str(&self.annotation_ids).map_err(json_error)?,
        })
    }
}

fn json_error(error: serde_json::Error) -> OperationsDeskError {
    OperationsDeskError::internal(format!("review image region: {error}"))
}

pub(super) async fn list(
    executor: &mut SqliteConnection,
    work_item_id: &str,
    round: Option<u32>,
) -> Result<Vec<ReviewImageRegion>, OperationsDeskError> {
    let sql = format!(
        "SELECT {REGION_COLUMNS} FROM review_image_regions r
         WHERE r.work_item_id = ? AND (? IS NULL OR r.review_round = ?)
         ORDER BY r.review_round, r.file_path, r.marker_index, r.id"
    );
    sqlx::query_as::<_, RegionRow>(&sql)
        .bind(work_item_id)
        .bind(round)
        .bind(round)
        .fetch_all(executor)
        .await
        .map_err(db_err)?
        .into_iter()
        .map(RegionRow::into_region)
        .collect()
}

async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
) -> Result<RegionRow, OperationsDeskError> {
    let sql = format!("SELECT {REGION_COLUMNS} FROM review_image_regions r WHERE r.id = ?");
    sqlx::query_as::<_, RegionRow>(&sql)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db_err)?
        .ok_or_else(|| OperationsDeskError::not_found(format!("image region '{id}' not found")))
}

async fn ensure_current_round(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
    expected_round: u32,
) -> Result<(), OperationsDeskError> {
    let current: u32 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(review_round), 0) + 1 FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(work_item_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_err)?;
    if current != expected_round {
        return Err(OperationsDeskError::conflict(
            "image region belongs to a closed review round",
        ));
    }
    Ok(())
}

pub(super) async fn insert_region(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
    round: u32,
    mut anchor: ReviewImageRegionAnchor,
) -> Result<String, OperationsDeskError> {
    if !anchor.extra_regions.is_empty() {
        return Err(OperationsDeskError::invalid_argument(
            "create one image region at a time",
        ));
    }
    validate_annotation_anchor(
        ReviewAnnotationAnchorKind::ImageRegion,
        &ReviewAnnotationAnchor::ImageRegion(anchor.clone()),
    )?;
    let next: u32 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(marker_index), 0) + 1 FROM review_image_regions
         WHERE work_item_id = ? AND file_path = ?",
    )
    .bind(work_item_id)
    .bind(&anchor.file_path)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_err)?;
    anchor.marker_index = next;
    let region_id = Uuid::new_v4().to_string();
    let json = serde_json::to_string(&anchor).map_err(json_error)?;
    sqlx::query(
        "INSERT INTO review_image_regions (id, work_item_id, review_round, anchor_json)
         VALUES (?, ?, ?, ?)",
    )
    .bind(&region_id)
    .bind(work_item_id)
    .bind(round)
    .bind(json)
    .execute(&mut **tx)
    .await
    .map_err(db_err)?;
    Ok(region_id)
}

fn apply_geometry(anchor: &mut ReviewImageRegionAnchor, geometry: ReviewImageSubRegion) {
    anchor.shape = geometry.shape;
    anchor.bbox_px = geometry.bbox_px;
    anchor.bbox_norm = geometry.bbox_norm;
    anchor.points_norm = geometry.points_norm;
    anchor.fragment = geometry.fragment;
}

pub(super) async fn insert_annotation_regions(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
    round: u32,
    annotation_id: &str,
    mut anchor: ReviewImageRegionAnchor,
) -> Result<(), OperationsDeskError> {
    let extras = std::mem::take(&mut anchor.extra_regions);
    let first = insert_region(tx, work_item_id, round, anchor.clone()).await?;
    insert_link(tx, annotation_id, &first).await?;
    for geometry in extras {
        apply_geometry(&mut anchor, geometry);
        let region = insert_region(tx, work_item_id, round, anchor.clone()).await?;
        insert_link(tx, annotation_id, &region).await?;
    }
    Ok(())
}

async fn insert_link(
    tx: &mut Transaction<'_, Sqlite>,
    annotation_id: &str,
    region_id: &str,
) -> Result<(), OperationsDeskError> {
    sqlx::query(
        "INSERT INTO review_image_region_links (annotation_id, region_id) VALUES (?, ?)
         ON CONFLICT (annotation_id, region_id) DO NOTHING",
    )
    .bind(annotation_id)
    .bind(region_id)
    .execute(&mut **tx)
    .await
    .map_err(db_err)?;
    Ok(())
}

pub(super) async fn link_annotation(
    tx: &mut Transaction<'_, Sqlite>,
    annotation_id: &str,
    work_item_id: &str,
    region_id: &str,
    linked: bool,
) -> Result<(), OperationsDeskError> {
    let row = load(tx, region_id).await?;
    if row.work_item_id != work_item_id {
        return Err(OperationsDeskError::invalid_argument(
            "image region belongs to another work item",
        ));
    }
    let region = row.into_region()?;
    ensure_current_round(tx, work_item_id, region.review_round).await?;
    let note = load_annotation_row_in_tx(tx, annotation_id).await?;
    ensure_annotation_mutable_in_tx(tx, &note).await?;
    if note.work_item_id != work_item_id
        || note.review_round != i64::from(region.review_round)
        || note.anchor_kind != "artifact"
    {
        return Err(OperationsDeskError::invalid_argument(
            "note and image region must belong to the same review file and round",
        ));
    }
    let note_anchor: api_types::ReviewArtifactAnchor =
        serde_json::from_str(&note.anchor_json).map_err(json_error)?;
    if note_anchor.file_path.as_deref() != Some(&region.anchor.file_path) {
        return Err(OperationsDeskError::invalid_argument(
            "note and region refer to different files",
        ));
    }
    if !linked {
        sqlx::query(
            "DELETE FROM review_image_region_links WHERE annotation_id = ? AND region_id = ?",
        )
        .bind(annotation_id)
        .bind(region_id)
        .execute(&mut **tx)
        .await
        .map_err(db_err)?;
        return Ok(());
    }
    if region.annotation_ids.iter().any(|id| id == annotation_id) {
        return Ok(());
    }
    let existing: (i64, Option<String>, Option<i64>, Option<i64>) = sqlx::query_as(
        "SELECT COUNT(*), MIN(r.head_sha256),
                MIN(json_extract(r.anchor_json, '$.natural_width')),
                MIN(json_extract(r.anchor_json, '$.natural_height'))
         FROM review_image_region_links l JOIN review_image_regions r ON r.id = l.region_id
         WHERE l.annotation_id = ?",
    )
    .bind(annotation_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_err)?;
    if existing.0 > MAX_IMAGE_EXTRA_REGIONS as i64 {
        return Err(OperationsDeskError::invalid_argument(
            "too many image regions on this note",
        ));
    }
    if existing.0 > 0
        && (existing.1.as_deref() != Some(&region.anchor.head_sha256)
            || existing.2 != Some(i64::from(region.anchor.natural_width))
            || existing.3 != Some(i64::from(region.anchor.natural_height)))
    {
        return Err(OperationsDeskError::conflict(
            "linked regions must belong to the same image version",
        ));
    }
    insert_link(tx, annotation_id, region_id).await
}

async fn ensure_revision(
    tx: &mut Transaction<'_, Sqlite>,
    work_item_id: &str,
    region_id: &str,
    expected_revision: u32,
) -> Result<ReviewImageRegion, OperationsDeskError> {
    let row = load(tx, region_id).await?;
    if row.work_item_id != work_item_id {
        return Err(OperationsDeskError::invalid_argument(
            "image region belongs to another work item",
        ));
    }
    ensure_current_round(tx, work_item_id, row.review_round).await?;
    if row.revision != expected_revision {
        return Err(OperationsDeskError::conflict(
            "image region changed, reload before editing",
        ));
    }
    row.into_region()
}

pub(super) async fn mutate(
    service: &OperationsDeskService,
    write_pool: &SqlitePool,
    raw_work_item_id: &str,
    mutation: ReviewImageRegionMutation,
) -> Result<ReviewImageRegionMutationResult, OperationsDeskError> {
    let raw_id = normalize_non_empty(raw_work_item_id, "work_item_id")?;
    let mut tx = write_pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(db_err)?;
    let (work_item_id, project_id) =
        if matches!(&mutation, ReviewImageRegionMutation::Create { .. }) {
            service.materialize_or_find_in_tx(&mut tx, &raw_id).await?
        } else {
            let project = project_id_of_work_item_in_tx(&mut tx, &raw_id).await?;
            (raw_id, project)
        };
    let region = match mutation {
        ReviewImageRegionMutation::Create {
            review_round,
            anchor,
        } => {
            ensure_current_round(&mut tx, &work_item_id, review_round).await?;
            let id = insert_region(&mut tx, &work_item_id, review_round, anchor).await?;
            Some(load(&mut tx, &id).await?.into_region()?)
        }
        ReviewImageRegionMutation::SetLink {
            region_id,
            annotation_id,
            linked,
        } => {
            link_annotation(&mut tx, &annotation_id, &work_item_id, &region_id, linked).await?;
            Some(load(&mut tx, &region_id).await?.into_region()?)
        }
        ReviewImageRegionMutation::Update {
            region_id,
            expected_revision,
            geometry,
        } => {
            let mut region =
                ensure_revision(&mut tx, &work_item_id, &region_id, expected_revision).await?;
            apply_geometry(&mut region.anchor, geometry);
            validate_annotation_anchor(
                ReviewAnnotationAnchorKind::ImageRegion,
                &ReviewAnnotationAnchor::ImageRegion(region.anchor.clone()),
            )?;
            let json = serde_json::to_string(&region.anchor).map_err(json_error)?;
            sqlx::query("UPDATE review_image_regions SET anchor_json = ?, revision = revision + 1 WHERE id = ?")
                .bind(json)
                .bind(&region_id)
                .execute(&mut *tx)
                .await
                .map_err(db_err)?;
            Some(load(&mut tx, &region_id).await?.into_region()?)
        }
        ReviewImageRegionMutation::Delete {
            region_id,
            expected_revision,
        } => {
            ensure_revision(&mut tx, &work_item_id, &region_id, expected_revision).await?;
            sqlx::query("DELETE FROM review_image_region_links WHERE region_id = ?")
                .bind(&region_id)
                .execute(&mut *tx)
                .await
                .map_err(db_err)?;
            sqlx::query("DELETE FROM review_image_regions WHERE id = ?")
                .bind(&region_id)
                .execute(&mut *tx)
                .await
                .map_err(db_err)?;
            None
        }
    };
    tx.commit().await.map_err(db_err)?;
    Ok(ReviewImageRegionMutationResult {
        work_item_id,
        project_id,
        region,
    })
}
