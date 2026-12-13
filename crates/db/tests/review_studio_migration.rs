use std::str::FromStr;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

async fn migrated_pool() -> sqlx::SqlitePool {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .expect("sqlite options")
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .expect("memory database");
    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("run migrations");
    pool
}

async fn seed_work_item(pool: &sqlx::SqlitePool, id: &str) {
    sqlx::query(
        "INSERT INTO work_items (id, project_id, title, status, created_by, created_at, updated_at)
         VALUES (?, 'proj-review', '审阅对象', 'pending_approval', 'user', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .bind(id)
    .execute(pool)
    .await
    .expect("seed work item");
}

async fn seed_member(pool: &sqlx::SqlitePool, id: &str) {
    sqlx::query(
        "INSERT INTO collaboration_members (id, name, agent, created_at, write_access)
         VALUES (?, '研究员', 'codex', '2026-12-10T00:00:00Z', 'write_isolated')",
    )
    .bind(id)
    .execute(pool)
    .await
    .expect("seed member");
}

#[tokio::test]
async fn review_studio_tables_exist_after_migration() {
    let pool = migrated_pool().await;
    for table in [
        "review_submissions",
        "review_annotations",
        "review_file_snapshots",
        "review_image_regions",
        "review_image_region_links",
    ] {
        let count: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '{table}'"
        ))
        .fetch_one(&pool)
        .await
        .expect("read sqlite_master");
        assert_eq!(count, 1, "missing table {table}");
    }
    for index in [
        "idx_review_annotations_work_item_round",
        "idx_review_annotations_work_item_state",
        "idx_review_file_snapshots_work_item_round",
    ] {
        let count: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = '{index}'"
        ))
        .fetch_one(&pool)
        .await
        .expect("read sqlite_master");
        assert_eq!(count, 1, "missing index {index}");
    }
}

#[tokio::test]
async fn image_region_migration_lifts_open_anchors_without_losing_note_links() {
    use std::borrow::Cow;

    use sqlx::migrate::Migrator;

    let all = sqlx::migrate!("./migrations");
    let older = Migrator {
        migrations: Cow::Owned(
            all.iter()
                .filter(|migration| migration.version < 20261210030000)
                .cloned()
                .collect(),
        ),
        ignore_missing: true,
        locking: false,
        no_tx: false,
    };
    let old_pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::from_str("sqlite::memory:")
                .expect("sqlite options")
                .foreign_keys(true),
        )
        .await
        .expect("legacy memory database");
    older.run(&old_pool).await.expect("apply prior migrations");
    seed_work_item(&old_pool, "wi-regions").await;

    let first = serde_json::json!({
        "v":1,"file_path":"chart.png","natural_width":480,"natural_height":320,
        "shape":"rect","bbox_px":{"x":10,"y":20,"w":60,"h":80},
        "bbox_norm":{"x":0.02,"y":0.06,"w":0.125,"h":0.25},
        "fragment":"xywh=pixel:10,20,60,80","marker_index":2,"head_sha256":"sha",
        "base_label":"branch_base","extra_regions":[{
            "shape":"ellipse","bbox_px":{"x":100,"y":120,"w":40,"h":30},
            "bbox_norm":{"x":0.2,"y":0.375,"w":0.0833,"h":0.09375},
            "fragment":"xywh=pixel:100,120,40,30"
        }]
    });
    let second = serde_json::json!({
        "v":1,"file_path":"chart.png","natural_width":480,"natural_height":320,
        "shape":"arrow","bbox_px":{"x":210,"y":50,"w":70,"h":30},
        "bbox_norm":{"x":0.4375,"y":0.15625,"w":0.1458,"h":0.09375},
        "points_norm":[[0.44,0.16],[0.58,0.25]],
        "fragment":"xywh=pixel:210,50,70,30","marker_index":4,"head_sha256":"sha",
        "base_label":"branch_base","extra_regions":[]
    });
    for (id, anchor, body) in [
        ("note-a", first, "First legacy note"),
        ("note-b", second, "Second legacy note"),
    ] {
        sqlx::query(
            "INSERT INTO review_annotations
             (id, work_item_id, review_round, anchor_kind, anchor_json, body, created_at, updated_at)
             VALUES (?, 'wi-regions', 1, 'image_region', ?, ?, '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z')",
        )
        .bind(id)
        .bind(anchor.to_string())
        .bind(body)
        .execute(&old_pool)
        .await
        .expect("seed legacy note");
    }

    all.run(&old_pool).await.expect("apply region migration");
    let regions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM review_image_regions WHERE work_item_id = 'wi-regions'",
    )
    .fetch_one(&old_pool)
    .await
    .unwrap();
    assert_eq!(regions, 3);
    let links: Vec<(String, String)> = sqlx::query_as(
        "SELECT annotation_id, region_id FROM review_image_region_links ORDER BY annotation_id, region_id",
    )
    .fetch_all(&old_pool).await.unwrap();
    assert_eq!(links.iter().filter(|(note, _)| note == "note-a").count(), 2);
    assert_eq!(links.iter().filter(|(note, _)| note == "note-b").count(), 1);

    let anchors: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, anchor_kind, anchor_json FROM review_annotation_anchors ORDER BY id",
    )
    .fetch_all(&old_pool)
    .await
    .unwrap();
    assert!(anchors.iter().all(|(_, kind, _)| kind == "image_region"));
    let first_anchor: serde_json::Value =
        serde_json::from_str(&anchors[0].2).expect("projected anchor");
    assert_eq!(first_anchor["marker_index"], 2);
    assert_eq!(first_anchor["extra_regions"].as_array().unwrap().len(), 1);
    assert_eq!(first_anchor["extra_regions"][0]["marker_index"], 5);
}

