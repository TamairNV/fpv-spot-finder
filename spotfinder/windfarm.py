"""Wind turbines: the map knows where they stand, the laser points say how big they are.

    python -m spotfinder.windfarm <region> <finished squares> [--scenes <spots>] [--web <region's web data>] [--write]

Writes key `wind` into the squares' index.json, [[easting, northing, ground m, hub m, blade m], ...]: every turbine in the region and up to
FAR_M beyond it, because you can see them from there. The page draws them (docs/world-contract.md "Wind turbines"). In the squares and spots
it takes away what stood in for them: lone masts, thin "trees" and blocks made of laser hits on towers and blades.

A tower is the narrowest upright bunch of points by the map's node. The nacelle is the height with by far the most hits on it; the blades reach as
far as hits lie from there. The survey calls many of these hits noise, so that class counts. The turbines of a farm are normally one model:
they get the farm's usual sizes. One the laser missed gets those of a farm beside it, else it is taken for a small one. Safe to run again.
"""
from __future__ import annotations

import argparse
import ast
import json
import os
from collections import defaultdict
from pathlib import Path

import numpy as np

FAR_M = 9000.0
FARM_M = 1200.0            # this close, and within SAME of its height: one farm, one model
SAME = 0.12
AROUND_M = 75.0
BLADE = (0.42, 0.68)       # blade length over hub height, from the smallest to the largest there are; 0.58 is usual
LOWEST_HUB_M = 18.0
# published sizes where there are no laser points (open sea): bounds -> hub, blade, height of the foot over the sea-level datum
KNOWN = [
    ((455500, 526000, 461500, 531500), 80.0, 46.5, 0.7),            # Teesside offshore, 27 machines of 93 m across
    ((437000, 579500, 439500, 584500), 109.5, 82.0, 0.7),           # Blyth offshore, 5 machines of 164 m across, tips at 191.5 m
]
ROUND_M = 100.0            # the longest blades and their masts reach this far into the next square
NEXT_M = 600.0             # not seen by the laser, but this close to one that was: built later on the same farm
SMALL = (17.0, 6.5)        # any other the laser missed: a farm's own machine on a thin pole. On satellite pictures of 45 of them 33 were
# hub heights read off satellite pictures by the width of the tower's foot, good to a quarter or so. 0: nothing stands there
LOOKED = {"n1386747057": 34, "n7797061066": 40, "n8280784742": 45, "n5398804531": 40, "n6237886068": 35, "n2383670198": 24, "n4179116736": 60,
          "n8328751237": 24, "n8328751298": 24, "n8845769990": 30, "n9506370399": 55, "n13737993492": 30, "n364490043": 0, "n13066190640": 0,
          # round Manchester, by their shadows beside those of turbines the laser measured
          "n6711760645": 25, "n7818218728": 23, "n8240645420": 23, "n8373260405": 24, "n8485666076": 25, "n8485666077": 25, "n8486255953": 29,
          "n8553987554": 23, "n8849318481": 25, "n8872078633": 35, "n8872078634": 31, "n8887616128": 22, "n8984109219": 33, "n8984109220": 23,
          "n8984109221": 24, "n8984109222": 23, "n8993513601": 22, "n8993513605": 23, "n9104216687": 23, "n9172031457": 23, "n9455608384": 36,
          "n9524804002": 22, "n9585546877": 25, "n2449321520": 0, "n9119068365": 0}
TWICE_M = 6.0              # two on the map closer than this are one that was drawn twice


def nodes(region: str) -> dict[str, tuple[float, float]]:
    """Turbines in a region's map copy: {id: (easting, northing)}"""
    import geopandas as gpd

    f = Path(os.environ.get("SPOTFINDER_DATA", "data")) / "cache" / region / "osm_nodes.parquet"
    if not f.exists():
        return {}
    n = gpd.read_parquet(f)
    text = n.tags.astype(str)
    n = n[text.str.contains("generator") & text.str.contains("wind")].to_crs(27700)
    out = {}
    for i, p, t in zip(n.osm_id, n.geometry, n.tags):
        tags = dict(ast.literal_eval(t) if isinstance(t, str) else t)
        if tags.get("power") == "generator" and tags.get("generator:source") == "wind":
            out[str(i)] = (p.x, p.y)
    return out


