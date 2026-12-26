"""Crash barriers down the middle of fast dual carriageways (docs/world-contract.md, "Dual carriageways"). The map has the two roads and
which way each runs, not the barrier: that one stands there is typical. `python -m spotfinder.crashbars <region> <dir of squares>
[--scenes <spots' files> --web <web data dir>] --write` adds them to finished files as `bar` of kind crash, and may run again."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import shapely

from . import roads
from .config import load_region
from .pitches import _save

STEP = 4.0
NEAR, FAR = 9.0, 22.0        # metres between the middles of the two roads: less has no room for one, more has a verge without
CLEAR = 1.6                  # metres kept from the edge of anything that crosses
SHORT = 24.0                 # metres: a shorter one is left out
HEIGHT = 80                  # cm


def barriers(net) -> list:
    """Lines down the middle between two fast roads that run opposite ways, broken where a road or path comes through."""
    f = net["flags"].fillna(0).to_numpy(int)
    deck, geo = net["deck"].to_numpy(bool), net.geometry.values
    both = roads.ONE_WAY | roads.FAST
    ids = [i for i in np.flatnonzero((f & both == both) & ~deck)]
    lines = [(i, roads.with_traffic(p, net["along"].iloc[i])) for i in ids for p in shapely.get_parts(shapely.line_merge(geo[i])) if p.geom_type == "LineString"]
    if not lines:
        return []
    tree = shapely.STRtree([g for _, g in lines])
    cross = np.flatnonzero((net["kind"].to_numpy() <= roads.WALK) & ~(f & both == both) & ~deck)          # what is on a bridge goes over it
    others = shapely.STRtree(shapely.buffer(geo[cross], net["width"].to_numpy(float)[cross] / 2 + CLEAR, cap_style="flat"))
    out = []
    for a, (_, g) in enumerate(lines):
        s = np.arange(0, g.length + 0.01, STEP)
        if len(s) < 3:
            continue
        p = shapely.get_coordinates(shapely.line_interpolate_point(g, s))
        u = np.gradient(p, axis=0)
        u /= np.maximum(np.hypot(*u.T), 1e-6)[:, None]
        right = np.column_stack([u[:, 1], -u[:, 0]])
        i, j = tree.query(shapely.linestrings(np.stack([p + right * NEAR, p + right * FAR], axis=1)), predicate="intersects")
        mid = np.full((len(p), 2), np.nan)
        for q in np.unique(i):
            best = None
            for b in j[i == q]:
                o = lines[b][1]
                t = o.project(shapely.Point(p[q]))
                c, d = (np.array(o.interpolate(v).coords[0]) for v in (t, t + 1 if t + 1 < o.length else t - 1))
                way = (d - c) * (1 if t + 1 < o.length else -1)
                gap = np.hypot(*(c - p[q]))
                if way @ u[q] < -0.9 and NEAR <= gap <= FAR and (best is None or gap < best[0]):
                    best = (gap, (c + p[q]) / 2, b)
            if best and a < best[2]:          # the pair once, not from either side
                mid[q] = best[1]
        ok = ~np.isnan(mid[:, 0])
        if len(others.geometries) and ok.any():
            ok[np.flatnonzero(ok)[np.unique(others.query(shapely.points(mid[ok]), predicate="intersects")[0])]] = False
        for r in np.split(np.arange(len(p)), np.flatnonzero(np.diff(ok.astype(int))) + 1):
            if ok[r[0]] and len(r) > 1:
                out.append(shapely.linestrings(mid[r]))
    # pieces of road end where the map cuts them: their barriers go on into each other
    ends = [np.array(o.coords) for o in out]
    joins = []
    for m in range(len(ends)):
        for n in range(len(ends)):
            if m != n and 0.01 < np.hypot(*(ends[m][-1] - ends[n][0])) < 2.2 * STEP:
                joins.append(shapely.linestrings([ends[m][-1], ends[n][0]]))
    if joins and len(others.geometries):
        bad = set(others.query(joins, predicate="intersects")[0].tolist())
        joins = [q for k, q in enumerate(joins) if k not in bad]
    whole = shapely.get_parts(shapely.line_merge(shapely.multilinestrings(out + joins))) if out else []
    return [shapely.simplify(q, 0.15) for q in whole if q.length >= SHORT]


def put(scene: dict, lines: list, tree: shapely.STRtree, cx: float, cy: float, size: float) -> bool:
    """A file's `bar` with these barriers and none from an earlier run."""
    h, was = size / 2, scene.get("bar", [])
    box, bar = shapely.box(cx - h, cy - h, cx + h, cy + h), [b for b in was if b.get("k") != "crash"]
    for k in np.sort(tree.query(box, predicate="intersects")):
        for p in shapely.get_parts(shapely.intersection(lines[k], box)):
            if p.geom_type == "LineString" and p.length > 0.05:          # a scrap here goes on in the next square
                bar.append({"k": "crash", "h": HEIGHT, "p": np.round((shapely.get_coordinates(p) - [cx, cy]) * [100, -100]).astype(int).ravel().tolist()})
    if bar == was:
        return False
    scene.pop("bar", None)
    if bar:
        scene["bar"] = bar
    return True


def main(argv=None) -> None:
    a = argparse.ArgumentParser()
    a.add_argument("region")
    a.add_argument("dir", type=Path)
    a.add_argument("--scenes", type=Path)
    a.add_argument("--web", type=Path)
    a.add_argument("--write", action="store_true")
    a = a.parse_args(argv)
    lines = barriers(roads.load(load_region(a.region)))
    print(len(lines), "crash barriers,", round(sum(q.length for q in lines) / 1000, 1), "km", flush=True)
    tree, n = shapely.STRtree(lines), 0
    for f in sorted(a.dir.glob("[0-9]*_*.json")):
        s, (tx, ty) = json.loads(f.read_text()), map(int, f.stem.split("_"))
        size = s["size"] / 100
        if put(s, lines, tree, (tx + 0.5) * size, (ty + 0.5) * size, size):
            n += 1
            if a.write:
                _save(f, s)
    print(n, "squares changed")
    if a.scenes:
        from .scene3d import discover_previews
        n = 0
        for k, sp in sorted(discover_previews(a.web).items()):
            if (f := a.scenes / f"{k}.json").exists():
                s = json.loads(f.read_text())
                if put(s, lines, tree, sp.cx, sp.cy, s["size"] / 100):
                    n += 1
                    if a.write:
                        _save(f, s)
        print(n, "spots changed")


if __name__ == "__main__":
    main()
