PRAGMA foreign_keys = OFF;

CREATE TABLE agent_user_definition_next (
    agent_id TEXT PRIMARY KEY NOT NULL
        REFERENCES agent_membership(agent_id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    description TEXT NOT NULL,
    version TEXT NOT NULL,
    distribution_kind TEXT NOT NULL
        CHECK (distribution_kind IN ('binary', 'npx', 'uvx', 'local_cli', 'api_advisor')),
    distributions_json TEXT NOT NULL,
    definition_sha256 TEXT NOT NULL,
    skills_shared_store INTEGER NOT NULL DEFAULT 0
        CHECK (skills_shared_store IN (0, 1)),
    skills_directory TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO agent_user_definition_next (
    agent_id,
    display_name,
    description,
    version,
    distribution_kind,
    distributions_json,
    definition_sha256,
    skills_shared_store,
    skills_directory,
    created_at,
    updated_at
)
SELECT
    agent_id,
    display_name,
    description,
    version,
    distribution_kind,
    distributions_json,
    definition_sha256,
    skills_shared_store,
    skills_directory,
    created_at,
    updated_at
FROM agent_user_definition;

DROP TABLE agent_user_definition;
ALTER TABLE agent_user_definition_next RENAME TO agent_user_definition;

CREATE TABLE IF NOT EXISTS api_advisor_compactions (
    conversation_id TEXT PRIMARY KEY NOT NULL,
    agent_id TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    compacted_through_ordinal INTEGER NOT NULL DEFAULT 0,
    estimated_tokens INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

PRAGMA foreign_keys = ON;
