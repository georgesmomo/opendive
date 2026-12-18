#!/usr/bin/env python3
"""Derive OpenDive brand assets from the logo supplied by the user.

Outputs (in <repo>/assets/brand/):
  logo-full.png        the original artwork (mark + wordmark, white background)
  logo-full-trim.png   same, trimmed to its content with a small margin
  logo-mark.png        the round mark only, transparent background, 1024x1024
  app-icon.png         the mark on a white rounded tile, 1024x1024 (source for `tauri icon`)
  tray-icon.png        the tile at 64x64 (system tray)
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

src = Path(sys.argv[1])
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)

img = Image.open(src).convert("RGB")
W, H = img.size
img.save(out / "logo-full.png")


def content_bbox(im, threshold=24):
    """Bounding box of everything that is not (near) white."""
    diff = ImageChops.difference(im, Image.new("RGB", im.size, (255, 255, 255))).convert("L")
    return diff.point(lambda v: 255 if v > threshold else 0).getbbox()


# Full logo, trimmed.
x0, y0, x1, y1 = content_bbox(img)
m = 40
img.crop((max(0, x0 - m), max(0, y0 - m), min(W, x1 + m), min(H, y1 + m))).save(out / "logo-full-trim.png")

# The mark sits above the wordmark: find the blank horizontal band that separates them.
diff = ImageChops.difference(img, Image.new("RGB", img.size, (255, 255, 255))).convert("L")
mask = diff.point(lambda v: 255 if v > 24 else 0)
rows = [mask.crop((0, y, W, y + 1)).getbbox() is not None for y in range(H)]
first = rows.index(True)
split = None
for y in range(first + 200, H):
    if not rows[y]:
        split = y
        break
if split is None:
    sys.exit("could not find the gap between the mark and the wordmark")
mx0, my0, mx1, my1 = content_bbox(img.crop((0, 0, W, split)))
print("mark bbox:", mx0, my0, mx1, my1, "split row:", split)

side = max(mx1 - mx0, my1 - my0)
cx, cy = (mx0 + mx1) / 2, (my0 + my1) / 2
box = (round(cx - side / 2), round(cy - side / 2), round(cx + side / 2), round(cy + side / 2))
mark_rgb = img.crop(box)

# White -> alpha with un-premultiplied colour so edges stay clean on any background.
T = 56.0
px = mark_rgb.load()
rgba = Image.new("RGBA", mark_rgb.size)
qx = rgba.load()
for y in range(mark_rgb.size[1]):
    for x in range(mark_rgb.size[0]):
        r, g, b = px[x, y]
        a = max(0.0, min(1.0, (248 - min(r, g, b)) / T))
        if a <= 0.0:
            qx[x, y] = (255, 255, 255, 0)
            continue
        f = lambda c: max(0, min(255, round((c - (1 - a) * 255) / a)))  # noqa: E731
        qx[x, y] = (f(r), f(g), f(b), round(a * 255))

SIZE = 1024
pad = round(SIZE * 0.04)
mark = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
inner = rgba.resize((SIZE - 2 * pad, SIZE - 2 * pad), Image.LANCZOS)
mark.alpha_composite(inner, (pad, pad))
mark.save(out / "logo-mark.png")

# App icon: white rounded tile, mark at ~76 % of the tile.
SS = 4
tile_mask = Image.new("L", (SIZE * SS, SIZE * SS), 0)
margin = round(SIZE * 0.06) * SS
ImageDraw.Draw(tile_mask).rounded_rectangle(
    (margin, margin, SIZE * SS - margin, SIZE * SS - margin), radius=round(SIZE * 0.2) * SS, fill=255
)
tile_mask = tile_mask.resize((SIZE, SIZE), Image.LANCZOS)
tile = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
tile.paste(Image.new("RGBA", (SIZE, SIZE), (255, 255, 255, 255)), (0, 0), tile_mask)
m_side = round(SIZE * 0.68)
tile.alpha_composite(rgba.resize((m_side, m_side), Image.LANCZOS), ((SIZE - m_side) // 2, (SIZE - m_side) // 2))
tile.save(out / "app-icon.png")
tile.resize((64, 64), Image.LANCZOS).save(out / "tray-icon.png")
print("written:", sorted(p.name for p in out.iterdir()))
