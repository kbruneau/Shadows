#!/usr/bin/env python3
"""Push the Book of Shadows app tree to kbruneau/Shadows (branch main).

Uses the GitHub Git Data API through the registered custom.github connection
(surrogate credential; the real PAT never appears here). The repo is PUBLIC:
this script refuses to push any file whose name suggests a secret
(.env, *secret*, *credential*, *.pem, *.key) and skips data/ and local
artifacts. One commit per run; safe to re-run (it builds on the current
main tip when one exists).

Usage: push_to_github.py "<commit message>"
"""
import base64
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request

OWNER, REPO, BRANCH = "kbruneau", "Shadows", "main"
API = "https://api.github.com"
ROOT = Path(__file__).resolve().parent.parent

INCLUDE_DIRS = ["migrations", "src", "public", "tools"]
INCLUDE_FILES = ["package.json", "wrangler.toml", "README.md", "DECISIONS.md", ".gitignore"]
DENY_PARTS = {"node_modules", ".wrangler", ".git", "__pycache__", "data"}
DENY_WORDS = ("secret", "credential", ".env", ".pem", ".key", "token")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")


def request(method, path, payload=None, allow_404=False):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if data:
        req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.github", allowed_hosts=["api.github.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=60) as resp:
            body = resp.read()
            return resp.status, (json.loads(body) if body else None)
    except urllib.error.HTTPError as exc:
        if allow_404 and exc.code in (404, 409):  # 409 = git repository is empty
            return exc.code, None
        raise RuntimeError(f"{method} {path} -> {exc.code}: {exc.read().decode('utf-8', 'replace')[:500]}") from exc


def collect():
    files = []
    for name in INCLUDE_FILES:
        p = ROOT / name
        if p.exists():
            files.append(p)
    for d in INCLUDE_DIRS:
        base = ROOT / d
        if not base.exists():
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file() and not (set(p.parts) & DENY_PARTS):
                files.append(p)
    out = []
    for p in files:
        rel = str(p.relative_to(ROOT))
        low = rel.lower()
        if any(w in low for w in DENY_WORDS):
            print(f"REFUSED (secret-like name): {rel}", file=sys.stderr)
            sys.exit(3)
        out.append((rel, p))
    return out


def main():
    message = sys.argv[1] if len(sys.argv) > 1 else "Book of Shadows app update"
    files = collect()
    print(f"{len(files)} files to push")

    status, ref = request("GET", f"/repos/{OWNER}/{REPO}/git/ref/heads/{BRANCH}", allow_404=True)
    parent = ref["object"]["sha"] if status == 200 else None
    base_tree = None
    if parent:
        _, commit = request("GET", f"/repos/{OWNER}/{REPO}/git/commits/{parent}")
        base_tree = commit["tree"]["sha"]

    tree_items = []
    for rel, p in files:
        raw = p.read_bytes()
        try:
            content = raw.decode("utf-8")
            _, blob = request("POST", f"/repos/{OWNER}/{REPO}/git/blobs",
                              {"content": content, "encoding": "utf-8"})
        except UnicodeDecodeError:
            _, blob = request("POST", f"/repos/{OWNER}/{REPO}/git/blobs",
                              {"content": base64.b64encode(raw).decode(), "encoding": "base64"})
        tree_items.append({"path": rel, "mode": "100644", "type": "blob", "sha": blob["sha"]})
        print(f"  blob {rel}")

    payload = {"tree": tree_items}
    if base_tree:
        payload["base_tree"] = base_tree
    _, tree = request("POST", f"/repos/{OWNER}/{REPO}/git/trees", payload)
    commit_payload = {"message": message, "tree": tree["sha"]}
    if parent:
        commit_payload["parents"] = [parent]
    _, commit = request("POST", f"/repos/{OWNER}/{REPO}/git/commits", commit_payload)

    if parent:
        request("PATCH", f"/repos/{OWNER}/{REPO}/git/refs/heads/{BRANCH}", {"sha": commit["sha"]})
    else:
        request("POST", f"/repos/{OWNER}/{REPO}/git/refs", {"ref": f"refs/heads/{BRANCH}", "sha": commit["sha"]})
    print(f"pushed commit {commit['sha']} to {OWNER}/{REPO}@{BRANCH}")


if __name__ == "__main__":
    main()
