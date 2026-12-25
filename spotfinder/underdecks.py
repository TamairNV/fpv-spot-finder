"""The newer laser surveys call many bridge decks "ground", so in heights made from them the bridge is a dam and nothing can be flown under.

Where a road, railway or path is mapped as being on a bridge and the ground drops away on BOTH sides of it, the ground under it is
taken from beside it, or from an older survey that has it right (--older: the EA's own 2 m heights, where a region has them).
Everything else stays as it was measured.

    python -m spotfinder.underdecks <region> <dtm in> <dtm out> [--ndsm <in> <out>] [--older <dtm>]

A new file each time, never the one that was read: other projects share the heights.
"""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage

log = logging.getLogger(__name__)
DROP_M = 1.6         # lower than the deck by this much is off the deck
REACH_M = 22.0       # half of the widest deck, seen from the mapped line
BESIDE_M = 9.0       # how far beyond its edge the ground is looked at
STEP_M = 1.0
WALL_M, SHEER = 4, 0.8
NEAR = 4             # steps along the bridge


def lines(region) -> list:
    """Every mapped stretch on a bridge, as lines in BNG."""
    from . import bridges
    from .sources import overture
    out = [g for g in overture.load_bridges(region).geometry]
    for s in bridges.sites(region)[0]:
        g = s.along if s.outline else s.geom if s.rank == 1 else None          # rank 2: Overture's whole segments, most of them no bridge
        out += [p for p in shapely.get_parts(g) if p.geom_type == "LineString"] if g is not None else []
    return [g for g in out if g.length > 2]


