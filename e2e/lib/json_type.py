"""Print an od-input `act` action that types argv[1]: {"type":"type","text":"…"} (JSON-escaped)."""
import json
import sys

print(json.dumps({"type": "type", "text": sys.argv[1]}))
