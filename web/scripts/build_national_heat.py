#!/usr/bin/env python3
"""One heat image per drone for the whole map, for the zoomed-out view (web/src/main.js layer 'heat-nat').

Every region's heatlo_<drone>.png is already a palette PNG on a Web Mercator grid (spotfinder/export.py
_heat_png, block=4), with the palette index rising with the score. This lays them all on one coarser
Mercator grid and keeps the highest index per pixel (overlapping regions agree there anyway), so the app can
draw the same rounded lime squares across the country from one small file.

  python3 web/scripts/build_national_heat.py [--data web/public/data] [--px 1200]

Writes <data>/national_heat_<drone>.png and <data>/national_heat.json ({"corners": [[w,n],[e,n],[e,s],[w,s]]}).
Run it after every region data update, with the national rebuild.
"""
import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

R = 6378137.0
PROFILES = ("freestyle5", "cine5", "cine85")


def merc(lon, lat):
    return R * math.radians(lon), R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def unmerc(x, y):
    return math.degrees(x / R), math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2)


def rect(corners):
    """[[w,n],[e,n],[e,s],[w,s]] lon/lat -> (x0, y0, x1, y1) in Mercator metres."""
    lons = [c[0] for c in corners]
    lats = [c[1] for c in corners]
    x0, y0 = merc(min(lons), min(lats))
    x1, y1 = merc(max(lons), max(lats))
    return x0, y0, x1, y1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, default=Path(__file__).resolve().parents[1] / "public" / "data")
    ap.add_argument("--px", type=float, default=1200.0, help="Mercator metres per pixel (1200 holds to zoom 11)")
    a = ap.parse_args()
    regs = json.loads((a.data / "regions.json").read_text())
    regs = regs if isinstance(regs, list) else regs["regions"]

    found = []
    for r in regs:
        meta = a.data / r["key"] / "meta.json"
        if not meta.exists():
            continue
        m = json.loads(meta.read_text())["region"]
        corners = m.get("heat_lo_corners") or m.get("heat_corners")
        if corners:
            found.append((r["key"], rect(corners)))
    X0 = min(b[0] for _, b in found)
    Y0 = min(b[1] for _, b in found)
    X1 = max(b[2] for _, b in found)
    Y1 = max(b[3] for _, b in found)
    W = math.ceil((X1 - X0) / a.px)
    H = math.ceil((Y1 - Y0) / a.px)
    X1, Y1 = X0 + W * a.px, Y0 + H * a.px

    for prof in PROFILES:
        nat = np.zeros((H, W), dtype=np.uint8)
        palette = transparency = None
        used = 0
        for key, (x0, y0, x1, y1) in found:
            p = a.data / key / f"heatlo_{prof}.png"
            if not p.exists():
                continue
            im = Image.open(p)
            if im.mode != "P":
                continue
            if palette is None:
                palette, transparency = im.getpalette(), im.info.get("transparency")
            idx = np.asarray(im)
            h, w = idx.shape
            ys, xs = np.nonzero(idx)
            if not len(xs):
                used += 1
                continue
            mx = x0 + (xs + 0.5) * (x1 - x0) / w
            my = y1 - (ys + 0.5) * (y1 - y0) / h
            cols = np.clip(((mx - X0) / a.px).astype(int), 0, W - 1)
            rows = np.clip(((Y1 - my) / a.px).astype(int), 0, H - 1)
            np.maximum.at(nat, (rows, cols), idx[ys, xs])
            used += 1
        out = Image.fromarray(nat, "P")
        out.putpalette(palette)
        kw = {"transparency": transparency} if transparency is not None else {}
        tmp = a.data / f".national_heat_{prof}.png.tmp"
        out.save(tmp, format="PNG", optimize=True, **kw)
        tmp.replace(a.data / f"national_heat_{prof}.png")
        print(f"{prof}: {used} regions -> {W}x{H} px, {(a.data / f'national_heat_{prof}.png').stat().st_size // 1024} KB")

    (w_, n_), (e_, s_) = unmerc(X0, Y1), unmerc(X1, Y0)
    info = {"corners": [[w_, n_], [e_, n_], [e_, s_], [w_, s_]], "px_m": a.px, "regions": len(found)}
    tmp = a.data / ".national_heat.json.tmp"
    tmp.write_text(json.dumps(info, separators=(",", ":")))
    tmp.replace(a.data / "national_heat.json")


if __name__ == "__main__":
    main()
