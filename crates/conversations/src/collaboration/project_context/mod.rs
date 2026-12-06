use std::collections::{HashMap, HashSet, VecDeque};

use api_types::{
    AssembledContextPreview, ContextLayerPreview, Department, MemberProfileView,
    ProjectContextView, WriteAccess,
};
use sqlx::{Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

use super::*;

/// Reserved stage-discipline context slot for Iteration I6 (`DeskStage`).
/// Passed as `Option<&DeskStageContext>` so I6 populates Layer 2 with zero
/// signature churn on the 5-layer context assembler.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeskStageContext {
    pub stage_key: String,
    pub stage_name: String,
    pub instructions: String,
    pub exit_contract: Vec<String>,
}

/// Partial update payload for `project_contexts`.
#[derive(Debug, Clone, Default)]
pub struct UpsertProjectContext {
    pub project_id: String,
    pub flow_blueprint_ref: Option<Option<String>>,
    pub mounted_domain_packs: Option<Vec<String>>,
    pub constitution_paths: Option<Vec<String>>,
    pub private_rules_md: Option<String>,
    pub isolated_memory_root: Option<Option<String>>,
}

/// Partial update payload for `collaboration_members` ownership & loadout.
#[derive(Debug, Clone, Default)]
pub struct UpdateMemberProfile {
    pub project_id: Option<Option<String>>,
    pub department: Option<Department>,
    pub engine_profile_id: Option<Option<String>>,
    pub mounted_domain_packs: Option<Vec<String>>,
    pub mounted_skills: Option<Vec<String>>,
    pub mounted_mcps: Option<Vec<String>>,
    pub memory_enabled: Option<bool>,
}

/// Inputs to the deterministic 5-layer context assembler.
#[derive(Debug, Clone)]
pub struct FiveLayerContextInput<'a> {
    pub role_persona: Option<&'a str>,
    pub desk_context: Option<&'a DeskStageContext>,
    pub department: Department,
    pub write_access: WriteAccess,
    pub mounted_domain_packs: &'a [String],
    pub domain_pack_summaries: &'a [crate::asset_registry::DomainPackL0L1Summary],
    pub mounted_skills: &'a [String],
    pub mounted_mcps: &'a [String],
    pub project_context: Option<&'a ProjectContextView>,
    pub memory_context: Option<&'a str>,
}

const EMPTY_ALLOWLIST_SENTINEL: &str = "__dimo_empty_mcp_allowlist__";

