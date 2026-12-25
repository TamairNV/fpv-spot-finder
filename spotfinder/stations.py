"""Railway stations: platforms beside the track, with their shelters, lamps and name boards.

Where a platform is and what the station is called come from the map; it's cut 1.5 m clear of the middle of the track and stands at the
British height above the rails. A small unmapped hut the laser saw on a platform is taken for its shelter; where there's none, one is put
in the middle. Lamps, boards and benches are typical ones at typical distances. Platforms by a track in a tunnel or on a bridge are left out.

`br` parts of kind `platform` and `edge` (its white line), and in squares key `sta` (docs/world-contract.md). After roads, safe to run again:

    python -m spotfinder.stations <region> <dir of squares> --write
    python -m spotfinder.stations <region> <dir of scenes> --web <the region's published folder> --write"""
import argparse
import json
from pathlib import Path

import numpy as np
import shapely
import shapely.ops

from .borders import faces_in
from .landmarks import write
from .quays import Heights

KINDS = ("platform", "edge")
SHELTER, BOARD, LAMP, BENCH, STOP = range(5)
CLEAR_M, HIGH_M, LINE_M = 1.5, 1.03, 0.14            # from the middle of the track; above the ground beside it (the rail is 0.12 m of that); the white line
BESIDE_M, WIDE_M, SHORTEST_M = 4.5, 16.0, 18.0       # a platform's track is this near; it's no deeper; and this long at least
NAME_M = 400.0
DOWN_M = 1.6
HUT_CM, HUT_M2, EDGE_M = 500, 90.0, 1.4


def _parts(g, kind="Polygon"):
    return [p for p in shapely.get_parts(shapely.make_valid(g) if kind == "Polygon" else g) if p.geom_type == kind and not p.is_empty]


def outline(shape, rails: shapely.STRtree):
    """(the platform beside its track, that stretch of track, the way from the track to it: 1 = on the left) or None"""
    if shape.geom_type == "LineString":
        shape = shape.buffer(1.5, cap_style="flat")
    near = rails.geometries[rails.query(shape, predicate="dwithin", distance=30.0)]
    if not len(near) or shape.area < 20:
        return None
    lines = _parts(shapely.ops.linemerge([p for g in near for p in _parts(g, "LineString")]) if len(near) > 1 or near[0].geom_type != "LineString" else near[0], "LineString")
    best = max(((shapely.length(shapely.intersection(q, shape.buffer(BESIDE_M))), i) for i, q in enumerate(lines)), default=(0, 0))
    if best[0] < SHORTEST_M:
        return None
    track = lines[best[1]]
    along = sorted(track.project(shapely.Point(c)) for c in shapely.get_coordinates(shape))
    a, b = max(0.0, along[0]), min(track.length, along[-1])
    if b - a < SHORTEST_M:
        return None
    s = np.linspace(a, b, max(3, int((b - a) / 2.0) + 1))
    p, d = _at(track, s)
    side = 1 if np.sum(np.sum((np.array(shape.centroid.coords[0]) - p) * _left(d), 1)) > 0 else -1
    n = _left(d) * side
    # the map has some of them a little away from the track: they reach up to it
    rays = shapely.linestrings(np.stack([p + n * 0.2, p + n * WIDE_M], 1))
    cut = shapely.intersection(rays, shape)
    got = ~shapely.is_empty(cut)
    first = np.where(got, shapely.distance(shapely.points(p), cut), np.nan)
    good = got & (first < BESIDE_M + 1.0)
    fill = [shapely.Polygon([p[i] + n[i] * CLEAR_M, p[i + 1] + n[i + 1] * CLEAR_M, p[i + 1] + n[i + 1] * (first[i + 1] + 0.4), p[i] + n[i] * (first[i] + 0.4)])
            for i in range(len(s) - 1) if good[i] and good[i + 1] and min(first[i], first[i + 1]) > CLEAR_M - 0.3]
    whole = shapely.union_all([shape, *[q for q in fill if q.is_valid]])
    whole = shapely.difference(whole, shapely.union_all(shapely.buffer(near, CLEAR_M)))
    whole = [q for q in _parts(whole.buffer(-0.6).buffer(0.6, join_style="mitre")) if q.area > 25]
    if not whole:
        return None
    return max(whole, key=lambda q: q.area).simplify(0.08), shapely.ops.substring(track, a, b), side


