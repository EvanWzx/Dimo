-- Iteration I6 polish: multi-session Master Talks (`master_talks`).
-- Each Master Talk owns an isolated `collaboration_spaces` thread where Master
-- (`is_supervisor = 1`) is seated with an independent per-thread conversation,
-- supporting create, switch, rename, archive/restore, and delete without
-- cluttering the Workspace group chat sidebar.

CREATE TABLE IF NOT EXISTS master_talks (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL,
    project_id TEXT,
    title TEXT NOT NULL,
    space_id TEXT NOT NULL UNIQUE,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec'))
);

CREATE INDEX IF NOT EXISTS idx_master_talks_workspace_updated
    ON master_talks (workspace_id, archived_at, updated_at DESC);
