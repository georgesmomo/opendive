"""Read an od-a11y snapshot (JSON on stdin) and print `role<TAB>name<TAB>value` for every node that has a value
or a name matching the optional filter. usage: snapshot ... | python3 -I a11y_values.py [--one-line] [role ...]
--one-line: newlines inside values are printed as the two characters \\n (one node per output line)."""
import json
import sys

args = sys.argv[1:]
one_line = "--one-line" in args
roles = [a for a in args if a != "--one-line"]
snap = json.load(sys.stdin)
for n in snap.get("nodes", []):
    if roles and n.get("role") not in roles:
        continue
    v = n.get("value")
    if v is None and not roles:
        continue
    v = v if v is not None else ""
    if one_line:
        v = v.replace("\n", "\\n")
    print("%s\t%s\t%s" % (n.get("role"), n.get("name"), v))
