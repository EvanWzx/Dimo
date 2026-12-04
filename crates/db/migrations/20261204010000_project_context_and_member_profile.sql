-- Iteration I2: ProjectContext isolation table and collaboration_members
-- project ownership, department, engine profile slot, and mounted loadout
-- columns (see `docs/refactors/02-domain-design.md` & `03-architecture.md`).
--
-- Strictly additive migration (no table rebuilds, preserves all existing rows).

CREATE TABLE IF NOT EXISTS project_contexts (
  project_id TEXT PRIMARY KEY NOT NULL,
  flow_blueprint_ref TEXT,
  mounted_domain_packs_json TEXT NOT NULL DEFAULT '[]',
  constitution_paths_json TEXT NOT NULL DEFAULT '[]',
  private_rules_md TEXT NOT NULL DEFAULT '',
  isolated_memory_root TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now', 'subsec'))
);

ALTER TABLE collaboration_members
  ADD COLUMN project_id TEXT;

ALTER TABLE collaboration_members
  ADD COLUMN department TEXT NOT NULL DEFAULT 'custom'
    CHECK (department IN (
      'management',
      'product',
      'architecture',
      'engineering',
      'review_qa',
      'research',
      'operations',
      'custom'
    ));

ALTER TABLE collaboration_members
  ADD COLUMN engine_profile_id TEXT;

ALTER TABLE collaboration_members
  ADD COLUMN mounted_skills_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE collaboration_members
  ADD COLUMN mounted_mcps_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE collaboration_members
  ADD COLUMN memory_enabled INTEGER NOT NULL DEFAULT 1
    CHECK (memory_enabled IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_collaboration_members_project_id
  ON collaboration_members(project_id);
