"""Round things that aren't houses: storage tanks, silos, digesters and cooling towers. A LAST step of its own on finished squares and
spots, after plant (docs/world-contract.md "Tanks").

    python -m spotfinder.tanks <region> <squares dir> [--scenes <scene dir> --web <web data dir>] [--write]

A round outline got the roof of a house and a random wall colour. Here each one is measured from its own laser points: where its middle
really is (outlines lie up to 3 m off), how wide, how high the wall, how the roof rises, or how deep a floating roof lies in it. A cooling
tower is measured ring by ring, as it is hollow. What can't be measured stays as it was. The page builds the shapes (web/src/tanks.js);
stairs, rails and colours are typical ones. Safe to run again.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import shapely

ROOFED, OPEN, TOWER, POOL = 0, 1, 2, 3  # kinds of row; web/src/tanks.js has the same
GONE = -1                               # taken down before the laser flew: only its round pad is left, so no row and no house either
WHITE, GREY, GREEN = 0, 1, 2            # its paint
ROUND = 0.965                           # 4 pi area / outline squared: 1 is a circle, 12 corners make 0.977
SMALL_M2, WIDE_R = 12.0, 60.0
MADE = {"storage_tank", "silo", "digester", "gasometer", "cooling_tower", "water_tower", "slurry_tank", "tank"}
MAYBE = {"", "industrial", "farm_auxiliary", "manufacture", "service", "agricultural", "farm"}          # round and on such land: a tank
LAND = {"industrial", "port", "quarry", "depot", "farmyard", "wastewater_plant", "water_works", "gas", "works", "landfill", "power"}
WET = {"wastewater_plant", "water_works", "sewage_works"}
MOSTLY = 0.82                           # circles in a square or a long hall take 0.785 of it
SHIFT_M, FAR_M = 3.5, 6.0
POOL_M = 3.4                            # a wide flat one no higher than this is a treatment tank: water in a ring of concrete
BESIDE_M = 15.0                         # a square has the tanks this close to it too: stairs and legs that reach in, and nobody parks there (web/src/tanks.js)


def score(d, h, r: float, high: float):
    """How well a circle of radius r holds the roof: high points inside it, low ones outside. d: one row a middle tried"""
    up = h > high
    inside = d < r
    return (inside & up).sum(1) - 1.0 * ((d >= r + 0.15) & (d < r + 2.5) & up).sum(1) - 1.0 * ((d < r - 0.35) & ~up).sum(1)


def middle(x, y, h, r0: float, high: float):
    """The circle's real middle and radius near (0, 0), r0"""
    if len(x) > 2500:
        k = np.random.default_rng(1).choice(len(x), 2500, replace=False)
        x, y, h = x[k], y[k], h[k]
    best = (-np.inf, 0.0, 0.0, r0)
    reach = min(SHIFT_M, 0.5 * r0 + 1.0)
    for step, wide, about in ((0.5, reach, None), (0.15, 0.6, 1)):
        a = np.arange(-wide, wide + 1e-6, step)
        cx, cy = (q.ravel() for q in np.meshgrid(a, a))
        if about:
            cx, cy = cx + best[1], cy + best[2]
        d = np.hypot(x[None] - cx[:, None], y[None] - cy[:, None])
        for k in (0.9, 0.95, 1.0, 1.05, 1.1):
            r = r0 * k
            s = score(d, h, r, high) - 0.004 * len(x) * np.hypot(cx, cy) / max(r0, 3) - 0.02 * len(x) * abs(k - 1)
            i = int(s.argmax())
            if s[i] > best[0]:
                best = (float(s[i]), float(cx[i]), float(cy[i]), r)
    return best[1:]


