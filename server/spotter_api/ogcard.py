"""Share-preview images (1200x630 PNG) for /s/<region>/<profile>/<id> links.

A Reddit / Discord / WhatsApp unfurl used to show the same generic og-image.png for every spot.
This draws the spot itself: name, score in the OSD-bracket box, the rules verdict, a few stats and a
top-down "radar" of its fly-through gaps and lone trees, in the Spotter Night palette.
"""
from __future__ import annotations

import io
import math
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
BG = (32, 29, 26)          # --surface (Night)
RAISED = (44, 40, 36)
INK = (251, 243, 228)      # --ink (Night)
MUTED = (178, 168, 152)
SIGNAL = (212, 255, 63)    # --signal (Night)
ON_SIGNAL = (32, 29, 26)
POP = (255, 156, 207)      # --pop (Night)
TREE = (74, 222, 128)
CLEAR = (94, 200, 255)
PART = (255, 184, 0)
NO = (255, 59, 92)

FONTS = Path(__file__).with_name("fonts")


@lru_cache(maxsize=32)
def _display(size: int, weight: int = 800) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(str(FONTS / "BricolageGrotesque.ttf"), size)
    try:
        f.set_variation_by_axes([min(96, max(12, size)), weight, 100])
    except Exception:
        pass
    return f


@lru_cache(maxsize=16)
def _mono(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / "DejaVuSansMono-Bold.ttf"), size)


def _wrap(draw: ImageDraw.ImageDraw, text: str, font, width: int, max_lines: int) -> list[str]:
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if draw.textlength(trial, font=font) <= width:
            cur = trial
            continue
        if cur:
            lines.append(cur)
        cur = w
        if len(lines) == max_lines:
            break
    if cur and len(lines) < max_lines:
        lines.append(cur)
    if len(lines) == max_lines and " ".join(lines) != " ".join(words):
        last = lines[-1]
        while last and draw.textlength(last + "…", font=font) > width:
            last = last[:-1]
        lines[-1] = last.rstrip() + "…"
    return lines


def _brackets(d: ImageDraw.ImageDraw, x0, y0, x1, y1, color, arm=22, w=5, off=10):
    x0, y0, x1, y1 = x0 - off, y0 - off, x1 + off, y1 + off
    for (cx, cy, sx, sy) in ((x0, y0, 1, 1), (x1, y0, -1, 1), (x0, y1, 1, -1), (x1, y1, -1, -1)):
        d.line([(cx, cy), (cx + sx * arm, cy)], fill=color, width=w)
        d.line([(cx, cy), (cx, cy + sy * arm)], fill=color, width=w)


def _verdict(props: dict, profile: str) -> tuple[str, tuple]:
    pct = int((props.get("legal") or {}).get("a3_clear_pct") or 0)
    if profile == "cine85":
        return ("A1 · SUB-250", CLEAR)
    if pct >= 90:
        return ("A3 CLEAR", CLEAR)
    if pct >= 30:
        return (f"PART A3 · {pct}%", PART)
    return ("SUB-250 ONLY", NO)


def _radar(img: Image.Image, box, center, radius_m, gaps, lone, takeoff):
    x0, y0, x1, y1 = box
    d = ImageDraw.Draw(img, "RGBA")
    d.rounded_rectangle(box, radius=28, fill=RAISED)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    R = (x1 - x0) / 2 - 34
    # faint grid, like the lime heat squares
    step = (x1 - x0) / 12
    for i in range(12):
        for j in range(12):
            gx, gy = x0 + i * step + 4, y0 + j * step + 4
            if math.hypot(gx + step / 2 - cx, gy + step / 2 - cy) < R - step / 3:
                d.rounded_rectangle((gx, gy, gx + step - 8, gy + step - 8), radius=6, fill=(212, 255, 63, 22))
    # dashed range circle
    for a in range(0, 360, 8):
        t0, t1 = math.radians(a), math.radians(a + 4)
        d.line([(cx + R * math.cos(t0), cy + R * math.sin(t0)), (cx + R * math.cos(t1), cy + R * math.sin(t1))],
               fill=(*INK, 150), width=3)
    if not center or not radius_m:
        return
    lon0, lat0 = center
    kx = 111_320 * math.cos(math.radians(lat0))
    scale = R / (radius_m * 1.15)

    def xy(lon, lat):
        return cx + (lon - lon0) * kx * scale, cy - (lat - lat0) * 110_540 * scale

    def inside(px, py):
        return math.hypot(px - cx, py - cy) <= R + 6

    for t in lone[:60]:
        px, py = xy(t[0], t[1])
        if inside(px, py):
            r = 7 + min(8, (t[2] if len(t) > 2 else 8) / 3)
            d.ellipse((px - r, py - r, px + r, py + r), fill=(*TREE, 230))
    for g in gaps[:80]:
        px, py = xy(g[0], g[1])
        if inside(px, py):
            r = 9 + min(7, (g[2] if len(g) > 2 else 4) / 1.5)
            d.ellipse((px - r, py - r, px + r, py + r), outline=(*POP, 255), width=4)
    if takeoff and takeoff.get("lon") is not None:
        px, py = xy(takeoff["lon"], takeoff["lat"])
        if inside(px, py):
            d.ellipse((px - 11, py - 11, px + 11, py + 11), fill=SIGNAL, outline=BG, width=3)
    d.text((x0 + 22, y1 - 40), "N ↑  LiDAR top-down", font=_mono(18), fill=MUTED)


