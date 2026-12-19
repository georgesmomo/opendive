"""Print one value of an e2e profile's settings.json (plugin-store file: {"settings": {...}}) as JSON.

usage: python3 -I settings_get.py <settings.json> <dotted.path>
       python3 -I settings_get.py "$XDG_DATA_HOME/dev.opendive.app/settings.json" general.language   → "fr"
Prints `null` when the file or the key is missing.
"""
import json
import sys

path, key = sys.argv[1], sys.argv[2]
try:
    with open(path, encoding="utf-8") as f:
        v = json.load(f).get("settings", {})
    for k in key.split("."):
        v = v.get(k) if isinstance(v, dict) else None
except (OSError, ValueError):
    v = None
print(json.dumps(v, ensure_ascii=False))