def roof(t, z):
    """Heights over the way out from the middle (0..1) -> eave, top and how it bends: top - rise * t^bend, 1 a cone, 2 a dome, 3 a fuller one"""
    best = None
    for bend in (1.0, 1.5, 2.0, 2.5, 3.0):
        a, w = np.c_[np.ones(len(t)), t**bend], np.ones(len(t))
        for _ in range(6):                                      # pipes, hatches and rails on it don't count
            c = np.linalg.lstsq(a * w[:, None], z * w, rcond=None)[0]
            w = 1 / np.sqrt(1 + (np.abs(z - a @ c) / 0.15) ** 2)
        off = float(np.minimum(np.abs(z - a @ c), 1.0).mean())
        if best is None or off < best[0] - 0.01:
            best = (off, float(c.sum()), float(c[0]), bend)
    eave, top, bend = best[1:]
    if len(t) < 12 or top - eave < 0.6:                         # too few points, or too flat, to tell
        bend = 1.0
        if len(t) < 12:
            eave = top = float(np.median(z))
    return eave, top, bend


def fit(x, y, z, cls, r0: float, made: bool = True, wet: bool = False) -> dict | None:
    """Laser points round a round outline (metres from its middle) -> its measures, or None. Heights as z. made: the map
    says it is a tank; wet: it stands in a sewage or water works"""
    x, y, z, cls = (np.asarray(v) for v in (x, y, z, cls))
    ok = ~np.isin(cls, (7, 18)) & (np.hypot(x, y) < r0 + FAR_M)
    x, y, z, cls = x[ok].astype(float), y[ok].astype(float), z[ok].astype(float), cls[ok]
    d = np.hypot(x, y)
    floor = z[(cls == 2) & (d > 0.8 * r0)]
    if len(z) < 12:
        return None
    base = float(np.percentile(floor, 25)) if len(floor) >= 5 else float(np.percentile(z, 3))
    h = z - base
    held = h[d < 0.85 * r0]
    if len(held) < 5:
        return None
    low, usual, tall = (float(v) for v in np.percentile(held, (30, 50, 85)))
    rim = h[(d > 0.9 * r0) & (d < 1.08 * r0)]
    deep = len(rim) >= 8 and np.percentile(rim, 85) > usual + 1.5          # a roof that floats low in a high wall
    if len(floor) < 5 and usual < POOL_M:                       # no ground seen: a flat roof would pass for it
        return None
    if made and not wet and r0 > 3.5 and usual < POOL_M and tall - low < 0.5 and not deep:
        return {"kind": GONE, "x": 0.0, "y": 0.0, "r": r0, "base": base, "eave": base, "top": base, "round": 0.5, "rough": 0.0, "n": len(held)}
    if (r0 > 3.5 and usual < POOL_M and tall - low < 0.5 and not deep and (usual > 1.0 or (wet and usual > -1.5))) or (wet and r0 > 8 and -1.5 < usual < 4.5 and tall - usual < 1.2):
        lawn = z[(cls == 2) & (d > r0 + 0.5) & (d < r0 + 5)]    # the 3D ground has no hole for a sunk one: the water never lies below what's round it
        level = max(base + usual, float(np.percentile(lawn, 97)) + 0.15 if len(lawn) > 8 else -1e9)
        return {"kind": POOL, "x": 0.0, "y": 0.0, "r": r0, "base": base, "eave": max(level, base) + 0.4, "top": level, "round": 0.5, "rough": 0.0, "n": len(held)}
    if tall < 1.6 and not deep:
        return None
    heart = h[d < 0.35 * r0]                                    # nothing comes back from deep inside a hollow one, or only its floor
    if r0 > 10 and np.percentile(h, 98) > 35 and (len(heart) < 0.02 * len(held) or np.median(heart) < 0.45 * np.percentile(h, 98)) and (got := tower(x, y, z, r0, base)):
        return got
    if made and r0 < 3.5 and len(held) < 40:                    # a few hits: its height is all they tell
        level = float(np.percentile(held, 75))
        return {"kind": ROOFED, "x": 0.0, "y": 0.0, "r": r0, "base": base, "eave": base + level - 0.1 * r0, "top": base + level + 0.1 * r0, "round": 0.5, "rough": 0.0, "n": len(held)}
    high = max(1.2, 0.5 * tall)
    cx, cy, r = (0.0, 0.0, r0) if deep and usual < POOL_M else middle(x, y, h, r0, high)
    d = np.hypot(x - cx, y - cy)
    on = (d < 0.94 * r) & (h > (max(1.0, 0.35 * tall) if not deep else -1.0))
    if on.sum() < 5 or on.sum() < 0.6 * (d < 0.9 * r).sum():
        return None
    eave, top, bend = roof(d[on] / r, z[on])
    rough = float(np.median(np.abs(z[on] - (eave + (top - eave) * (1 - (d[on] / r) ** bend)))))
    if rough > (1.0 if made and tall > 12 else 0.7) or (eave - base < 1.0 and not deep):
        return None
    out = {"kind": ROOFED, "x": cx, "y": cy, "r": r, "base": base, "eave": eave, "top": max(top, eave), "round": 1 - 0.5**bend, "rough": rough, "n": int(on.sum())}
    rim = z[(d > 0.9 * r) & (d < 1.07 * r) & (h > 0.3 * tall)]
    if len(rim) >= 8 and top - eave < 0.6:
        edge = float(np.percentile(rim, 80))
        if edge - eave > 1.0:                                   # the wall stands higher than what floats in it
            out |= {"kind": OPEN, "eave": edge, "top": float(np.median(z[on]))}
    if out["kind"] == ROOFED and top - eave < 0.04 * r:
        out["top"] = out["eave"] + 0.04 * r                     # rain has to run off
    return out


