-- Iteration I1: Widen `collaboration_members.write_access` CHECK constraint to
-- include `read_only` (see `docs/refactors/02-domain-design.md` & `04-iteration-plan.md`).
--
-- Follows SQLite's 12-step generalized ALTER TABLE procedure with sqlx's
-- transaction break workaround so `PRAGMA foreign_keys = OFF` takes effect even
-- when the connection opened with `foreign_keys = ON`.
--
-- Rollback: update any `read_only` rows to `write_isolated` and rebuild with the
-- original 2-value CHECK constraint.

COMMIT TRANSACTION;

PRAGMA foreign_keys = OFF;

BEGIN TRANSACTION;

CREATE TABLE collaboration_members_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT,
  role_id TEXT,
  agent TEXT,
  model TEXT,
  created_at TEXT NOT NULL,
  write_access TEXT NOT NULL DEFAULT 'write_isolated'
    CHECK (write_access IN ('read_only', 'write_isolated', 'write_serialized')),
  mode_id TEXT,
  config_values TEXT,
  persona_prompt TEXT,
  color TEXT,
  is_supervisor INTEGER NOT NULL DEFAULT 0
);

INSERT INTO collaboration_members_v2 (
  id,
  name,
  avatar,
  role_id,
  agent,
  model,
  created_at,
  write_access,
  mode_id,
  config_values,
  persona_prompt,
  color,
  is_supervisor
)
SELECT
  id,
  name,
  avatar,
  role_id,
  agent,
  model,
  created_at,
  write_access,
  mode_id,
  config_values,
  persona_prompt,
  color,
  is_supervisor
FROM collaboration_members;

DROP TABLE collaboration_members;

ALTER TABLE collaboration_members_v2 RENAME TO collaboration_members;

PRAGMA foreign_key_check;

COMMIT;

PRAGMA foreign_keys = ON;

BEGIN TRANSACTION;