#[tokio::test]
async fn review_submission_composite_check_enforces_decision_shape() {
    let pool = migrated_pool().await;
    seed_work_item(&pool, "wi-1").await;
    seed_member(&pool, "member-1").await;

    // approve / archive require all four rework columns to be NULL.
    for decision in ["approve", "archive"] {
        sqlx::query(
            "INSERT INTO review_submissions (id, work_item_id, review_round, decision, created_at)
             VALUES (?, 'wi-1', ?, ?, '2026-12-10T00:00:00Z')",
        )
        .bind(format!("sub-{decision}"))
        .bind(if decision == "approve" { 1 } else { 2 })
        .bind(decision)
        .execute(&pool)
        .await
        .unwrap_or_else(|error| panic!("clean {decision} submission must be accepted: {error}"));

        let rejected = sqlx::query(
            "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, created_at)
             VALUES (?, 'wi-1', 99, ?, 'refine', '2026-12-10T00:00:00Z')",
        )
        .bind(format!("sub-{decision}-bad"))
        .bind(decision)
        .execute(&pool)
        .await;
        assert!(
            rejected.is_err(),
            "{decision} with rework_mode must violate the composite CHECK"
        );
    }

    // request_changes accepts exactly the three target shapes.
    sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, created_at)
         VALUES ('sub-desk', 'wi-1', 10, 'request_changes', 'refine', 'desk', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("desk broadcast shape must be accepted");
    sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, target_member_id, created_at)
         VALUES ('sub-bot', 'wi-1', 11, 'request_changes', 'redo', 'bot', 'member-1', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("bot mention shape must be accepted");
    sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, target_conversation_id, created_at)
         VALUES ('sub-conv', 'wi-1', 12, 'request_changes', 'refine', 'conversation', 'conv-1', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("conversation shape must be accepted");

    let invalid_shapes = [
        // missing rework_mode
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, target_kind, created_at)
         VALUES ('bad-1', 'wi-1', 20, 'request_changes', 'desk', '2026-12-10T00:00:00Z')",
        // missing target_kind
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, created_at)
         VALUES ('bad-2', 'wi-1', 21, 'request_changes', 'refine', '2026-12-10T00:00:00Z')",
        // desk must not name a member
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, target_member_id, created_at)
         VALUES ('bad-3', 'wi-1', 22, 'request_changes', 'refine', 'desk', 'member-1', '2026-12-10T00:00:00Z')",
        // bot must name a member
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, created_at)
         VALUES ('bad-4', 'wi-1', 23, 'request_changes', 'refine', 'bot', '2026-12-10T00:00:00Z')",
        // bot must not name a conversation
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, target_member_id, target_conversation_id, created_at)
         VALUES ('bad-5', 'wi-1', 24, 'request_changes', 'refine', 'bot', 'member-1', 'conv-1', '2026-12-10T00:00:00Z')",
        // conversation must name a conversation id
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, created_at)
         VALUES ('bad-6', 'wi-1', 25, 'request_changes', 'refine', 'conversation', '2026-12-10T00:00:00Z')",
        // conversation must not name a member
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, target_member_id, target_conversation_id, created_at)
         VALUES ('bad-7', 'wi-1', 26, 'request_changes', 'refine', 'conversation', 'member-1', 'conv-1', '2026-12-10T00:00:00Z')",
    ];
    for (index, sql) in invalid_shapes.iter().enumerate() {
        let result = sqlx::query(sql).execute(&pool).await;
        assert!(
            result.is_err(),
            "invalid request_changes shape #{index} must violate the composite CHECK"
        );
    }

    // Column-level CHECKs and the round uniqueness hold independently.
    let bad_decision = sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, created_at)
         VALUES ('bad-decision', 'wi-1', 30, 'bogus', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await;
    assert!(bad_decision.is_err(), "unknown decision must be rejected");

    let bad_round = sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, created_at)
         VALUES ('bad-round', 'wi-1', 0, 'approve', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await;
    assert!(bad_round.is_err(), "review_round 0 must be rejected");

    let duplicate_round = sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, created_at)
         VALUES ('dup-round', 'wi-1', 1, 'approve', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await;
    assert!(
        duplicate_round.is_err(),
        "(work_item_id, review_round) must be unique"
    );

    let bad_rework_mode = sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, created_at)
         VALUES ('bad-mode', 'wi-1', 31, 'request_changes', 'bogus', 'desk', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await;
    assert!(
        bad_rework_mode.is_err(),
        "unknown rework_mode must be rejected"
    );
}