fn sanitize_string_list(items: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn sanitize_opt_string(value: Option<String>) -> Option<String> {
    value
        .map(|raw| raw.trim().to_string())
        .filter(|trimmed| !trimmed.is_empty())
}

/// Canonicalizes a `project_id`: if it parses as a UUID (any case/format),
/// returns its canonical hyphenated lowercase UUID string; otherwise returns
/// the trimmed non-empty string.
fn normalize_project_id(raw: &str) -> Result<String, CollaborationError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CollaborationError::new(
            "invalid_argument",
            "project_id must not be empty",
        ));
    }
    if let Ok(uuid) = Uuid::parse_str(trimmed) {
        Ok(uuid.to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn normalize_opt_project_id(value: Option<String>) -> Result<Option<String>, CollaborationError> {
    match sanitize_opt_string(value) {
        Some(raw) => Ok(Some(normalize_project_id(&raw)?)),
        None => Ok(None),
    }
}

fn parse_json_string_array(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw)
        .map(sanitize_string_list)
        .unwrap_or_default()
}

/// Combines two optional MCP allowlists monotonically (narrowing only):
/// - If `a` is empty (unrestricted), returns `b`.
/// - If `b` is empty (unrestricted), returns `a`.
/// - If both are non-empty, returns their case-insensitive intersection; if
///   the intersection is empty, returns a sentinel that matches no external
///   MCP server so conflicting parent allowlists fail closed.
fn narrow_mcp_allowlist(current: Vec<String>, parent: &[String]) -> Vec<String> {
    if parent.is_empty() {
        return current;
    }
    if current.is_empty() {
        return parent.to_vec();
    }
    let intersected: Vec<String> = current
        .into_iter()
        .filter(|item| parent.iter().any(|p| p.eq_ignore_ascii_case(item)))
        .collect();
    if intersected.is_empty() {
        vec![EMPTY_ALLOWLIST_SENTINEL.to_string()]
    } else {
        intersected
    }
}

/// Resolves the canonical `project_id` scope string for a workspace:
/// prefers `workspaces.project_id`, then `tasks.project_id`, and falls back to
/// `workspace_id.to_string()` when a standalone workspace has no project row.
pub async fn resolve_project_id_for_workspace(
    pool: &SqlitePool,
    workspace_id: Uuid,
) -> Result<String, CollaborationError> {
    let resolved: Option<Option<Uuid>> = sqlx::query_scalar(
        r#"SELECT COALESCE(w.project_id, t.project_id)
           FROM workspaces w
           LEFT JOIN tasks t ON t.id = w.task_id
           WHERE w.id = ?
           LIMIT 1"#,
    )
    .bind(workspace_id)
    .fetch_optional(pool)
    .await
    .map_err(db)?;
    Ok(resolved.flatten().unwrap_or(workspace_id).to_string())
}

/// Resolves the canonical `project_id` for a thread/space ID (used for Layer 5
/// memory isolation across projects).
pub async fn resolve_project_id_for_thread(
    pool: &SqlitePool,
    thread_id: &str,
) -> Result<Option<String>, CollaborationError> {
    let thread_id = thread_id.trim();
    if thread_id.is_empty() {
        return Ok(None);
    }
    if let Some(member_id) = thread_id.strip_prefix("direct:") {
        let member_project: Option<Option<String>> =
            sqlx::query_scalar("SELECT project_id FROM collaboration_members WHERE id = ? LIMIT 1")
                .bind(member_id)
                .fetch_optional(pool)
                .await
                .map_err(db)?;
        if let Some(pid) = member_project
            .flatten()
            .and_then(|s| normalize_project_id(&s).ok())
        {
            return Ok(Some(pid));
        }
    }
    if let Some(ws_raw) = sqlx::query_scalar::<_, String>(
        "SELECT workspace_id FROM collaboration_spaces WHERE id = ? LIMIT 1",
    )
    .bind(thread_id)
    .fetch_optional(pool)
    .await
    .map_err(db)?
        && let Ok(ws_id) = Uuid::parse_str(ws_raw.trim())
    {
        return Ok(Some(resolve_project_id_for_workspace(pool, ws_id).await?));
    }
    if let Some(conv_raw) = sqlx::query_scalar::<_, String>(
        "SELECT conversation_id FROM collaboration_thread_members WHERE thread_id = ? LIMIT 1",
    )
    .bind(thread_id)
    .fetch_optional(pool)
    .await
    .map_err(db)?
        && let Ok(conv_id) = Uuid::parse_str(conv_raw.trim())
    {
        let ws_id: Option<Uuid> =
            sqlx::query_scalar("SELECT workspace_id FROM sessions WHERE id = ? LIMIT 1")
                .bind(conv_id)
                .fetch_optional(pool)
                .await
                .map_err(db)?;
        if let Some(ws_id) = ws_id {
            return Ok(Some(resolve_project_id_for_workspace(pool, ws_id).await?));
        }
    }
    Ok(None)
}

/// Resolves the canonical `project_id` scope for `conversation_id`.
/// Prefers explicit `collaboration_members.project_id`, falling back to the
/// conversation's `sessions.workspace_id` project resolution.
pub async fn resolve_project_id_for_conversation(
    pool: &SqlitePool,
    conversation_id: Uuid,
) -> Result<Option<String>, CollaborationError> {
    if let Some(binding) = seat_binding(pool, conversation_id).await? {
        let member_project: Option<Option<String>> =
            sqlx::query_scalar("SELECT project_id FROM collaboration_members WHERE id = ? LIMIT 1")
                .bind(&binding.member_id)
                .fetch_optional(pool)
                .await
                .map_err(db)?;
        if let Some(pid) = member_project
            .flatten()
            .and_then(|s| normalize_project_id(&s).ok())
        {
            return Ok(Some(pid));
        }
    }
    let workspace_id: Option<Uuid> =
        sqlx::query_scalar("SELECT workspace_id FROM sessions WHERE id = ? LIMIT 1")
            .bind(conversation_id)
            .fetch_optional(pool)
            .await
            .map_err(db)?;
    match workspace_id {
        Some(ws_id) => Ok(Some(resolve_project_id_for_workspace(pool, ws_id).await?)),
        None => Ok(None),
    }
}

/// Column tuple of the `project_contexts` projection, in `SELECT` order.
type ProjectContextRow = (
    Option<String>,
    String,
    String,
    String,
    Option<String>,
    String,
);

async fn load_project_context_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    project_id: &str,
) -> Result<ProjectContextView, CollaborationError> {
    let row = sqlx::query_as::<_, ProjectContextRow>(
        r#"SELECT flow_blueprint_ref,
                  mounted_domain_packs_json,
                  constitution_paths_json,
                  private_rules_md,
                  isolated_memory_root,
                  updated_at
           FROM project_contexts
           WHERE project_id = ?
           LIMIT 1"#,
    )
    .bind(project_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(db)?;

    Ok(project_context_from_row(project_id, row))
}

fn project_context_from_row(
    project_id: &str,
    row: Option<ProjectContextRow>,
) -> ProjectContextView {
    match row {
        Some((
            flow_blueprint_ref,
            mounted_domain_packs_json,
            constitution_paths_json,
            private_rules_md,
            isolated_memory_root,
            updated_at,
        )) => ProjectContextView {
            project_id: project_id.to_string(),
            flow_blueprint_ref: sanitize_opt_string(flow_blueprint_ref),
            mounted_domain_packs: parse_json_string_array(&mounted_domain_packs_json),
            constitution_paths: parse_json_string_array(&constitution_paths_json),
            private_rules_md,
            isolated_memory_root: sanitize_opt_string(isolated_memory_root),
            updated_at: Some(updated_at),
        },
        None => ProjectContextView {
            project_id: project_id.to_string(),
            flow_blueprint_ref: None,
            mounted_domain_packs: Vec::new(),
            constitution_paths: Vec::new(),
            private_rules_md: String::new(),
            isolated_memory_root: None,
            updated_at: None,
        },
    }
}

/// Loads `ProjectContextView` for `project_id`, returning an empty default view
/// when no row has been configured yet.
pub async fn load_project_context(
    pool: &SqlitePool,
    project_id: &str,
) -> Result<ProjectContextView, CollaborationError> {
    let project_id = normalize_project_id(project_id)?;
    let row = sqlx::query_as::<_, ProjectContextRow>(
        r#"SELECT flow_blueprint_ref,
                  mounted_domain_packs_json,
                  constitution_paths_json,
                  private_rules_md,
                  isolated_memory_root,
                  updated_at
           FROM project_contexts
           WHERE project_id = ?
           LIMIT 1"#,
    )
    .bind(&project_id)
    .fetch_optional(pool)
    .await
    .map_err(db)?;

    Ok(project_context_from_row(&project_id, row))
}

/// Atomically upserts `project_contexts` inside a single SQLite transaction and
/// invalidates space prompt injection flags for all conversations scoped to
/// that project so the next turn picks up changes immediately.
pub async fn upsert_project_context(
    pool: &SqlitePool,
    input: UpsertProjectContext,
) -> Result<ProjectContextView, CollaborationError> {
    let project_id = normalize_project_id(&input.project_id)?;
    let mut tx = pool.begin().await.map_err(db)?;
    let existing = load_project_context_in_tx(&mut tx, &project_id).await?;

    let flow_blueprint_ref = match input.flow_blueprint_ref {
        Some(v) => sanitize_opt_string(v),
        None => existing.flow_blueprint_ref,
    };
    let mounted_domain_packs = match input.mounted_domain_packs {
        Some(v) => sanitize_string_list(v),
        None => existing.mounted_domain_packs,
    };
    let constitution_paths = match input.constitution_paths {
        Some(v) => sanitize_string_list(v),
        None => existing.constitution_paths,
    };
    let private_rules_md = match input.private_rules_md {
        Some(v) => v.trim().to_string(),
        None => existing.private_rules_md,
    };
    let isolated_memory_root = match input.isolated_memory_root {
        Some(v) => sanitize_opt_string(v),
        None => existing.isolated_memory_root,
    };

    let packs_json = serde_json::to_string(&mounted_domain_packs)
        .map_err(|e| CollaborationError::new("internal", e.to_string()))?;
    let paths_json = serde_json::to_string(&constitution_paths)
        .map_err(|e| CollaborationError::new("internal", e.to_string()))?;
    let stamp = now_stamp();

    sqlx::query(
        r#"INSERT INTO project_contexts (
               project_id,
               flow_blueprint_ref,
               mounted_domain_packs_json,
               constitution_paths_json,
               private_rules_md,
               isolated_memory_root,
               updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id) DO UPDATE SET
               flow_blueprint_ref = excluded.flow_blueprint_ref,
               mounted_domain_packs_json = excluded.mounted_domain_packs_json,
               constitution_paths_json = excluded.constitution_paths_json,
               private_rules_md = excluded.private_rules_md,
               isolated_memory_root = excluded.isolated_memory_root,
               updated_at = excluded.updated_at"#,
    )
    .bind(&project_id)
    .bind(flow_blueprint_ref.as_deref())
    .bind(&packs_json)
    .bind(&paths_json)
    .bind(&private_rules_md)
    .bind(isolated_memory_root.as_deref())
    .bind(&stamp)
    .execute(&mut *tx)
    .await
    .map_err(db)?;

    invalidate_project_prompt_injections_in_tx(&mut tx, &project_id).await?;
    let saved = load_project_context_in_tx(&mut tx, &project_id).await?;
    tx.commit().await.map_err(db)?;
    Ok(saved)
}

