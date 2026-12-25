"""Silos and process towers: a LAST step of its own on finished squares and spots (docs/world-contract.md "Plant").

    python -m spotfinder.plant <region> <squares dir> [--scenes <scene dir> --web <web data dir>] [--write]

Maps draw chemical works and grain stores without saying what they are, so the page gave them flats' windows. A block on industrial land
that nobody named and that is over TALL_M high is a silo, or a works building when it is more than WIDE_M across: clad in sheet metal,
no rows of windows. Of 56 looked at on satellite pictures none was a building with floors. Where they stand is worked out from the squares, over their
borders, and holds for the spots too. Safe to run again.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np
import shapely

TALL_M, WIDE_M, PART_M, GAP_M = 18.0, 30.0, 14.0, 0.4
LAND = {"industrial", "port", "quarry", "depot"}
WALLS = {"concrete", "render", "brick"}


def shape(p: dict, to_bng):
    """A part from above, in BNG metres, and how high it stands"""
    v = np.asarray(p["v"], float).reshape(-1, 3) / 100
    e, n = to_bng(v[:, 0], v[:, 2])
    return shapely.convex_hull(shapely.multipoints(np.c_[e, n])), v[:, 1].max() - p["base"] / 100


def silos(parts, land) -> list[tuple]:
    """parts: [(outline, height, unnamed)] of a region; land: industrial ground. -> [(outline, its kind)]"""
    parts = [(shapely.buffer(g, GAP_M), h, free) for g, h, free in parts if h >= PART_M]
    if not parts:
        return []
    geom, lab = np.array([p[0] for p in parts]), list(range(len(parts)))

    def root(i):
        while lab[i] != i:
            i = lab[i]
        return i
    for i, j in shapely.STRtree(geom).query(geom, predicate="intersects").T:
        a, b = root(i), root(j)
        if a != b:
            lab[a] = b
    groups: dict[int, list[int]] = {}
    for i in range(len(parts)):
        groups.setdefault(root(i), []).append(i)
    shapely.prepare(land)
    out = []
    for q in groups.values():
        u, h = shapely.union_all(geom[q]), max(parts[i][1] for i in q)
        if h >= TALL_M and all(parts[i][2] for i in q) and land.contains(u.centroid):
            out.append((u, "silo" if np.sqrt(u.area) <= WIDE_M else "industrial"))
    return out


def unnamed(p: dict) -> bool:
    return (not p.get("k") and p["m"] in WALLS) or (p.get("k") in ("silo", "industrial", "warehouse") and p["m"] == "metal")


def clad(scene: dict, to_bng, tree, kinds) -> int:
    """The scene's parts that stand in one of the outlines get its kind. How many"""
    n = 0
    for p in scene.get("b") or []:
        if p.get("k") or p["m"] not in WALLS:
            continue
        hit = tree.query(shape(p, to_bng)[0].centroid, predicate="within")
        if len(hit):
            p["k"], p["m"] = kinds[hit[0]], "metal"
            p.pop("o", None)          # no chimney pots
            n += 1
    return n


def main(argv=None) -> None:
    from .cliffs import squares
    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame
    from .sources import osm
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--scenes", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    areas = osm.extract(load_region(a.region))["areas"]
    land = shapely.union_all(shapely.make_valid(areas.geometry.values[areas["tags"].map(lambda t: t.get("landuse") in LAND or t.get("man_made") == "works").to_numpy(bool)]))
    todo = [(a.dir / f"{k}.json", square_frame(*t)) for k, t in sorted(squares(a.dir))]
    parts = []
    for f, frame in todo:
        for p in json.loads(f.read_text()).get("b") or []:
            g, h = shape(p, frame.to_bng)
            if h >= PART_M:
                parts.append((g, h, unnamed(p)))
    found = silos(parts, land)
    tree, kinds, n = shapely.STRtree([g for g, _ in found]), [k for _, k in found], {}
    if a.scenes:
        todo += [(a.scenes / f"{k}.json", Frame.from_preview(s.png, s.preview, s.cx, s.cy)) for k, s in discover_previews(a.web).items()]
    for f, frame in todo if found else ():
        if not f.exists():
            continue
        s = json.loads(f.read_text())
        got = clad(s, frame.to_bng, tree, kinds)
        if got:
            n[f.parent.name] = n.get(f.parent.name, 0) + 1
            if a.write:
                t = f.with_name("." + f.name)
                t.write_text(json.dumps(s, separators=(",", ":")))
                os.replace(t, f)
    print(a.region, "silos", kinds.count("silo"), "works", kinds.count("industrial"), "files changed", n)


if __name__ == "__main__":
    main()
