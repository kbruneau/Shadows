#!/usr/bin/env python3
"""Book of Shadows importer — idempotent, safe to re-run on every export.

Inputs (all optional, in ~/workspace/book-of-shadows/data/):
  catalog.json   Master Lists seed: {"entries":[{id, volume_number, name, slug,
                 detail, latin_name, status, sort_order, existing_entry_id,
                 duplicate_of_ref, category, technique, aliases, summary}]}
  entries-vol-NN.json  Full Gemini dataset entries, one file per volume
                 (Edition 1.3 export contract): [{id, list_id, volume_number,
                   category, name, summary, description, uses, sections{},
                   correspondences{}, safety{}, safety_level, evidence_grade,
                   closed_practice, tradition, aliases[], latin_name,
                   pronunciation, section, corpus}]
                 (falls back to a single entries.json when no per-volume
                 files exist)
  claims.json    [{entry_id, claim_text, source_id, evidence_grade, validated}]
  sources.json   [{id, citation, author, title, url}]
  edges.json     [{source_entry_id, target_entry_id, relationship_type, context, qualifier}]
  intentions.json [{id, name, slug, groups: {<family>: [entry_id, ...]}}]
                 Curated intention index (gap program item 6). When present
                 with entry links it is the source for entry_intentions;
                 the correspondence-derived intentions are only a fallback.
  sections.json  Per-volume section manifest; verified against the entry
                 files at import time (nothing structural is stored).

Merge rule: a dataset entry whose `list_id` matches a catalog row, or whose
`id` matches a catalog row's existing_entry_id (stored as external_ref),
merges onto that catalog row and flips it to status=built. The Edition 1.3
export leaves list_id null for most entries, so three deterministic
fallbacks follow, all inside the entry's own volume and only when the
candidate catalog row is still unclaimed and unambiguous: exact name,
base name (trailing parenthetical stripped: the registry expands catalog
names with a descriptor, e.g. "Aeolus (Greek God of the Winds)"), and
slug of the base name. Dataset entries with no catalog match are inserted
under their own ID.

Modes:
  --local <db.sqlite>   Apply migrations to a local SQLite file and import
                        (verification mode; FTS5 included).
  --emit-sql <dir>      Emit batched .sql files for D1 (run them with
                        tools/cf_d1.py query-file). Statements are upserts,
                        so re-running a batch is harmless.

Correspondences also derive edges: for each correspondence value that names
another entry (exact name/alias match), an edge of the mapped type is
created (corresponds_to by default; intention values also populate
entry_intentions). Explicit edges.json always wins on conflict.
"""
import argparse
import json
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT.parent / "data"
MIGRATIONS = ROOT / "migrations"

CORR_EDGE_TYPES = {
    "intention": "serves_intention",
    "deity": "corresponds_to",
    "planet": "corresponds_to",
    "element": "corresponds_to",
    "moon": "timed_by",
    "day": "timed_by",
    "color": "corresponds_to",
}


def q(v):
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:80] or "entry"


def base_name(name):
    # The registry expands catalog names with a trailing descriptor in
    # parentheses ("Aeolus (Greek God of the Winds)"); the catalog keeps
    # the short form ("Aeolus"). Strip up to two trailing parentheticals.
    n = (name or "").strip()
    for _ in range(2):
        m = re.sub(r"\s*\([^()]*\)\s*$", "", n).strip()
        if m == n:
            break
        n = m
    return n


