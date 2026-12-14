#!/usr/bin/env python3
"""Generate the RinDeck app icon set from one vector-ish drawing.

Outputs assets/icon.png (1024), assets/icon.ico (multi-size for Windows) and
assets/icon.iconset/ (macOS iconset). Rerun after changing the drawing; the
committed PNG/ICO are the artifacts the build reads.
"""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
SIZE = 1024
S = 2  # supersample factor
W = SIZE * S

ACCENT = (79, 209, 255)
ACCENT2 = (255, 95, 162)


def lerp(a: int, b: int, t: float) -> int:
    return round(a + (b - a) * t)


def gradient_disc(radius: int, inner: float = 0.0) -> Image.Image:
    """A horizontal cyan→pink gradient disc (ring when inner > 0), RGBA."""
    img = Image.new("RGBA", (radius * 2, radius * 2), (0, 0, 0, 0))
    px = img.load()
    for y in range(radius * 2):
        dy = y - radius
        for x in range(radius * 2):
            dx = x - radius
            d = math.hypot(dx, dy)
            if d > radius or d < inner * radius:
                continue
            t = max(0.0, min(1.0, (x + y) / (radius * 4)))
            c = (lerp(ACCENT[0], ACCENT2[0], t), lerp(ACCENT[1], ACCENT2[1], t), lerp(ACCENT[2], ACCENT2[2], t))
            a = 255
            edge = radius - d
            if edge < 2 * S:
                a = round(255 * max(0.0, edge / (2 * S)))
            px[x, y] = (c[0], c[1], c[2], a)
    return img


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def background() -> Image.Image:
    # Vertical navy gradient with a soft diagonal aurora, matching the shell's
    # --bg and the accent colours on the brand dot.
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    px = img.load()
    cx, cy = W * 0.78, W * 0.18
    for y in range(W):
        for x in range(W):
            t = y / W
            r = lerp(16, 8, t)
            g = lerp(22, 11, t)
            b = lerp(34, 18, t)
            d = math.hypot(x - cx, y - cy) / (W * 0.85)
            glow = max(0.0, 1.0 - d) ** 2
            r = min(255, r + round(glow * 30 * 0.4))
            g = min(255, g + round(glow * 120 * 0.4))
            b = min(255, b + round(glow * 200 * 0.4))
            px[x, y] = (r, g, b, 255)
    return img


def draw() -> Image.Image:
    img = background()

    # Soft glow behind the ring.
    glow = gradient_disc(round(W * 0.40), inner=0.62)
    blur = glow.filter(ImageFilter.GaussianBlur(W * 0.035))
    img.alpha_composite(blur, (W // 2 - blur.width // 2, W // 2 - blur.height // 2))

    # The ring: the brand dot scaled up.
    ring = gradient_disc(round(W * 0.33), inner=0.68)
    img.alpha_composite(ring, (W // 2 - ring.width // 2, W // 2 - ring.height // 2))

    # "R" in the middle, white, optically centred.
    font_path = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    font = ImageFont.truetype(font_path, round(W * 0.30))
    text_layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(text_layer)
    box = d.textbbox((0, 0), "R", font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    tx = (W - tw) // 2 - box[0]
    ty = (W - th) // 2 - box[1] - round(W * 0.005)
    d.text((tx, ty), "R", font=font, fill=(244, 247, 252, 255))
    img.alpha_composite(text_layer)

    # Glossy top highlight on the glass tile.
    gloss = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse((-W * 0.25, -W * 0.55, W * 1.25, W * 0.55), fill=(255, 255, 255, 22))
    gloss = gloss.filter(ImageFilter.GaussianBlur(W * 0.02))
    img.alpha_composite(gloss)

    # Rounded square crop; transparent outside the tile so the OS mask can do
    # its own squircle on top without square corners peeking through.
    mask = rounded_mask(W, round(W * 0.22))
    img.putalpha(Image.composite(img.getchannel("A"), Image.new("L", (W, W), 0), mask))
    return img.resize((SIZE, SIZE), Image.LANCZOS)


def main() -> None:
    ASSETS.mkdir(exist_ok=True)
    icon = draw()
    icon.save(ASSETS / "icon.png")

    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    icon.save(ASSETS / "icon.ico", format="ICO", sizes=[(n, n) for n in ico_sizes])

    iconset = ASSETS / "icon.iconset"
    iconset.mkdir(exist_ok=True)
    for base in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            px = base * scale
            name = f"icon_{base}x{base}{'@2x' if scale == 2 else ''}.png"
            icon.resize((px, px), Image.LANCZOS).save(iconset / name)
    print(f"wrote {ASSETS / 'icon.png'}, {ASSETS / 'icon.ico'}, {iconset}")


if __name__ == "__main__":
    main()