def _at(line, s):
    p = shapely.get_coordinates(shapely.line_interpolate_point(line, s))
    q = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(line.length, np.asarray(s) + 1.0))) - shapely.get_coordinates(
        shapely.line_interpolate_point(line, np.maximum(0.0, np.asarray(s) - 1.0)))
    return p, q / np.maximum(1e-6, np.linalg.norm(q, axis=1))[:, None]


def _left(d):
    return np.column_stack([-d[:, 1], d[:, 0]])


def level(track, coarse):
    """Its height along the track, a straight line: f(points) -> metres above sea level"""
    s = np.linspace(0, track.length, max(4, int(track.length / 3)))
    p = shapely.get_coordinates(shapely.line_interpolate_point(track, s))
    z = coarse(p[:, 0], p[:, 1])
    ok = np.isfinite(z)
    if ok.sum() < 3:
        return None
    k, c = np.polyfit(s[ok], z[ok], 1) if track.length > 30 else (0.0, float(np.median(z[ok])))
    if abs(k) > 0.03:
        k, c = 0.0, float(np.median(z[ok]))
    return lambda q: c + k * shapely.line_locate_point(track, shapely.points(q)) + HIGH_M


def mesh(shape, line, top):
    """[(kind, corners, faces)]: the surface, the white line along the track, and walls down into the ground"""
    out = []
    for kind, g in (("platform", shapely.difference(shape, line)), ("edge", shapely.intersection(shape, line))):
        v, f, at = [], [], {}
        for part in _parts(g):
            for t in shapely.get_parts(shapely.constrained_delaunay_triangles(part)):
                c = shapely.get_coordinates(t.exterior)[:3]
                (a, b), (d, e) = c[1] - c[0], c[2] - c[0]
                if a * e - b * d < 0:
                    c = c[::-1]
                for q in c:
                    k = (round(q[0], 3), round(q[1], 3))
                    if k not in at:
                        at[k] = len(v)
                        v.append(k)
                    f.append(at[k])
        if not f:
            continue
        v = np.array(v)
        v = np.column_stack([v, top(v)])
        if kind == "platform":
            for k, ring in enumerate((shape.exterior, *shape.interiors)):
                c = shapely.get_coordinates(ring)[:-1]
                if shapely.is_ccw(ring) != (k == 0):
                    c = c[::-1]
                z, n = top(c), len(c)
                for i in range(n):          # corners of its own to each: sharp edges
                    j, m = (i + 1) % n, len(v)
                    v = np.concatenate([v, [[*c[i], z[i]], [*c[j], z[j]], [*c[i], z[i] - DOWN_M], [*c[j], z[j] - DOWN_M]]])
                    f += [m, m + 2, m + 1, m + 1, m + 2, m + 3]
        out.append((kind, v, np.array(f).reshape(-1, 3)))
    return out


