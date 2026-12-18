"""Print the sessions table of the app (history.sqlite3), oldest first.

usage: python3 -I sessions.py <data-dir>
One line per session: `title<TAB>ended(1/0)<TAB>input_tokens<TAB>cost(or -)`.
Prints nothing (exit 0) while the database does not exist yet.
"""
import glob
import os
import sqlite3
import sys

dbs = glob.glob(os.path.join(sys.argv[1], "**", "history.sqlite3"), recursive=True)
if not dbs:
    sys.exit(0)
try:
    con = sqlite3.connect("file:%s?mode=ro" % dbs[0], uri=True, timeout=2)
    rows = con.execute("SELECT title, ended_at IS NOT NULL, input_tokens, cost_usd FROM sessions ORDER BY started_at, rowid").fetchall()
except sqlite3.Error:
    sys.exit(0)
for title, ended, tokens, cost in rows:
    print("%s\t%d\t%d\t%s" % (str(title).replace("\n", " "), ended, tokens, "-" if cost is None else cost))
