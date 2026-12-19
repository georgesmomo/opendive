"""Count the `app` tag of the agent's tool calls in the audit log (history.sqlite3).

usage: python3 -I audit_apps.py <data-dir>
Prints one `app<TAB>count` line per tag ("-" = no tag: the target app was unknown).
"""
import glob
import json
import os
import sqlite3
import sys
from collections import Counter

dbs = glob.glob(os.path.join(sys.argv[1], "**", "history.sqlite3"), recursive=True)
if not dbs:
    sys.exit(0)
con = sqlite3.connect("file:%s?mode=ro" % dbs[0], uri=True, timeout=2)
counts = Counter()
for (detail,) in con.execute("SELECT detail FROM audit WHERE kind = 'tool-call' ORDER BY id"):
    try:
        d = json.loads(detail or "{}")
    except ValueError:
        d = {}
    app = d.get("app") if isinstance(d, dict) else None
    counts[app or "-"] += 1
for app, n in sorted(counts.items()):
    print("%s\t%d" % (app, n))
