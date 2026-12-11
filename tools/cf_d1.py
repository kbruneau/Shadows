#!/usr/bin/env python3
"""Cloudflare D1 helper for the BOOK OF SHADOWS database only.

Usage:
  cf_d1.py list                       List D1 databases on the account
  cf_d1.py query "<SQL>"              Run SQL against book-of-shadows
  cf_d1.py query-file <path.sql>      Run a .sql file against book-of-shadows

Hard-coded to the book-of-shadows database UUID. It can never touch the
mythkit production database (different UUID, not referenced anywhere here).
The API token comes from the registered custom.cloudflare connection via
dynamic_credentials; it is never read from a file or the environment.
"""
import json
import sys
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ACCOUNT_ID = "578737ba8b2279a8630cfd8c639b8d53"
DATABASE_ID = "5a56cf0f-a863-462c-ada6-515e487d66bf"  # book-of-shadows ONLY
BASE = "https://api.cloudflare.com/client/v4"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        request.add_header("Content-Type", "application/json")
    add_surrogate_to_request(request, "custom.cloudflare", allowed_hosts=["api.cloudflare.com"])
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=120) as response:
        return read_json_response(response)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    cmd = sys.argv[1]
    if cmd == "list":
        out = call("GET", f"/accounts/{ACCOUNT_ID}/d1/database")
    elif cmd == "query":
        out = call("POST", f"/accounts/{ACCOUNT_ID}/d1/database/{DATABASE_ID}/query", {"sql": sys.argv[2]})
    elif cmd == "query-file":
        with open(sys.argv[2], encoding="utf-8") as fh:
            sql = fh.read()
        out = call("POST", f"/accounts/{ACCOUNT_ID}/d1/database/{DATABASE_ID}/query", {"sql": sql})
    else:
        print(f"unknown command: {cmd}")
        return 1
    print(json.dumps(out, indent=2)[:8000])
    return 0


if __name__ == "__main__":
    sys.exit(main())