def render(props: dict, profile_key: str, profile_label: str, total: int | None,
           details: dict | None, radius_m: float | None) -> bytes:
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    # brand
    d.rounded_rectangle((60, 52, 84, 76), radius=6, fill=SIGNAL)
    d.text((96, 44), "Spotter", font=_display(34), fill=INK)
    d.text((240, 56), "FPV SPOT FINDER · UK", font=_mono(18), fill=MUTED)

    # title + place
    title = props.get("title") or "FPV spot"
    tf = _display(62)
    lines = _wrap(d, title, tf, 600, 2)
    y = 118
    for ln in lines:
        d.text((60, y), ln, font=tf, fill=INK)
        y += 70
    place = " · ".join(x for x in (props.get("locality"), props.get("gridref")) if x)
    if place:
        d.text((62, y + 8), place, font=_mono(22), fill=MUTED)

    # score box with OSD brackets
    sy = 352
    d.rectangle((70, sy, 230, sy + 160), fill=SIGNAL)
    _brackets(d, 70, sy, 230, sy + 160, SIGNAL)
    score = str(int(props.get("score") or 0))
    sf = _display(104)
    tw = d.textlength(score, font=sf)
    d.text((150 - tw / 2, sy + 14), score, font=sf, fill=ON_SIGNAL)
    d.text((270, sy + 6), "OUT OF 100", font=_mono(24), fill=INK)
    rank = props.get("rank")
    ctx = f"#{rank}{f' of {total}' if total else ''} for {profile_label}" if rank else profile_label
    d.text((270, sy + 42), ctx, font=_display(26, 500), fill=MUTED)

    # verdict + stats chips
    vt, vc = _verdict(props, profile_key)
    s = props.get("stats") or {}
    chips = [(vt, vc)]
    if s.get("gaps"):
        chips.append((f"{int(s['gaps'])} GAPS", POP))
    if s.get("lone_trees"):
        chips.append((f"{int(s['lone_trees'])} LONE TREES", TREE))
    elif s.get("max_height_m"):
        chips.append((f"TALLEST {round(float(s['max_height_m']))} M", INK))
    cx, cy = 270, sy + 98
    cf = _mono(20)
    for text, col in chips[:3]:
        w = d.textlength(text, font=cf) + 30
        if cx + w > 680:
            break
        d.rounded_rectangle((cx, cy, cx + w, cy + 40), radius=20, outline=col, width=3)
        d.text((cx + 15, cy + 8), text, font=cf, fill=col)
        cx += w + 10

    # call to action
    d.text((60, 560), "Fly it in 3D · check your video signal · free, no sign-up", font=_display(28, 600), fill=SIGNAL)

    # radar
    details = details or {}
    center = (props.get("preview") or {}).get("center")
    _radar(img, (720, 52, 1148, 480), center, radius_m, details.get("gaps_list") or [], details.get("lone_list") or [],
           props.get("takeoff"))
    d.text((724, 500), "pink = fly-through gaps", font=_mono(18), fill=POP)
    d.text((724, 526), "green = lone trees · lime = take-off", font=_mono(18), fill=MUTED)

    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()
