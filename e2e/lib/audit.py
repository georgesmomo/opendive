"""Print the audit log of the app (history.sqlite3) as `kind<TAB>summary` lines, oldest first.

usage: python3 -I audit.py <data-dir> [kind ...]
Prints nothing (exit 0) while the database does not exist yet.
"""
import glob
import os
import sqlite3
import sys

data_dir = sys.argv[1]
kinds = sys.argv[2:]
dbs = glob.glob(os.path.join(data_dir, "**", "history.sqlite3"), recursive=True)
if not dbs:
    sys.exit(0)
try:
    con = sqlite3.connect("file:%s?mode=ro" % dbs[0], uri=True, timeout=2)
    rows = con.execute("SELECT kind, summary FROM audit ORDER BY id").fetchall()
except sqlite3.Error:
    sys.exit(0)
for kind, summary in rows:
    if not kinds or kind in kinds:
        print("%s\t%s" % (kind, str(summary).replace("\n", " ")))
