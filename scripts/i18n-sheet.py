#!/usr/bin/env python3
"""Contact sheets of the i18n tour screenshots (scripts/i18n-tour.mjs), to look at many screens at once.

    python3 -I scripts/i18n-sheet.py <dir-with-pngs> <prefix> <columns> <out.png> [scale]

Puts every <prefix>*.png of the directory side by side (sorted by name), `columns` per row, each
labelled with its file name, optionally scaled (default 1.0)."""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

src, prefix, cols, dest = Path(sys.argv[1]), sys.argv[2], int(sys.argv[3]), sys.argv[4]
scale = float(sys.argv[5]) if len(sys.argv) > 5 else 1.0
files = sorted(p for p in src.glob(f"{prefix}*.png"))
if not files:
    sys.exit(f"no {prefix}*.png in {src}")
imgs = []
for f in files:
    im = Image.open(f).convert("RGB")
    if scale != 1.0:
        im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
    imgs.append((f.stem, im))
w = max(i.width for _, i in imgs)
h = max(i.height for _, i in imgs) + 16
rows = (len(imgs) + cols - 1) // cols
sheet = Image.new("RGB", (w * cols + 4 * (cols - 1), h * rows), (90, 90, 90))
draw = ImageDraw.Draw(sheet)
for k, (name, im) in enumerate(imgs):
    x, y = (k % cols) * (w + 4), (k // cols) * h
    draw.text((x + 4, y + 2), name, fill=(255, 255, 0))
    sheet.paste(im, (x, y + 16))
sheet.save(dest)
print(dest, sheet.size)
