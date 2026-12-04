-- Iteration I2: Per-Bot Layer 5 memory injection toggle on collaboration_members.
-- Kept in a dedicated migration version so existing databases that already
-- applied 20261204010000 upgrade cleanly without missing `memory_enabled`.

ALTER TABLE collaboration_members
  ADD COLUMN memory_enabled INTEGER NOT NULL DEFAULT 1
    CHECK (memory_enabled IN (0, 1));