#[tokio::test]
async fn review_annotation_constraints_and_submission_set_null() {
    let pool = migrated_pool().await;
    seed_work_item(&pool, "wi-1").await;

    sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, created_at)
         VALUES ('sub-1', 'wi-1', 1, 'approve', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("seed submission");

    sqlx::query(
        "INSERT INTO review_annotations (id, work_item_id, review_round, anchor_kind, anchor_json, body, submission_id, created_at, updated_at)
         VALUES ('ann-1', 'wi-1', 1, 'artifact', '{\"v\":1}', '正文', 'sub-1', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("valid annotation must be accepted");

    let state: String =
        sqlx::query_scalar("SELECT state FROM review_annotations WHERE id = 'ann-1'")
            .fetch_one(&pool)
            .await
            .expect("read annotation state");
    assert_eq!(state, "open", "state must default to open");

    let bad_state = sqlx::query(
        "INSERT INTO review_annotations (id, work_item_id, review_round, anchor_kind, anchor_json, body, state, created_at, updated_at)
         VALUES ('ann-bad-state', 'wi-1', 1, 'artifact', '{}', 'x', 'bogus', 't', 't')",
    )
    .execute(&pool)
    .await;
    assert!(bad_state.is_err(), "unknown state must be rejected");

    let bad_anchor = sqlx::query(
        "INSERT INTO review_annotations (id, work_item_id, review_round, anchor_kind, anchor_json, body, created_at, updated_at)
         VALUES ('ann-bad-anchor', 'wi-1', 1, 'bogus', '{}', 'x', 't', 't')",
    )
    .execute(&pool)
    .await;
    assert!(bad_anchor.is_err(), "unknown anchor_kind must be rejected");

    // Deleting the submission nulls the back-reference instead of cascading.
    sqlx::query("DELETE FROM review_submissions WHERE id = 'sub-1'")
        .execute(&pool)
        .await
        .expect("delete submission");
    let submission_id: Option<String> =
        sqlx::query_scalar("SELECT submission_id FROM review_annotations WHERE id = 'ann-1'")
            .fetch_one(&pool)
            .await
            .expect("read submission_id");
    assert_eq!(
        submission_id, None,
        "submission delete must SET NULL on annotations"
    );
    let surviving: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM review_annotations")
        .fetch_one(&pool)
        .await
        .expect("count annotations");
    assert_eq!(surviving, 1, "annotation itself must survive");
}

#[tokio::test]
async fn review_file_snapshot_constraints_hold() {
    let pool = migrated_pool().await;
    seed_work_item(&pool, "wi-1").await;
    let sha256 = "a".repeat(64);

    sqlx::query(
        "INSERT INTO review_file_snapshots (id, work_item_id, review_round, file_path, content_sha256, byte_size, media_type, captured_at)
         VALUES ('snap-1', 'wi-1', 1, 'src/main.rs', ?, 128, 'text/plain', '2026-12-10T00:00:00Z')",
    )
    .bind(&sha256)
    .execute(&pool)
    .await
    .expect("valid snapshot must be accepted");

    let short_sha = sqlx::query(
        "INSERT INTO review_file_snapshots (id, work_item_id, review_round, file_path, content_sha256, byte_size, media_type, captured_at)
         VALUES ('snap-bad-sha', 'wi-1', 1, 'src/other.rs', 'tooshort', 1, 'text/plain', 't')",
    )
    .execute(&pool)
    .await;
    assert!(
        short_sha.is_err(),
        "sha256 shorter than 64 must be rejected"
    );

    let negative_size = sqlx::query(
        "INSERT INTO review_file_snapshots (id, work_item_id, review_round, file_path, content_sha256, byte_size, media_type, captured_at)
         VALUES ('snap-bad-size', 'wi-1', 1, 'src/other.rs', ?, -1, 'text/plain', 't')",
    )
    .bind(&sha256)
    .execute(&pool)
    .await;
    assert!(
        negative_size.is_err(),
        "negative byte_size must be rejected"
    );

    let duplicate = sqlx::query(
        "INSERT INTO review_file_snapshots (id, work_item_id, review_round, file_path, content_sha256, byte_size, media_type, captured_at)
         VALUES ('snap-dup', 'wi-1', 1, 'src/main.rs', ?, 128, 'text/plain', 't')",
    )
    .bind(&sha256)
    .execute(&pool)
    .await;
    assert!(
        duplicate.is_err(),
        "(work_item_id, review_round, file_path) must be unique"
    );
}

#[tokio::test]
async fn review_tables_cascade_with_their_work_item() {
    let pool = migrated_pool().await;
    seed_work_item(&pool, "wi-1").await;
    seed_member(&pool, "member-1").await;
    let sha256 = "a".repeat(64);

    sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, created_at)
         VALUES ('sub-1', 'wi-1', 1, 'approve', 't')",
    )
    .execute(&pool)
    .await
    .expect("seed submission");
    sqlx::query(
        "INSERT INTO review_annotations (id, work_item_id, review_round, anchor_kind, anchor_json, body, created_at, updated_at)
         VALUES ('ann-1', 'wi-1', 1, 'artifact', '{}', 'x', 't', 't')",
    )
    .execute(&pool)
    .await
    .expect("seed annotation");
    sqlx::query(
        "INSERT INTO review_file_snapshots (id, work_item_id, review_round, file_path, content_sha256, byte_size, media_type, captured_at)
         VALUES ('snap-1', 'wi-1', 1, 'src/main.rs', ?, 1, 'text/plain', 't')",
    )
    .bind(&sha256)
    .execute(&pool)
    .await
    .expect("seed snapshot");

    // A member referenced by a bot submission cannot be deleted out from under it.
    sqlx::query(
        "INSERT INTO review_submissions (id, work_item_id, review_round, decision, rework_mode, target_kind, target_member_id, created_at)
         VALUES ('sub-2', 'wi-1', 2, 'request_changes', 'refine', 'bot', 'member-1', 't')",
    )
    .execute(&pool)
    .await
    .expect("seed bot submission");
    let member_delete = sqlx::query("DELETE FROM collaboration_members WHERE id = 'member-1'")
        .execute(&pool)
        .await;
    assert!(
        member_delete.is_err(),
        "deleting a referenced member must be rejected by the foreign key"
    );

    sqlx::query("DELETE FROM work_items WHERE id = 'wi-1'")
        .execute(&pool)
        .await
        .expect("delete work item");
    for table in [
        "review_submissions",
        "review_annotations",
        "review_file_snapshots",
    ] {
        let remaining: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
            .fetch_one(&pool)
            .await
            .expect("count rows");
        assert_eq!(remaining, 0, "work item delete must cascade into {table}");
    }
}