def _circle(x, y):
    a = np.c_[2 * x, 2 * y, np.ones(len(x))]
    c = np.linalg.lstsq(a, x * x + y * y, rcond=None)[0]
    return c[0], c[1], float(np.sqrt(max(0, c[2] + c[0] ** 2 + c[1] ** 2)))


def tower(x, y, z, r0: float, base: float) -> dict | None:
    """A cooling tower, from its rim down: a ring of points for every few metres, each near the one above it"""
    d = np.hypot(x, y)
    high = z[d < r0]
    if len(high) < 40:
        return None
    high = high[high > base + 0.8 * (np.percentile(high, 99.5) - base)]
    if len(high) < 5:
        return None
    top = float(np.percentile(high, 97))
    q = (z > top - 4) & (z < top + 1) & (d < r0)
    if q.sum() < 20:
        return None
    cx, cy, r = _circle(x[q], y[q])
    rings, bare = [], 0
    for hi in np.arange(top + 0.5, base + 0.1 * (top - base), -4.0):
        d = np.hypot(x - cx, y - cy)
        q = (z <= hi) & (z > hi - 4.0) & (np.abs(d - r) < 2.2 + 0.5 * bare)
        if q.sum() < 12:                                        # the laser came in at a bad angle here
            bare += 1
            continue
        for _ in range(3):
            a, b, c = _circle(x[q], y[q])
            q = (z <= hi) & (z > hi - 4.0) & (np.abs(np.hypot(x - a, y - b) - c) < 1.2)
            if q.sum() < 9:
                break
        if q.sum() < 9 or np.hypot(a - cx, b - cy) > 1.5 or abs(c - r) > 2.5 + 0.5 * bare:
            if len(rings) > 5:
                break
            bare += 1
            continue
        bare = 0
        rings.append((float(z[q].mean()), a, b, c, int(q.sum())))
        r = c + (0 if len(rings) < 2 else c - rings[-2][3])
    if len(rings) < 6 or rings[-1][0] > base + 0.5 * (top - base):
        return None
    k = np.array(rings)
    cx, cy = np.median(k[:, 1]), np.median(k[:, 2])
    p = np.polyfit(k[:, 0] - base, k[:, 3], 3, w=np.sqrt(k[:, 4]))
    rough = float(np.median(np.abs(np.polyval(p, k[:, 0] - base) - k[:, 3])))
    foot = max(0.07 * (top - base), k[:, 0].min() - base - 6)          # no guesses far below what was seen
    up = np.linspace(foot, top - base, 14)
    r = np.polyval(p, up)
    if rough > 0.4 or r.min() < 4 or r.max() > 1.4 * r0 or r[-1] > 0.95 * r[0]:
        return None
    deep = z[(np.hypot(x - cx, y - cy) < 0.6 * r[-1]) & (z < base + 0.5 * (top - base))]
    pool = float(np.percentile(deep, 75)) if len(deep) >= 10 else base
    return {"kind": TOWER, "x": float(cx), "y": float(cy), "r": float(r.max()), "base": base, "eave": max(pool, base + foot + 1.0), "top": top, "round": 0.5, "rough": rough, "n": len(k),
            "rings": [(float(a), float(b)) for a, b in zip(r, up + base)]}


