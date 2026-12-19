#!/usr/bin/env python3
"""The interface languages and their strings, for the e2e scenarios.

    python3 -I e2e/lib/i18n_langs.py list            code<TAB>native name of every shipped language
                                                     (complete, not a pseudo-locale), English excluded
    python3 -I e2e/lib/i18n_langs.py get CODE NS KEY  the string (English when this language lacks it)
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REG = json.loads((ROOT / "packages/core/src/i18n/languages.json").read_text(encoding="utf-8"))
LOC = ROOT / "apps/desktop/src/locales"


def get(code, ns, key):
    for c in (code, "en"):
        f = LOC / c / f"{ns}.json"
        if not f.exists():
            continue
        v = json.loads(f.read_text(encoding="utf-8"))
        for part in key.split("."):
            v = v.get(part) if isinstance(v, dict) else None
        if isinstance(v, str):
            return v
    return ""


if sys.argv[1] == "list":
    for l in REG["languages"]:
        if l.get("complete") and not l.get("pseudo") and l["code"] != "en":
            print(f"{l['code']}\t{l['nativeName']}")
elif sys.argv[1] == "get":
    print(get(sys.argv[2], sys.argv[3], sys.argv[4]))
