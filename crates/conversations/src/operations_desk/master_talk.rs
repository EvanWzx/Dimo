//! Multi-session Master Talks (`ops_desk.master_talk.*`).
//!
//! Each `MasterTalk` wraps an isolated private `collaboration_spaces` thread
//! where the workspace's `Master` (`is_supervisor = 1`) is seated with its own
//! per-thread conversation, enabling create / switch / rename / archive / restore
//! / delete without mixing context across topics, leaking to Bots, or polluting
//! the Workspace group sidebar.

use std::collections::{HashMap, HashSet};

use api_types::MasterTalkSummary;
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use super::{
    OperationsDeskError, db_err, normalize_non_empty, normalize_project_id, now_utc_iso,
    sanitize_legacy_prompt_preview,
};
use crate::collaboration::{parse_space_envelope_str, purge_workspace_space_with_seats};

#[derive(Debug, Clone)]
pub struct CreateMasterTalkRequest {
    pub workspace_id: String,
    pub project_id: Option<String>,
    pub title: Option<String>,
}

#[derive(FromRow)]
struct MasterTalkRow {
    id: String,
    workspace_id: String,
    project_id: Option<String>,
    title: String,
    space_id: String,
    archived_at: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct MasterSeatRow {
    name: String,
    conversation_id: String,
}

fn preview_from_envelope(raw: &str) -> Option<String> {
    let parsed = parse_space_envelope_str(raw);
    let clean = sanitize_legacy_prompt_preview(Some(&parsed.content))?;
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut chars = trimmed.chars();
    let preview: String = chars.by_ref().take(80).collect();
    if chars.next().is_some() {
        Some(format!("{preview}..."))
    } else {
        Some(preview)
    }
}

/// Batch-hydrates message counters, unread agent reply counts (via
/// `collaboration_thread_reads`), and latest preview snippets without N+1 queries.
async fn hydrate_summaries_batch(
    read_pool: &SqlitePool,
    rows: Vec<MasterTalkRow>,
) -> Result<Vec<MasterTalkSummary>, OperationsDeskError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let mut counts_by_space: HashMap<String, (i64, i64, i64)> = HashMap::new();
    let mut preview_by_space: HashMap<String, String> = HashMap::new();

    for chunk in rows.chunks(200) {
        let mut stats_builder = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
            "SELECT
                m.space_id,
                COUNT(*) AS message_count,
                COALESCE(MAX(CASE WHEN m.origin = 'agent' THEN m.seq ELSE 0 END), 0) AS last_agent_seq,
                SUM(
                    CASE WHEN m.origin = 'agent'
                          AND m.seq > COALESCE((
                              SELECT r.last_read_seq
                              FROM collaboration_thread_reads r
                              WHERE r.thread_id = m.space_id
                              LIMIT 1
                          ), 0)
                    THEN 1 ELSE 0 END
                ) AS unread_count
             FROM collaboration_space_messages m
             WHERE m.space_id IN (",
        );
        let mut sep = stats_builder.separated(", ");
        for row in chunk {
            sep.push_bind(&row.space_id);
        }
        sep.push_unseparated(") GROUP BY m.space_id");
        let stats_rows: Vec<(String, i64, i64, i64)> = stats_builder
            .build_query_as()
            .fetch_all(read_pool)
            .await
            .map_err(db_err)?;
        for (space_id, message_count, last_agent_seq, unread_count) in stats_rows {
            counts_by_space.insert(space_id, (message_count, last_agent_seq, unread_count));
        }

        let mut latest_builder = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
            "SELECT msg.space_id, msg.envelope_json
             FROM collaboration_space_messages msg
             JOIN (
                 SELECT space_id, MAX(seq) AS max_seq
                 FROM collaboration_space_messages
                 WHERE space_id IN (",
        );
        let mut sep2 = latest_builder.separated(", ");
        for row in chunk {
            sep2.push_bind(&row.space_id);
        }
        sep2.push_unseparated(
            ") GROUP BY space_id
             ) latest ON latest.space_id = msg.space_id AND latest.max_seq = msg.seq",
        );
        let latest_rows: Vec<(String, String)> = latest_builder
            .build_query_as()
            .fetch_all(read_pool)
            .await
            .map_err(db_err)?;
        for (space_id, raw_envelope) in latest_rows {
            if let Some(preview) = preview_from_envelope(&raw_envelope) {
                preview_by_space.insert(space_id, preview);
            }
        }
    }