def points(at: dict[str, tuple[float, float]], laz: Path) -> dict[str, np.ndarray]:
    """Laser points round each turbine: {id: [dx, dy, height, class]}. Reads whole tiles, a few million points at a time"""
    import laspy

    from .sources.lidar_laz import bng_to_os_tile

    by, got = defaultdict(set), defaultdict(list)
    for i, (x, y) in at.items():
        for dx in (-AROUND_M, AROUND_M):
            for dy in (-AROUND_M, AROUND_M):
                by[bng_to_os_tile(x + dx, y + dy)].add(i)
    some = laspy.DecompressionSelection.base() | laspy.DecompressionSelection.Z | laspy.DecompressionSelection.CLASSIFICATION
    for tile, ids in sorted(by.items()):
        f = laz / f"{tile}.laz"
        if not f.exists():
            continue
        with laspy.open(f, decompression_selection=some) as h:
            for c in h.chunk_iterator(3_000_000):
                x, y = np.asarray(c.x), np.asarray(c.y)
                for i in ids:
                    a, b = at[i]
                    m = (np.abs(x - a) < AROUND_M) & (np.abs(y - b) < AROUND_M)
                    if m.any():
                        got[i].append(np.c_[x[m] - a, y[m] - b, np.asarray(c.z)[m], np.asarray(c.classification)[m]])
    return {i: np.vstack(v) for i, v in got.items()}