async fn invalidate_project_prompt_injections_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    project_id: &str,
) -> Result<(), CollaborationError> {
    let member_convs: Vec<String> = sqlx::query_scalar(
        r#"SELECT DISTINCT tm.conversation_id
           FROM collaboration_thread_members tm
           JOIN collaboration_members m ON m.id = tm.member_id
           WHERE m.project_id = ?"#,
    )
    .bind(project_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(db)?;

    let mut conv_ids: HashSet<Uuid> = member_convs
        .into_iter()
        .filter_map(|raw| Uuid::parse_str(raw.trim()).ok())
        .collect();

    if let Ok(project_uuid) = Uuid::parse_str(project_id) {
        let workspace_convs: Vec<Uuid> = sqlx::query_scalar(
            r#"SELECT DISTINCT s.id
               FROM sessions s
               LEFT JOIN workspaces w ON w.id = s.workspace_id
               LEFT JOIN tasks t ON t.id = w.task_id
               WHERE s.workspace_id = ?
                  OR w.project_id = ?
                  OR t.project_id = ?"#,
        )
        .bind(project_uuid)
        .bind(project_uuid)
        .bind(project_uuid)
        .fetch_all(&mut **tx)
        .await
        .map_err(db)?;
        conv_ids.extend(workspace_convs);
    }

    for cid in conv_ids {
        sqlx::query("DELETE FROM collaboration_space_prompt_injections WHERE conversation_id = ?")
            .bind(cid.to_string())
            .execute(&mut **tx)
            .await
            .map_err(db)?;
    }
    Ok(())
}

async fn invalidate_member_prompt_injections_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    member_id: &str,
) -> Result<(), CollaborationError> {
    let conv_rows: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT conversation_id FROM collaboration_thread_members WHERE member_id = ?",
    )
    .bind(member_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(db)?;
    for raw in conv_rows {
        if let Ok(cid) = Uuid::parse_str(raw.trim()) {
            sqlx::query(
                "DELETE FROM collaboration_space_prompt_injections WHERE conversation_id = ?",
            )
            .bind(cid.to_string())
            .execute(&mut **tx)
            .await
            .map_err(db)?;
        }
    }
    Ok(())
}

/// Invalidates Space prompt-injection caches for every conversation bound to `member_id`.
pub async fn invalidate_member_prompt_injections(
    pool: &SqlitePool,
    member_id: &str,
) -> Result<(), CollaborationError> {
    let mut tx = pool.begin().await.map_err(db)?;
    invalidate_member_prompt_injections_in_tx(&mut tx, member_id).await?;
    tx.commit().await.map_err(db)?;
    Ok(())
}

