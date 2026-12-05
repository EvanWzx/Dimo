-- Iteration I4: OperationsDesk data layer (`work_items`, `work_item_assignments`, `work_item_artifacts`).
-- Additive migration only; never mutates previously applied migrations.

CREATE TABLE IF NOT EXISTS work_items (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    -- Reserved nullable FK for Iteration I6 (`DeskStage` lanes); NULL in I4.
    desk_stage_id TEXT,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'queued' CHECK (
        status IN (
            'queued',
            'active',
            'pending_approval',
            'changes_requested',
            'completed',
            'archived'
        )
    ),
    legacy_session_id TEXT UNIQUE,
    approval_note TEXT,
    created_by TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec'))
);

CREATE INDEX IF NOT EXISTS idx_work_items_project_status
    ON work_items (project_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_work_items_desk_stage_id
    ON work_items (desk_stage_id);

CREATE TABLE IF NOT EXISTS work_item_assignments (
    id TEXT PRIMARY KEY NOT NULL,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL,
    conversation_id TEXT,
    workspace_id TEXT,
    -- Reserved loadout override JSON arrays (empty in I4 default UI, populated/inherited without schema churn).
    override_skills_json TEXT NOT NULL DEFAULT '[]',
    override_mcps_json TEXT NOT NULL DEFAULT '[]',
    write_access TEXT NOT NULL DEFAULT 'write_isolated' CHECK (
        write_access IN ('read_only', 'write_isolated', 'write_serialized')
    ),
    claim_state TEXT NOT NULL DEFAULT 'claimed' CHECK (
        claim_state IN ('claimed', 'running', 'completed', 'released')
    ),
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    UNIQUE (work_item_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_work_item_assignments_work_item
    ON work_item_assignments (work_item_id);

CREATE INDEX IF NOT EXISTS idx_work_item_assignments_member
    ON work_item_assignments (member_id);

CREATE TABLE IF NOT EXISTS work_item_artifacts (
    id TEXT PRIMARY KEY NOT NULL,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    -- Reserved nullable FK for Iteration I6 (`DeskStage` association).
    desk_stage_id TEXT,
    source_kind TEXT NOT NULL CHECK (
        source_kind IN ('artifact', 'collection', 'diff', 'file')
    ),
    title TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    source_member_id TEXT,
    approval_state TEXT NOT NULL DEFAULT 'pending' CHECK (
        approval_state IN ('pending', 'approved', 'changes_requested')
    ),
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec'))
);

CREATE INDEX IF NOT EXISTS idx_work_item_artifacts_work_item
    ON work_item_artifacts (work_item_id);