def furniture(shape, track, side, top, name: str, huts=(), built=shapely.Polygon(), kept=()) -> list[tuple]:
    """[(what, x, y, z, bearing of the way it faces: to the track, name or length)]"""
    L, out = track.length, []
    s = np.arange(4.0, max(5.0, L - 3.0), 2.0)
    p, d = _at(track, s)
    n = _left(d) * side
    cut = shapely.intersection(shapely.linestrings(np.stack([p + n, p + n * WIDE_M], 1)), shape)
    cut = [min(shapely.get_parts(c), key=o.distance) if not c.is_empty else c for o, c in zip(shapely.points(p), cut)]          # up to the first hole in it
    deep = np.array([[shapely.Point(o).distance(c), shapely.Point(o).hausdorff_distance(c)] if not c.is_empty else [np.nan, np.nan] for o, c in zip(p, cut)])
    ok = np.isfinite(deep[:, 0]) & (deep[:, 1] - deep[:, 0] > 1.7)

    posts = []

    def put(what, i, back, extra=0):
        room = {SHELTER: 2.3, BOARD: 1.0, BENCH: 1.0}.get(what, 0.3)          # not in a building: a little further along, or nowhere
        for j in (0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5):
            if 0 <= i + j < len(s) and ok[i + j] and deep[i + j, 0] + 0.5 < back < deep[i + j, 1] - 0.25 and all(abs(s[i + j] - t) > 1.7 for t in posts) and (what != LAMP or all(abs(s[i + j] - t) > 3.2 for t in taken)):
                q = p[i + j] + n[i + j] * back
                if not built.distance(shapely.Point(q)) <= room:          # nan: there are none
                    i += j
                    break
        else:
            return False
        out.append((what, q[0], q[1], float(top(q[None])[0]), float(np.arctan2(-n[i][1], -n[i][0])), extra))
        (posts if what == LAMP else taken).append(s[i])
        return True

    def nearest(at):
        k = np.flatnonzero(ok)
        return k[np.argmin(np.abs(s[k] - at))] if len(k) else None

    m = nearest(L / 2)
    if m is None:
        return out
    taken = [track.project(shapely.Point(h)) for h in kept]          # shelters that are there already
    q = shapely.line_interpolate_point(track, L / 2)
    out.append((STOP, q.x, q.y, float(top(np.array([[q.x, q.y]]))[0]) - HIGH_M, 0.0, round(L, 1)))
    for h in huts:
        i = int(np.argmin(np.hypot(*(p - h).T)))
        if ok[i] and all(abs(s[i] - t) > 9 for t in taken):
            put(SHELTER, i, min(deep[i, 1] - 0.95, max(deep[i, 0] + 2.2, float(np.hypot(*(p[i] - h))))), 1)
    if not taken and deep[m, 1] - deep[m, 0] > 2.6:
        put(SHELTER, m, min(deep[m, 1] - 0.95, deep[m, 0] + 5.0))
    free = lambda i, r: all(abs(s[i] - t) > r for t in taken)  # noqa: E731
    for t in np.arange(6.0, L - 3, 18.0):
        i = nearest(t)
        if abs(s[i] - t) < 3:
            put(LAMP, i, min(deep[i, 1] - 0.35, deep[i, 0] + 6.0))
    for t in (L * 0.22, L * 0.78) if L > 45 else (L * 0.25,):
        i = nearest(t)
        if name and free(i, 4):
            put(BOARD, i, min(deep[i, 1] - 0.3, deep[i, 0] + 4.5), name)
    for t in (L * 0.36, L * 0.64):
        i = nearest(t)
        if free(i, 5) and deep[i, 1] - deep[i, 0] > 2.4:
            put(BENCH, i, min(deep[i, 1] - 0.7, deep[i, 0] + 4.6))
    return out


def load(region):
    """[(shape, track, side, name)] and the tracks on the ground"""
    from . import roads
    from .sources import overture
    net = roads.load(region)
    rail = net[(net["kind"] == roads.RAIL) & ~net["deck"].astype(bool)].geometry.values
    tree = shapely.STRtree(np.array([p for g in rail for p in _parts(g, "LineString") if p.length > 1], dtype=object))
    i = overture.load_layer(region, "infrastructure")
    named = i[(i["class"] == "railway_station") & i["name"].notna()]
    at, names = shapely.STRtree(shapely.centroid(named.geometry.values)), list(named["name"])
    out = []
    for g in i.geometry[i["class"] == "platform"].values:
        for q in (_parts(g) if g.geom_type.endswith("Polygon") else _parts(g, "LineString")):
            got = outline(q, tree)
            if got is None or any(shapely.area(shapely.intersection(got[0], o[0])) > 0.3 * got[0].area for o in out):
                continue
            k = at.query_nearest(q, max_distance=NAME_M) if len(names) else []
            out.append((*got, str(names[k[0]]) if len(k) else ""))
    return out, tree


