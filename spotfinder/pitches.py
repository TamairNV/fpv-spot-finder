"""Sports pitches of a square, for the simulator to paint and put goals on (docs/world-contract.md, `pt`). From the map alone:
`python -m spotfinder.pitches <region> <dir of squares>` gives finished squares theirs, and may run again. With --scenes <spots' files>
--web <web data dir> the spots lose the loose blocks that stand on one, as the squares do."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np
import shapely

from . import stands
from .config import load_region
from .sources import osm, overture

SOCCER, RUGBY, TENNIS, COURT = range(4)
SPORTS = {"soccer": SOCCER, "football": SOCCER, "five-a-side": SOCCER, "rugby": RUGBY, "rugby_union": RUGBY, "rugby_league": RUGBY,
          "tennis": TENNIS, "basketball": COURT, "netball": COURT}
# long side, short side in metres: anything else under that name is a whole sports ground, or a mistake
SIZES = {SOCCER: ((24, 130), (13, 95)), RUGBY: ((85, 150), (48, 90)), TENNIS: ((30, 80), (14, 76)), COURT: ((18, 42), (10, 26))}
SQUARE = 0.88          # of its rectangle that a pitch must fill
EDGE_M = 1.5           # goals and nets stand a little outside the lines
BUILT = 0.08           # with more of it under a roof it's indoors, or gone


def corners(g) -> tuple[np.ndarray, float, float] | None:
    """The rectangle a pitch is, long side first: 4 x 2 corners, its length and its width."""
    if g.is_empty or g.area < 100:
        return None
    r = shapely.minimum_rotated_rectangle(g)
    if r.geom_type != "Polygon" or g.area < SQUARE * r.area:
        return None
    c = shapely.get_coordinates(r)[:4]
    a, b = np.hypot(*(c[1] - c[0])), np.hypot(*(c[2] - c[1]))
    return (c, a, b) if a >= b else (np.roll(c, -1, axis=0), b, a)


def load(areas, buildings, stadiums=()) -> list[tuple[int, int, np.ndarray]]:
    """[(sport, 1 in a stadium, corners)]"""
    found = []
    for tags, g in zip(areas["tags"], areas.geometry):
        if tags.get("leisure") != "pitch" or tags.get("building") or (sport := SPORTS.get(tags.get("sport"))) is None:
            continue
        for part in shapely.get_parts(g):
            got = corners(part)
            if got is None:
                continue
            c, long, short = got
            (lo, hi), (at, to) = SIZES[sport]
            if lo <= long <= hi and at <= short <= to:
                found.append((sport, c, shapely.Polygon(c)))
    if not found:
        return []
    geo = np.array([f[2] for f in found], dtype=object)
    under = np.zeros(len(geo))
    if len(buildings):
        i, j = shapely.STRtree(buildings).query(geo, predicate="intersects")
        under = np.bincount(i, shapely.area(shapely.intersection(shapely.make_valid(geo[i]), shapely.make_valid(buildings[j]))), len(geo))
    grand = np.zeros(len(geo), bool)
    if len(stadiums):
        grand[shapely.STRtree(np.asarray(stadiums, dtype=object)).query(geo, predicate="intersects")[0]] = True
    out, kept = [], []
    # one pitch may be marked out over another: the bigger one first, and nothing that lies mostly on one we have
    for k in np.argsort(-shapely.area(geo)):
        if under[k] > BUILT * geo[k].area and not grand[k]:          # a stadium's outline has its pitch in it
            continue
        if any(o.intersects(geo[k]) and o.intersection(geo[k]).area > 0.3 * geo[k].area for o in kept):
            continue
        kept.append(geo[k])
        out.append((found[k][0], int(grand[k]), found[k][1]))
    return out


def square(pitches, tree: shapely.STRtree, tx: int, ty: int, size: float) -> list[list[int]]:
    """[sport, stadium 0/1, its middle in this square 0/1, x, z of its 4 corners] in decimetres from the square's middle, z south.
    Whole, in every square it touches."""
    x0, y0 = tx * size, ty * size
    out = []
    for k in np.sort(tree.query(shapely.box(x0, y0, x0 + size, y0 + size), predicate="intersects")):
        sport, grand, c = pitches[k]
        mx, my = c.mean(0)
        own = x0 <= mx < x0 + size and y0 <= my < y0 + size
        out.append([sport, grand, int(own), *np.round((c - [x0 + size / 2, y0 + size / 2]) * [10, -10]).astype(int).ravel().tolist()])
    return out


def swept(blk: list[int], pitches, tree: shapely.STRtree, x: float, y: float) -> list[int]:
    """Loose blocks (x, z, height in cm from the middle x, y) without those on a pitch: goals, nets, benches and mowers of the day it was flown."""
    if not blk:
        return blk
    b = np.asarray(blk).reshape(-1, 3)
    on = np.unique(tree.query(shapely.points(x + b[:, 0] / 100, y - b[:, 1] / 100), predicate="dwithin", distance=EDGE_M)[0])
    return np.delete(b, on, axis=0).ravel().tolist()


def _save(f: Path, s: dict) -> None:
    tmp = f.with_name(f".{f.name}.tmp")
    tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
    os.replace(tmp, f)


def main(argv=None) -> None:
    a = argparse.ArgumentParser()
    a.add_argument("region")
    a.add_argument("dir", type=Path)
    a.add_argument("--scenes", type=Path)
    a.add_argument("--web", type=Path)
    a = a.parse_args(argv)
    region = load_region(a.region)
    areas, b = osm.extract(region)["areas"], overture.load_layer(region, "buildings")
    # only where stands go all round the pitch: "stadium" on the map is any athletics track, too
    ring = [shapely.Polygon(p.exterior) for g, c in zip(*(lambda q: (q.geometry, q["class"]))(stands.gather(b))) if c == "stadium" and stands.is_stadium(g, "stadium") for p in stands.bowls_in(g)[0]]
    pitches = load(areas, b.geometry.values, ring)
    tree = shapely.STRtree([shapely.Polygon(p[2]) for p in pitches])
    print(len(pitches), "pitches", flush=True)
    n = 0
    for f in sorted(a.dir.glob("[0-9]*_*.json")):
        s = json.loads(f.read_text())
        tx, ty = map(int, f.stem.split("_"))
        size = s["size"] / 100
        pt, blk = square(pitches, tree, tx, ty, size), swept(s.get("blk", []), pitches, tree, (tx + 0.5) * size, (ty + 0.5) * size)
        if s.get("pt", []) == pt and s.get("blk", []) == blk:
            continue
        if "blk" in s:
            s["blk"] = blk
        s.pop("pt", None)
        if pt:
            s["pt"] = pt
        _save(f, s)
        n += 1
    print(n, "squares changed")
    if a.scenes:
        from .scene3d import discover_previews
        n = 0
        for k, sp in sorted(discover_previews(a.web).items()):
            if (f := a.scenes / f"{k}.json").exists():
                s = json.loads(f.read_text())
                blk = swept(s.get("blk", []), pitches, tree, sp.cx, sp.cy)
                if blk != s.get("blk", []):
                    s["blk"] = blk
                    _save(f, s)
                    n += 1
        print(n, "spots changed")


if __name__ == "__main__":
    main()