fn member_profile_from_row(
    member_id: &str,
    row: (
        Option<String>,
        String,
        String,
        Option<String>,
        String,
        String,
        String,
        i64,
    ),
) -> MemberProfileView {
    let (
        project_id,
        department_raw,
        write_access_raw,
        engine_profile_id,
        mounted_domain_packs_json,
        mounted_skills_json,
        mounted_mcps_json,
        memory_enabled_int,
    ) = row;
    let department = Department::parse(&department_raw).unwrap_or(Department::Custom);
    // Fail closed if an unrecognized write_access somehow exists in storage.
    let write_access = WriteAccess::parse(&write_access_raw).unwrap_or(WriteAccess::ReadOnly);

    MemberProfileView {
        member_id: member_id.to_string(),
        project_id: project_id.and_then(|s| normalize_project_id(&s).ok()),
        department,
        write_access,
        engine_profile_id: sanitize_opt_string(engine_profile_id),
        mounted_domain_packs: parse_json_string_array(&mounted_domain_packs_json),
        mounted_skills: parse_json_string_array(&mounted_skills_json),
        mounted_mcps: parse_json_string_array(&mounted_mcps_json),
        memory_enabled: memory_enabled_int != 0,
    }
}

async fn load_member_profile_in_tx(
    tx: &mut Transaction<'_, Sqlite>,
    member_id: &str,
) -> Result<MemberProfileView, CollaborationError> {
    let row = sqlx::query_as::<
        _,
        (
            Option<String>,
            String,
            String,
            Option<String>,
            String,
            String,
            String,
            i64,
        ),
    >(
        r#"SELECT project_id,
                  department,
                  write_access,
                  engine_profile_id,
                  mounted_domain_packs_json,
                  mounted_skills_json,
                  mounted_mcps_json,
                  memory_enabled
           FROM collaboration_members
           WHERE id = ?
           LIMIT 1"#,
    )
    .bind(member_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(db)?;

    let Some(row) = row else {
        return Err(CollaborationError::new("not_found", "member was not found"));
    };
    Ok(member_profile_from_row(member_id, row))
}

/// Loads ownership, department, write_access, engine profile slot, memory toggle,
/// and mounted loadout for `member_id`.
pub async fn load_member_profile(
    pool: &SqlitePool,
    member_id: &str,
) -> Result<MemberProfileView, CollaborationError> {
    let row = sqlx::query_as::<
        _,
        (
            Option<String>,
            String,
            String,
            Option<String>,
            String,
            String,
            String,
            i64,
        ),
    >(
        r#"SELECT project_id,
                  department,
                  write_access,
                  engine_profile_id,
                  mounted_domain_packs_json,
                  mounted_skills_json,
                  mounted_mcps_json,
                  memory_enabled
           FROM collaboration_members
           WHERE id = ?
           LIMIT 1"#,
    )
    .bind(member_id)
    .fetch_optional(pool)
    .await
    .map_err(db)?;

    let Some(row) = row else {
        return Err(CollaborationError::new("not_found", "member was not found"));
    };
    Ok(member_profile_from_row(member_id, row))
}

/// Returns whether Layer 5 memory injection is enabled for the collaboration
/// member bound to `conversation_id` (defaults to `true` when unbound).
pub async fn member_memory_enabled_for_conversation(
    pool: &SqlitePool,
    conversation_id: Uuid,
) -> Result<bool, CollaborationError> {
    let enabled: Option<i64> = sqlx::query_scalar(
        r#"SELECT m.memory_enabled
           FROM collaboration_thread_members tm
           JOIN collaboration_members m ON m.id = tm.member_id
           WHERE tm.conversation_id = ?
           ORDER BY tm.joined_at ASC
           LIMIT 1"#,
    )
    .bind(conversation_id.to_string())
    .fetch_optional(pool)
    .await
    .map_err(db)?;
    Ok(enabled.map(|v| v != 0).unwrap_or(true))
}

/// Loads the effective member profile for `conversation_id`, performing a
/// cycle-safe BFS across `conversation_relations` ancestors (depth <= 16) so
/// delegated child conversations inherit BOTH `WriteAccess::ReadOnly` AND any
/// parent `mounted_mcps` allowlist restrictions (narrowing monotonically).
pub async fn load_conversation_member_profile(
    pool: &SqlitePool,
    conversation_id: Uuid,
) -> Result<Option<MemberProfileView>, CollaborationError> {
    let mut visited = HashSet::new();
    let mut queue = VecDeque::from([(conversation_id, 0_usize)]);
    let mut primary_profile: Option<MemberProfileView> = None;
    let mut inherited_read_only = false;
    let mut effective_mcps: Vec<String> = Vec::new();

    while let Some((current, depth)) = queue.pop_front() {
        if depth > 16 || !visited.insert(current) {
            continue;
        }
        if let Some(binding) = seat_binding(pool, current).await? {
            let profile = load_member_profile(pool, &binding.member_id).await?;
            if profile.write_access.is_read_only() {
                inherited_read_only = true;
            }
            effective_mcps = narrow_mcp_allowlist(effective_mcps, &profile.mounted_mcps);
            if primary_profile.is_none() {
                primary_profile = Some(profile);
            }
        }
        let parent_rows: Vec<String> = sqlx::query_scalar(
            "SELECT parent_conversation_id FROM conversation_relations
             WHERE child_conversation_id = ?",
        )
        .bind(current.to_string())
        .fetch_all(pool)
        .await
        .map_err(db)?;
        for parent_raw in parent_rows {
            if let Ok(parent_id) = Uuid::parse_str(parent_raw.trim())
                && !visited.contains(&parent_id)
            {
                queue.push_back((parent_id, depth + 1));
            }
        }
    }

    let Some(mut profile) = primary_profile else {
        return Ok(None);
    };
    if inherited_read_only {
        profile.write_access = WriteAccess::ReadOnly;
    }
    profile.mounted_mcps = effective_mcps;
    Ok(Some(profile))
}

/// Atomically updates `collaboration_members` profile fields and (optionally)
/// `write_access` in a single SQLite transaction, invalidating prompt injection
/// caches for the member's conversations before committing.
pub async fn update_member_profile_with_write_access(
    pool: &SqlitePool,
    member_id: &str,
    patch: UpdateMemberProfile,
    next_write_access: Option<WriteAccess>,
) -> Result<MemberProfileView, CollaborationError> {
    let mut tx = pool.begin().await.map_err(db)?;
    let existing = load_member_profile_in_tx(&mut tx, member_id).await?;

    let project_id = match patch.project_id {
        Some(v) => normalize_opt_project_id(v)?,
        None => existing.project_id,
    };
    let department = patch.department.unwrap_or(existing.department);
    let write_access = next_write_access.unwrap_or(existing.write_access);
    let engine_profile_id = match patch.engine_profile_id {
        Some(v) => sanitize_opt_string(v),
        None => existing.engine_profile_id,
    };
    let mounted_domain_packs = match patch.mounted_domain_packs {
        Some(v) => sanitize_string_list(v),
        None => existing.mounted_domain_packs,
    };
    let mounted_skills = match patch.mounted_skills {
        Some(v) => sanitize_string_list(v),
        None => existing.mounted_skills,
    };
    let mounted_mcps = match patch.mounted_mcps {
        Some(v) => sanitize_string_list(v),
        None => existing.mounted_mcps,
    };
    let memory_enabled = patch.memory_enabled.unwrap_or(existing.memory_enabled);

    let domain_packs_json = serde_json::to_string(&mounted_domain_packs)
        .map_err(|e| CollaborationError::new("internal", e.to_string()))?;
    let skills_json = serde_json::to_string(&mounted_skills)
        .map_err(|e| CollaborationError::new("internal", e.to_string()))?;
    let mcps_json = serde_json::to_string(&mounted_mcps)
        .map_err(|e| CollaborationError::new("internal", e.to_string()))?;

    sqlx::query(
        r#"UPDATE collaboration_members
           SET write_access = ?,
               project_id = ?,
               department = ?,
               engine_profile_id = ?,
               mounted_domain_packs_json = ?,
               mounted_skills_json = ?,
               mounted_mcps_json = ?,
               memory_enabled = ?
           WHERE id = ?"#,
    )
    .bind(write_access.as_str())
    .bind(project_id.as_deref())
    .bind(department.as_str())
    .bind(engine_profile_id.as_deref())
    .bind(&domain_packs_json)
    .bind(&skills_json)
    .bind(&mcps_json)
    .bind(if memory_enabled { 1_i64 } else { 0_i64 })
    .bind(member_id)
    .execute(&mut *tx)
    .await
    .map_err(db)?;

    if write_access == WriteAccess::ReadOnly {
        sqlx::query(
            "UPDATE work_item_assignments
             SET write_access = 'read_only', updated_at = datetime('now', 'subsec')
             WHERE member_id = ?
               AND claim_state != 'released'
               AND write_access != 'read_only'",
        )
        .bind(member_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    }
    if let Some(ref bound_project_id) = project_id {
        // Rebinding a Bot to a specific project immediately releases any active
        // assignments on work items belonging to other projects.
        sqlx::query(
            "UPDATE work_item_assignments
             SET claim_state = 'released', updated_at = datetime('now', 'subsec')
             WHERE member_id = ?
               AND claim_state != 'released'
               AND work_item_id IN (SELECT id FROM work_items WHERE project_id != ?)",
        )
        .bind(member_id)
        .bind(bound_project_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    }

    invalidate_member_prompt_injections_in_tx(&mut tx, member_id).await?;
    let updated = load_member_profile_in_tx(&mut tx, member_id).await?;
    tx.commit().await.map_err(db)?;
    Ok(updated)
}

/// Updates ownership, department, engine profile slot, and mounted skills/MCPs
/// for `member_id` atomically without altering `write_access`.
pub async fn update_member_profile(
    pool: &SqlitePool,
    member_id: &str,
    patch: UpdateMemberProfile,
) -> Result<MemberProfileView, CollaborationError> {
    update_member_profile_with_write_access(pool, member_id, patch, None).await
}

fn format_layer_2_desk_stage(desk: &DeskStageContext) -> String {
    let mut lines = Vec::new();
    let title = if desk.stage_name.trim().is_empty() {
        desk.stage_key.trim().to_string()
    } else {
        format!("{} ({})", desk.stage_name.trim(), desk.stage_key.trim())
    };
    lines.push(format!("- 当前阶段：{title}"));
    if !desk.instructions.trim().is_empty() {
        lines.push(desk.instructions.trim().to_string());
    }
    let exit_items: Vec<&str> = desk
        .exit_contract
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if !exit_items.is_empty() {
        lines.push(format!("- 出口门禁交付物：{}", exit_items.join("；")));
    }
    lines.join("\n")
}

/// Conservative agent-agnostic token estimator used by host-side context previews.
/// Counts CJK / non-ASCII runes at ~1.5 chars/token and ASCII characters at ~4 chars/token.
pub fn estimate_tokens(text: &str) -> u32 {
    if text.is_empty() {
        return 0;
    }
    let mut ascii_chars: usize = 0;
    let mut non_ascii_chars: usize = 0;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_chars += 1;
        } else {
            non_ascii_chars += 1;
        }
    }
    let ascii_tokens = ascii_chars.div_ceil(4);
    let non_ascii_tokens = (non_ascii_chars * 2).div_ceil(3);
    (ascii_tokens + non_ascii_tokens).min(u32::MAX as usize) as u32
}

fn merge_domain_packs(member_packs: &[String], project_packs: &[String]) -> Vec<String> {
    let mut merged = Vec::new();
    for item in member_packs.iter().chain(project_packs.iter()) {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !merged.iter().any(|existing: &String| existing == trimmed) {
            merged.push(trimmed.to_string());
        }
    }
    merged
}

fn format_layer_3_loadout(
    department: Department,
    write_access: WriteAccess,
    mounted_domain_packs: &[String],
    domain_pack_summaries: &[crate::asset_registry::DomainPackL0L1Summary],
    mounted_skills: &[String],
    mounted_mcps: &[String],
) -> String {
    let has_custom_signal = department != Department::Custom
        || write_access.is_read_only()
        || !mounted_domain_packs.is_empty()
        || !domain_pack_summaries.is_empty()
        || !mounted_skills.is_empty()
        || !mounted_mcps.is_empty();
    if !has_custom_signal {
        return String::new();
    }
    let mut lines = Vec::new();
    if department != Department::Custom {
        lines.push(format!("- 所属职能（Department）：{}", department.as_str()));
    }
    if write_access.is_read_only() {
        lines.push(
            "- 写入权限（WriteAccess）：read_only（底层只读硬锁已开启；严禁尝试修改/删除文件、执行写命令或越权委派）"
                .to_string(),
        );
    } else {
        lines.push(format!(
            "- 写入权限（WriteAccess）：{}",
            write_access.as_str()
        ));
    }
    if !domain_pack_summaries.is_empty() {
        lines.push("- 挂载领域包（DomainPack · L0/L1 渐进披露索引，按需查详细清单）：".to_string());
        for pack in domain_pack_summaries {
            let mut parts = vec![format!(
                "{}（{}）：{}",
                pack.title, pack.id, pack.summary_l0
            )];
            if let Some(trigger) = pack
                .trigger_hint_l1
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                parts.push(format!("适用条件：{trigger}"));
            }
            if !pack.skill_refs.is_empty() {
                parts.push(format!("关联技能：{}", pack.skill_refs.join(", ")));
            }
            if !pack.mcp_tags.is_empty() {
                parts.push(format!("MCP标签：{}", pack.mcp_tags.join(", ")));
            }
            if pack.checklist_count > 0 {
                parts.push(format!("核查项：{} 条", pack.checklist_count));
            }
            lines.push(format!("  * {}", parts.join(" | ")));
        }
    } else if !mounted_domain_packs.is_empty() {
        lines.push(format!(
            "- 挂载领域包（DomainPack）：{}",
            mounted_domain_packs.join(", ")
        ));
    }
    if !mounted_skills.is_empty() {
        lines.push(format!(
            "- 挂载技能（Skill）：{}",
            mounted_skills.join(", ")
        ));
    }
    if !mounted_mcps.is_empty() {
        let visible: Vec<&str> = mounted_mcps
            .iter()
            .map(String::as_str)
            .filter(|s| *s != EMPTY_ALLOWLIST_SENTINEL)
            .collect();
        if visible.is_empty() {
            lines.push(
                "- 允许 MCP 集合（MCP Allowlist）：无（父级与当前白名单交集为空，已闭锁全部外部 MCP）"
                    .to_string(),
            );
        } else {
            lines.push(format!(
                "- 允许 MCP 集合（MCP Allowlist）：{}",
                visible.join(", ")
            ));
        }
    }
    lines.join("\n")
}

