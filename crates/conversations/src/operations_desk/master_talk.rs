//! Iteration I6 polish: multi-session Master Talks (`ops_desk.master_talk.*`).
//!
//! Each `MasterTalk` wraps an isolated `collaboration_spaces` thread where the
//! workspace's `Master` (`is_supervisor = 1`) is seated with its own per-thread
//! conversation, enabling create / switch / rename / archive / restore / delete
//! without mixing context across topics or polluting the Workspace group sidebar.

use api_types::MasterTalkSummary;
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use super::{
    OperationsDeskError, db_err, normalize_non_empty, normalize_project_id, now_utc_iso,
    sanitize_legacy_prompt_preview,
};
use crate::collaboration::parse_space_envelope_str;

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

async fn hydrate_summary(
    read_pool: &SqlitePool,
    row: MasterTalkRow,
) -> Result<MasterTalkSummary, OperationsDeskError> {
    let message_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM collaboration_space_messages WHERE space_id = ?",
    )
    .bind(&row.space_id)
    .fetch_one(read_pool)
    .await
    .map_err(db_err)?;

    let last_agent_seq: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(seq), 0)
         FROM collaboration_space_messages
         WHERE space_id = ? AND origin = 'agent'",
    )
    .bind(&row.space_id)
    .fetch_one(read_pool)
    .await
    .map_err(db_err)?;

    let latest_envelope: Option<String> = sqlx::query_scalar(
        "SELECT envelope_json
         FROM collaboration_space_messages
         WHERE space_id = ?
         ORDER BY seq DESC
         LIMIT 1",
    )
    .bind(&row.space_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;

    let last_message_preview = latest_envelope.and_then(|raw| {
        let parsed = parse_space_envelope_str(&raw);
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
    });

    Ok(MasterTalkSummary {
        id: row.id,
        workspace_id: row.workspace_id,
        project_id: row.project_id,
        title: row.title,
        space_id: row.space_id,
        archived_at: row.archived_at,
        message_count,
        last_agent_seq,
        last_message_preview,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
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

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(hydrate_summary(read_pool, row).await?);
    }
    Ok(out)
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
        Some(raw) => Some(normalize_project_id(raw)?),
        None => None,
    };
    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "Master 新会话".to_string());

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

    // Best-effort seat the workspace's Supervisor (`Master`) into this isolated talk space.
    let supervisor_seat: Option<MasterSeatRow> = sqlx::query_as(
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
    .map_err(db_err)?;

    if let Some(seat) = supervisor_seat
        && let Ok(conv_uuid) = Uuid::parse_str(seat.conversation_id.trim())
    {
        let _ = crate::collaboration::host_add_space_member_with_options(
            write_pool,
            &space.space_id,
            conv_uuid,
            &seat.name,
            Uuid::new_v4(),
            true,
        )
        .await;
    }

    let id = Uuid::new_v4().to_string();
    let now = now_utc_iso();
    sqlx::query(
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
    .map_err(db_err)?;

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
    hydrate_summary(read_pool, row).await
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
    hydrate_summary(read_pool, row).await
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
    hydrate_summary(read_pool, row).await
}

pub(super) async fn delete_master_talk(
    write_pool: &SqlitePool,
    talk_id: &str,
) -> Result<(), OperationsDeskError> {
    let talk_id = normalize_non_empty(talk_id, "talk_id")?;
    let mut tx = write_pool.begin().await.map_err(db_err)?;
    let space_id: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM master_talks WHERE id = ? LIMIT 1")
            .bind(&talk_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_err)?;

    let space_id = space_id.ok_or_else(|| {
        OperationsDeskError::not_found(format!("master talk '{talk_id}' not found"))
    })?;

    sqlx::query("DELETE FROM master_talks WHERE id = ?")
        .bind(&talk_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM collaboration_space_messages WHERE space_id = ?")
        .bind(&space_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM collaboration_space_members WHERE space_id = ?")
        .bind(&space_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM collaboration_thread_members WHERE thread_id = ?")
        .bind(&space_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM collaboration_threads WHERE id = ?")
        .bind(&space_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM collaboration_spaces WHERE id = ?")
        .bind(&space_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    tx.commit().await.map_err(db_err)?;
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
        assert!(created.archived_at.is_none());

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

        let restored = service.set_master_talk_archived(&created.id, false).await.unwrap();
        assert!(restored.archived_at.is_none());

        service.delete_master_talk(&created.id).await.unwrap();
        let after_delete = service
            .list_master_talks(&workspace_id.to_string(), true)
            .await
            .unwrap();
        assert!(after_delete.is_empty());
    }
}
