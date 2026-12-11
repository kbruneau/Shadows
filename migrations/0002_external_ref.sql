-- Book of Shadows — migration 0002: link catalog rows to Gemini entry IDs.
-- Catalog rows are keyed by Master Lists ID; built rows carry the Gemini
-- dataset entry ID in external_ref so full-dataset exports merge onto the
-- catalog row instead of duplicating it. Duplicate rows keep the Sheet's
-- "Duplicate Of" reference here too.
ALTER TABLE entries ADD COLUMN external_ref TEXT;
CREATE INDEX IF NOT EXISTS idx_entries_external_ref ON entries(external_ref);