def tidy(scene: dict, shape, cx: float, cy: float) -> tuple[list, int, object]:
    """Takes away what stands on a platform now: (the middles of the huts, how many things, the buildings that stay)"""
    huts, n, stay = [], 0, []
    local = shapely.transform(shape, lambda c: np.column_stack([c[:, 0] - cx, cy - c[:, 1]]) * 100)
    shapely.prepare(local)
    keep = []
    for b in scene.get("b") or []:
        v = np.asarray(b["v"], float).reshape(-1, 3)[:, [0, 2]]
        g = shapely.convex_hull(shapely.multipoints(v))
        c = g.centroid
        if b["ridge"] - b["base"] < HUT_CM and g.area < HUT_M2 * 1e4 and local.contains(c) and shapely.area(shapely.intersection(g, local)) > 0.6 * g.area:
            huts.append((c.x / 100 + cx, cy - c.y / 100))
            n += 1
        else:
            keep.append(b)
            if g.intersects(local):
                stay.append(_footprint(b))
    if n:
        scene["b"] = keep
    local = shapely.buffer(local, EDGE_M * 100)          # and what leans over its edge
    shapely.prepare(local)
    for key, w in (("trees", 5), ("blk", 3)):
        a = np.asarray(scene.get(key) or [], float).reshape(-1, w)
        on = shapely.contains_xy(local, a[:, 0], a[:, 1]) if len(a) else np.zeros(0, bool)
        if on.any():
            scene[key] = a[~on].astype(int).ravel().tolist()
            n += int(on.sum())
    b = np.asarray(scene.get("bush") or [], int).reshape(-1, 3)
    if len(b):          # cells of 2 m, counted from the north-west corner
        half = scene["size"] / 2
        on = shapely.contains_xy(local, b[:, 0] * 200 + 100 - half, b[:, 1] * 200 + 100 - half)
        if on.any():
            scene["bush"] = b[~on].ravel().tolist()
            n += int(on.sum())
    return huts, n, shapely.transform(shapely.union_all(stay), lambda c: np.column_stack([c[:, 0] / 100 + cx, cy - c[:, 1] / 100])) if stay else shapely.Polygon()


def _footprint(b: dict):
    """What a building covers, from its roof"""
    v = np.asarray(b["v"], float).reshape(-1, 3)[:, [0, 2]]
    t = shapely.polygons(v[np.asarray(b["f"], int).reshape(-1, 3)])
    return shapely.union_all(shapely.buffer(t[shapely.area(t) > 1], 1))


def survey(scene: dict, stations, cx: float, cy: float) -> tuple[list, int]:
    """Clears the platforms in one scene; ([(huts, buildings that stay, shelters from an earlier run) for each], how many things went)"""
    got, gone = [], 0
    old = [(o, (o[1] / 100 + cx, cy - o[2] / 100)) for o in scene.get("sta") or [] if o[0] == SHELTER and o[5]]          # their huts are gone, their places aren't
    for shape, *_ in stations:
        huts, n, built = tidy(scene, shape, cx, cy)
        gone += n
        got.append((huts, built, [(SHELTER, *h, o[3] / 100, -o[4] / 1000, 1) for o, h in old if shape.distance(shapely.Point(h)) < 0.1]))
    return got, gone


def plan(stations, found: dict, coarse) -> list[list[tuple]]:
    """What stands at every platform, worked out once for the whole region, so that squares agree. found: {station: [from survey(), ...]}"""
    out, have = [], []
    far = lambda h: all(np.hypot(h[0] - q[0], h[1] - q[1]) > 4 for q in have)  # noqa: E731
    for i, (shape, track, side, name) in enumerate(stations):
        top, got = level(track, coarse), found.get(i, [])
        if top is None:
            out.append([])
            continue
        kept, huts = [], []
        for o in sorted(o for g in got for o in g[2]):
            if far(o[1:3]):
                kept.append(o)
                have.append(o[1:3])
        for h in sorted(h for g in got for h in g[0]):
            if far(h):
                huts.append(h)
                have.append(h)
        built = shapely.union_all([g[1] for g in got]) if got else shapely.Polygon()
        out.append(kept + furniture(shape, track, side, top, name, huts, built, [o[1:3] for o in kept]))
    return out


