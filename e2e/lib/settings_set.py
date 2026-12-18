"""Set one top-level key of an e2e profile's settings.json (plugin-store file: {"settings": {...}}).

usage: python3 -I settings_set.py <settings.json> <key> <json-value>
       python3 -I settings_set.py "$XDG_DATA_HOME/dev.opendive.app/settings.json" lastSeenVersion '"0.1.0"'

The app must be stopped first (it rewrites the file from memory). Prints the new value.
"""
import json
import sys

path, key, raw = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as f:
    doc = json.load(f)
doc.setdefault("settings", {})[key] = json.loads(raw)
with open(path, "w", encoding="utf-8") as f:
    json.dump(doc, f)
print(json.dumps(doc["settings"][key]))
