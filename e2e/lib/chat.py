"""Query the chat requests the mock LLM received (chat.jsonl written by e2e/lib/mock.ts).

usage: python3 -I chat.py <chat.jsonl> <command> [args]
  count                      number of chat requests
  tools-offered-any <name>   exit 0 if any request offered tool <name>
  turns-with-tool <name>     number of answered turns that contained a tool call <name>
  system <n>                 system prompt of request n (1-based)
  system-all-contain <text>  exit 0 if the system prompt of every request contains <text>
  system-any-contain <text>  exit 0 if the system prompt of any request contains <text>
  last-tool-result [n]       last tool result text seen in request n (default: last request)
  any-tool-result <text>     exit 0 if any request's last tool result contains <text>
  any-user <text>            exit 0 if any request's last user text or observation contains <text>
  first-user                 text of the first user message seen
  tool-trace [task-text]     `tool<TAB>result` per answered tool call (optionally only for that task)
  images [task-text]         `media_type<TAB>bytes` of the images sent (optionally only for that task)
  observation-has TASK TEXT  exit 0 if the last request of that task had TEXT in its observation
  request-of TASK [last]    index of the first (or last) request whose task contains TASK
  message-count N            number of messages the model received in request N
  request-has N TEXT         exit 0 if any message of request N contains TEXT
"""
import json
import sys

path, cmd, args = sys.argv[1], sys.argv[2], sys.argv[3:]
try:
    rows = [json.loads(l) for l in open(path, encoding="utf-8") if l.strip()]
except FileNotFoundError:
    rows = []

if cmd == "count":
    print(len(rows))
elif cmd == "tools-offered-any":
    sys.exit(0 if any(args[0] in r["toolNames"] for r in rows) else 1)
elif cmd == "turns-with-tool":
    n = 0
    for r in rows:
        turn = r.get("turn") or {}
        if any(c.get("name") == args[0] for c in turn.get("toolCalls", [])):
            n += 1
    print(n)
elif cmd == "system":
    print(rows[int(args[0]) - 1]["systemText"])
elif cmd == "system-all-contain":
    sys.exit(0 if rows and all(args[0] in r["systemText"] for r in rows) else 1)
elif cmd == "system-any-contain":
    sys.exit(0 if any(args[0] in r["systemText"] for r in rows) else 1)
elif cmd == "last-tool-result":
    r = rows[int(args[0]) - 1] if args else rows[-1]
    print(r.get("lastToolResult") or "")
elif cmd == "any-tool-result":
    sys.exit(0 if any(args[0] in (r.get("lastToolResult") or "") for r in rows) else 1)
elif cmd == "any-user":
    sys.exit(0 if any(args[0] in (r.get("lastUserText") or "") or args[0] in (r.get("observation") or "") for r in rows) else 1)
elif cmd == "any-task":
    sys.exit(0 if any(args[0] in (r.get("task") or "") for r in rows) else 1)
elif cmd == "first-user":
    print(rows[0].get("lastUserText") or "" if rows else "")
elif cmd == "images":
    # `media_type<TAB>bytes` of every image sent in requests whose task contains the optional text
    for r in rows:
        if args and args[0] not in (r.get("task") or ""):
            continue
        for t, b in zip(r.get("imageTypes") or [], r.get("imageBytes") or []):
            print("%s\t%s" % (t, b))
elif cmd == "observation-has":
    # exit 0 if the last request whose task contains args[0] had args[1] in its observation text
    hits = [r for r in rows if args[0] in (r.get("task") or "")]
    sys.exit(0 if hits and args[1] in (hits[-1].get("observation") or "") else 1)
elif cmd == "request-of":
    # 1-based index of the first (or `last`) request whose task contains args[0]; nothing when there is none
    idx = [r["index"] for r in rows if args[0] in (r.get("task") or "")]
    if idx:
        print(idx[-1] if len(args) > 1 and args[1] == "last" else idx[0])
elif cmd == "message-count":
    # number of messages (user / assistant / tool) the model received in request args[0]
    print(next((r.get("messageCount", 0) for r in rows if r["index"] == int(args[0])), 0))
elif cmd == "request-has":
    # exit 0 if any message of request args[0] contains args[1]
    sys.exit(0 if any(r["index"] == int(args[0]) and any(args[1] in m for m in r.get("messageTexts", [])) for r in rows) else 1)
elif cmd == "tool-trace":
    # `tool<TAB>result` for each tool call answered by the model and the result the app sent back
    # (the next request's last tool result). Optional arg: only requests whose task contains it.
    for prev, cur in zip(rows, rows[1:]):
        if args and args[0] not in (cur.get("task") or ""):
            continue
        calls = ((prev.get("turn") or {}).get("toolCalls")) or []
        if calls:
            res = (cur.get("lastToolResult") or "").replace("\n", " ")
            print("%s\t%s" % (calls[0].get("name"), res[:300]))
else:
    sys.exit("unknown command " + cmd)
