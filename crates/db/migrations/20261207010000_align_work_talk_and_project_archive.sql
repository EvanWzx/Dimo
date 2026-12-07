-- Iteration I5 alignment: cleanly separate enterprise Work / Talk from Dimo Agent Task / Session,
-- and add Project archive library support distinct from internal `projects.hidden`.
-- Additive / rename migration only; never mutates previously applied migrations.

-- 1. Rename `desk_runs` -> `works` and `run_label` -> `title`.
DROP INDEX IF EXISTS idx_desk_runs_project_id;
ALTER TABLE desk_runs RENAME TO works;
ALTER TABLE works RENAME COLUMN run_label TO title;
CREATE INDEX IF NOT EXISTS idx_works_project_id ON works (project_id);

-- 2. Rename `work_items.desk_run_id` -> `work_id`.
DROP INDEX IF EXISTS idx_work_items_desk_run_id;
ALTER TABLE work_items RENAME COLUMN desk_run_id TO work_id;
CREATE INDEX IF NOT EXISTS idx_work_items_work_id ON work_items (work_id);

-- 3. Align `work_item_assignments` execution pointers with Dimo Agent Session & Agent Task.
--    `agent_session_id` points to a specific Agent execution Session (not a boss Talk);
--    `agent_task_id` points to Dimo's atomic per-Agent `tasks.id`.
ALTER TABLE work_item_assignments RENAME COLUMN conversation_id TO agent_session_id;
ALTER TABLE work_item_assignments ADD COLUMN agent_task_id TEXT;
CREATE INDEX IF NOT EXISTS idx_work_item_assignments_agent_task_id
    ON work_item_assignments (agent_task_id);

-- 4. Reserved many-to-many link between Boss <-> Master/Desk `Talk` and `Work` (consumed in I6).
CREATE TABLE IF NOT EXISTS talk_work_links (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    talk_id TEXT NOT NULL,
    work_id TEXT NOT NULL REFERENCES works(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    UNIQUE (talk_id, work_id)
);

CREATE INDEX IF NOT EXISTS idx_talk_work_links_project_work
    ON talk_work_links (project_id, work_id);

CREATE INDEX IF NOT EXISTS idx_talk_work_links_talk_id
    ON talk_work_links (talk_id);

-- 5. User-facing Project archive library timestamp (physically distinct from internal `projects.hidden`).
ALTER TABLE projects ADD COLUMN archived_at TEXT;
CREATE INDEX IF NOT EXISTS idx_projects_archived_at ON projects (archived_at);
