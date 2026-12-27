"""Bridges fitted whole, then cut into the squares and spots they cross.

A square on its own fits only its own stretch, and each decides for itself whether there is a bridge at all: decks stopped dead at a
border or stepped there. Here every bridge that has a deck in some square is measured once, over its whole length, with bridges.py.

On finished files, after stands, before cliffs:
`python -m spotfinder.wholebridges <region> <squares dir> [--spots <scene dir> --web <web data dir>] [--write]`
Not twice on the same files (it looks round the decks it finds, so a second run would look further): start from the ones before it."""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import replace
from pathlib import Path

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from . import bridges
from .borders import faces_in, moved
from .cliffs import squares
from .laz_points import iter_spot_points
from .rooftops import square_frame
from .scene_frame import Frame

log = logging.getLogger(__name__)
KINDS = ("deck", "side", "stone", "steel", "pier")
ROUND_M = 350.0       # a line can be flagged a bridge for kilometres: only this far round a deck somebody found is looked at
SIDE_M = 17.0         # bridges.build looks this far beside a bridge
MAX_M = 3000.0
TILE = 320
MARK = ".wholebridges"


def decks(scene: dict, frame: Frame) -> list:
    out = []
    for p in scene.get("br") or []:
        if p["k"] == "deck":
            v = np.asarray(p["v"], float).reshape(-1, 3) / 100
            e, n = frame.to_bng(v[:, 0], v[:, 2])
            out.append(shapely.convex_hull(shapely.multipoints(np.c_[e, n])))
    return out


def groups(all_sites: list, found: list) -> list[list]:
    """The mapped bridges near a deck, those that touch together."""
    near = shapely.union_all(shapely.buffer(np.array(found, dtype=object), ROUND_M, quad_segs=2))
    shapely.prepare(near)
    some = [s for s in all_sites if near.intersects(s.geom)]
    cut = []
    for s in some:
        if s.outline or near.contains(s.geom):
            cut.append(s)
            continue
        for g in shapely.get_parts(shapely.intersection(s.geom, near)):
            if g.geom_type == "LineString" and g.length > 6:
                cut.append(replace(s, geom=g, along=g))
    g = np.array([s.geom for s in cut], dtype=object)
    i, j = shapely.STRtree(g).query(g, predicate="dwithin", distance=6)
    n, lab = connected_components(coo_matrix((np.ones(len(i)), (i, j)), shape=(len(g), len(g))), directed=False)
    out = defaultdict(list)
    for k, s in zip(lab, cut):
        out[int(k)].append(s)
    return list(out.values())


def kept(old: list[dict], frame: Frame, new, looked, seen) -> list[dict]:
    """The square's own bridges nothing took the place of, because there was nothing to measure them with. Where there was, and
    the whole bridge still came to nothing, it wasn't one. new: tree of the new decks; looked: of the bridges fitted; seen(hull) -> hits."""
    sets = []
    for p in old:
        if p["k"] == "deck" or not sets:
            sets.append([])
        sets[-1].append(p)
    out = []
    for q in sets:
        d = decks({"br": q}, frame)
        if not d:
            continue
        over = [new.geometries[i] for i in new.query(d[0], predicate="intersects")]
        if d[0].intersection(shapely.union_all(over)).area > 0.3 * d[0].area:
            continue
        if not len(looked.query(d[0], predicate="intersects")) or seen(d[0]) < 20:
            out += q
    return out


def touched(group: list) -> set[tuple[int, int]]:
    out = set()
    for s in group:
        area = shapely.buffer(s.geom, SIDE_M)
        x0, y0, x1, y1 = (int(np.floor(v / TILE)) for v in area.bounds)
        box = [(i, j) for i in range(x0, x1 + 1) for j in range(y0, y1 + 1)]
        hit = shapely.intersects(area, shapely.box(*np.array([[i * TILE, j * TILE, (i + 1) * TILE, (j + 1) * TILE] for i, j in box]).T))
        out |= {t for t, h in zip(box, hit) if h}
    return out


