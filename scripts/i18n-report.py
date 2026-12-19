#!/usr/bin/env python3
"""Summary of the i18n tour reports (scripts/i18n-tour.mjs): per language, raw keys, English
leftovers, cut text and the status row at 440 px.

    python3 -I scripts/i18n-report.py <tour-out-dir> [lang…]
"""
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
langs = sys.argv[2:] or sorted(p.name for p in root.iterdir() if (p / "report.json").exists())
# texts of the demo itself (the model's answer, the user's message, tool summaries): not translations
DEMO = ("Sarah", "Thursday", "Thunderbird", "demo-", "Draft an email", "Reply to", "Hi Sarah", "Click “", "10:00", "15:00", "Either, let them pick", "Which slot", "Q3 planning", "gateway timeout", "Message opened", "Compose window", "Typed", "Email sent")
for lang in langs:
    r = json.loads((root / lang / "report.json").read_text())
    raw, left, cut, status = set(), set(), set(), []
    for name, s in r["shots"].items():
        if "error" in s:
            print(f"  {lang} {name}: ERROR {s['error']}")
            continue
        raw |= set(s.get("raw", []))
        left |= {t for t in s.get("leftovers", []) if not any(d in t for d in DEMO)}
        for c in s.get("cut", []):
            if not any(d in c["text"] for d in DEMO):
                cut.add(f"{name}: «{c['text']}» {c['box']}<{c['need']}")
        if s.get("pageOverflow"):
            cut.add(f"{name}: page overflow {s['pageOverflow']}px")
        st = s.get("status")
        if st and st.get("stop"):
            status.append(f"{name}: {st['status']} «{st['label']}» fits={st['labelFits']} stop «{st['stop']}» fits={st['stopFits']} row={st['rowFits']} progress «{st['progress']}» (full «{st['progressFull']}»)")
    print(f"== {lang}: {len(r['shots'])} screens, raw keys {len(raw)}, English leftovers {len(left)}, cut {len(cut)}")
    for x in sorted(raw):
        print(f"   RAW {x}")
    for x in sorted(left):
        print(f"   EN  {x}")
    for x in sorted(cut):
        print(f"   CUT {x}")
    for x in status:
        print(f"   ROW {x}")
