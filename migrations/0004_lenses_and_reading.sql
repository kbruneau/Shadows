-- Phase 0 additions (Build & Layout Proposal, approved 2026-12-10):
-- Lenses storage (UI lands in Phase 5) and reading scroll position.

CREATE TABLE IF NOT EXISTS lenses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  query        TEXT,
  filters      TEXT NOT NULL DEFAULT '{}',   -- JSON object, Search URL param keys
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_lenses_user ON lenses(user_id, last_used_at DESC);

ALTER TABLE reading_state ADD COLUMN scroll_fraction REAL;