def circles(q) -> list:
    """The circles an outline is made of, or none if it isn't"""
    q = shapely.make_valid(q)
    left, out = q, []
    while len(out) < 12 and left.area > 0.1 * q.area:
        line = shapely.maximum_inscribed_circle(left, tolerance=0.1)
        r = shapely.length(line)
        if r < 6 or (out and r < 0.6 * out[0][1]):
            break
        out.append((shapely.get_point(line, 0), r))
        left = left.difference(out[-1][0].buffer(r + 0.2))
    return [p.buffer(r) for p, r in out] if sum(np.pi * r * r for _, r in out) > MOSTLY * q.area else []


def candidates(region) -> list[dict]:
    """The map's round outlines that may be such a thing: {g, cls, name}. The bigger of two that lie in one another"""
    from .sources import osm, overture
    b = overture.load_layer(region, "buildings")
    g = b.geometry
    area, long = g.area.to_numpy(), g.length.to_numpy()
    kind = b["class"].map(lambda c: c if isinstance(c, str) else "").to_numpy()
    fair = (area > SMALL_M2) & (area < np.pi * WIDE_R**2) & np.isin(kind, list(MADE | MAYBE))
    k = fair & (4 * np.pi * area / long**2 > ROUND)
    parts = [(q, c, n, None) for q, c, n in zip(b.geometry[k], kind[k], b["name"][k])]
    # and round ones that share an outline, or have something small on the side
    for q, c, n in zip(*(v[fair & ~k & (area > 200) & (4 * np.pi * area / long**2 > 0.2)] for v in (b.geometry, kind, b["name"]))):
        parts += [(ring, c, n, q) for ring in circles(q)]
    areas = osm.extract(region)["areas"]
    on = areas["tags"].map(lambda t: bool({str(t.get(q)) for q in ("landuse", "man_made", "industrial", "power")} & LAND) or t.get("power") in ("plant", "substation")).to_numpy(bool)
    land = shapely.STRtree(shapely.make_valid(areas.geometry.values[on]))
    water = areas["tags"].map(lambda t: str(t.get("man_made")) in WET).to_numpy(bool)
    works = shapely.STRtree(shapely.make_valid(areas.geometry.values[water]))
    farm = shapely.STRtree([q for q, c, _, _ in parts if c in MADE])          # beside a tank somebody has named as one
    out = []
    for q, c, n, whole in sorted(parts, key=lambda t: -t[0].area):
        q = shapely.make_valid(q)
        if c in MAYBE and not len(land.query(q.centroid, predicate="within")) and not len(farm.query(q, predicate="dwithin", distance=30)):
            continue
        if not any(o["g"].contains(q.centroid) for o in out if o["g"].distance(q) == 0):
            out.append({"g": q, "cls": c, "name": n if isinstance(n, str) else "", "wet": bool(len(works.query(q.centroid, predicate="within"))), "whole": whole})
    return out


