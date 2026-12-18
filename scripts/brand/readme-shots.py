#!/usr/bin/env python3
"""Copy the README screenshots out of an end-to-end run, cropped to the useful area.

Usage:  python3 scripts/brand/readme-shots.py
Reads   e2e/out/<scenario>/<file>.png (git-ignored, produced by scripts/e2e.sh 01 03 07)
Writes  docs/screenshots/readme-*.png (committed)

The e2e runs use a scripted mock model in a headless X11 sandbox (Xvfb + openbox), 1920x1080.
Re-run this after the scenarios when the UI changes, then look at every output before committing.
"""
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "e2e" / "out"
DST = ROOT / "docs" / "screenshots"

# (source, crop box left/top/right/bottom, destination)
SHOTS = [
    ("03-confirm/1-card.png", (80, 10, 1200, 930), "readme-confirm-sensitive-action.png"),
    ("01-calculator/2-after.png", (0, 0, 470, 930), "readme-task-done-calculator.png"),
    ("07-first-run/7-models.png", (460, 250, 1460, 990), "readme-settings-models-per-role.png"),
]

missing = 0
for rel, box, name in SHOTS:
    src = SRC / rel
    if not src.exists():
        print("missing:", src, "(run the e2e scenario first)")
        missing += 1
        continue
    img = Image.open(src).convert("RGB").crop(box)
    img.save(DST / name, optimize=True)
    print("written:", DST / name, img.size)
sys.exit(1 if missing else 0)
