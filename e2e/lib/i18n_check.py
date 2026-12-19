#!/usr/bin/env python3
"""What the accessibility tree of the real app shows, checked for translation defects (scenario 22).

    snapshot … --summary | python3 -I e2e/lib/i18n_check.py <locales-dir> <lang> [window-name-regex]

Reads the snapshot summary (one element per line: role "name" [box] states) on stdin and prints one
line per defect, exit 1 when there is any:
  RAW <text>     a raw translation key ("panel.status.idle", "errors.llm.quota") or an
                 uninterpolated "{{placeholder}}" as an element's name;
  GLYPH <c> U+X  a character of the shown text that no installed font can draw (it would show as an
                 empty box): fontconfig is asked, as WebKitGTK does;
  EN <text>      a name equal to an English string that this language translates differently.
Only elements inside the OpenDive windows are read (or those whose window name matches the regex).
"""
import json
import re
import subprocess
import sys
from pathlib import Path

locales, lang = Path(sys.argv[1]), sys.argv[2]
win_re = re.compile(sys.argv[3]) if len(sys.argv) > 3 else None


def flatten(o, prefix="", out=None):
    out = {} if out is None else out
    if isinstance(o, str):
        out[prefix] = o
    elif isinstance(o, dict):
        for k, v in o.items():
            flatten(v, f"{prefix}.{k}" if prefix else k, out)
    return out


def strings(code):
    keys, values = set(), set()
    for f in (locales / code).glob("*.json"):
        if f.stem == "voice":
            continue
        flat = flatten(json.loads(f.read_text(encoding="utf-8")))
        for k, v in flat.items():
            keys.add(k)
            keys.add(f"{f.stem}:{k}")
            keys.add(re.sub(r"_(zero|one|two|few|many|other)$", "", k))
            values.add(v)
    return keys, values


en_keys, en_values = strings("en")
_, mine = strings(lang)
en_values = {v for v in en_values if "{{" not in v and "<" not in v and re.search(r"[A-Za-z]{3}", v)}

LINE = re.compile(r'^\s*\d+\s+<\s*\S*>\s+(\S+)\s+"((?:[^"\\]|\\.)*)"')
names = []
inside = win_re is None
for line in sys.stdin:
    m = LINE.match(line)
    if not m:
        continue
    role, name = m.group(1), m.group(2)
    name = re.sub(r"\\u\{([0-9a-fA-F]+)\}", lambda x: chr(int(x.group(1), 16)), name).replace('\\"', '"').replace("\\\\", "\\")
    if role == "window":
        if win_re is not None:
            inside = bool(win_re.search(name))
        # the native window title ("OpenDive Settings") is a fixed identifier (window rules, scripts),
        # the same in every language: not checked
        continue
    if inside and name.strip():
        names.append(name.strip())

problems = []
for n in sorted(set(names)):
    if n in en_keys or "{{" in n or "$t(" in n:
        problems.append(f"RAW {n}")
    elif n in en_values and n not in mine:
        problems.append(f"EN {n}")

chars = sorted({c for n in names for c in n if ord(c) > 0x7F and not c.isspace() and not (0x2066 <= ord(c) <= 0x2069) and ord(c) not in (0x200E, 0x200F, 0xFE0F)})
missing = []
for c in chars:
    try:
        out = subprocess.run(["fc-list", f":charset={ord(c):x}", "family"], capture_output=True, text=True, timeout=10).stdout
    except Exception:  # noqa: BLE001 - no fontconfig: cannot tell
        out = "?"
    if not out.strip():
        missing.append(c)
for c in missing:
    problems.append(f"GLYPH {c} U+{ord(c):04X}")
print(f"checked {len(set(names))} names, {len(chars)} non-ASCII characters", file=sys.stderr)
for p in problems:
    print(p)
sys.exit(1 if problems else 0)
