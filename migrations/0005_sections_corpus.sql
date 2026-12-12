-- Book of Shadows — migration 0005 (Edition 1.3 refreshed export, 2026-12-11)
-- Entries gain their in-volume `section` (display grouping from the Gemini
-- registry's section scheme) and `corpus` ('core' for Volumes I-XVIII,
-- 'other_sources' for Volume 19). Volume 19 (Other Sources) gets its row.
-- Applied ONLY to the book-of-shadows database (uuid 5a56cf0f-...).

ALTER TABLE entries ADD COLUMN section TEXT;
ALTER TABLE entries ADD COLUMN corpus TEXT NOT NULL DEFAULT 'core';

INSERT OR IGNORE INTO volumes (number, slug, title, subtitle, sort_order)
VALUES (19, 'other-sources', 'Other Sources', NULL, 19);
