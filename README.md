# The Ultimate Book of Shadows

A personal, working digital grimoire: browse, read, search, sort, and follow
the connections of a multi-volume occult reference corpus, with a private
personal layer (notes, favorites, collections, practice journal) kept
visually separate from the sourced content.

## Stack

- **Cloudflare Worker** (`src/worker.js`, no dependencies) serving both the
  JSON API and the static front end (Workers Assets, `./public`).
- **D1** database `book-of-shadows` for the catalog (entries, claims,
  sources, typed edges) and the personal layer. SQLite FTS5 full-text search.
- **R2** bucket `book-of-shadows-images` for identification photos, sigils,
  and seals (each with alt text).
- **Cloudflare Access** protects the personal layer: catalog reads are
  public, every `/api/me/*` route requires Kyle's Access identity. The
  personal layer is never publicly writable.

## Layout

- `migrations/` — D1 schema (applied with wrangler d1 migrations, or
  `tools/cf_d1.py query-file` during development).
- `src/worker.js` — the whole API: volumes, entries, search, autocomplete,
  intentions, facets, local connection graph, today (moon phase math),
  images, and the personal layer.
- `public/` — the mobile-first PWA front end (vanilla JS, no build step).
  Four home doors (Browse by Volume, Start from an Intention, Start from a
  Material, Search), the fixed entry template with the safety strip,
  grouped typed connections with backlinks, local graph only, faceted
  search with no dead ends, light / dark / cream reader themes, offline
  catalog via service worker.
- `tools/` — `pull_master_lists.py` (Master Lists workbook to catalog
  seed), `import.py` (idempotent importer: catalog + dataset exports to
  SQLite/D1), `cf_d1.py` (D1 helper for the book database only),
  `push_to_github.py` (publishes this repo via the GitHub API).

## Data

The catalog seeds from the Master Lists workbook (3,177 items across 15
volumes) plus the staged lists for volumes XVI, XVII, XVIII and the Volume
VII timing expansion (487 items): 3,664 entries. Full entry text, claims,
sources, and edges arrive as structured JSON exports from the dataset
build; `tools/import.py` upserts them by entry ID and is safe to re-run
on every export.

## Local development

```sh
npm install
npm run dev   # wrangler dev, ALLOW_LOCAL_USER=true in the dev env only
```

Production never enables the local user: identity comes only from
Cloudflare Access.