def frame_of(group: list, heights) -> Frame:
    b = shapely.total_bounds(np.array([s.geom for s in group], dtype=object))
    size = np.ceil((max(b[2] - b[0], b[3] - b[1]) + 60) / 4) * 4
    cx, cy, res = round((b[0] + b[2]) / 2), round((b[1] + b[3]) / 2), 2.0 if size <= MAX_M else 4.0
    at = (np.arange(int(size / res)) + 0.5) * res - size / 2
    g = heights.at(*np.meshgrid(cx + at, cy - at)).astype("float32")
    return Frame(float(cx), float(cy), float(size), res, 0.0, g, np.zeros_like(g), np.zeros(g.shape, "uint8"))


def pieces(built: list, frame: Frame, to: Frame) -> list[dict]:
    """The bridges' parts in another frame, cut to it."""
    half, out = round(to.half * 100), []
    dx, dz = round((frame.cx - to.cx) * 100), round((to.cy - frame.cy) * 100)
    for b in built:
        for p in b.parts:
            q = faces_in(moved(p, dx, dz), (-half, -half, half, half))
            if q:
                v = np.asarray(q["v"], dtype="int64").reshape(-1, 3) - [0, round(to.ground_min * 100), 0]
                out.append({**q, "v": v.ravel().tolist()})
    return out


