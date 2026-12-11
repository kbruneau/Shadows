#!/usr/bin/env python3
"""Book of Shadows importer — idempotent, safe to re-run on every export.

Inputs (all optional, in ~/workspace/book-of-shadows/data/):
  catalog.json   Master Lists seed: {"entries":[{id, volume_number, name, slug,
                 detail, latin_name, status, sort_order, existing_entry_id,
                 duplicate_of_ref, category, technique, aliases, summary}]}
  entries.json   Full Gemini dataset entries (contract sent to the Gemini chat):
                 [{id, list_id, volume_number, category, name, summary,
                   description, uses, sections{}, correspondences{},
                   safety{}, safety_level, evidence_grade, closed_practice,
                   tradition, aliases[], latin_name, pronunciation}]
  claims.json    [{entry_id, claim_text, source_id, evidence_grade, validated}]
  sources.json   [{id, citation, author, title, url}]
  edges.json     [{source_entry_id, target_entry_id, relationship_type, context, qualifier}]

Merge rule: a dataset entry whose `list_id` matches a catalog row, or whose
`id` matches a catalog row's existing_entry_id (stored as external_ref),
merges onto that catalog row and flips it to status=built. Dataset entries
with no catalog match are inserted under their own ID.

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


class Importer:
    def __init__(self):
        self.statements = []
        self.entries = {}          # canonical id -> row dict
        self.id_map = {}           # any known id/ref -> canonical id
        self.name_index = {}       # lower name/alias -> canonical id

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
            }
            if e.get("technique"):
                row["sections_json"] = json.dumps({"technique": e["technique"]})
            self.entries[cid] = row
            self.id_map[cid] = cid
            if row["external_ref"]:
                self.id_map[row["external_ref"]] = cid

        dataset = self._read("entries.json", [])
        if isinstance(dataset, dict):
            dataset = dataset.get("entries", [])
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

    def _merge_dataset_entry(self, e):
        gid = e.get("id")
        canonical = None
        if e.get("list_id") and e["list_id"] in self.entries:
            canonical = e["list_id"]
        elif gid and gid in self.id_map:
            canonical = self.id_map[gid]
        if canonical is None:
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
                "status", "duplicate_of", "external_ref", "sort_order"]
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

        # derived: intentions + correspondence edges
        for cid, row in self.entries.items():
            try:
                corr = json.loads(row["correspondences_json"])
            except json.JSONDecodeError:
                corr = {}
            for key, values in (corr or {}).items():
                if not isinstance(values, list):
                    values = [values]
                for v in values:
                    if key == "intention":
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