class Importer:
    def __init__(self):
        self.statements = []
        self.entries = {}          # canonical id -> row dict
        self.id_map = {}           # any known id/ref -> canonical id
        self.name_index = {}       # lower name/alias -> canonical id
        self.merge_stats = {"list_id": 0, "external_ref": 0, "name_exact": 0,
                            "name_base": 0, "slug": 0, "inserted": 0}
        self._claimed = set()      # catalog ids already taken by a dataset entry
        self._vol_names = {}       # (volume, lower name) -> [catalog ids]
        self._vol_base = {}        # (volume, lower base name) -> [catalog ids]
        self._vol_slugs = {}       # (volume, slug) -> [catalog ids]

    # ---------- loading ----------
    def load(self):
        catalog = self._read("catalog.json", {"entries": []})["entries"]
        for e in catalog:
            cid = e["id"]
            row = {
                "id": cid,
                "volume_number": e["volume_number"],
                "category": e.get("category") or None,
                "name": e["name"],
                "slug": e.get("slug") or slugify(e["name"]),
                "summary": e.get("summary") or None,
                "description": None,
                "uses": None,
                "sections_json": "{}",
                "correspondences_json": "{}",
                "safety_json": "{}",
                "safety_level": None,
                "evidence_grade": None,
                "closed_practice": 0,
                "tradition": None,
                "aliases_json": json.dumps(e.get("aliases", [])),
                "latin_name": e.get("latin_name") or None,
                "pronunciation": None,
                "status": e.get("status", "catalog"),
                "duplicate_of": None,
                "external_ref": e.get("existing_entry_id") or e.get("duplicate_of_ref") or None,
                "sort_order": e.get("sort_order", 0),
                "section": None,
                "corpus": "core",
            }
            if e.get("technique"):
                row["sections_json"] = json.dumps({"technique": e["technique"]})
            self.entries[cid] = row
            self.id_map[cid] = cid
            if row["external_ref"]:
                # A built row and its duplicate twin can share one external
                # ref (the twin's duplicate_of_ref names the same Gemini
                # entry). The ref must resolve to the live row, never the
                # duplicate, or the dataset entry merges onto the twin.
                cur = self.id_map.get(row["external_ref"])
                if cur is None or (self.entries[cur]["status"] == "duplicate"
                                   and row["status"] != "duplicate"):
                    self.id_map[row["external_ref"]] = cid

        # Name-layer indexes for the Edition 1.3 merge fallbacks. Candidate
        # lists are ordered so a live row wins over its duplicate row.
        for cid, row in self.entries.items():
            vol = row["volume_number"]
            self._vol_names.setdefault((vol, row["name"].lower()), []).append(cid)
            self._vol_base.setdefault((vol, base_name(row["name"]).lower()), []).append(cid)
            self._vol_slugs.setdefault((vol, row["slug"]), []).append(cid)
        for idx in (self._vol_names, self._vol_base, self._vol_slugs):
            for ids in idx.values():
                ids.sort(key=lambda i: 1 if self.entries[i]["status"] == "duplicate" else 0)

        dataset = self._read_dataset()
        # Two passes: entries with an ID-backed claim on a catalog row go
        # first. Generic registry "topic" entries can share a base name
        # with a specific entry's catalog row; if one of those were
        # processed first it would steal the row by name and the true
        # entry would overwrite it, losing the topic entry entirely.
        def _id_resolvable(e):
            return bool((e.get("list_id") and e["list_id"] in self.entries)
                        or (e.get("id") and e["id"] in self.id_map))
        dataset.sort(key=lambda e: 0 if _id_resolvable(e) else 1)
        for e in dataset:
            self._merge_dataset_entry(e)

        # name index for correspondence-derived edges
        for cid, row in self.entries.items():
            self.name_index[row["name"].lower()] = cid
            for a in json.loads(row["aliases_json"]):
                self.name_index[str(a).lower()] = cid
            if row["latin_name"]:
                self.name_index[row["latin_name"].lower()] = cid

    def _read(self, name, default):
        p = DATA / name
        if not p.exists():
            return default
        return json.loads(p.read_text(encoding="utf-8"))

    def _read_dataset(self):
        # Edition 1.3: one entries file per volume. Fall back to the old
        # single entries.json when no per-volume files exist.
        files = sorted(DATA.glob("entries-vol-*.json"))
        if files:
            rows = []
            for f in files:
                data = json.loads(f.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data = data.get("entries", [])
                rows.extend(data)
            return rows
        dataset = self._read("entries.json", [])
        if isinstance(dataset, dict):
            dataset = dataset.get("entries", [])
        return dataset

    def _claim_by_name(self, index, key):
        # Unique unclaimed candidate or nothing: ambiguity inserts a new
        # row rather than guessing between two catalog rows. A live row
        # and its duplicate twin share a name, so a single live candidate
        # wins outright; duplicates are only claimed when they are the
        # only candidate at all.
        cands = [c for c in index.get(key, []) if c not in self._claimed]
        live = [c for c in cands if self.entries[c]["status"] != "duplicate"]
        if len(live) == 1:
            return live[0]
        if not live and len(cands) == 1:
            return cands[0]
        return None

    def _merge_dataset_entry(self, e):
        gid = e.get("id")
        canonical = None
        if e.get("list_id") and e["list_id"] in self.entries:
            canonical = e["list_id"]
            self.merge_stats["list_id"] += 1
        elif gid and gid in self.id_map:
            canonical = self.id_map[gid]
            self.merge_stats["external_ref"] += 1
        if canonical is None:
            vol = e.get("volume_number", 1)
            name = (e.get("name") or "").lower()
            base = base_name(e.get("name") or "").lower()
            for stat, index, key in (
                ("name_exact", self._vol_names, (vol, name)),
                ("name_base", self._vol_base, (vol, base)),
                ("slug", self._vol_slugs, (vol, slugify(base_name(e.get("name") or "")))),
            ):
                canonical = self._claim_by_name(index, key)
                if canonical:
                    self.merge_stats[stat] += 1
                    break
        if canonical is not None:
            self._claimed.add(canonical)
        if canonical is None:
            self.merge_stats["inserted"] += 1
            canonical = gid
            self.entries[canonical] = {
                "id": canonical, "volume_number": e.get("volume_number", 1),
                "category": None, "name": e.get("name", canonical),
                "slug": slugify(e.get("name", canonical)), "summary": None,
                "description": None, "uses": None, "sections_json": "{}",
                "correspondences_json": "{}", "safety_json": "{}",
                "safety_level": None, "evidence_grade": None,
                "closed_practice": 0, "tradition": None, "aliases_json": "[]",
                "latin_name": None, "pronunciation": None, "status": "built",
                "duplicate_of": None, "external_ref": None, "sort_order": 0,
                "section": None, "corpus": "core",
            }
            self.id_map[canonical] = canonical
        row = self.entries[canonical]
        if gid:
            row["external_ref"] = gid
            self.id_map[gid] = canonical
        for field in ("volume_number", "category", "name", "summary", "description",
                      "uses", "safety_level", "evidence_grade", "tradition",
                      "latin_name", "pronunciation"):
            if e.get(field):
                row[field] = e[field]
        if e.get("section"):
            row["section"] = e["section"]
        if e.get("corpus"):
            row["corpus"] = e["corpus"]
        if e.get("sections"):
            row["sections_json"] = json.dumps(e["sections"])
        if e.get("correspondences"):
            row["correspondences_json"] = json.dumps(e["correspondences"])
        if e.get("safety"):
            row["safety_json"] = json.dumps(e["safety"])
        if e.get("aliases"):
            row["aliases_json"] = json.dumps(e["aliases"])
        row["closed_practice"] = 1 if e.get("closed_practice") else row["closed_practice"]
        row["status"] = "built"

    # ---------- SQL generation ----------
    def build_sql(self):
        s = self.statements
        # slug de-dup inside a volume
        used = {}
        for row in self.entries.values():
            key = (row["volume_number"], row["slug"])
            if key in used and used[key] != row["id"]:
                row["slug"] = (row["slug"] + "-" + row["id"].lower())[:120]
            used[(row["volume_number"], row["slug"])] = row["id"]

        cols = ["id", "volume_number", "category", "name", "slug", "summary",
                "description", "uses", "sections_json", "correspondences_json",
                "safety_json", "safety_level", "evidence_grade", "closed_practice",
                "tradition", "aliases_json", "latin_name", "pronunciation",
                "status", "duplicate_of", "external_ref", "sort_order",
                "section", "corpus"]
        updates = ", ".join(f"{c}=excluded.{c}" for c in cols if c != "id")
        for row in self.entries.values():
            vals = ", ".join(q(row[c]) for c in cols)
            s.append(f"INSERT INTO entries ({', '.join(cols)}) VALUES ({vals}) "
                     f"ON CONFLICT(id) DO UPDATE SET {updates}, updated_at=datetime('now');")

        # sources
        for src in self._read("sources.json", []):
            if isinstance(src, dict) and src.get("id"):
                s.append("INSERT INTO sources (id, citation, author, title, url, notes) VALUES "
                         f"({q(src['id'])}, {q(src.get('citation') or src.get('title') or src['id'])}, "
                         f"{q(src.get('author'))}, {q(src.get('title'))}, {q(src.get('url'))}, {q(src.get('notes'))}) "
                         "ON CONFLICT(id) DO UPDATE SET citation=excluded.citation;")

        # claims
        for c in self._read("claims.json", []):
            cid = self.id_map.get(c.get("entry_id"))
            if not cid:
                continue
            s.append("INSERT OR IGNORE INTO claims (entry_id, claim_text, source_id, evidence_grade, validated) VALUES "
                     f"({q(cid)}, {q(c.get('claim_text'))}, {q(c.get('source_id'))}, "
                     f"{q(c.get('evidence_grade'))}, {1 if c.get('validated') else 0});")

        # edges: explicit first
        edge_keys = set()
        for e in self._read("edges.json", []):
            a, b = self.id_map.get(e.get("source_entry_id")), self.id_map.get(e.get("target_entry_id"))
            if not a or not b or a == b:
                continue
            t = e.get("relationship_type") or "see_also"
            edge_keys.add((a, b, t))
            s.append("INSERT OR IGNORE INTO edges (source_entry_id, target_entry_id, relationship_type, context, qualifier) VALUES "
                     f"({q(a)}, {q(b)}, {q(t)}, {q(e.get('context'))}, {q(e.get('qualifier'))});")

        # intentions: the curated intentions.json index wins when present
        # (its groups carry explicit entry links); correspondence-derived
        # intention values are the fallback for older exports.
        file_intentions = []
        for item in self._read("intentions.json", []):
            if not isinstance(item, dict) or not item.get("name"):
                continue
            for ids in (item.get("groups") or {}).values():
                for raw_id in ids or []:
                    cid = self.id_map.get(raw_id)
                    if cid:
                        file_intentions.append((cid, item["name"]))
        if file_intentions:
            # entry_intentions is a derived, rebuildable index layer (see
            # 0001_init.sql): clear it so the curated index replaces the
            # previous correspondence-derived rows instead of mixing with
            # them. Personal-layer tables are never touched by this importer.
            s.append("DELETE FROM entry_intentions;")
            seen = set()
            for cid, intention in file_intentions:
                if (cid, intention) in seen:
                    continue
                seen.add((cid, intention))
                s.append("INSERT OR IGNORE INTO entry_intentions (entry_id, intention) VALUES "
                         f"({q(cid)}, {q(intention)});")
            print(f"intentions.json: {len(seen)} entry links across "
                  f"{len({i for _, i in seen})} intentions (preferred source)")

        # derived: correspondence edges (+ intentions only as fallback)
        for cid, row in self.entries.items():
            try:
                corr = json.loads(row["correspondences_json"])
            except json.JSONDecodeError:
                corr = {}
            for key, values in (corr or {}).items():
                if not isinstance(values, list):
                    values = [values]
                for v in values:
                    if key == "intention" and not file_intentions:
                        s.append("INSERT OR IGNORE INTO entry_intentions (entry_id, intention) VALUES "
                                 f"({q(cid)}, {q(str(v))});")
                    target = self.name_index.get(str(v).lower())
                    if target and target != cid:
                        t = CORR_EDGE_TYPES.get(key, "corresponds_to")
                        if (cid, target, t) not in edge_keys:
                            edge_keys.add((cid, target, t))
                            s.append("INSERT OR IGNORE INTO edges (source_entry_id, target_entry_id, relationship_type, context, qualifier) VALUES "
                                     f"({q(cid)}, {q(target)}, {q(t)}, {q('Correspondence: ' + key)}, NULL);")

        # FTS rebuild per entry (delete + insert = idempotent)
        for cid, row in self.entries.items():
            corr = json.loads(row["correspondences_json"])
            corr_text = " ".join(f"{k}: {', '.join(map(str, v if isinstance(v, list) else [v]))}" for k, v in corr.items())
            intentions = " ".join(map(str, corr.get("intention", []) if isinstance(corr.get("intention", []), list) else [corr.get("intention", "")]))
            aliases = " ".join(json.loads(row["aliases_json"]))
            s.append(f"DELETE FROM entries_fts WHERE entry_id={q(cid)};")
            s.append("INSERT INTO entries_fts (entry_id, name, aliases, latin_name, summary, description, uses, correspondences_text, intentions) VALUES "
                     f"({q(cid)}, {q(row['name'])}, {q(aliases)}, {q(row['latin_name'] or '')}, "
                     f"{q(row['summary'] or '')}, {q(row['description'] or '')}, {q(row['uses'] or '')}, "
                     f"{q(corr_text)}, {q(intentions)});")
        return s


def verify_sections(dataset):
    """Reconcile the entry files against sections.json: per volume, the set
    of section names and their entry counts must match the manifest exactly.
    Returns a list of mismatch strings (empty = agreement)."""
    manifest = []
    p = DATA / "sections.json"
    if p.exists():
        manifest = json.loads(p.read_text(encoding="utf-8"))
    if not manifest:
        return ["sections.json missing or empty"]
    actual = {}
    for e in dataset:
        vol = actual.setdefault(e.get("volume_number"), {})
        vol[e.get("section")] = vol.get(e.get("section"), 0) + 1
    problems = []
    for m in manifest:
        vol_no = m["volume_number"]
        want = {s["name"]: s["entry_count"] for s in m["sections"]}
        got = actual.get(vol_no, {})
        if got != want:
            problems.append(f"volume {vol_no}: manifest {want} != entry files {got}")
        if sum(got.values()) != m["total_entries"]:
            problems.append(f"volume {vol_no}: total {sum(got.values())} != manifest {m['total_entries']}")
    extra = set(actual) - {m["volume_number"] for m in manifest}
    if extra:
        problems.append(f"volumes in entry files but not in manifest: {sorted(extra)}")
    return problems


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", help="import into this local SQLite file")
    ap.add_argument("--emit-sql", help="write batched SQL files into this directory")
    ap.add_argument("--batch", type=int, default=100)
    args = ap.parse_args()

    imp = Importer()
    imp.load()
    stmts = imp.build_sql()
    print(f"{len(imp.entries)} entries, {len(stmts)} statements")
    print(f"merge routes: {imp.merge_stats}")
    problems = verify_sections(imp._read_dataset())
    if problems:
        print("sections.json reconciliation: MISMATCH")
        for p in problems:
            print(f"  - {p}")
    else:
        print("sections.json reconciliation: OK (all 19 volumes agree)")

    if args.local:
        db = sqlite3.connect(args.local)
        for mig in sorted(MIGRATIONS.glob("*.sql")):
            try:
                db.executescript(mig.read_text(encoding="utf-8"))
            except sqlite3.OperationalError as exc:
                if "duplicate column" in str(exc) or "already exists" in str(exc):
                    continue  # migration already applied to this local file
                raise
        for st in stmts:
            db.execute(st)
        db.commit()
        n = db.execute("SELECT COUNT(*) FROM entries").fetchone()[0]
        f = db.execute("SELECT COUNT(*) FROM entries_fts").fetchone()[0]
        print(f"local db: {n} entries, {f} fts rows")
        db.close()
    if args.emit_sql:
        out = Path(args.emit_sql)
        out.mkdir(parents=True, exist_ok=True)
        for old in out.glob("import-*.sql"):
            old.unlink()
        for i in range(0, len(stmts), args.batch):
            (out / f"import-{i // args.batch:04d}.sql").write_text(
                "\n".join(stmts[i:i + args.batch]) + "\n", encoding="utf-8")
        print(f"emitted {(len(stmts) + args.batch - 1) // args.batch} batch files -> {out}")
    if not args.local and not args.emit_sql:
        print("dry run only (pass --local or --emit-sql)", file=sys.stderr)


if __name__ == "__main__":
    main()