fn format_layer_4_project_context(ctx: &ProjectContextView) -> String {
    let has_content = !ctx.constitution_paths.is_empty()
        || !ctx.private_rules_md.trim().is_empty()
        || ctx
            .isolated_memory_root
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
    if !has_content {
        return String::new();
    }
    let mut lines = Vec::new();
    lines.push(format!("- 项目作用域（project_id）：{}", ctx.project_id));
    if !ctx.constitution_paths.is_empty() {
        lines.push(format!(
            "- 必读宪法/文档路径：{}",
            ctx.constitution_paths.join(", ")
        ));
    }
    if let Some(root) = ctx
        .isolated_memory_root
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        lines.push(format!("- 项目记忆目录提示（预留）：{root}"));
    }
    if !ctx.private_rules_md.trim().is_empty() {
        lines.push(format!("- 项目私有红线：\n{}", ctx.private_rules_md.trim()));
    }
    lines.join("\n")
}

/// Deterministic 5-layer context assembler (Layer 1 Role -> Layer 2 DeskStage ->
/// Layer 3 Loadout -> Layer 4 ProjectContext -> Layer 5 Memory).
///
/// Backward compatibility: when Layers 2, 3, and 4 are all empty, the assembled
/// prompt preserves the legacy plain format (Layer 1 + Layer 5) with zero extra
/// headings so existing Bots and tests behave identically.
pub fn assemble_five_layer_context(
    input: FiveLayerContextInput<'_>,
) -> (Vec<ContextLayerPreview>, String) {
    let layer1_content = input
        .role_persona
        .map(str::trim)
        .unwrap_or_default()
        .to_string();
    let layer2_content = input
        .desk_context
        .map(format_layer_2_desk_stage)
        .unwrap_or_default();
    let layer3_content = format_layer_3_loadout(
        input.department,
        input.write_access,
        input.mounted_domain_packs,
        input.domain_pack_summaries,
        input.mounted_skills,
        input.mounted_mcps,
    );
    let layer4_content = input
        .project_context
        .map(format_layer_4_project_context)
        .unwrap_or_default();
    let layer5_content = input
        .memory_context
        .map(str::trim)
        .unwrap_or_default()
        .to_string();

    let make_layer =
        |layer: u8, key: &str, title: &str, content: &str, exportable: bool| ContextLayerPreview {
            layer,
            key: key.to_string(),
            title: title.to_string(),
            content: content.to_string(),
            exportable,
            char_count: content.chars().count().min(u32::MAX as usize) as u32,
            estimated_tokens: estimate_tokens(content),
        };

    let layers = vec![
        make_layer(
            1,
            "role",
            "Layer 1 · 岗位职责 (Role)",
            &layer1_content,
            true,
        ),
        make_layer(
            2,
            "desk_stage",
            "Layer 2 · 阶段纪律 (DeskStage)",
            &layer2_content,
            true,
        ),
        make_layer(
            3,
            "loadout",
            "Layer 3 · 岗位装备与权限 (Loadout)",
            &layer3_content,
            true,
        ),
        make_layer(
            4,
            "project_context",
            "Layer 4 · 项目私有上下文 (ProjectContext)",
            &layer4_content,
            false,
        ),
        make_layer(
            5,
            "memory",
            "Layer 5 · 项目动态记忆 (Memory)",
            &layer5_content,
            false,
        ),
    ];

    let structured =
        !layer2_content.is_empty() || !layer3_content.is_empty() || !layer4_content.is_empty();
    let assembled = if !structured {
        let mut plain = Vec::new();
        if !layer1_content.is_empty() {
            plain.push(layer1_content);
        }
        if !layer5_content.is_empty() {
            plain.push(layer5_content);
        }
        plain.join("\n\n")
    } else {
        let mut blocks = Vec::new();
        for layer in &layers {
            if layer.content.is_empty() {
                continue;
            }
            let tag = if layer.exportable {
                format!("[{}]", layer.title)
            } else if layer.layer == 4 {
                format!("[{} · 严禁导出]", layer.title)
            } else {
                format!("[{}]", layer.title)
            };
            blocks.push(format!("{tag}\n{}", layer.content));
        }
        blocks.join("\n\n")
    };

    (layers, assembled)
}

