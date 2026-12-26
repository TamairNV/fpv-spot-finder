"""Fences, walls and hedges stop where a road, a track or a path goes through them: the map draws them straight across, and in life there's
a gate or an opening (docs/world-contract.md, "Gates").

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
    widths = net["width"].to_numpy(float)[wide]
    tree = shapely.STRtree(geo)
    if a.web:
        todo = {a.dir / f"{k}.json": Frame.from_preview(p.png, p.preview, p.cx, p.cy) for k, p in discover_previews(a.web).items() if (a.dir / f"{k}.json").exists()}
    else:
        todo = {f: square_frame(*map(int, f.stem.split("_"))) for f in sorted(a.dir.glob("[0-9]*_*.json"))}
    files = made = 0
    for f, frame in todo.items():
        raw = f.read_text()
        if '"bar":[{' not in raw:
            continue
        scene = json.loads(raw)
        n = cut(scene, frame, tree, widths)
        if not n:
            continue
        files, made = files + 1, made + n
        if a.write:
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.gt")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            os.replace(tmp, f)
    print("openings:", made, "in", files, "files")


if __name__ == "__main__":
    main()