def measured(region, todo: list[dict]) -> list[dict]:
    from .laz_points import iter_spot_points
    from .rooftops import square_frame
    if not todo:
        return []
    squares_, out = {}, []                                      # the points of a square are read once for all its tanks
    for i, t in enumerate(todo):
        c = t["g"].centroid
        squares_.setdefault((int(c.x // 320), int(c.y // 320)), []).append(t)
    frames = {f"{i}_{j}": square_frame(i, j) for i, j in squares_}
    reach = {f"{i}_{j}": tuple(shapely.union_all([t["g"] for t in v]).buffer(FAR_M).bounds) for (i, j), v in squares_.items()}
    for k, p in iter_spot_points(region, frames, also=reach):
        px, py, pz, pc = np.asarray(p.x), np.asarray(p.y), np.asarray(p.z), np.asarray(p.cls)
        for t in squares_[tuple(map(int, k.split("_")))]:
            c, r0 = t["g"].centroid, float(np.sqrt(t["g"].area / np.pi))
            q = (np.abs(px - c.x) < r0 + FAR_M) & (np.abs(py - c.y) < r0 + FAR_M)
            got = fit(px[q] - c.x, py[q] - c.y, pz[q], pc[q], r0, t["cls"] in MADE, t["wet"]) if p.src == "laz" else None
            out.append({**t, "at": (c.x, c.y), "fit": got and {**got, "x": got["x"] + c.x, "y": got["y"] + c.y}})
    shared = {}
    for t in out:
        if t.get("whole") is not None:
            shared.setdefault(id(t["whole"]), []).append(t)
    for them in shared.values():                                # circles from one outline: all of its house goes, or none
        ok = all(t["fit"] for t in them)
        for t in them:
            t |= {"g": t["whole"]} if ok else {"fit": None}
    return out


def paint(t: dict) -> int:
    """A guess: most tanks are white, silos bare metal, digesters often green. The same one always gets the same"""
    f = t["fit"]
    if f["kind"] == POOL:                                       # one works: all its big ones the same, open water with one arm or, more often, beds of stones with four
        return int((int(f["x"] // 150) + int(f["y"] // 150)) % 3 > 0)
    dice = (round(f["x"]) * 7919 + round(f["y"]) * 104729) % 100
    if t["cls"] == "digester":
        return GREEN if dice < 60 else GREY
    return GREY if t["cls"] == "silo" or dice < 28 else WHITE


def turn(t: dict) -> int:
    """Which way its stairs or arm point, 0-63: made up, but the same from every square"""
    return (round(t["fit"]["x"] * 10) * 31 + round(t["fit"]["y"] * 10) * 17) % 64


def row(t: dict, cx: float, cy: float, zero: float) -> list[int]:
    """[kind, x, z, r, base, eave, top, roundness %, paint, then a tower's rings: r, height, ...], cm from the middle, z south"""
    f = t["fit"]
    cm = lambda v: int(round(v * 100))  # noqa: E731
    out = [f["kind"], cm(f["x"] - cx), cm(cy - f["y"]), cm(f["r"]), cm(f["base"] - zero), cm(f["eave"] - zero), cm(f["top"] - zero), cm(f["round"]), paint(t) + 4 * turn(t)]
    return out + [cm(v) for r, h in f.get("rings", ()) for v in (r, h - zero)]


def put(scene: dict, tanks: list[dict], cx: float, cy: float, zero: float, ground=None) -> bool:
    """The tanks that reach into this scene, and out with what stood in for them. Whether anything changed"""
    from .landmarks import Landmark, _clear
    half = scene["size"] / 200
    box = shapely.box(cx - half, cy - half, cx + half, cy + half)
    before = {k: json.dumps(scene.get(k)) for k in ("tn", "b", "trees", "blk", "bush", "poles")}
    rows, mine = [], []
    for t in tanks:
        f = t["fit"]
        circle = shapely.Point(f["x"], f["y"]).buffer(f["r"] + 0.8)
        house = shapely.union(circle, t["g"].buffer(0.8))
        if not house.buffer(BESIDE_M).intersects(box):
            continue
        mine.append(circle)
        if f["kind"] != GONE:
            rows.append(row(t, cx, cy, zero))
        if "b" in scene:                                        # the house as the map drew it, but trees only where the tank really stands
            part = {k: scene[k] for k in ("b", "size", "g") if k in scene}
            _clear(part, Landmark("", None, house), cx, cy, zero, ground)
            rest = {k: v for k, v in scene.items() if k != "b"}
            _clear(rest, Landmark("", None, circle), cx, cy, zero, ground)
            scene.update({**rest, "b": part["b"]})
        if scene.get("poles"):
            scene["poles"] = [p for p in scene["poles"] if not circle.contains(shapely.Point(cx + p["x"] / 100, cy - p["z"] / 100))]
    # one from an earlier run that wasn't measured this time stays: the house it took the place of is gone
    rows += [q for q in scene.get("tn") or [] if not any(c.intersects(shapely.Point(cx + q[1] / 100, cy - q[2] / 100).buffer(q[3] / 100)) for c in mine)]
    if rows:
        scene["tn"] = sorted(rows)
    else:
        scene.pop("tn", None)
    return any(json.dumps(scene.get(k)) != v for k, v in before.items())


def names(tanks: list[dict]) -> list[tuple[str, float, float]]:
    """Cooling towers for the simulator's list of famous places, those that stand together as one"""
    left, out = [t for t in tanks if t["fit"]["kind"] == TOWER], []
    while left:
        near = [t for t in left if np.hypot(t["fit"]["x"] - left[0]["fit"]["x"], t["fit"]["y"] - left[0]["fit"]["y"]) < 400]
        left = [t for t in left if t not in near]
        called = [t["name"] for t in sorted(near, key=lambda t: t["fit"]["x"]) if t["name"]]          # west to east
        title = ("Cooling towers" if len(near) > 1 else "Cooling tower") + (" " + " and ".join([", ".join(called[:-1]), called[-1]] if len(called) > 1 else called) if called else "")
        out.append((title, float(np.mean([t["fit"]["x"] for t in near])), float(np.mean([t["fit"]["y"] for t in near]))))
    return out


def main(argv=None) -> None:
    from pyproj import Transformer

    from .cliffs import squares
    from .config import load_region
    from .landmarks import write
    from .scene3d import discover_previews
    from .scene_frame import Frame
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--scenes", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    region = load_region(a.region)
    todo = measured(region, candidates(region))
    good = [t for t in todo if t["fit"]]
    kinds = [t["fit"]["kind"] for t in good]
    print(a.region, "roofed", kinds.count(ROOFED), "open", kinds.count(OPEN), "with water", kinds.count(POOL), "cooling towers", kinds.count(TOWER), "gone", kinds.count(GONE), "not measured", len(todo) - len(good), flush=True)
    if not good:
        return
    near = shapely.STRtree([shapely.union(shapely.Point(t["fit"]["x"], t["fit"]["y"]).buffer(t["fit"]["r"]), t["g"]).buffer(0.8 + BESIDE_M) for t in good])
    done = {"squares": 0, "spots": 0}

    def one(f: Path, cx: float, cy: float, half: float, zero, ground=None, what="squares"):
        mine = [good[i] for i in sorted(near.query(shapely.box(cx - half, cy - half, cx + half, cy + half), predicate="intersects"))]
        s = json.loads(f.read_text()) if mine or b'"tn"' in f.read_bytes() else None
        if s is not None and put(s, mine, cx, cy, zero, ground):
            done[what] += 1
            if a.write:
                write(f, s)

    tiles = squares(a.dir)
    for k, (i, j) in tiles:
        one(a.dir / f"{k}.json", i * 320 + 160.0, j * 320 + 160.0, 160.0, 0.0)
    if a.scenes:
        for k, p in discover_previews(a.web).items():
            f = a.scenes / f"{k}.json"
            if f.exists():
                fr = Frame.from_preview(p.png, p.preview, p.cx, p.cy)
                one(f, fr.cx, fr.cy, fr.size_m / 2, fr.ground_min, fr.ground, "spots")
    f = a.dir / "index.json"
    have = {tuple(t) for _, t in tiles}
    index, there = json.loads(f.read_text()), Transformer.from_crs(27700, 4326, always_xy=True)
    new = [{"n": n, "e": round(x), "y": round(y), "at": [round(v, 6) for v in there.transform(x, y)]} for n, x, y in names(good) if (int(x // 320), int(y // 320)) in have]
    old = index.get("famous") or []
    keep = [q for q in old if not q["n"].startswith("Cooling tower")] + new
    if keep != old and a.write:
        index["famous"] = keep
        write(f, index)
    print("files changed", done, "famous", [q["n"] for q in new])


if __name__ == "__main__":
    main()