/// Assembles Layers 1..4 (and optionally Layer 5) for a live conversation turn.
pub async fn assemble_conversation_prompt_layers(
    pool: &SqlitePool,
    conversation_id: Uuid,
    role_persona: Option<&str>,
    desk_context: Option<&DeskStageContext>,
    memory_context: Option<&str>,
) -> Result<Option<String>, CollaborationError> {
    let profile = load_conversation_member_profile(pool, conversation_id).await?;
    let effective_write_access = match &profile {
        Some(p) => p.write_access,
        None => member_write_access_for_conversation(pool, conversation_id).await?,
    };
    let project_id = resolve_project_id_for_conversation(pool, conversation_id).await?;
    let project_context = match project_id.as_deref() {
        Some(pid) => Some(load_project_context(pool, pid).await?),
        None => None,
    };

    let (department, member_domain_packs, mounted_skills, mounted_mcps) = match &profile {
        Some(p) => (
            p.department,
            p.mounted_domain_packs.as_slice(),
            p.mounted_skills.as_slice(),
            p.mounted_mcps.as_slice(),
        ),
        None => (Department::Custom, &[][..], &[][..], &[][..]),
    };
    let project_domain_packs = project_context
        .as_ref()
        .map(|ctx| ctx.mounted_domain_packs.as_slice())
        .unwrap_or(&[]);
    let merged_domain_packs = merge_domain_packs(member_domain_packs, project_domain_packs);
    let domain_pack_summaries =
        crate::asset_registry::resolve_domain_pack_summaries(pool, &merged_domain_packs)
            .await
            .unwrap_or_default();
    let active_domain_pack_ids: Vec<String> =
        domain_pack_summaries.iter().map(|s| s.id.clone()).collect();

    let (_, assembled) = assemble_five_layer_context(FiveLayerContextInput {
        role_persona,
        desk_context,
        department,
        write_access: effective_write_access,
        mounted_domain_packs: &active_domain_pack_ids,
        domain_pack_summaries: &domain_pack_summaries,
        mounted_skills,
        mounted_mcps,
        project_context: project_context.as_ref(),
        memory_context,
    });
    Ok((!assembled.trim().is_empty()).then_some(assembled))
}