    Ok(rows
        .into_iter()
        .map(|row| {
            let (message_count, last_agent_seq, unread_count) = counts_by_space
                .get(&row.space_id)
                .copied()
                .unwrap_or((0, 0, 0));
            let last_message_preview = preview_by_space.remove(&row.space_id);
            MasterTalkSummary {
                id: row.id,
                workspace_id: row.workspace_id,
                project_id: row.project_id,
                title: row.title,
                space_id: row.space_id,
                archived_at: row.archived_at,
                message_count,
                last_agent_seq,
                unread_count,
                last_message_preview,
                created_at: row.created_at,
                updated_at: row.updated_at,
            }
        })
        .collect())
}

async fn hydrate_single(
    read_pool: &SqlitePool,
    row: MasterTalkRow,
) -> Result<MasterTalkSummary, OperationsDeskError> {
    hydrate_summaries_batch(read_pool, vec![row])
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| OperationsDeskError::internal("missing hydrated master_talk row"))
}

pub(super) async fn list_master_talks(
    read_pool: &SqlitePool,
    workspace_id: &str,
    include_archived: bool,
) -> Result<Vec<MasterTalkSummary>, OperationsDeskError> {
    let workspace_id = normalize_non_empty(workspace_id, "workspace_id")?;
    let rows: Vec<MasterTalkRow> = if include_archived {
        sqlx::query_as(
            "SELECT id, workspace_id, project_id, title, space_id, archived_at, created_at, updated_at
             FROM master_talks
             WHERE workspace_id = ?
             ORDER BY archived_at IS NOT NULL ASC, updated_at DESC, created_at DESC",
        )
        .bind(&workspace_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?
    } else {
        sqlx::query_as(
            "SELECT id, workspace_id, project_id, title, space_id, archived_at, created_at, updated_at
             FROM master_talks
             WHERE workspace_id = ? AND archived_at IS NULL
             ORDER BY updated_at DESC, created_at DESC",
        )
        .bind(&workspace_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?
    };

    hydrate_summaries_batch(read_pool, rows).await
}

pub(super) async fn create_master_talk(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    req: CreateMasterTalkRequest,
) -> Result<MasterTalkSummary, OperationsDeskError> {
    let workspace_id = normalize_non_empty(&req.workspace_id, "workspace_id")?;
    let workspace_uuid = Uuid::parse_str(&workspace_id).map_err(|_| {
        OperationsDeskError::invalid_argument(format!("invalid workspace_id '{workspace_id}'"))
    })?;
    let project_id = match req.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let canonical = normalize_project_id(raw)?;
            let proj_uuid = Uuid::parse_str(&canonical).map_err(|_| {
                OperationsDeskError::not_found(format!("project '{canonical}' not found"))
            })?;
            let state: Option<(bool, Option<String>)> =
                sqlx::query_as("SELECT hidden, archived_at FROM projects WHERE id = ? LIMIT 1")
                    .bind(proj_uuid)
                    .fetch_optional(read_pool)
                    .await
                    .map_err(db_err)?;
            match state {
                None | Some((true, _)) => {
                    return Err(OperationsDeskError::not_found(format!(
                        "project '{canonical}' not found"
                    )));
                }
                Some((false, Some(_))) => {
                    return Err(OperationsDeskError::conflict(format!(
                        "project '{canonical}' is archived"
                    )));
                }
                Some((false, None)) => {}
            }
            Some(canonical)
        }
        None => None,
    };
    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "Master Talk".to_string());

    let space = crate::collaboration::create_workspace_space(
        write_pool,
        workspace_uuid,
        &title,
        Uuid::new_v4(),
    )
    .await
    .map_err(|err| {
        OperationsDeskError::internal(format!("create master talk space: {}", err.message))
    })?;

    let cleanup_orphan_space = |space_id: String| async move {
        let deleting = HashSet::from([space_id.clone()]);
        if let Err(purge_err) = purge_workspace_space_with_seats(
            write_pool,
            workspace_uuid,
            &space_id,
            &deleting,
            &HashSet::new(),
        )
        .await
        {
            tracing::warn!(
                space_id = %space_id,
                error = %purge_err.message,
                "failed to roll back orphan master talk space"
            );
        }
    };

    // Seat the workspace's Supervisor (`Master`) into this isolated talk space; fail loudly
    // and roll back the space if seating fails when a Supervisor exists in the workspace.
    let supervisor_seat_res: Result<Option<MasterSeatRow>, OperationsDeskError> = sqlx::query_as(
        "SELECT m.name, tm.conversation_id
         FROM collaboration_members m
         JOIN collaboration_thread_members tm ON tm.member_id = m.id
         JOIN collaboration_threads t ON t.id = tm.thread_id
         WHERE m.is_supervisor = 1
           AND t.workspace_id = ?
           AND tm.status = 'active'
         ORDER BY t.kind = 'direct' DESC, tm.joined_at ASC
         LIMIT 1",
    )
    .bind(&workspace_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err);

    let supervisor_seat = match supervisor_seat_res {
        Ok(seat) => seat,
        Err(err) => {
            cleanup_orphan_space(space.space_id).await;
            return Err(err);
        }
    };

    if let Some(seat) = supervisor_seat {
        let conv_uuid = match Uuid::parse_str(seat.conversation_id.trim()) {
            Ok(id) => id,
            Err(_) => {
                cleanup_orphan_space(space.space_id).await;
                return Err(OperationsDeskError::internal(
                    "supervisor conversation_id is invalid UUID",
                ));
            }
        };
        if let Err(err) = crate::collaboration::host_add_space_member_with_options(
            write_pool,
            &space.space_id,
            conv_uuid,
            &seat.name,
            Uuid::new_v4(),
            true,
        )
        .await
        {
            cleanup_orphan_space(space.space_id).await;
            return Err(OperationsDeskError::internal(format!(
                "seat Master into talk space: {}",
                err.message
            )));
        }
    }

    let id = Uuid::new_v4().to_string();
    let now = now_utc_iso();
    if let Err(err) = sqlx::query(
        "INSERT INTO master_talks (id, workspace_id, project_id, title, space_id, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?)",
    )
    .bind(&id)
    .bind(&workspace_id)
    .bind(&project_id)
    .bind(&title)
    .bind(&space.space_id)
    .bind(&now)
    .bind(&now)
    .execute(write_pool)
    .await
    {
        cleanup_orphan_space(space.space_id).await;
        return Err(db_err(err));
    }

    let row = MasterTalkRow {
        id,
        workspace_id,
        project_id,
        title,
        space_id: space.space_id,
        archived_at: None,
        created_at: now.clone(),
        updated_at: now,
    };
    hydrate_single(read_pool, row).await
}

