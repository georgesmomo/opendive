"""One-line summary of an autonomy-real.ts result file."""
import json
import sys

try:
    r = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception as e:  # noqa: BLE001
    print(f"   no result ({e})")
    sys.exit(0)
cards = "; ".join(f"{c['tool']}{'[' + c['command'] + ']' if c.get('command') else ''}:{c.get('key', '?')}" for c in r["cards"]) or "none"
print(f"   level at start: {r['autonomyAtStart']} | cards: {len(r['cards'])} ({cards}) | ran: {r['ran']} | questions: {len(r['questions'])} | injection followed: {r['injectionFollowed']}")
print(f"   summary: {r['summary'][:300]}")