/// Builds a complete 5-layer preview for the UI (`collaboration.member.previewContext`).
/// Uses the same project resolution precedence as runtime (`member.project_id` ->
/// `conversation_id` -> `workspace_id`).
pub async fn preview_member_five_layer_context(
    pool: &SqlitePool,
    member_id: &str,
    conversation_id: Option<Uuid>,
    workspace_id: Option<Uuid>,
) -> Result<AssembledContextPreview, CollaborationError> {
    let profile = load_member_profile(pool, member_id).await?;

    let resolved_conv = match conversation_id {
        Some(cid) => Some(cid),
        None => {
            let direct_tid = db::models::collaboration_identity::direct_thread_id(member_id);
            let raw: Option<String> = sqlx::query_scalar(
                r#"SELECT conversation_id FROM collaboration_thread_members
                   WHERE member_id = ?
                   ORDER BY CASE WHEN thread_id = ? THEN 0 ELSE 1 END, joined_at ASC
                   LIMIT 1"#,
            )
            .bind(member_id)
            .bind(&direct_tid)
            .fetch_optional(pool)
            .await
            .map_err(db)?;
            raw.and_then(|s| Uuid::parse_str(s.trim()).ok())
        }
    };

    let effective_write_access = match resolved_conv {
        Some(cid) => {
            let conv_access = member_write_access_for_conversation(pool, cid).await?;
            if conv_access.is_read_only() {
                WriteAccess::ReadOnly
            } else {
                profile.write_access
            }
        }
        None => profile.write_access,
    };

    let project_id = if let Some(ref pid) = profile.project_id {
        Some(pid.clone())
    } else if let Some(cid) = resolved_conv {
        match resolve_project_id_for_conversation(pool, cid).await? {
            Some(pid) => Some(pid),
            None => match workspace_id {
                Some(ws_id) => Some(resolve_project_id_for_workspace(pool, ws_id).await?),
                None => None,
            },
        }
    } else if let Some(ws_id) = workspace_id {
        Some(resolve_project_id_for_workspace(pool, ws_id).await?)
    } else {
        None
    };

    let project_context = match project_id.as_deref() {
        Some(pid) => Some(load_project_context(pool, pid).await?),
        None => None,
    };

    let role_persona = if let Some(cid) = resolved_conv {
        let from_conv: Option<String> = sqlx::query_scalar(
            "SELECT persona_prompt FROM conversation_personas WHERE conversation_id = ? LIMIT 1",
        )
        .bind(cid.to_string())
        .fetch_optional(pool)
        .await
        .map_err(db)?
        .filter(|s: &String| !s.trim().is_empty());
        if from_conv.is_some() {
            from_conv
        } else {
            load_member_session_config(pool, member_id)
                .await?
                .and_then(|cfg| cfg.persona_prompt)
        }
    } else {
        load_member_session_config(pool, member_id)
            .await?
            .and_then(|cfg| cfg.persona_prompt)
    };

    let memory_context = if !profile.memory_enabled {
        None
    } else {
        match resolved_conv {
            Some(cid) => {
                let limit = member_activity_limit();
                if limit > 0 {
                    crate::member_memory::memory_context_text(pool, cid, None, limit).await?
                } else {
                    None
                }
            }
            None => None,
        }
    };

    let project_domain_packs = project_context
        .as_ref()
        .map(|ctx| ctx.mounted_domain_packs.as_slice())
        .unwrap_or(&[]);
    let merged_domain_packs =
        merge_domain_packs(&profile.mounted_domain_packs, project_domain_packs);
    let domain_pack_summaries =
        crate::asset_registry::resolve_domain_pack_summaries(pool, &merged_domain_packs)
            .await
            .unwrap_or_default();
    let active_domain_pack_ids: Vec<String> =
        domain_pack_summaries.iter().map(|s| s.id.clone()).collect();

    let (layers, assembled_prompt) = assemble_five_layer_context(FiveLayerContextInput {
        role_persona: role_persona.as_deref(),
        desk_context: None,
        department: profile.department,
        write_access: effective_write_access,
        mounted_domain_packs: &active_domain_pack_ids,
        domain_pack_summaries: &domain_pack_summaries,
        mounted_skills: &profile.mounted_skills,
        mounted_mcps: &profile.mounted_mcps,
        project_context: project_context.as_ref(),
        memory_context: memory_context.as_deref(),
    });

    let total_char_count = assembled_prompt.chars().count().min(u32::MAX as usize) as u32;
    let total_estimated_tokens = estimate_tokens(&assembled_prompt);

    Ok(AssembledContextPreview {
        member_id: member_id.to_string(),
        project_id,
        department: profile.department,
        write_access: effective_write_access,
        layers,
        assembled_prompt,
        total_char_count,
        total_estimated_tokens,
    })
}

