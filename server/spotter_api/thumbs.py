"""List thumbnails: a spot's 2 m preview grid, shaded from above, as a 120x120 WebP (a few KB).

The web app can draw these itself (web/src/thumbs.js, which this follows line for line, and which is still
what offline copies use), but for that a phone downloads the 27 KB grid of every row it scrolls past.
"""
from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

OUT = 120
SS = 4  # overlay supersampling: ImageDraw has no anti-aliasing
RES = 2.0
GROUND = np.array([[172, 196, 136], [80, 146, 206], [96, 102, 108], [214, 194, 148], [122, 158, 92], [180, 174, 164],
                   [172, 196, 136], [172, 196, 136]], float)  # 6 and 7 as plain ground
TREE, TREE_TALL = np.array([68, 124, 58], float), np.array([28, 76, 34], float)
BUILDING, OTHER = np.array([232, 226, 214], float), np.array([143, 134, 120], float)
BUILDING_CLS, HARD = 5, 7


def shade(grid: np.ndarray) -> np.ndarray:
    """RGB preview grid (class, height x4, ground x2) -> shaded RGB of its middle three quarters."""
    n = grid.shape[0]
    red, hgt, gnd = (grid[..., i].astype(float) for i in range(3))
    cls = np.where((red >= 5) & (red <= 15), HARD, np.floor(red / 40 + 0.5)).astype(int).clip(0, 7)
    h = hgt * 0.25
    rgb = GROUND[cls]
    tall = (h >= 0.75) & (cls != 1) & (cls != 2)
    t = np.minimum(h / 25, 1)[..., None]
    rgb = np.where(tall[..., None], TREE + (TREE_TALL - TREE) * t, rgb)
    rgb = np.where((tall & (cls == BUILDING_CLS))[..., None], BUILDING, rgb)
    rgb = np.where((tall & (cls == HARD))[..., None], OTHER, rgb)
    z = np.pad(gnd * 0.5 + h, 1, mode="edge")
    dx = (z[1:-1, 2:] - z[1:-1, :-2]) / (2 * RES)
    dy = (z[2:, 1:-1] - z[:-2, 1:-1]) / (2 * RES)
    s = ((1 + 1.15 * dx + 1.15 * dy) / np.sqrt(dx * dx + dy * dy + 1)).clip(0.42, 1.38)
    band = np.pad(gnd // 10, 1, mode="edge")  # 5 m contours
    edge = (band[:-2, 1:-1] != band[1:-1, 1:-1]) | (band[1:-1, :-2] != band[1:-1, 1:-1])
    s = np.where((h < 0.75) & (cls != 1) & edge, s * 0.84, s)
    size = int(n * 0.75 + 0.5)
    o = int((n - size) / 2 + 0.5)
    return (rgb * s[..., None]).clip(0, 255)[o:o + size, o:o + size].round().astype(np.uint8)


def render(png: Path, details: dict | None = None, takeoff: dict | None = None) -> bytes:
    grid = np.asarray(Image.open(png).convert("RGB"))
    n = grid.shape[0]
    size = int(n * 0.75 + 0.5)
    o = int((n - size) / 2 + 0.5)
    im = Image.fromarray(shade(grid)).resize((OUT, OUT), Image.Resampling.BILINEAR if size <= OUT else Image.Resampling.BOX)

    ov = Image.new("RGBA", (OUT * SS, OUT * SS))
    d = ImageDraw.Draw(ov)
    half = n * RES / 2

    def px(x: float, y: float) -> tuple[float, float]:
        k = OUT * SS / size
        return ((x + half) / RES - o) * k, ((half - y) / RES - o) * k

    def ring(x, y, r, fill=None, outline=None, width=0.0):
        d.ellipse([x - r * SS, y - r * SS, x + r * SS, y + r * SS], fill=fill, outline=outline, width=round(width * SS))

    ring(OUT * SS / 2, OUT * SS / 2, OUT * 0.42, outline=(255, 255, 255, 31), width=1)
    det = details or {}
    for t in (det.get("lone_list") or [])[:24]:
        ring(*px(t[3], t[4]), 3.8, outline=(255, 184, 0, 230), width=1.6)
    for g in (det.get("gaps_list") or [])[:32]:
        x, y = px(g[4], g[5])
        ring(x, y, 4.2, fill=(255, 59, 127, 89))
        ring(x, y, 2.2, fill=(255, 59, 127, 255))
    path = [px(takeoff["dx"], takeoff["dy"])] if takeoff and "dx" in takeoff else []
    moves = (det.get("line") or {}).get("moves") or []
    for m in moves:
        if len(m) > 5 and isinstance(m[5], list) and len(m[5]) > 3:
            path.append(px(m[5][2], m[5][3]))
        path.append(px(m[3], m[4]))
    if moves and len(path) > 1:
        d.line(path, fill=(56, 189, 248, 255), width=round(2.2 * SS), joint="curve")
    if takeoff and "dx" in takeoff:
        x, y = px(takeoff["dx"], takeoff["dy"])
        ring(x, y, 4.2, fill=(9, 12, 16, 255))
        ring(x, y, 2.8, fill=(198, 255, 51, 255))
    small = ov.resize((OUT, OUT), Image.Resampling.LANCZOS)
    out = Image.alpha_composite(im.convert("RGBA"), small).convert("RGB")
    buf = io.BytesIO()
    out.save(buf, "WEBP", quality=66, method=4)
    return buf.getvalue()
