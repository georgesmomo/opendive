#!/usr/bin/env python3
"""Build the GitHub social preview image (1280x640) from the brand assets.

Usage:  python3 scripts/brand/make-social-preview.py [output.png]
Default output: <repo>/assets/brand/social-preview.png

Inputs (made by make-brand.py): assets/brand/logo-mark.png and assets/brand/logo-full.png.
Text is set in Ubuntu Sans when installed, otherwise DejaVu Sans (pass OPENDIVE_FONT=/path/to.ttf
to choose another). Upload the result in the repository's Settings > General > Social preview.
GitHub asks for a PNG, JPG or GIF under 1 MB; 1280x640 displays best.
"""
import os
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
BRAND = ROOT / "assets" / "brand"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else BRAND / "social-preview.png"

W, H = 1280, 640
BG = (247, 249, 248)
INK = (26, 31, 36)
MUTED = (84, 96, 104)
GREEN = (0, 195, 137)
TEAL = (10, 143, 110)
CHIP_BG = (229, 245, 239)


def font(size, weight="Regular"):
    candidates = [os.environ.get("OPENDIVE_FONT", "")]
    candidates += [
        "/usr/share/fonts/truetype/ubuntu/UbuntuSans[wdth,wght].ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if weight != "Regular" else "",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if path and Path(path).exists():
            f = ImageFont.truetype(path, size)
            try:
                f.set_variation_by_name(weight)
            except Exception:  # not a variable font, or no such instance
                pass
            return f
    return ImageFont.load_default(size)


def white_to_alpha(rgb):
    """White background -> transparency, colours un-premultiplied (same rule as make-brand.py)."""
    rgba = Image.new("RGBA", rgb.size)
    src, dst = rgb.load(), rgba.load()
    for y in range(rgb.size[1]):
        for x in range(rgb.size[0]):
            r, g, b = src[x, y]
            a = max(0.0, min(1.0, (248 - min(r, g, b)) / 56.0))
            if a <= 0.0:
                dst[x, y] = (255, 255, 255, 0)
                continue
            f = lambda c: max(0, min(255, round((c - (1 - a) * 255) / a)))  # noqa: E731
            dst[x, y] = (f(r), f(g), f(b), round(a * 255))
    return rgba


def wordmark():
    """The "OpenDive" lettering under the mark in logo-full.png, on a transparent background."""
    img = Image.open(BRAND / "logo-full.png").convert("RGB")
    w, h = img.size
    mask = ImageChops.difference(img, Image.new("RGB", img.size, (255, 255, 255))).convert("L")
    mask = mask.point(lambda v: 255 if v > 24 else 0)
    rows = [mask.crop((0, y, w, y + 1)).getbbox() is not None for y in range(h)]
    first = rows.index(True)
    split = next(y for y in range(first + 200, h) if not rows[y])
    lower = img.crop((0, split, w, h))
    lmask = mask.crop((0, split, w, h))
    return white_to_alpha(lower.crop(lmask.getbbox()))


canvas = Image.new("RGBA", (W, H), BG + (255,))
draw = ImageDraw.Draw(canvas)

# Soft brand glow behind the mark.
glow = Image.new("L", (W, H), 0)
ImageDraw.Draw(glow).ellipse((40, 90, 500, 550), fill=70)
glow = glow.resize((W // 8, H // 8)).resize((W, H), Image.BICUBIC)
canvas.paste(Image.new("RGBA", (W, H), CHIP_BG + (255,)), (0, 0), glow)

mark = Image.open(BRAND / "logo-mark.png").convert("RGBA").resize((380, 380), Image.LANCZOS)
canvas.alpha_composite(mark, (80, 130))

x0 = 520
wm = wordmark()
wm_h = 104
wm = wm.resize((round(wm.size[0] * wm_h / wm.size[1]), wm_h), Image.LANCZOS)
canvas.alpha_composite(wm, (x0, 118))

draw.text((x0, 262), "Open-source computer-use agent", font=font(44, "Bold"), fill=INK)
draw.text((x0, 316), "for any LLM: voice, screen, mouse and keyboard", font=font(32), fill=MUTED)

# Chips.
chips = ["Bring your own key", "Local models (Ollama)", "Linux X11 + GNOME Wayland", "MIT"]
cf = font(24, "Medium")
x, y = x0, 392
for label in chips:
    tw = draw.textlength(label, font=cf)
    if x + tw + 36 > W - 50:
        x, y = x0, y + 56
    draw.rounded_rectangle((x, y, x + tw + 36, y + 44), radius=22, fill=CHIP_BG, outline=(186, 228, 212))
    draw.text((x + 18, y + 8), label, font=cf, fill=TEAL)
    x += tw + 36 + 12

draw.text((x0, 548), "github.com/georgesmomo/opendive", font=font(24, "Medium"), fill=MUTED)

# Bottom accent bar, ink to green.
bar = Image.new("RGBA", (W, 10))
bd = ImageDraw.Draw(bar)
for i in range(W):
    t = i / (W - 1)
    bd.line((i, 0, i, 9), fill=tuple(round(INK[k] + (GREEN[k] - INK[k]) * t) for k in range(3)) + (255,))
canvas.alpha_composite(bar, (0, H - 10))

OUT.parent.mkdir(parents=True, exist_ok=True)
canvas.convert("RGB").save(OUT, optimize=True)
print("written:", OUT, os.path.getsize(OUT), "bytes")