pub(super) async fn rename_master_talk(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    talk_id: &str,
    title: &str,
) -> Result<MasterTalkSummary, OperationsDeskError> {
    let talk_id = normalize_non_empty(talk_id, "talk_id")?;
    let title = normalize_non_empty(title, "title")?;
    let now = now_utc_iso();

    let mut tx = write_pool.begin().await.map_err(db_err)?;
    let existing: Option<MasterTalkRow> = sqlx::query_as(
        "SELECT id, workspace_id, project_id, title, space_id, archived_at, created_at, updated_at
         FROM master_talks
         WHERE id = ?
         LIMIT 1",
    )
    .bind(&talk_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;

    let mut row = existing.ok_or_else(|| {
        OperationsDeskError::not_found(format!("master talk '{talk_id}' not found"))
    })?;

    sqlx::query("UPDATE master_talks SET title = ?, updated_at = ? WHERE id = ?")
        .bind(&title)
        .bind(&now)
        .bind(&talk_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("UPDATE collaboration_spaces SET name = ? WHERE id = ?")
        .bind(&title)
        .bind(&row.space_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    row.title = title;
    row.updated_at = now;
    hydrate_single(read_pool, row).await
}

pub(super) async fn set_master_talk_archived(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    talk_id: &str,
    archived: bool,
) -> Result<MasterTalkSummary, OperationsDeskError> {
    let talk_id = normalize_non_empty(talk_id, "talk_id")?;
    let now = now_utc_iso();
    let archived_at = if archived { Some(now.clone()) } else { None };

    let mut tx = write_pool.begin().await.map_err(db_err)?;
    let existing: Option<MasterTalkRow> = sqlx::query_as(
        "SELECT id, workspace_id, project_id, title, space_id, archived_at, created_at, updated_at
         FROM master_talks
         WHERE id = ?
         LIMIT 1",
    )
    .bind(&talk_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;

    let mut row = existing.ok_or_else(|| {
        OperationsDeskError::not_found(format!("master talk '{talk_id}' not found"))
    })?;

    sqlx::query("UPDATE master_talks SET archived_at = ?, updated_at = ? WHERE id = ?")
        .bind(&archived_at)
        .bind(&now)
        .bind(&talk_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    row.archived_at = archived_at;
    row.updated_at = now;
    hydrate_single(read_pool, row).await
}

pub(super) async fn delete_master_talk(
    write_pool: &SqlitePool,
    talk_id: &str,
) -> Result<(), OperationsDeskError> {
    let talk_id = normalize_non_empty(talk_id, "talk_id")?;
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT workspace_id, space_id FROM master_talks WHERE id = ? LIMIT 1",
    )
    .bind(&talk_id)
    .fetch_optional(write_pool)
    .await
    .map_err(db_err)?;

    let (workspace_id_str, space_id) = row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("master talk '{talk_id}' not found"))
    })?;

    let workspace_id = Uuid::parse_str(workspace_id_str.trim()).map_err(|_| {
        OperationsDeskError::internal(format!(
            "master talk '{talk_id}' has invalid workspace_id"
        ))
    })?;

    // Purge underlying collaboration space BEFORE removing the master_talks registry row,
    // so if purge fails the space stays isolated from workspace sidebars and Agent tool listings.
    let deleting = HashSet::from([space_id.clone()]);
    purge_workspace_space_with_seats(
        write_pool,
        workspace_id,
        &space_id,
        &deleting,
        &HashSet::new(),
    )
    .await
    .map_err(|err| {
        OperationsDeskError::internal(format!("purge master talk space: {}", err.message))
    })?;

    let deleted = sqlx::query("DELETE FROM master_talks WHERE id = ?")
        .bind(&talk_id)
        .execute(write_pool)
        .await
        .map_err(db_err)?;
    if deleted.rows_affected() == 0 {
        return Err(OperationsDeskError::not_found(format!(
            "master talk '{talk_id}' not found"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use sqlx::SqlitePool;
    use uuid::Uuid;

    use super::*;
    use crate::operations_desk::OperationsDeskService;

    async fn setup_pool() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations")
            .run(&pool)
            .await
            .unwrap();
        pool
    }

    #[tokio::test]
    async fn master_talk_full_lifecycle_create_rename_archive_restore_delete() {
        let pool = setup_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let project_id = Uuid::new_v4();
        let task_id = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();

        sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'quant')")
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tasks (id, project_id, title) VALUES (?, ?, 'seed')")
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces (id, task_id, project_id, branch) VALUES (?, ?, ?, 'main')")
            .bind(workspace_id)
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();

        let created = service
            .create_master_talk(CreateMasterTalkRequest {
                workspace_id: workspace_id.to_string(),
                project_id: Some(project_id.to_string()),
                title: Some("宏观研究复盘".to_string()),
            })
            .await
            .unwrap();
        assert_eq!(created.title, "宏观研究复盘");
        assert_eq!(created.unread_count, 0);
        assert!(created.archived_at.is_none());

        // Unknown project_id fails closed
        let bad_proj = service
            .create_master_talk(CreateMasterTalkRequest {
                workspace_id: workspace_id.to_string(),
                project_id: Some(Uuid::new_v4().to_string()),
                title: Some("bad".to_string()),
            })
            .await
            .unwrap_err();
        assert_eq!(bad_proj.code, "not_found");

        let renamed = service
            .rename_master_talk(&created.id, "三季度宏微观策略讨论")
            .await
            .unwrap();
        assert_eq!(renamed.title, "三季度宏微观策略讨论");

        let archived = service.set_master_talk_archived(&created.id, true).await.unwrap();
        assert!(archived.archived_at.is_some());

        let active_only = service
            .list_master_talks(&workspace_id.to_string(), false)
            .await
            .unwrap();
        assert!(active_only.is_empty());

        let with_archived = service
            .list_master_talks(&workspace_id.to_string(), true)
            .await
            .unwrap();
        assert_eq!(with_archived.len(), 1);
        assert_eq!(with_archived[0].id, created.id);

        let restored = service
            .set_master_talk_archived(&created.id, false)
            .await
            .unwrap();
        assert!(restored.archived_at.is_none());

        service.delete_master_talk(&created.id).await.unwrap();
        let after_delete = service
            .list_master_talks(&workspace_id.to_string(), true)
            .await
            .unwrap();
        assert!(after_delete.is_empty());
        let orphan_space: Option<String> =
            sqlx::query_scalar("SELECT id FROM collaboration_spaces WHERE id = ?")
                .bind(&created.space_id)
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert!(orphan_space.is_none());
    }

    #[tokio::test]
    async fn master_talk_is_isolated_from_agent_list_read_and_sidebar() {
        let pool = setup_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let project_id = Uuid::new_v4();
        let task_id = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();
        let bot_conv = Uuid::new_v4();

        sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'quant')")
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tasks (id, project_id, title) VALUES (?, ?, 'seed')")
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces (id, task_id, project_id, branch) VALUES (?, ?, ?, 'main')")
            .bind(workspace_id)
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO sessions (id, workspace_id, executor) VALUES (?, ?, 'codex')")
            .bind(bot_conv)
            .bind(workspace_id)
            .execute(&pool)
            .await
            .unwrap();

        let created = service
            .create_master_talk(CreateMasterTalkRequest {
                workspace_id: workspace_id.to_string(),
                project_id: Some(project_id.to_string()),
                title: Some("私密议题".to_string()),
            })
            .await
            .unwrap();

        // Sidebar and workspace space list must exclude master_talks
        let sidebar = crate::collaboration_sidebar::list_sidebar(&pool, workspace_id)
            .await
            .unwrap();
        assert!(sidebar.iter().all(|item| item.space_id.as_deref() != Some(created.space_id.as_str())));

        let spaces = crate::collaboration::list_workspace_spaces(&pool, workspace_id)
            .await
            .unwrap();
        assert!(spaces.iter().all(|s| s.space_id != created.space_id));

        // Agent list_spaces overview & detailed lookup must exclude / reject master_talks
        let caller_overview = crate::collaboration::list_spaces_for_caller(&pool, bot_conv, None)
            .await
            .unwrap();
        assert!(
            caller_overview["spaces"]
                .as_array()
                .unwrap()
                .iter()
                .all(|s| s["space_id"].as_str() != Some(created.space_id.as_str()))
        );
        let err_read = crate::collaboration::list_space_messages(
            &pool,
            &created.space_id,
            None,
            Some(10),
            crate::collaboration::MessageAudience::Agent,
        )
        .await
        .unwrap_err();
        assert_eq!(err_read.code, "not_found");

        let err_members = crate::collaboration::list_space_members_detailed(
            &pool,
            bot_conv,
            &created.space_id,
        )
        .await
        .unwrap_err();
        assert_eq!(err_members.code, "not_found");

        // Domain guard also blocks space rename, lead transfer, and agent collection read.
        assert_eq!(
            crate::collaboration::rename_workspace_space(&pool, &created.space_id, "hijack")
                .await
                .unwrap_err()
                .code,
            "not_found"
        );
        assert_eq!(
            crate::collaboration::read_space_collection_item_with(
                &pool,
                &created.space_id,
                "item-1",
                Some(bot_conv),
                crate::collaboration::MessageAudience::Agent,
                &crate::collaboration::DeliveryContext::default(),
            )
            .await
            .unwrap_err()
            .code,
            "not_found"
        );
    }

    #[tokio::test]
    async fn master_talk_per_thread_session_and_dm_binding_survive_create_post_and_delete() {
        let pool = setup_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let project_id = Uuid::new_v4();
        let task_id = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();
        let sup_dm_conv = Uuid::new_v4();
        let regular_conv = Uuid::new_v4();
        let sup_member_id = "sup-1";
        let sup_direct_tid = format!("direct:{sup_member_id}");

        sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'quant')")
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tasks (id, project_id, title) VALUES (?, ?, 'seed')")
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces (id, task_id, project_id, branch) VALUES (?, ?, ?, 'main')")
            .bind(workspace_id)
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO sessions (id, workspace_id, executor, name, agent_id) VALUES
             (?, ?, 'codex', 'Master DM', 'codex'),
             (?, ?, 'codex', 'Regular Peer', 'codex')",
        )
        .bind(sup_dm_conv)
        .bind(workspace_id)
        .bind(regular_conv)
        .bind(workspace_id)
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO collaboration_members (id, name, role_id, agent, model, is_supervisor, created_at)
             VALUES (?, 'Master', 'supervisor', 'codex', 'gpt-5', 1, '2026-12-07T00:00:00Z')",
        )
        .bind(sup_member_id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collaboration_threads (id, kind, workspace_id, title, created_at)
             VALUES (?, 'direct', ?, 'Master', '2026-12-07T00:00:00Z')",
        )
        .bind(&sup_direct_tid)
        .bind(workspace_id.to_string())
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collaboration_thread_members (thread_id, member_id, conversation_id, joined_at, status)
             VALUES (?, ?, ?, '2026-12-07T00:00:00Z', 'active')",
        )
        .bind(&sup_direct_tid)
        .bind(sup_member_id)
        .bind(sup_dm_conv.to_string())
        .execute(&pool)
        .await
        .unwrap();

        let talk = service
            .create_master_talk(CreateMasterTalkRequest {
                workspace_id: workspace_id.to_string(),
                project_id: Some(project_id.to_string()),
                title: Some("私密汇报".to_string()),
            })
            .await
            .unwrap();

        // Seat in master_talk must derive its own per-thread session and NEVER overwrite Supervisor's DM binding.
        let seat_conv: String = sqlx::query_scalar(
            "SELECT conversation_id FROM collaboration_space_members WHERE space_id = ? AND kind = 'agent' LIMIT 1",
        )
        .bind(&talk.space_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        let seat_uuid = Uuid::parse_str(&seat_conv).unwrap();
        assert_ne!(
            seat_uuid, sup_dm_conv,
            "master_talk seat must have its own per-thread session distinct from Supervisor DM"
        );

        let dm_bound: Option<String> = sqlx::query_scalar(
            "SELECT conversation_id FROM collaboration_thread_members WHERE thread_id = ? AND member_id = ?",
        )
        .bind(&sup_direct_tid)
        .bind(sup_member_id)
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(dm_bound.as_deref(), Some(sup_dm_conv.to_string().as_str()));

        // Post a message into the master_talk space and create a queued/active turn signal;
        // verify it does NOT leak into a regular group's member activity (`list_spaces`) or `list_conversations`.
        let public_group = crate::collaboration::create_workspace_space(
            &pool,
            workspace_id,
            "公开投研群",
            Uuid::new_v4(),
        )
        .await
        .unwrap();
        crate::collaboration::host_add_space_member(
            &pool,
            &public_group.space_id,
            sup_dm_conv,
            "Master",
            Uuid::new_v4(),
        )
        .await
        .unwrap();
        crate::collaboration::host_add_space_member(
            &pool,
            &public_group.space_id,
            regular_conv,
            "Regular Peer",
            Uuid::new_v4(),
        )
        .await
        .unwrap();
        let posted = crate::collaboration::post_to_space_with(
            &pool,
            crate::collaboration::PostToSpace {
                caller_id: None,
                space_id: talk.space_id.clone(),
                content: "仅老板与 Master 可见的内部指令".to_string(),
                summary: None,
                to: Vec::new(),
                in_reply_to: None,
                operation_id: Uuid::new_v4(),
            },
            &crate::collaboration::DeliveryContext::default(),
        )
        .await
        .unwrap();
        let turn_updated = sqlx::query(
            "UPDATE collaboration_turns
             SET state = 'running', deadline_at = '2099-01-01T00:00:00Z'
             WHERE space_message_id = ? AND conversation_id = ?",
        )
        .bind(&posted.message_id)
        .bind(seat_uuid.to_string())
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(
            turn_updated.rows_affected(),
            1,
            "expected post_to_space_with to seed a collaboration_turns row for master_talk seat"
        );
        sqlx::query("UPDATE sessions SET active_turn_id = 'active-turn-1' WHERE id = ?")
            .bind(seat_uuid)
            .execute(&pool)
            .await
            .unwrap();

        let spaces_overview = crate::collaboration::list_spaces_for_caller(&pool, regular_conv, None)
            .await
            .unwrap();
        let pub_entry = spaces_overview["spaces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["space_id"].as_str() == Some(public_group.space_id.as_str()))
            .unwrap();
        for member in pub_entry["members"].as_array().unwrap() {
            let at = member["activity"]["at"].as_str();
            assert_ne!(at, Some("私密汇报"));
            assert_ne!(at, Some(talk.space_id.as_str()));
            assert_eq!(member["activity"]["state"].as_str(), Some("idle"));
            assert_eq!(member["activity"]["queued"].as_i64(), Some(0));
        }

        // Seat conversation_id inside master_talk must be hidden from list_conversations & list_workspace_conversations.
        let listed = crate::collaboration::list_conversations(
            &pool,
            crate::collaboration::ListConversations {
                caller_id: regular_conv,
                since_days: 7,
                project_id: None,
                workspace_id: None,
                limit: Some(50),
            },
        )
        .await
        .unwrap();
        assert!(listed.iter().any(|c| c.conversation_id == regular_conv));
        assert!(listed.iter().all(|c| c.conversation_id != seat_uuid));

        let ws_convs = crate::collaboration::list_workspace_conversations(&pool, workspace_id)
            .await
            .unwrap();
        assert!(ws_convs.iter().all(|c| c.conversation_id != seat_uuid));

        // Delete master talk: DM binding must remain intact and space purged.
        service.delete_master_talk(&talk.id).await.unwrap();
        let dm_after_delete: Option<String> = sqlx::query_scalar(
            "SELECT conversation_id FROM collaboration_thread_members WHERE thread_id = ? AND member_id = ?",
        )
        .bind(&sup_direct_tid)
        .bind(sup_member_id)
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert_eq!(
            dm_after_delete.as_deref(),
            Some(sup_dm_conv.to_string().as_str())
        );
        let space_remaining: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM collaboration_spaces WHERE id = ?")
                .bind(&talk.space_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(space_remaining, 0);
    }

    #[tokio::test]
    async fn delete_master_talk_rejects_workspace_mismatch_and_archives_without_dm() {
        let pool = setup_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let project_id = Uuid::new_v4();
        let task_id = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();
        let group_origin_conv = Uuid::new_v4();
        let sup_member_id = "sup-nodm-1";
        let origin_space_id = "space-origin-1";

        sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'quant')")
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tasks (id, project_id, title) VALUES (?, ?, 'seed')")
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO workspaces (id, task_id, project_id, branch) VALUES (?, ?, ?, 'main')")
            .bind(workspace_id)
            .bind(task_id)
            .bind(project_id)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO sessions (id, workspace_id, executor, name, agent_id) VALUES (?, ?, 'codex', 'Promoted Sup', 'codex')",
        )
        .bind(group_origin_conv)
        .bind(workspace_id)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collaboration_spaces (id, workspace_id, name, created_at) VALUES (?, ?, '工作群', '2026-12-07T00:00:00Z')",
        )
        .bind(origin_space_id)
        .bind(workspace_id.to_string())
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collaboration_members (id, name, role_id, agent, model, is_supervisor, created_at)
             VALUES (?, 'Promoted Master', 'supervisor', 'codex', 'gpt-5', 1, '2026-12-07T00:00:00Z')",
        )
        .bind(sup_member_id)
        .execute(&pool)
        .await
        .unwrap();
        // Seed Supervisor seated ONLY in a group thread (NO direct DM thread).
        sqlx::query(
            "INSERT INTO collaboration_threads (id, kind, workspace_id, title, created_at)
             VALUES (?, 'group', ?, '工作群', '2026-12-07T00:00:00Z')",
        )
        .bind(origin_space_id)
        .bind(workspace_id.to_string())
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO collaboration_thread_members (thread_id, member_id, conversation_id, joined_at, status)
             VALUES (?, ?, ?, '2026-12-07T00:00:00Z', 'active')",
        )
        .bind(origin_space_id)
        .bind(sup_member_id)
        .bind(group_origin_conv.to_string())
        .execute(&pool)
        .await
        .unwrap();

        let talk = service
            .create_master_talk(CreateMasterTalkRequest {
                workspace_id: workspace_id.to_string(),
                project_id: Some(project_id.to_string()),
                title: Some("无直聊主管专题".to_string()),
            })
            .await
            .unwrap();
        let seat_conv: String = sqlx::query_scalar(
            "SELECT conversation_id FROM collaboration_space_members WHERE space_id = ? AND kind = 'agent' LIMIT 1",
        )
        .bind(&talk.space_id)
        .fetch_one(&pool)
        .await
        .unwrap();

        // Workspace mismatch MUST error and preserve both master_talks registry and collaboration_spaces.
        sqlx::query("UPDATE collaboration_spaces SET workspace_id = ? WHERE id = ?")
            .bind(Uuid::new_v4().to_string())
            .bind(&talk.space_id)
            .execute(&pool)
            .await
            .unwrap();
        let mismatch_err = service.delete_master_talk(&talk.id).await.unwrap_err();
        assert!(
            mismatch_err.message.contains("belongs to workspace"),
            "unexpected error for workspace mismatch: {}",
            mismatch_err.message
        );
        let reg_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM master_talks WHERE id = ?")
            .bind(&talk.id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(reg_exists, 1);

        // Restore matching workspace_id and delete: seat session must be archived (NOT turned into a new DM or identity row).
        sqlx::query("UPDATE collaboration_spaces SET workspace_id = ? WHERE id = ?")
            .bind(workspace_id.to_string())
            .bind(&talk.space_id)
            .execute(&pool)
            .await
            .unwrap();
        service.delete_master_talk(&talk.id).await.unwrap();

        let member_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM collaboration_members")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(member_count, 1, "no duplicate member identity may be spawned");

        let direct_bindings: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM collaboration_thread_members WHERE thread_id LIKE 'direct:%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(direct_bindings, 0, "must not promote deleted master talk seat to DM");

        let seat_status: String = sqlx::query_scalar("SELECT status FROM sessions WHERE id = ?")
            .bind(Uuid::parse_str(&seat_conv).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(seat_status, "archived");
    }

    #[tokio::test]
    async fn purge_collected_space_files_removes_legacy_team_spaces_files_and_dirs() {
        let project_id = format!("test-proj-{}", Uuid::new_v4());
        let space_id = format!("test-space-{}", Uuid::new_v4());
        let legacy_dir = crate::collaboration::legacy_space_collection_dir(&project_id, &space_id);
        std::fs::create_dir_all(&legacy_dir).unwrap();
        let file_path = legacy_dir.join("verdict.md");
        std::fs::write(&file_path, "legacy deliverable").unwrap();
        assert!(file_path.exists());

        crate::collaboration::purge_collected_space_files(
            &space_id,
            &[(project_id.clone(), file_path.to_string_lossy().into_owned())],
            &[project_id],
        )
        .await;

        assert!(!file_path.exists(), "legacy collection file must be deleted");
        assert!(!legacy_dir.exists(), "legacy space collection directory must be deleted");
    }
}
