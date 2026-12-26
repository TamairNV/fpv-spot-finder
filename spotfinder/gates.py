"""Fences, walls and hedges stop where a road, a track or a path goes through them: the map draws them straight across, and in life there's
a gate or an opening (docs/world-contract.md, "Gates"). And no "building" that was a bus or a lorry the day it was flown stands in a road.

`python -m spotfinder.gates <region> <dir> [--web <web data dir>, for the spots' files] [--write]`; without --write it only counts.
Safe to run again."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np
import shapely
import shapely.ops

BESIDE_M = 0.5          # free on each side of what goes through
LONGEST = 3.0           # times its width: more of a barrier than that on a road runs along it, and only the road's width is a guess
SCRAP_M = 0.8           # what's left of a barrier must be longer than this
EDGE_M = 0.3
STREET_M2, DRIVE_M2, LORRY_M, ON_ROAD = 80.0, 60.0, 4.7, 0.8          # a vehicle: smaller than this in a street, or in a drive; no taller; so much of it on the road
CLEAR_M = 0.6          # and it touches no building


def openings(line, roads: shapely.STRtree, widths, box) -> list[tuple[float, float]]:
    """[(from, to)] in metres along a barrier, where something goes through it. box: the file's edge, beyond which it carries on."""
    out, b = [], shapely.box(*box).exterior
    for k in roads.query(line, predicate="dwithin", distance=float(widths.max(initial=0)) / 2 + BESIDE_M):
        road, wide = roads.geometries[k], widths[k] + 2 * BESIDE_M
        for part in shapely.get_parts(shapely.intersection(line, shapely.buffer(road, wide / 2, cap_style="flat"))):
            if part.geom_type != "LineString" or part.length < 0.05 or part.length > LONGEST * wide:
                continue
            # through it, or cut off by the file's edge on its way
            if shapely.distance(part, road) > 0.01 and not (shapely.distance(part, b) < EDGE_M and shapely.distance(part, road) < wide / 2 - 0.2):
                continue
            a, z = sorted(shapely.line_locate_point(line, [shapely.Point(part.coords[0]), shapely.Point(part.coords[-1])]))
            if line.is_ring and z - a > part.length + 0.5:          # one that ends where it began: that point is at both ends
                a, z = (z, line.length) if a < 0.01 else (a, z)
            out.append((float(a), float(z)))
    merged: list[tuple[float, float]] = []
    for a, z in sorted(out):
        if merged and a <= merged[-1][1] + SCRAP_M:
            merged[-1] = (merged[-1][0], max(z, merged[-1][1]))
        else:
            merged.append((a, z))
    return merged


def cut(scene: dict, frame, roads: shapely.STRtree, widths) -> int:
    """How many openings were made."""
    n, out = 0, []
    for b in scene.get("bar") or []:
        p = np.asarray(b["p"], float).reshape(-1, 2) / 100
        line = shapely.LineString(np.column_stack(frame.to_bng(p[:, 0], p[:, 1]))) if len(p) > 1 else None
        gaps = openings(line, roads, widths, frame.bounds) if line is not None and line.length > 0 and line.is_simple else []
        if not gaps:
            out.append(b)
            continue
        n += len(gaps)
        ends = [0.0, *(v for g in gaps for v in g), line.length]
        for a, z in zip(ends[::2], ends[1::2]):
            if z - a > SCRAP_M:
                c = shapely.get_coordinates(shapely.ops.substring(line, a, z))
                x, y = frame.to_local(c[:, 0], c[:, 1])
                out.append({**b, "p": np.round(np.column_stack([x, y]) * 100).astype(int).ravel().tolist()})
    if n:
        scene["bar"] = out
    return n


def shape(b: dict, frame):
    v = np.asarray(b["v"], float).reshape(-1, 3) / 100
    t = shapely.polygons(np.column_stack(frame.to_bng(v[:, 0], v[:, 2]))[np.asarray(b["f"], int).reshape(-1, 3)])
    return shapely.union_all(shapely.buffer(t[shapely.area(t) > 0.01], 0.02))


