"""Lighthouses the map names, as the laser points say they are: where the axis is, how high, how wide at the top and the foot.

From above a slim round tower gives a few points a metre, too few for the roof fitting, which makes a stump and a thin tree of it. But the
map says a lighthouse stands there, and those few points are enough to measure one. The gallery and lantern are typical; so is the paint
where the map doesn't say. Used by landmarks.py for every region; the ones built by hand win."""

from __future__ import annotations

import logging

import numpy as np
import shapely

log = logging.getLogger(__name__)

LOOK_M = 14.0
NEAR_M = 6.5                    # the map's point is this good; beyond it stand masts and trees
LOW_M, HIGH_M = 6.0, 60.0
SLIM_M = 4.6                    # wider than this half way up: not a tower
STOUT = 2.2                     # at least this many times higher than wide
HEAD_M = 24.0                   # blocks this near one that stands in the water are the pier it stands on
HAND_M = 30.0                   # this near one made by hand it's that one
STONE = {"stone", "granite", "sandstone", "limestone"}
PAINT = {"red": "red", "green": "green", "blue": "blue"}


def mapped(region) -> list[tuple[float, float, dict]]:
    from .sources import osm
    out = []
    for g in osm.extract(region).values():
        if not hasattr(g, "geometry") or "tags" not in g:
            continue
        for t, geom in zip(g["tags"], g.geometry.values):
            if t.get("man_made") != "lighthouse" and t.get("building") != "lighthouse":
                continue
            c = geom.centroid
            if not any(np.hypot(c.x - x, c.y - y) < HAND_M for x, y, _ in out):
                out.append((c.x, c.y, t))
    return out


def fit(x, y, z, at) -> dict | None:
    """Points round a mapped lighthouse (metres) -> {at, foot, top, r0: half width at the foot, r1: under the gallery}, or None: too low, too
    wide, or hardly seen."""
    x, y, z = (np.asarray(v, dtype="float64") for v in (x, y, z))
    m = np.hypot(x - at[0], y - at[1]) < LOOK_M
    x, y, z = x[m], y[m], z[m]
    if len(z) < 20:
        return None
    foot = float(np.percentile(z, 2))
    close = np.flatnonzero(np.hypot(x - at[0], y - at[1]) < NEAR_M)
    for i in close[np.argsort(-z[close])][:12]:                        # the highest thing with company: not a bird, not a stray echo
        near = (np.hypot(x - x[i], y - y[i]) < 3.0) & (z > z[i] - 6.0)
        if near.sum() >= 6:
            break
    else:
        return None
    top = float(z[i])
    c = np.array([np.median(x[near]), np.median(y[near])])
    for _ in range(4):
        d = np.hypot(x - c[0], y - c[1])
        k = (d < 4.0) & (z > top - max(6.0, 0.4 * (top - foot)))
        c = np.array([(np.percentile(x[k], 5) + np.percentile(x[k], 95)) / 2, (np.percentile(y[k], 5) + np.percentile(y[k], 95)) / 2])
    high = top - foot
    if not LOW_M <= high <= HIGH_M or np.hypot(*(c - at)) > 9.0:
        return None
    d, up = np.hypot(x - c[0], y - c[1]), (z - foot) / high
    waist = d[(up > 0.35) & (up < 0.8) & (d < 9.0)]
    if len(waist) >= 6 and np.median(waist) > SLIM_M:
        return None
    hs, rs = [], []
    for a in np.arange(0.3, 0.8, 0.1):
        q = d[(up >= a) & (up < a + 0.1) & (d < 6.0)]
        if len(q) >= 3:
            hs.append(a + 0.05)
            rs.append(np.percentile(q, 80))
    r = float(np.clip(np.percentile(rs, 35) if rs else 0.075 * high + 0.8, 0.9, SLIM_M))
    slope = float(np.clip(0.035 * high, 0.15, 1.1))                    # they taper; which slices were hit is luck
    r0, r1 = r + slope / 2, max(0.8, r - slope / 2)
    rail = d[(up > 0.74) & (up < 0.88) & (d < 6.0)]
    if len(rail) >= 5:                                                  # no wider than its own gallery: a broad foot isn't the tower
        r1 = max(0.8, min(r1, float(np.percentile(rail, 90)) - 0.4))
        r0 = min(r0, r1 + 1.4 * slope)
    if high < STOUT * (r0 + r1):                                       # a square light on a quay, or the house beside one
        return None
    return {"at": (float(c[0]), float(c[1])), "foot": foot, "top": top, "r0": r0, "r1": r1}