def measure(p: np.ndarray) -> dict | None:
    """One turbine's points -> where its tower stands (from the node), ground, hub, blade, and `sure`: how clearly the nacelle showed"""
    x, y, z, c = p.T
    r, floor = np.hypot(x, y), (c == 2) | (c == 9)
    q = (r < 15) & floor
    if q.sum() < 6:
        q = (r < 45) & floor
    if q.sum() < 6:
        return None
    ground = float(np.median(z[q]))
    h = z - ground
    high = (h > 14) & (h < 190)
    near = high & (r < 25)
    out = {"ground": ground, "seen": bool(near.sum() >= 5)}
    if not out["seen"]:
        return out
    xx, yy, hh = x[near], y[near], h[near]
    best = max(((len(np.unique(hh[m] // 4)), int(m.sum()), a, b) for a, b in sorted({(round(a), round(b)) for a, b in zip(xx, yy)})
                for m in [np.hypot(xx - a, yy - b) < 2.5]), default=None)
    if best is None or best[0] < 3:
        # perhaps only its head was hit: many points at one height and in one place, with nothing above
        up = hh > 22
        for v in np.arange(22.0, hh.max(), 0.5) if up.sum() >= 12 else []:
            m = (hh > v) & (hh <= v + 3)
            if m.sum() >= 12 and m.sum() > 0.5 * up.sum() and np.hypot(xx[m].std(), yy[m].std()) < 4.5:
                return {**out, "dx": 0.0, "dy": 0.0, "hub": float(v), "reach": 0.0, "sure": 1.0, "head": True}
        return {**out, "seen": False}
    a, b = best[2], best[3]
    for _ in range(3):
        m = np.hypot(xx - a, yy - b) < 2.8
        a, b = float(np.median(xx[m])), float(np.median(yy[m]))
    d = np.hypot(x - a, y - b)
    tower = float(np.sort(h[high & (d < 2.8)])[-2])
    by = h[high & (d < 8)]
    levels = np.arange(max(14.0, 0.35 * tower), by.max(), 0.5)
    if not len(levels):
        return {**out, "seen": False}
    n = np.array([((by > v) & (by <= v + 3)).sum() for v in levels])
    k = int(np.argmax(n))
    hub = float(levels[k])                              # its roof lies about 1.5 m over the middle of that band's hits
    blade = high & (d > 3) & (d < 65) & (h > max(16.0, 0.3 * tower))
    X, Y, H = x[blade] - a, y[blade] - b, h[blade]
    reach = 0.0
    if len(X) >= 6:                                     # the blades turn in one upright plane: what's far off it is something else
        _, v = np.linalg.eigh(np.cov(np.c_[X, Y].T))
        off = X * v[0, 0] + Y * v[1, 0]
        ok = np.abs(off - np.median(off)) < 4.5
        far = np.sort(np.hypot((X * v[0, 1] + Y * v[1, 1])[ok], H[ok] - hub))
        reach = float(far[-max(1, len(far) // 60)]) if len(far) else 0.0
    return {**out, "dx": a, "dy": b, "hub": hub, "reach": reach, "sure": float(n[k] / max(1.0, np.median(n[n > 0])))}


def settle(at: dict[str, tuple[float, float]], got: dict[str, dict | None]) -> list[list[float]]:
    """Farms: one model, one size -> [[easting, northing, ground, hub, blade], ...]"""
    ids = [i for i in at if (got.get(i) or {}).get("hub", 0) >= LOWEST_HUB_M]
    here = {i: (at[i][0] + got[i]["dx"], at[i][1] + got[i]["dy"]) for i in ids}
    apart = lambda p, q: float(np.hypot(p[0] - q[0], p[1] - q[1]))
    sure = [i for i in ids if got[i]["sure"] >= 6]
    out = []

    def sizes(place, hub):
        """The usual sizes of the turbines round here that are as high (any height: hub None)"""
        close = sorted((j for j in sure if apart(here[j], place) < FARM_M), key=lambda j: apart(here[j], place))
        if hub is None and close:
            hub = got[close[0]]["hub"]
        like = [got[j] for j in close if abs(got[j]["hub"] - hub) < SAME * hub] if hub else []
        return like

    for i in sorted(at):
        x, y = at[i]
        known = next((k for k in KNOWN if k[0][0] <= x <= k[0][2] and k[0][1] <= y <= k[0][3]), None)
        if known:
            out.append([round(x, 1), round(y, 1), known[3], known[1], known[2]])
            continue
        m = got.get(i)
        if not m:
            continue
        place = here.get(i, (x, y))
        like = sizes(place, m["hub"]) if i in here else []
        if i in here and got[i]["sure"] < 6 and not like and not got[i].get("head"):
            like = sizes(place, None)
        if i in LOOKED or not like and i not in here:
            near = i not in LOOKED and next((j for j in sure if apart(here[j], place) < NEXT_M), None)
            like = sizes(place, None) if near else []
            if not like:
                hub, blade = (LOOKED[i], 0.5 * LOOKED[i]) if i in LOOKED else SMALL
                if hub:
                    out.append([round(x, 1), round(y, 1), round(m["ground"], 1), float(hub), round(blade, 1)])
                continue
        like = like or [m]
        hub = float(np.median([q["hub"] for q in like]))
        reach = float(np.quantile([q["reach"] for q in like], 0.75))
        reach = min(max(reach, BLADE[0] * hub), BLADE[1] * hub) if reach > 0.3 * hub else 0.55 * hub
        out.append([round(place[0], 1), round(place[1], 1), round(m["ground"], 1), round(hub, 1), round(reach, 1)])
    kept = []
    for n in sorted(range(len(out)), key=lambda n: -out[n][3]):          # the map has some twice: the bigger one stays
        if not any(apart(out[n], out[k]) < TWICE_M for k in kept):
            kept.append(n)
    return [out[n] for n in sorted(kept)]


def clear(s: dict, frame, wind: np.ndarray) -> int:
    """Takes the stand-ins out of one square or spot (in place). x east, z south, centimetres from its middle"""
    if not len(wind):
        return 0
    x0, y0, x1, y1 = frame.bounds
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    near = wind[(np.abs(wind[:, 0] - cx) < (x1 - x0) / 2 + ROUND_M) & (np.abs(wind[:, 1] - cy) < (y1 - y0) / 2 + ROUND_M)]
    if not len(near):
        return 0
    wx, wz, hub, blade = (near[:, 0] - cx) * 100, (cy - near[:, 1]) * 100, near[:, 3] * 100, near[:, 4] * 100

    def stands_in(x, z, h, foot=1000.0, low=500.0):
        d = np.hypot(wx - x, wz - z)
        return bool(((d < foot) & (h > low)).any() or ((d < blade) & (h > np.maximum(2200, 0.3 * hub))).any())

    n = 0
    trees = s.get("trees") or []
    if trees:
        t = np.asarray(trees).reshape(-1, 5)
        keep = np.array([not stands_in(q[0], q[1], q[2]) for q in t])
        if not keep.all():
            n += int((~keep).sum())
            s["trees"] = t[keep].ravel().tolist()
            if s.get("tk"):
                s["tk"] = [k for k, ok in zip(s["tk"], keep) if ok]
    blk = s.get("blk") or []
    if blk:
        b = np.asarray(blk).reshape(-1, 3)
        keep = np.array([not stands_in(*q) for q in b])
        n += int((~keep).sum())
        s["blk"] = b[keep].ravel().tolist()
    poles = s.get("poles") or []
    kept = [p for p in poles if p["k"] != "mast" or not ((d := np.hypot(wx - p["x"], wz - p["z"])) < 1600).any() and not ((d < 1.1 * blade) & (p["h"] > 1800)).any()]
    n += len(poles) - len(kept)
    if len(kept) != len(poles):
        s["poles"] = kept
    parts = s.get("b") or []
    kept = []
    for p in parts:
        w = np.asarray(p["w"][0], float).reshape(-1, 3)[:, :2] if p.get("w") and p["w"][0] else None
        thin = w is not None and np.ptp(w[:, 0]) < 900 and np.ptp(w[:, 1]) < 900
        if thin and stands_in(*w.mean(0), p["ridge"] - p["base"], 700, 900):
            n += 1
        else:
            kept.append(p)
    if len(kept) != len(parts):
        s["b"] = kept
    return n


def main(argv=None) -> None:
    from .cliffs import squares
    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--scenes", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    data = Path(os.environ.get("SPOTFINDER_DATA", "data"))
    x0, y0, x1, y1 = load_region(a.region).bbox
    at = {}
    for d in sorted((data / "cache").iterdir()):
        for i, (x, y) in nodes(d.name).items():
            if x0 - FAR_M <= x <= x1 + FAR_M and y0 - FAR_M <= y <= y1 + FAR_M:
                at[i] = (x, y)
    kept = data / "cache" / "wind.json"                 # measured once: reading the tiles takes minutes
    got = json.loads(kept.read_text()) if kept.exists() else {}
    if new := {i: p for i, p in at.items() if i not in got}:
        seen = points(new, Path(os.environ["SPOTFINDER_LAZ_DIR"]))
        got.update({i: measure(seen[i]) if i in seen else None for i in new})
        kept.write_text(json.dumps(got))
    wind = settle(at, got)
    print(a.region, "turbines on the map", len(at), "seen", sum(bool((got[i] or {}).get("hub")) for i in at), "written", len(wind))
    W, files, total = np.asarray(wind, float).reshape(-1, 5), 0, 0
    frames = [(a.dir / f"{k}.json", square_frame(*t)) for k, t in squares(a.dir)]
    if a.scenes:
        frames += [(a.scenes / f"{k}.json", Frame.from_preview(p.png, p.preview, p.cx, p.cy)) for k, p in discover_previews(a.web).items()]
    for f, frame in frames:
        b = frame.bounds
        if not f.exists() or not ((W[:, 0] > b[0] - ROUND_M) & (W[:, 0] < b[2] + ROUND_M) & (W[:, 1] > b[1] - ROUND_M) & (W[:, 1] < b[3] + ROUND_M)).any():
            continue
        s = json.loads(f.read_text())
        if n := clear(s, frame, W):
            files, total = files + 1, total + n
            if a.write:
                save(f, s)
    print("stand-ins taken out", total, "in files", files)
    if a.write:
        f = a.dir / "index.json"
        save(f, {**json.loads(f.read_text()), "wind": wind})


def save(f: Path, s: dict) -> None:
    tmp = f.with_name(f".{f.name}.tmp")
    tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
    tmp.replace(f)


if __name__ == "__main__":
    main()
