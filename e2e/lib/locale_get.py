"""Print a translated UI string, its placeholders filled with other strings of the same file.

usage: python3 -I locale_get.py <repo> <lang> <namespace> <dotted.key> [name=other.dotted.key …]
       python3 -I locale_get.py . de panel autonomy.pill level=autonomy.levels.full
       → "Autonomie: Vollautopilot. Ändern"   (whatever the German file says)
Lets a scenario find an element by its accessible name in any shipped language.
"""
import json
import os
import sys


def get(doc, dotted):
    v = doc
    for k in dotted.split("."):
        v = v.get(k) if isinstance(v, dict) else None
    return v


repo, lang, ns, key = sys.argv[1:5]
with open(os.path.join(repo, "apps/desktop/src/locales", lang, ns + ".json"), encoding="utf-8") as f:
    doc = json.load(f)
text = get(doc, key)
if not isinstance(text, str):
    sys.exit(1)
for arg in sys.argv[5:]:
    name, other = arg.split("=", 1)
    text = text.replace("{{" + name + "}}", str(get(doc, other) or ""))
print(text)