def parked(scene: dict, frame, roads: shapely.STRtree, widths, kinds) -> int:
    """Takes away the "buildings" no map has that stand in a road, clear of everything else: buses, lorries, skips. A mapped one (`k`) stays,
    and so does what touches a building: that's its corner or its extension, and the road is only drawn too wide."""
    was = scene.get("b") or []
    if not was:
        return 0
    ends = np.array([(v[0::3].min(), v[2::3].min(), v[0::3].max(), v[2::3].max()) if len(v) else (0, 0, 0, 0) for v in (np.asarray(b["v"], float) / 100 for b in was)])
    boxes = shapely.box(*frame.to_bng(ends[:, 0], ends[:, 3]), *frame.to_bng(ends[:, 2], ends[:, 1]))
    may = [i for i, b in enumerate(was) if b.get("f") and not (b.get("k") or b.get("x") or b.get("piece")) and np.ptp(ends[i, ::2]) + np.ptp(ends[i, 1::2]) < 40]
    may = np.array(may, int)[np.unique(roads.query(boxes[may], predicate="dwithin", distance=1.0)[0])] if may else []
    if not len(may):
        return 0
    # outlines only of these and of what stands beside them: there are 1,500 buildings in a square of town
    g, size = np.full(len(was), shapely.Polygon(), dtype=object), np.zeros(len(was))
    for i in np.unique(shapely.STRtree(boxes[may]).query(boxes, predicate="dwithin", distance=CLEAR_M)[0]):
        if was[i].get("f"):
            g[i] = shape(was[i], frame)
            size[i] = g[i].area
    edge, out = shapely.box(*frame.bounds).exterior, set()
    for i in may:
        b = was[i]
        if not 0 < size[i] < STREET_M2 or shapely.distance(g[i], edge) < CLEAR_M:
            continue
        on = roads.query(g[i], predicate="dwithin", distance=1.0)
        if not len(on):
            continue
        share = lambda k: shapely.intersection(g[i], shapely.union_all(shapely.buffer(roads.geometries[k], widths[k] / 2 + 0.3, cap_style="flat"))).area / size[i] if len(k) else 0.0
        if (b["ridge"] - b["base"]) / 100 < LORRY_M and share(on[np.isin(kinds[on], (0, 1))] if size[i] > DRIVE_M2 else on) > ON_ROAD:
            out.add(i)
    if out:
        gone = sorted(out)
        touch = [(gone[q], j) for q, j in shapely.STRtree(g).query(g[gone], predicate="dwithin", distance=CLEAR_M).T]
        left = -1
        while left != len(out):          # two lorries side by side may both go; what hangs on a building through another part stays
            left = len(out)
            out -= {i for i, j in touch if j not in out}
    if out:
        scene["b"] = [b for i, b in enumerate(was) if i not in out]
    return len(out)


def main(argv=None) -> None:
    from . import roads
    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .scene_frame import Frame

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    net = roads.load(load_region(a.region))
    net = net[~net["deck"].astype(bool) & (net["kind"] != roads.PARK)]
    geo, wide = shapely.get_parts(net.geometry.values, return_index=True)
    widths, kinds = net["width"].to_numpy(float)[wide], net["kind"].to_numpy()[wide]
    cars = np.isin(kinds, (0, 1, 2))
    streets, sw, sk = shapely.STRtree(geo[cars]), widths[cars], kinds[cars]
    tree = shapely.STRtree(geo)
    if a.web:
        todo = {a.dir / f"{k}.json": Frame.from_preview(p.png, p.preview, p.cx, p.cy) for k, p in discover_previews(a.web).items() if (a.dir / f"{k}.json").exists()}
    else:
        todo = {f: square_frame(*map(int, f.stem.split("_"))) for f in sorted(a.dir.glob("[0-9]*_*.json"))}
    files = made = gone = 0
    for f, frame in todo.items():
        raw = f.read_text()
        scene = json.loads(raw)
        n, m = cut(scene, frame, tree, widths), parked(scene, frame, streets, sw, sk)
        if not n and not m:
            continue
        files, made, gone = files + 1, made + n, gone + m
        if a.write:
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.gt")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            os.replace(tmp, f)
    print("openings:", made, "vehicles:", gone, "in", files, "files")


if __name__ == "__main__":
    main()
