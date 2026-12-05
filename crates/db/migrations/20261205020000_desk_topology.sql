-- Iteration I5: DeskRun/DeskStage topology layer (`desk_runs`, `desk_stages`)
-- plus Gantt timing columns on `work_items`.
-- Additive migration only; never mutates previously applied migrations.

-- One row per business run instance (one Gantt row, e.g. "公司 A 量化分析").
CREATE TABLE IF NOT EXISTS desk_runs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    run_label TEXT NOT NULL,
    -- Nullable because ad-hoc runs may not originate from a registered FlowBlueprint.
    flow_blueprint_ref TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec'))
);

CREATE INDEX IF NOT EXISTS idx_desk_runs_project_id
    ON desk_runs (project_id);

-- Stages are project-level singletons keyed by (project_id, stage_key): repeat
-- runs reuse the same canvas topology instead of duplicating nodes.
CREATE TABLE IF NOT EXISTS desk_stages (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    stage_key TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'active', 'waiting_gate', 'completed', 'blocked')
    ),
    -- Reserved nullable link to the desk's GroupSpace chat (populated in I6).
    group_space_id TEXT,
    -- Outgoing edges in the exact shape the I8 canvas editor writes back.
    edges_json TEXT NOT NULL DEFAULT '[]',
    position_json TEXT NOT NULL DEFAULT '{"x":0,"y":0}',
    exit_contract_json TEXT NOT NULL DEFAULT '{}',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec')),
    UNIQUE (project_id, stage_key)
);

CREATE INDEX IF NOT EXISTS idx_desk_stages_project_id
    ON desk_stages (project_id);

-- REFERENCES is legal in ALTER TABLE ADD COLUMN because the column is nullable
-- (SQLite requires a NULL default when foreign keys are enabled).
ALTER TABLE work_items
    ADD COLUMN desk_run_id TEXT REFERENCES desk_runs(id);

-- Planned/actual Gantt timing; NULL means "no schedule fabricated yet".
ALTER TABLE work_items
    ADD COLUMN planned_start_at TEXT;

ALTER TABLE work_items
    ADD COLUMN planned_end_at TEXT;

ALTER TABLE work_items
    ADD COLUMN started_at TEXT;

ALTER TABLE work_items
    ADD COLUMN completed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_work_items_desk_run_id
    ON work_items (desk_run_id);