def under(scene: dict, built: list, frame: Frame, known) -> None:
    """What the square took for a building or a lump because it saw no bridge there."""
    b = scene.get("b") or []
    loose = [i for i, p in enumerate(b) if p["k"] == "" and p["v"]]
    gone = set()
    if loose:
        flat = [np.asarray(b[i]["v"], float).reshape(-1, 3) / 100 for i in loose]
        g = np.array([shapely.convex_hull(shapely.multipoints(np.c_[frame.to_bng(v[:, 0], v[:, 2])])) for v in flat], dtype=object)
        real = known(g)
        for s in built:
            for q in np.flatnonzero(shapely.intersects(g, s.deck)):
                if real[q] or g[q].intersection(s.deck).area < 0.6 * g[q].area:
                    continue
                c = shapely.point_on_surface(g[q].intersection(s.deck))
                top, z = flat[q][:, 1].max() + frame.ground_min, s.level(np.array([c.x]), np.array([c.y]))[0]
                if abs(top - z) < 3:
                    gone.add(loose[q])
        if gone:
            scene["b"] = [p for i, p in enumerate(b) if i not in gone]
    r = np.asarray(scene.get("blk") or [], float).reshape(-1, 3) / 100
    if len(r):
        x, y = frame.to_bng(r[:, 0], r[:, 1])
        top, out = bridges._ground(frame, x, y) + r[:, 2], np.zeros(len(r), bool)
        for s in built:
            i = np.flatnonzero(shapely.contains_xy(s.deck.buffer(0.5), x, y))
            if len(i):
                out[i] |= np.abs(top[i] - s.level(x[i], y[i])) < 3
        if out.any():
            scene["blk"] = [v for q, v in enumerate(scene["blk"]) if not out[q // 3]]


def clear(scene: dict, built: list, frame: Frame) -> None:
    """bridges.clear, and the trees' kinds with it."""
    t, tk = scene.get("trees") or [], scene.get("tk")
    rows = [tuple(t[q:q + 5]) for q in range(0, len(t), 5)]
    bridges.clear(scene, built, frame)
    if tk and len(scene.get("trees") or []) < len(t):
        left, keep, q = scene["trees"], [], 0
        for row, k in zip(rows, tk):                   # what's left keeps its order
            if tuple(left[q:q + 5]) == row:
                keep.append(k)
                q += 5
        scene["tk"] = keep


def _key(shapes, box) -> str:
    """What a square's stored points were picked with."""
    return hashlib.sha1(b"".join(sorted(shapely.to_wkb(shapes.geometries[i]) for i in shapes.query(box, predicate="intersects")))).hexdigest()


def _points(region_key: str, tiles: list, near: list, d: str) -> int:
    from .config import load_region

    shapes, frames = shapely.STRtree(near), {}
    for i, j in tiles:
        f = Path(d) / f"{i}_{j}.npz"
        fr = square_frame(i, j)
        if f.exists():
            with np.load(f) as z:
                if "key" in z and str(z["key"]) == _key(shapes, shapely.box(*fr.bounds)) and len(z["x"]):
                    continue
        frames[f"{i}_{j}"] = fr
    for k, p in iter_spot_points(load_region(region_key), frames, pad_m=0.0) if frames else ():
        x0, y0, x1, y1 = frames[k].bounds
        m = np.flatnonzero((p.x >= x0) & (p.x < x1) & (p.y >= y0) & (p.y < y1)) if p.src == "laz" else np.zeros(0, int)
        hit = shapes.query(shapely.points(p.x[m], p.y[m]), predicate="intersects")[0] if len(m) else np.zeros(0, int)
        m = m[np.unique(hit)]
        tmp = Path(d) / f".{k}.{os.getpid()}.npz"
        np.savez(tmp, x=p.x[m], y=p.y[m], z=p.z[m], cls=p.cls[m], key=_key(shapes, shapely.box(x0, y0, x1, y1)))
        tmp.replace(Path(d) / f"{k}.npz")
    return len(frames)


def _fit(region_key: str, group: list, d: str):
    from .config import load_region
    from .context import load_dtm
    from .world import Heights

    region = load_region(region_key)
    if not hasattr(_fit, "heights"):
        _fit.heights = Heights(load_dtm(region)[0], region.bbox)
    got = [np.load(f) for i, j in sorted(touched(group)) if (f := Path(d) / f"{i}_{j}.npz").exists()]
    pts = {k: np.concatenate([g[k] for g in got]) if got else np.zeros(0) for k in ("x", "y", "z", "cls")}
    frame = frame_of(group, _fit.heights)
    bridges._sites[region.key] = (group, shapely.STRtree([s.geom for s in group]))
    built = bridges.build(region, frame, pts)
    for b in built:                                    # the ground it covers is what was drawn, not the outline tried
        tri = [np.reshape(p["v"], (-1, 3))[np.reshape(p["f"], (-1, 3))] / 100 for p in b.parts if p["k"] == "deck"]
        e, n = frame.to_bng(np.concatenate(tri)[..., 0], np.concatenate(tri)[..., 2])
        b.deck = shapely.union_all(shapely.polygons(np.stack([e, n], -1))).buffer(0.05)
    none = np.zeros((1, 1), "float32")
    return replace(frame, ground=none, height=none, cls=none), built


def main(argv=None) -> None:
    from .cliffs import Known
    from .config import load_region
    from .context import load_dtm
    from .sources import overture
    from .world import Heights

    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--spots", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--points", type=Path, required=True, help="a folder to keep the bridges' laser points in")
    ap.add_argument("--procs", type=int, default=2)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    for d in filter(None, (a.dir, a.spots)):
        if (d / MARK).exists():
            ap.error(f"{d} has been through this already")
    region = load_region(a.region)
    heights = Heights(load_dtm(region)[0], region.bbox)
    known = Known(overture.load_layer(region, "buildings").geometry.values)

    def ground(f: Frame) -> Frame:
        if f.ground.size > 1:                          # a spot stands on what its own picture says
            return f
        at = (np.arange(int(f.size_m / 2)) + 0.5) * 2 - f.half
        return replace(f, res=2.0, ground=heights.at(*np.meshgrid(f.cx + at, f.cy - at)).astype("float32") - f.ground_min)

    todo = {a.dir / f"{k}.json": square_frame(*t) for k, t in squares(a.dir)}
    if a.spots:
        from .scene3d import discover_previews

        todo |= {a.spots / f"{k}.json": Frame.from_preview(p.png, p.preview, p.cx, p.cy) for k, p in discover_previews(a.web).items() if (a.spots / f"{k}.json").exists()}
    found = [g for f, fr in todo.items() for g in decks(json.loads(f.read_text()), fr)]
    gs = groups(bridges.sites(region)[0], found)
    tiles = sorted(set().union(*(touched(g) for g in gs)), key=lambda t: (t[1] * TILE // 5000, t[0] * TILE // 5000, t))
    print(len(found), "decks,", len(gs), "groups of bridges over", len(tiles), "squares", flush=True)
    a.points.mkdir(parents=True, exist_ok=True)
    whole: list = [None] * len(gs)
    lost: list = []
    with ProcessPoolExecutor(a.procs) as ex:
        near = [shapely.buffer(s.geom, SIDE_M) for g in gs for s in g]
        for j in as_completed([ex.submit(_points, a.region, tiles[q:q + 60], near, str(a.points)) for q in range(0, len(tiles), 60)]):
            print("points read for", j.result(), "squares", flush=True)
        jobs = {ex.submit(_fit, a.region, g, str(a.points)): n for n, g in enumerate(gs)}
        for j in as_completed(list(jobs)):
            n = jobs.pop(j)
            try:
                whole[n] = j.result()
            except Exception as e:  # noqa: BLE001  one odd bridge keeps what the squares made of it
                lost.append(n)
                print("FAILED", repr(e), shapely.total_bounds([s.geom for s in gs[n]]).round().tolist(), flush=True)
    built = [(w[0], b) for w in whole if w for b in w[1]]                      # in the groups' order, whoever finished first
    tree = shapely.STRtree([b.deck.buffer(SIDE_M) for _, b in built])
    drawn = shapely.STRtree([b.deck for _, b in built])
    looked = shapely.STRtree([shapely.buffer(s.geom, 3) for n, g in enumerate(gs) if n not in lost for s in g])

    def seen(hull) -> int:
        n, (x0, y0, x1, y1) = 0, (int(np.floor(v / TILE)) for v in hull.bounds)
        for i in range(x0, x1 + 1):
            for j in range(y0, y1 + 1):
                if (f := a.points / f"{i}_{j}.npz").exists():
                    with np.load(f) as z:
                        n += int(shapely.contains_xy(hull, z["x"], z["y"]).sum())
        return n

    changed = stayed = 0
    for f, fr in todo.items():
        box = shapely.box(*fr.bounds)
        scene = json.loads(f.read_text())
        old = [p for p in scene.get("br") or [] if p["k"] in KINDS]
        mine = [built[q] for q in np.sort(tree.query(box, predicate="intersects"))]
        if not (old or mine):
            continue
        own = kept(old, fr, drawn, looked, seen)
        stayed += sum(p["k"] == "deck" for p in own)
        new = [q for bf, b in mine for q in pieces([b], bf, fr)] + own
        if new == old:
            continue
        rest = [p for p in scene.get("br") or [] if p["k"] not in KINDS]
        scene["br"] = new + rest
        if not scene["br"]:
            del scene["br"]
        if mine:
            near, full = [b for _, b in mine], ground(fr)
            under(scene, near, full, known)
            clear(scene, near, full)
        changed += 1
        if a.write:
            tmp = f.with_name(f".{f.stem}.{os.getpid()}.wb")
            tmp.write_text(json.dumps(scene, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    if a.write:
        for d in filter(None, (a.dir, a.spots)):
            (d / MARK).touch()
    print("decks the squares keep:", stayed)
    print("DONE", len(built), "bridges,", changed, "files changed,", len(lost), "groups failed", flush=True)


if __name__ == "__main__":
    main()