def paint(tags: dict) -> str:
    col, mat = str(tags.get("building:colour") or tags.get("colour") or "").lower(), str(tags.get("building:material") or tags.get("material") or "").lower()
    return PAINT.get(col) or ("granite" if mat in STONE and col not in ("white", "#ffffff") else "white")


def build(got: dict, kind: str):
    from .landmarks import _lantern

    def make(m):
        at, foot, top, r0, r1 = got["at"], got["foot"], got["top"], got["r0"], got["r1"]
        high = top - foot
        light = float(np.clip(0.24 * high, 2.4, 7.5))
        z = top - light                                                 # floor of the gallery
        lens = float(np.clip(0.68 * r1, 0.6, 2.1))
        m.turned(kind, at, [(r0 * 1.12, foot - 2.0), (r0 * 1.12, foot + 0.5), (r0, foot + 0.6), (r1, z - 0.7), (r1 * 1.08, z - 0.5), (r1 + 0.65, z - 0.2), (r1 + 0.65, z)], 28)
        _lantern(m, at, z, r1 + 0.55, lens, z + 0.66 * light, top, kind)
    return make


def at_sea(region, at) -> bool:
    """Is it mostly water round about? Then it stands on the head of a pier."""
    import rasterio
    f = region.cache_dir / "water_1m.tif"
    if not f.exists():
        return False
    with rasterio.open(f) as ds:
        a = np.arange(0, 2 * np.pi, np.pi / 12)
        return float(np.mean([v[0] == 1 for r in (22.0, 32.0) for v in ds.sample(np.c_[at[0] + r * np.cos(a), at[1] + r * np.sin(a)])])) > 0.55


def landmarks(region, by_hand=()) -> list:
    from .landmarks import Landmark
    from .laz_points import iter_spot_points
    from .rooftops import square_frame
    hand = [k.clear for k in by_hand if k.clear is not None and not k.clear.is_empty]
    todo = {f"{i}": (x, y, t) for i, (x, y, t) in enumerate(mapped(region)) if not any(g.distance(shapely.Point(x, y)) < HAND_M for g in hand)}
    if not todo:
        return []
    frames = {k: square_frame(int(x // 320), int(y // 320)) for k, (x, y, _) in todo.items()}
    out = []
    for k, p in iter_spot_points(region, frames, also={k: shapely.Point(x, y).buffer(LOOK_M + 1).bounds for k, (x, y, _) in todo.items()}):
        x, y, tags = todo[k]
        name = tags.get("name") or "a lighthouse"
        ok = ~np.isin(p.cls, (7, 18))
        got = fit(p.x[ok], p.y[ok], p.z[ok], (x, y)) if p.src == "laz" else None
        if not got:
            log.info("%s (%.0f, %.0f): too few points, or no tower", name, x, y)
            continue
        out.append(Landmark(f"light {x:.0f} {y:.0f}", build(got, paint(tags)), shapely.Point(got["at"]).buffer(got["r0"] + 2.0), got["foot"] + 2.5,
                            old=((shapely.Point(got["at"]).buffer(HEAD_M), "pier"),) if at_sea(region, got["at"]) else ()))
        log.info("%s: %.1f m high, %.1f m wide", name, got["top"] - got["foot"], 2 * got["r0"])
    return sorted(out, key=lambda k: k.name)
