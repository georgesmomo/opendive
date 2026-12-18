#!/usr/bin/env python3
"""Derive the small brand images the web UI embeds from the full-size artwork in assets/brand/.

  python3 -I apps/desktop/scripts/brand-web-assets.py

Outputs (apps/desktop/src/assets/brand/):
  mark-128.png   round mark, transparent (light surfaces)
  tile-128.png   mark on its white rounded tile (dark surfaces: half of the mark is near-black)
  logo-480.png   mark + wordmark on white (About page, onboarding)
"""
from pathlib import Path

from PIL import Image

here = Path(__file__).resolve().parent
repo = here.parent.parent.parent
src = repo / "assets" / "brand"
out = here.parent / "src" / "assets" / "brand"
out.mkdir(parents=True, exist_ok=True)


def shrink(name: str, dest: str, width: int) -> None:
    im = Image.open(src / name)
    h = round(im.height * width / im.width)
    im.resize((width, h), Image.LANCZOS).save(out / dest, optimize=True)
    print(dest, width, h, (out / dest).stat().st_size, "bytes")


shrink("logo-mark.png", "mark-128.png", 128)
shrink("app-icon.png", "tile-128.png", 128)
shrink("logo-full-trim.png", "logo-480.png", 480)