def put(scene: dict, stations, things, cx: float, cy: float, zero: float, coarse) -> bool:
    """Into one scene: centre in BNG, y = 0 at `zero` m above sea level; things: of these stations, None for a spot. Whether anything changed"""
    half, was = scene["size"] // 2, json.dumps([scene.get("br"), scene.get("sta")])
    br, sta = [p for p in scene.get("br") or [] if p["k"] not in KINDS], []
    for shape, track, *_ in stations:
        top = level(track, coarse)
        for kind, v, f in mesh(shape, track.buffer(CLEAR_M + LINE_M), top) if top else ():
            q = np.round(np.column_stack([v[:, 0] - cx, v[:, 2] - zero, cy - v[:, 1]]) * 100).astype("int64")
            p = faces_in({"k": kind, "v": q.ravel().tolist(), "f": f.ravel().tolist()}, (-half, -half, half, half))
            if p:
                br.append(p)
    for what, x, y, z, yaw, extra in (o for t in things or () for o in t):
        u, w = round((x - cx) * 100), round((cy - y) * 100)
        if -half <= u < half and -half <= w < half:
            sta.append([what, u, w, round((z - zero) * 100), round(-yaw * 1000), extra])
    sta.sort(key=lambda o: [*map(int, o[:4]), str(o[5])])
    for key, v in (("br", br), ("sta", sta)):
        if v:
            scene[key] = v
        else:
            scene.pop(key, None)
    return json.dumps([scene.get("br"), scene.get("sta")]) != was


def main(argv=None) -> None:
    from .config import load_region
    from .scene3d import discover_previews
    from .scene_frame import Frame
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args(argv)
    if not (a.dir / "index.json").exists() and not a.web:
        ap.error("spots need --web: their centres and ground are there")
    region = load_region(a.region)
    stations, _ = load(region)
    coarse = Heights(region.cache_dir / "dtm_5m.tif").at
    stations = [s for s in stations if level(s[1], coarse) is not None]          # none can be built without a height: leave what's there
    tree = shapely.STRtree([s[0] for s in stations])
    if a.web:
        places = [(k, f.cx, f.cy, f.ground_min, f.half) for k, f in ((k, Frame.from_preview(s.png, s.preview, s.cx, s.cy)) for k, s in discover_previews(a.web).items())]
    else:
        places = [(k, *(int(t) * 320 + 160.0 for t in k.split("_")), 0.0, 160.0) for k in json.loads((a.dir / "index.json").read_text())["tiles"]]
    done = gone = 0
    todo, found = [], {}
    for k, cx, cy, zero, half in sorted(places):
        f, near = a.dir / f"{k}.json", sorted(tree.query(shapely.box(cx - half, cy - half, cx + half, cy + half), predicate="dwithin", distance=8).tolist())          # and beside it: its track may be here
        if not f.exists():
            continue
        text = f.read_text()
        if not near and '"platform"' not in text and '"sta"' not in text:
            continue
        s = json.loads(text)
        got, n = survey(s, [stations[i] for i in near], cx, cy)
        for i, g in zip(near, got):
            found.setdefault(i, []).append(g)
        todo.append((f, s, near, n, cx, cy, zero))
        gone += n
    things = None if a.web else plan(stations, found, coarse)          # the simulator takes them from the squares, inside a spot too
    for f, s, near, n, cx, cy, zero in todo:
        new = put(s, [stations[i] for i in near], things and [things[i] for i in near], cx, cy, zero, coarse) or n > 0
        done += new
        if new and a.write:
            write(f, s)
    print(f"{len(stations)} platforms at {len({s[3] for s in stations if s[3]})} stations, in {done} files; {gone} things taken off them{'' if a.write else ' (nothing written)'}")


if __name__ == "__main__":
    main()