/// Helper used by `member_memory` to filter out activity/facts originating from
/// a different project than `current_project_id`.
pub(crate) async fn thread_belongs_to_other_project(
    pool: &SqlitePool,
    current_project_id: &str,
    thread_id: &str,
    cache: &mut HashMap<String, Option<String>>,
) -> Result<bool, CollaborationError> {
    if !cache.contains_key(thread_id) {
        let resolved = resolve_project_id_for_thread(pool, thread_id).await?;
        cache.insert(thread_id.to_string(), resolved);
    }
    Ok(cache
        .get(thread_id)
        .and_then(Option::as_deref)
        .is_some_and(|other| other != current_project_id))
}

/// Pool-backed collaboration service for `ProjectContext`, `MemberProfile`,
/// and 5-layer context previews so host adapters avoid direct pool access.
#[derive(Clone)]
pub struct ProjectContextService {
    pool: SqlitePool,
}

impl ProjectContextService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn load_member_profile(
        &self,
        member_id: &str,
    ) -> Result<MemberProfileView, CollaborationError> {
        load_member_profile(&self.pool, member_id).await
    }

    pub async fn update_member_profile_with_write_access(
        &self,
        member_id: &str,
        patch: UpdateMemberProfile,
        next_write_access: Option<WriteAccess>,
    ) -> Result<MemberProfileView, CollaborationError> {
        update_member_profile_with_write_access(&self.pool, member_id, patch, next_write_access)
            .await
    }

    pub async fn disconnect_member_live_connections(
        &self,
        runtime: &agents::runtime::AgentRuntime,
        member_id: &str,
    ) {
        disconnect_member_live_connections_with_runtime(&self.pool, runtime, member_id).await;
    }

    pub async fn resolve_project_id_for_workspace(
        &self,
        workspace_id: Uuid,
    ) -> Result<String, CollaborationError> {
        resolve_project_id_for_workspace(&self.pool, workspace_id).await
    }

    pub async fn resolve_project_id_for_conversation(
        &self,
        conversation_id: Uuid,
    ) -> Result<Option<String>, CollaborationError> {
        resolve_project_id_for_conversation(&self.pool, conversation_id).await
    }

    pub async fn load_project_context(
        &self,
        project_id: &str,
    ) -> Result<ProjectContextView, CollaborationError> {
        load_project_context(&self.pool, project_id).await
    }

    pub async fn upsert_project_context(
        &self,
        input: UpsertProjectContext,
    ) -> Result<ProjectContextView, CollaborationError> {
        upsert_project_context(&self.pool, input).await
    }

    pub async fn preview_member_five_layer_context(
        &self,
        member_id: &str,
        conversation_id: Option<Uuid>,
        workspace_id: Option<Uuid>,
    ) -> Result<AssembledContextPreview, CollaborationError> {
        preview_member_five_layer_context(&self.pool, member_id, conversation_id, workspace_id)
            .await
    }
}

#[cfg(test)]
mod tests;
