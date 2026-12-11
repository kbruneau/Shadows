#!/usr/bin/env python3
"""Pull the Master Lists workbook into data/catalog.json (the catalog seed).

Source: Google Sheet "Book of Shadows — Master Lists"
(spreadsheetId 12APxOM2qMoEcShKBQaWej_wdo_jD42jHKzd1Od-cJV4), one tab per
volume, columns: List ID, Name, Detail, Status, Existing Entry ID / Duplicate Of, Phase 2.

Also merges the staged candidate lists for volumes XVI, XVII, XVIII and the
Volume VII timing expansion from ~/workspace/book-of-shadows/staging/*.md
(those are CANDIDATE lists, marked status=catalog, source=staging-draft).

Output entries use the stable List ID as the entry id. When a row is
ALREADY BUILT, the Gemini entry ID is kept in `existing_entry_id` so the
full-dataset importer can later merge catalog rows with built entries.
Safe to re-run.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

SPREADSHEET = "12APxOM2qMoEcShKBQaWej_wdo_jD42jHKzd1Od-cJV4"
CLI = "/opt/hatch/bin/hatch_gws_cli"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT.parent / "data" / "catalog.json"
STAGING = ROOT.parent / "staging"

TABS = {  # tab title -> volume number
    "Vol I — Foundations": 1,
    "Vol II — Gods": 2,
    "Vol III — Plants": 3,
    "Vol IV — Crystals": 4,
    "Vol V — Natural World": 5,
    "Vol VI — Colors": 6,
    "Vol VII — Astronomy": 7,
    "Vol VIII — Sacred Space": 8,
    "Vol IX — Animals": 9,
    "Vol X — Dreams": 10,
    "Vol XI — Seasonal": 11,
    "Vol XII — Symbols": 12,
    "Vol XIII — Divination": 13,
    "Vol XIV — Practical Craft": 14,
    "Vol XV — Expanded": 15,
}

STATUS_MAP = {
    "ALREADY BUILT": "built",
    "BUILT": "built",
    "DUPLICATE": "duplicate",
    "NOT YET BUILT": "catalog",
    "NOT BUILT": "catalog",
}


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:80] or "entry"


def sheet_values(tab: str):
    params = json.dumps({"spreadsheetId": SPREADSHEET, "range": f"{tab}!A1:F1000"})
    out = subprocess.run(
        [CLI, "sheets", "spreadsheets", "values", "get", "--params", params],
        capture_output=True, text=True, timeout=120,
    )
    if out.returncode != 0:
        raise RuntimeError(f"{tab}: {out.stderr[:500]}")
    return json.loads(out.stdout).get("values", [])


def main():
    entries = []
    seen = set()
    for tab, volume in TABS.items():
        rows = sheet_values(tab)
        order = 0
        for row in rows[1:]:  # header
            if not row or not row[0].strip():
                continue
            list_id = row[0].strip()
            if list_id in seen:
                print(f"WARN duplicate list id {list_id} in {tab}", file=sys.stderr)
                continue
            seen.add(list_id)
            order += 1
            name = (row[1] if len(row) > 1 else "").strip()
            detail = (row[2] if len(row) > 2 else "").strip()
            status_raw = (row[3] if len(row) > 3 else "").strip().upper()
            existing = (row[4] if len(row) > 4 else "").strip()
            status = STATUS_MAP.get(status_raw, "catalog")
            e = {
                "id": list_id,
                "volume_number": volume,
                "name": name,
                "slug": slugify(name),
                "detail": detail,
                "status": status,
                "sort_order": order,
                "source": "master-lists",
            }
            if status == "built" and existing:
                e["existing_entry_id"] = existing
            if status == "duplicate" and existing:
                e["duplicate_of_ref"] = existing
            # Detail column carries the Latin/scientific name for plants/animals
            if volume in (3, 9) and detail:
                e["latin_name"] = detail
            entries.append(e)
        print(f"{tab}: {order} rows")

    # Staged candidate lists XVI / XVII / XVIII / VII-expansion
    staging_files = {
        "VOL16-WORKINGS-LIST-DRAFT.md": 16,
        "VOL17-FORMULARY-LIST-DRAFT.md": 17,
        "VOL18-SPIRITS-DEAD-LIST-DRAFT.md": 18,
        "VOL07-TIMING-EXPANSION-LIST-DRAFT.md": 7,
    }
    line_re = re.compile(r"^-\s+([A-Z0-9][A-Z0-9\-]*\d)\s+—\s+(.*)$")
    for fname, volume in staging_files.items():
        path = STAGING / fname
        if not path.exists():
            continue
        order = 10000  # expansion/staged items sort after the frozen list in their volume
        count = 0
        category = None
        for line in path.read_text(encoding="utf-8").splitlines():
            h = re.match(r"^##\s+(.*)$", line.strip())
            if h:
                category = re.sub(r"^(\([a-z]\)|[A-Z]\.)\s+", "", h.group(1)).strip()
                continue
            m = line_re.match(line.strip())
            if not m:
                continue
            list_id, rest = m.group(1), m.group(2).strip()
            aliases = []
            technique = None
            if rest.startswith("**"):
                # **Name** (Alias) — detail — detail
                mm = re.match(r"^\*\*(.+?)\*\*\s*(?:\(([^)]+)\)\s*)?(?:—\s*(.*))?$", rest)
                if not mm:
                    continue
                name = mm.group(1).strip()
                if mm.group(2):
                    aliases = [a.strip() for a in mm.group(2).split(",") if a.strip()]
                detail = (mm.group(3) or "").strip()
            else:
                # Name [technique] — detail   |   Name — detail
                parts = rest.split(" — ", 1)
                name_part = parts[0].strip()
                detail = parts[1].strip() if len(parts) > 1 else ""
                bm = re.match(r"^(.*?)\s*\[([^\]]+)\]\s*$", name_part)
                if bm:
                    name, technique = bm.group(1).strip(), bm.group(2).strip()
                else:
                    name = name_part
            if list_id in seen:
                continue
            seen.add(list_id)
            order += 1
            count += 1
            e = {
                "id": list_id,
                "volume_number": volume,
                "name": name,
                "slug": slugify(name),
                "summary": detail or None,
                "status": "catalog",
                "sort_order": order,
                "source": "staging-draft",
            }
            if category:
                e["category"] = category
            if technique:
                e["technique"] = technique
            if aliases:
                e["aliases"] = aliases
            entries.append(e)
        print(f"{fname}: {count} staged items")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"entries": entries}, indent=1), encoding="utf-8")
    print(f"Wrote {len(entries)} catalog entries -> {OUT}")


if __name__ == "__main__":
    main()
