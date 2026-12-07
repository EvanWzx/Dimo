-- Iteration I5 alignment: allow multiple projects (e.g. duplicated workflow projects or
-- restored archived projects) to share the same local folder/repository `root_path`.
-- Replaces the legacy unique partial index with a non-unique lookup index.

DROP INDEX IF EXISTS idx_projects_visible_root_path;

CREATE INDEX IF NOT EXISTS idx_projects_visible_root_path_lookup
    ON projects (root_path)
    WHERE hidden = 0 AND root_path != '';
