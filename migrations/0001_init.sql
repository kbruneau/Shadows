-- Book of Shadows — D1 schema v1 (2026-12-10)
-- Separate database `book-of-shadows` (uuid 5a56cf0f-a863-462c-ada6-515e487d66bf).
-- NEVER applied to the mythkit production database.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS volumes (
  number     INTEGER PRIMARY KEY,            -- 1..18 (VII also holds the timing expansion)
  slug       TEXT NOT NULL UNIQUE,
  title      TEXT NOT NULL,
  subtitle   TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS entries (
  id             TEXT PRIMARY KEY,           -- stable list ID, e.g. V2-DEI-269, V16-WRK-001
  volume_number  INTEGER NOT NULL REFERENCES volumes(number),
  category       TEXT,                       -- section inside the volume, as listed
  name           TEXT NOT NULL,
  slug           TEXT NOT NULL,
  summary        TEXT,                       -- stand-alone 1-3 sentence lead
  description    TEXT,
  uses           TEXT,
  sections_json  TEXT NOT NULL DEFAULT '{}', -- {identification, lore, procedure, ...} prose blocks
  correspondences_json TEXT NOT NULL DEFAULT '{}', -- {planet:[..], element:[..], intention:[..], ...} values are names; importer also emits edges where targets resolve
  safety_json    TEXT NOT NULL DEFAULT '{}', -- {toxicity, pets, pregnancy, internal_use, lookalikes, notes}
  safety_level   TEXT,                       -- none | caution | toxic | restricted  (separate from evidence grade)
  evidence_grade TEXT,                       -- e.g. sourced | traditional | contested
  closed_practice INTEGER NOT NULL DEFAULT 0,
  tradition      TEXT,
  aliases_json   TEXT NOT NULL DEFAULT '[]', -- folk names, alternate spellings, former names
  latin_name     TEXT,
  pronunciation  TEXT,
  status         TEXT NOT NULL DEFAULT 'catalog', -- catalog (listed, not yet built) | built | duplicate
  duplicate_of   TEXT REFERENCES entries(id),
  sort_order     INTEGER NOT NULL DEFAULT 0, -- order inside its volume list
  has_image      INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_entries_volume ON entries(volume_number, sort_order);
CREATE INDEX IF NOT EXISTS idx_entries_status ON entries(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entries_volume_slug ON entries(volume_number, slug);

CREATE TABLE IF NOT EXISTS entry_images (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id  TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  r2_key    TEXT NOT NULL,
  alt       TEXT NOT NULL,                   -- W3C decision tree: diagnostic feature, not "image of X"
  caption   TEXT,
  kind      TEXT NOT NULL DEFAULT 'id',      -- id | detail | diagram | seal | artwork
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sources (
  id       TEXT PRIMARY KEY,                 -- stable source ID from the Gemini dataset
  citation TEXT NOT NULL,
  author   TEXT,
  title    TEXT,
  url      TEXT,
  notes    TEXT
);

CREATE TABLE IF NOT EXISTS claims (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id       TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  claim_text     TEXT NOT NULL,
  source_id      TEXT REFERENCES sources(id),
  evidence_grade TEXT,
  validated      INTEGER NOT NULL DEFAULT 0,
  UNIQUE(entry_id, claim_text, source_id)
);
CREATE INDEX IF NOT EXISTS idx_claims_entry ON claims(entry_id);

CREATE TABLE IF NOT EXISTS edges (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  source_entry_id  TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  target_entry_id  TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  relationship_type TEXT NOT NULL,           -- corresponds_to | used_in | ingredient_of | pairs_with | governs | see_also | part_of | serves_intention | timed_by | ...
  context          TEXT,                     -- the mentioning sentence/section (backlinks must show why)
  qualifier        TEXT,                     -- tradition qualifier for contested correspondences
  UNIQUE(source_entry_id, target_entry_id, relationship_type)
);
CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_entry_id, relationship_type);
CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_entry_id, relationship_type);

-- Intention index layer (gap program item 6): derived, rebuildable.
CREATE TABLE IF NOT EXISTS entry_intentions (
  entry_id  TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  intention TEXT NOT NULL,
  PRIMARY KEY (entry_id, intention)
);
CREATE INDEX IF NOT EXISTS idx_intentions ON entry_intentions(intention);

-- Full-text search (standalone FTS table, maintained by the importer / API writes)
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  entry_id UNINDEXED, name, aliases, latin_name, summary, description, uses, correspondences_text, intentions
);

-- Personal layer (single user at first; user_id = Cloudflare Access email, or 'kyle' local dev)
CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,             -- access email (lowercased) or local id
  display_name TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notes_user_entry ON notes(user_id, entry_id);

CREATE TABLE IF NOT EXISTS favorites (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, entry_id)
);

CREATE TABLE IF NOT EXISTS collections (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS collection_items (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  entry_id      TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL DEFAULT 0,
  note          TEXT,
  PRIMARY KEY (collection_id, entry_id)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL DEFAULT 'practice', -- practice | divination | dream
  title         TEXT,
  entry_date    TEXT NOT NULL,               -- ISO date the working happened
  moon_phase    TEXT,
  moon_sign     TEXT,
  materials     TEXT,
  narrative     TEXT,                        -- what I did / changed / felt
  results       TEXT,                        -- DEFERRED field: filled in later
  results_due   TEXT,                        -- ISO date reminder (1 week / 1 month)
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_journal_user_date ON journal_entries(user_id, entry_date);

CREATE TABLE IF NOT EXISTS journal_entry_links (
  journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  PRIMARY KEY (journal_id, entry_id)
);

CREATE TABLE IF NOT EXISTS reading_state (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  read_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, entry_id)
);

INSERT OR IGNORE INTO volumes (number, slug, title, sort_order) VALUES
  (1,'foundations','Foundations',1),
  (2,'gods','Gods & Beings',2),
  (3,'plants','Plants',3),
  (4,'crystals','Crystals & Minerals',4),
  (5,'natural-world','The Natural World',5),
  (6,'colors','Colors',6),
  (7,'astronomy','Astronomy, Astrology & Timing',7),
  (8,'sacred-space','Sacred Space',8),
  (9,'animals','Animals',9),
  (10,'dreams','Dreams',10),
  (11,'seasonal','Seasonal Calendars & Festivals',11),
  (12,'symbols','Symbols & Scripts',12),
  (13,'divination','Divination',13),
  (14,'practical-craft','Practical Craft & Safety',14),
  (15,'expanded','Expanded Topics',15),
  (16,'workings','Workings by Intention',16),
  (17,'formulary','Formulary',17),
  (18,'spirits-dead','Spirits & the Dead',18);