def across(z: np.ndarray, at, line, sheer_only=True, reach=REACH_M, beside=BESIDE_M):
    """The cells under one line -> rows, columns, the ground there. z: heights; at(x, y) -> row, column as numbers with a fraction"""
    n = max(2, int(np.ceil(line.length / STEP_M)) + 1)
    s = np.linspace(0, line.length, n)
    p = shapely.get_coordinates(shapely.line_interpolate_point(line, s))
    a = shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(0, s - 3)))
    b = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(line.length, s + 3)))
    d = b - a
    d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    off = np.arange(-(reach + beside), reach + beside + 0.1, STEP_M)
    r, c = at(p[:, :1] - d[:, 1:] * off, p[:, 1:] + d[:, :1] * off)
    r, c = np.floor(r).astype(int), np.floor(c).astype(int)
    ok = (r >= 0) & (c >= 0) & (r < z.shape[0]) & (c < z.shape[1])
    v = np.where(ok, z[np.clip(r, 0, z.shape[0] - 1), np.clip(c, 0, z.shape[1] - 1)], np.nan)
    mid = len(off) // 2
    with np.errstate(all="ignore"):
        top = np.nanmedian(v[:, mid - 1:mid + 2], axis=1)
    low = v < top[:, None] - DROP_M
    got = []
    for side in (slice(mid, None, -1), slice(mid, None)):          # from the middle outwards, left and right
        w = low[:, side]
        edge = np.where(w.any(1), w.argmax(1), 10 ** 6)
        k = np.arange(w.shape[1])[None]
        beyond = np.where((k > edge[:, None]) & (k <= edge[:, None] + beside), v[:, side], np.nan)
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            g = np.nanpercentile(beyond, 30, axis=1)
        # a deck ends at once, a bank slopes away: how much of the way down is done within WALL_M round the edge
        e = np.minimum(edge, w.shape[1] - 1)
        far = np.minimum(e + WALL_M // 2 + 1, w.shape[1] - 1)
        h, q = np.arange(n), v[:, side]
        with np.errstate(all="ignore"):
            sheer = (q[h, np.maximum(0, e - WALL_M // 2)] - np.fmin(q[h, far], q[h, np.maximum(0, far - 1)])) > SHEER * (top - g)
        sheer = ndimage.maximum_filter1d((sheer & (edge < reach)).astype("uint8"), 2 * NEAR + 1) > 0          # a pier or a tree on the edge hides it here and there
        got.append((np.where(sheer, edge, 10 ** 6) if sheer_only else edge, g))
    (el, gl), (er, gr) = got
    on = (el < reach) & (er < reach) & np.isfinite(gl) & np.isfinite(gr)
    if not on.any():
        return None
    k = np.arange(len(off))[None] - mid
    inside = on[:, None] & (k >= -el[:, None] - 1) & (k <= er[:, None] + 1) & ok
    el, er = np.where(on, el, 1), np.where(on, er, 1)
    t = np.clip((k + el[:, None]) / np.maximum(1, el + er)[:, None], 0, 1)
    new = gl[:, None] * (1 - t) + gr[:, None] * t
    return r[inside], c[inside], new[inside]


def cut(z: np.ndarray, at, bridges: list, older: np.ndarray | None = None) -> np.ndarray:
    """The heights without the decks in them. older: heights of the same cells that never had them, NaN where unknown"""
    def under(sheer_only):
        out = np.full(z.shape, np.inf, "float32")
        for g in bridges:
            got = across(z, at, g, sheer_only)
            if got is not None:
                np.minimum.at(out, (got[0], got[1]), got[2].astype("float32"))
        return out
    new = under(True)
    if older is not None:
        new = np.where(np.isfinite(older), np.where(np.isfinite(under(False)), older, np.inf), new)
    return np.where(z > new + 0.4, new, z).astype(z.dtype)


def higher(ndsm: np.ndarray, by: np.ndarray) -> np.ndarray:
    """Heights above the ground after the ground went down `by` metres. The file holds quarter metres in a byte, 255 = unknown"""
    up = np.where(by > 0.4, np.round(by * 4), 0)
    return np.where(ndsm == 255, 255, np.minimum(254, ndsm.astype("float32") + up)).astype(ndsm.dtype)


def main(argv=None) -> None:
    import rasterio

    from .config import load_region
    argv = list(sys.argv[1:] if argv is None else argv)
    region, jobs = load_region(argv[0]), [(Path(argv[1]), Path(argv[2]))]
    if "--ndsm" in argv:
        i = argv.index("--ndsm")
        jobs.append((Path(argv[i + 1]), Path(argv[i + 2])))
    for a, b in jobs:
        if b.exists() and os.path.samefile(a, b):
            raise SystemExit("the same file: write a new one")
    todo = lines(region)
    old = Path(argv[argv.index("--older") + 1]) if "--older" in argv else None
    lower = None
    for a, b in jobs:
        with rasterio.open(a) as src:
            z, meta, t = src.read(1), src.profile, src.transform
        if lower is None:
            was = None
            if old:
                with rasterio.open(old) as src:
                    if src.shape != z.shape or src.transform != t:
                        raise SystemExit("the older heights are on another grid")
                    was = src.read(1)
            new = cut(z, lambda x, y: ((t.f - y) / -t.e, (x - t.c) / t.a), todo, was)
            lower = (np.where(np.isfinite(z), z - new, 0), t)
            print(f"{len(todo)} mapped stretches; ground under decks put right on {(lower[0] > 0.4).sum() * t.a * t.a / 1e4:.1f} ha, by {np.median(lower[0][lower[0] > 0.4]) if (lower[0] > 0.4).any() else 0:.1f} m")
        else:          # heights above the ground: what stands there is that much higher above it now
            d, u = lower
            r, c = (np.floor((u.f - (t.f + t.e * (np.arange(z.shape[0]) + 0.5))) / -u.e).astype(int), np.floor((t.c + t.a * (np.arange(z.shape[1]) + 0.5) - u.c) / u.a).astype(int))
            new = higher(z, d[np.ix_(np.clip(r, 0, d.shape[0] - 1), np.clip(c, 0, d.shape[1] - 1))])
        tmp = b.with_name(f".{b.name}.tmp")
        with rasterio.open(tmp, "w", **meta) as dst:
            dst.write(new.astype(meta["dtype"]), 1)
        tmp.replace(b)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
