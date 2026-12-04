-- Iteration I3: L2 AssetPackage local registry table and per-Bot mounted DomainPack refs.
-- Additive only (never mutates existing applied migrations).

CREATE TABLE IF NOT EXISTS asset_packages (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (
        kind IN ('flow_blueprint', 'domain_pack', 'role', 'skill', 'mcp_pack')
    ),
    namespace TEXT NOT NULL,
    slug TEXT NOT NULL,
    version TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    trigger_hint TEXT,
    engine_tier TEXT,
    source_uri TEXT NOT NULL DEFAULT '',
    manifest_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    digest TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_asset_packages_kind_enabled
    ON asset_packages (kind, enabled);

CREATE INDEX IF NOT EXISTS idx_asset_packages_slug
    ON asset_packages (namespace, kind, slug);

ALTER TABLE collaboration_members
    ADD COLUMN mounted_domain_packs_json TEXT NOT NULL DEFAULT '[]';
