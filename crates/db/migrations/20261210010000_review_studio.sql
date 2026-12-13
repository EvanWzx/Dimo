-- Iteration I8: Review Studio data layer (`review_submissions`, `review_annotations`, `review_file_snapshots`).
-- Additive migration only; never mutates previously applied migrations and never ALTERs existing tables.
-- Creation order is fixed: `review_submissions` -> `review_annotations` -> `review_file_snapshots`
-- (`review_annotations.submission_id` references `review_submissions`).

CREATE TABLE IF NOT EXISTS review_submissions (
    id TEXT PRIMARY KEY NOT NULL,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    review_round INTEGER NOT NULL CHECK (review_round >= 1),
    decision TEXT NOT NULL CHECK (decision IN ('approve', 'request_changes', 'archive')),
    rework_mode TEXT CHECK (rework_mode IS NULL OR rework_mode IN ('refine', 'redo')),
    target_kind TEXT CHECK (target_kind IS NULL OR target_kind IN ('desk', 'bot', 'conversation')),
    -- No ON DELETE SET NULL: nulling the member of a `bot` submission would break the composite CHECK below.
    target_member_id TEXT REFERENCES collaboration_members(id),
    -- No foreign key: `sessions.id` is a BLOB while this column mirrors the TEXT encoding of
    -- `work_items.legacy_session_id`; existence is validated by the service layer before submit.
    target_conversation_id TEXT,
    instruction TEXT NOT NULL DEFAULT '',
    payload_markdown TEXT NOT NULL DEFAULT '',
    delivered_at TEXT,
    group_message_id TEXT,
    delivery_error TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (work_item_id, review_round),
    CHECK (
        (
            decision = 'request_changes'
            AND rework_mode IS NOT NULL
            AND target_kind IS NOT NULL
            AND (
                (
                    target_kind = 'desk'
                    AND target_member_id IS NULL
                    AND target_conversation_id IS NULL
                )
                OR (
                    target_kind = 'bot'
                    AND target_member_id IS NOT NULL
                    AND target_conversation_id IS NULL
                )
                OR (
                    target_kind = 'conversation'
                    AND target_member_id IS NULL
                    AND target_conversation_id IS NOT NULL
                )
            )
        )
        OR (
            decision IN ('approve', 'archive')
            AND rework_mode IS NULL
            AND target_kind IS NULL
            AND target_member_id IS NULL
            AND target_conversation_id IS NULL
        )
    )
);

CREATE TABLE IF NOT EXISTS review_annotations (
    id TEXT PRIMARY KEY NOT NULL,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    artifact_id TEXT REFERENCES work_item_artifacts(id) ON DELETE CASCADE,
    review_round INTEGER NOT NULL CHECK (review_round >= 1),
    anchor_kind TEXT NOT NULL CHECK (anchor_kind IN ('artifact', 'text_range', 'image_region')),
    anchor_json TEXT NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved', 'sent')),
    submission_id TEXT REFERENCES review_submissions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_review_annotations_work_item_round
    ON review_annotations (work_item_id, review_round);

CREATE INDEX IF NOT EXISTS idx_review_annotations_work_item_state
    ON review_annotations (work_item_id, state);

CREATE TABLE IF NOT EXISTS review_file_snapshots (
    id TEXT PRIMARY KEY NOT NULL,
    work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    review_round INTEGER NOT NULL CHECK (review_round >= 1),
    file_path TEXT NOT NULL,
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    media_type TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    UNIQUE (work_item_id, review_round, file_path)
);

CREATE INDEX IF NOT EXISTS idx_review_file_snapshots_work_item_round
    ON review_file_snapshots (work_item_id, review_round);
