"""Stadiums round a pitch: a roof you can fly under, seats rising from the pitch, a solid back wall.

An outline round an open middle comes out of the ordinary fitting as one sheer block, or as a heap of splinters where
the roof is see-through and the laser hit the seats under it. Here the roof is what the highest points say, stand by
stand; the seats rise from the pitch as British stands do (nobody measured them all) and stay under it.

build() -> (parts for `b`: the back of each stand; parts for `br`: 'canopy' and 'seats'), docs/scene3d-contract.md."""

from __future__ import annotations

import numpy as np
import shapely
import shapely.affinity
from scipy import ndimage
from scipy.spatial import cKDTree

from .scene_frame import Frame, cm

PITCH_M2 = 3000.0     # the open middle is at least this big
BEYOND_M, BEYOND_UP_M, BEYOND_M2, BEYOND_SHARE = 14.0, 13.0, 30.0, 0.8      # stands reach this far past the mapped outline, where they are this high and about as high as the roof beside
RES = 1.0
HOLE_M = 15           # bays of clear roofing and dips up to this wide belong to the roof
STEP_M = 4.0          # roofs further apart than this in height are different stands
STAND_M2 = 250.0
ALONG_M = (50, 90)      # tidying the outer wall, see straight()
TOWER_M = 11.0
ROUND_M = 12.0
RIM_M = 12.0
BACK_M = 4.0          # rooms, stairs and the outer wall
THICK_M = 1.3
SUNK_M = 0.5
RAKE, FRONT_M, HEAD_M = 0.58, 1.3, 3.5      # seats: rise per metre, wall at the pitch, room under the roof
CELL_M = 4.0
SLIVER_M2 = 8.0
CORNER_M, FIELD_M2 = 9.0, 16000.0          # gather(): stands less than twice this apart are one ground; a field with a track round it is bigger than a pitch


def bowls_in(geom) -> tuple[list, object | None]:
    """The parts of an outline that stand round a pitch, and what else belongs to it."""
    parts = [p for p in shapely.get_parts(geom) if p.geom_type == "Polygon"]
    bowl = [p for p in parts if any(shapely.Polygon(r).area >= PITCH_M2 for r in p.interiors)]
    rest = [p for p in parts if not any(p is q for q in bowl)]
    return bowl, shapely.MultiPolygon(rest) if rest else None


def gather(b):
    """A region's buildings with every ground that is mapped stand by stand (most big English ones) as one outline of class stadium: the stands
    and the corners between them, if together they close round a pitch. b: a GeoDataFrame with `class`; the same one if there are none."""
    import pandas as pd
    if "class" not in b or not (some := b["class"].isin(("grandstand", "stadium")).to_numpy()).any():
        return b
    at = np.flatnonzero(some)
    geom = shapely.make_valid(b.geometry.values[at])
    drop, rows = [], []
    for one in shapely.get_parts(shapely.union_all(geom).buffer(CORNER_M, join_style="mitre").buffer(-CORNER_M, join_style="mitre")):
        if one.geom_type != "Polygon" or not any(PITCH_M2 <= shapely.Polygon(r).area <= FIELD_M2 for r in one.interiors):
            continue
        mine = at[shapely.intersects(geom, one.buffer(0.1))]
        if len(mine) < 2:                       # drawn as one ring already
            continue
        row = b.iloc[[mine[np.argmax(b.geometry.values[mine].area)]]].copy()
        row["class"] = "stadium"
        row[b.geometry.name] = [shapely.Polygon(one.exterior, [r for r in one.interiors if shapely.Polygon(r).area >= PITCH_M2])]
        drop += mine.tolist()
        rows.append(row)
    if not rows:
        return b
    keep = np.ones(len(b), bool)
    keep[drop] = False
    return pd.concat([b[keep], *rows], ignore_index=True)


def is_stadium(geom, cls) -> bool:
    return str(cls or "") == "stadium" and bool(bowls_in(geom)[0])


def _cells(poly, turn: float, step: float = CELL_M) -> list:
    """A polygon as triangles no bigger than a cell of a grid laid along the pitch."""
    q = shapely.affinity.rotate(poly, -turn, origin=(0, 0), use_radians=True)
    x0, y0, x1, y1 = q.bounds
    gx, gy = np.meshgrid(np.arange(np.floor(x0 / step), np.ceil(x1 / step)) * step, np.arange(np.floor(y0 / step), np.ceil(y1 / step)) * step)
    cut = shapely.intersection(shapely.box(gx.ravel(), gy.ravel(), gx.ravel() + step, gy.ravel() + step), q)
    out = []
    for p in shapely.get_parts(cut):
        if p.geom_type != "Polygon" or p.area < 1e-3:
            continue
        tri = [t for t in shapely.get_parts(shapely.constrained_delaunay_triangles(p)) if t.area > 1e-4]
        out += tri
    return [shapely.affinity.rotate(t, turn, origin=(0, 0), use_radians=True) for t in out]


def _surface(polys, height, up: bool, frame: Frame, drop: float = 0.0):
    """Triangles at height(x, y) - drop, facing up or down: v, f in the scene's axes."""
    at, v, f = {}, [], []
    for t in polys:
        c = np.asarray(t.exterior.coords)[:3]
        if (shapely.is_ccw(t.exterior)) != up:         # counter-clockwise on the map is clockwise in x, z: that faces up
            c = c[::-1]
        ids = []
        for x, y in np.round(c, 2).tolist():
            if (x, y) not in at:
                at[x, y] = len(v)
                v.append((x, y))
            ids.append(at[x, y])
        if len(set(ids)) == 3:
            f += ids
    if not v:
        return [], []
    p = np.asarray(v)
    lx, lz = frame.to_local(p[:, 0], p[:, 1])
    return cm(np.c_[lx, height(p[:, 0], p[:, 1]) - drop - frame.ground_min, lz]), f


def _curtain(ring, top, low, frame: Frame, out: tuple[list, list]):
    """An upright strip along a ring between two heights."""
    v, f = out
    c = np.asarray(shapely.segmentize(ring, CELL_M).coords)
    lx, lz = frame.to_local(c[:, 0], c[:, 1])
    a, b = top(c[:, 0], c[:, 1]) - frame.ground_min, low(c[:, 0], c[:, 1]) - frame.ground_min
    n = len(v)
    for i in range(len(c)):
        v += [cm([lx[i], a[i], lz[i]]), cm([lx[i], min(a[i], b[i]), lz[i]])]
    for i in range(len(c) - 1):
        q = n + i * 2
        f += [q, q + 1, q + 2, q + 2, q + 1, q + 3]


def grown(whole, points, grass: float):
    """The outer outline, out to where the laser sees the stands end: maps draw it at the foot of the wall or a survey ago."""
    x0, y0, x1, y1 = np.floor(whole.buffer(BEYOND_M + 2).bounds)
    m = (points.cls == 6) & (points.z > grass + BEYOND_UP_M) & (points.x > x0) & (points.x < x1) & (points.y > y0) & (points.y < y1)
    x, y, up = points.x[m], points.y[m], points.z[m] - grass
    m = shapely.contains_xy(whole, x, y)
    if m.sum() < 100:
        return whole
    roof = np.zeros((int(y1 - y0) // 3 + 1, int(x1 - x0) // 3 + 1))
    np.maximum.at(roof, ((y[m] - y0).astype(int) // 3, (x[m] - x0).astype(int) // 3), up[m])
    roof = ndimage.maximum_filter(ndimage.median_filter(roof, 3), 9)         # 3 m cells: within ~13 m
    m = ~m & shapely.contains_xy(whole.buffer(BEYOND_M), x, y) & (up > BEYOND_SHARE * roof[(y - y0).astype(int) // 3, (x - x0).astype(int) // 3])
    seen = np.zeros((int(y1 - y0) + 1, int(x1 - x0) + 1), bool)
    seen[(y[m] - y0).astype(int), (x[m] - x0).astype(int)] = True
    seen = ndimage.binary_opening(ndimage.binary_closing(np.pad(seen, 4), iterations=2), iterations=1)[4:-4, 4:-4]
    j, i = np.nonzero(seen)
    if not len(i):
        return whole
    more = shapely.union_all(shapely.box(x0 + i, y0 + j, x0 + i + 1, y0 + j + 1))
    more = [p for p in shapely.get_parts(more) if p.area >= BEYOND_M2 and p.distance(whole) < 2.5]
    if not more:
        return whole
    all_ = shapely.union_all([whole, *more]).buffer(4.0).buffer(-7.0).buffer(3.0).simplify(1.5)
    big = max(shapely.get_parts(all_), key=lambda p: p.area)
    return shapely.union(shapely.Polygon(big.exterior), whole)


def straight(whole, pitch):
    """The outer wall without the stair towers, struts and nicks along it: followed one by one they make it hang like a curtain, and the roof
    runs straight over them. Stands run along the pitch, so: how far out the wall is, all the way round, as a running median, which drops
    bumps shorter than half its length and keeps steps. Corners stay, with any tower right beside one."""
    box = pitch.minimum_rotated_rectangle.buffer(ROUND_M, quad_segs=24).exterior
    n = int(box.length)
    p = shapely.get_coordinates(shapely.line_interpolate_point(box, np.arange(n) / n, normalized=True))
    way = np.roll(p, -1, axis=0) - np.roll(p, 1, axis=0)
    way = np.c_[way[:, 1], -way[:, 0]] / np.hypot(*way.T)[:, None] * (1 if shapely.is_ccw(box) else -1)
    ray = shapely.linestrings(np.stack([p, p + way * 250], axis=1))
    hit = shapely.intersection(ray, whole.exterior)
    if shapely.is_empty(hit).any():                       # the wall comes nearer than the box somewhere
        return whole
    out = np.array([max(np.hypot(*(shapely.get_coordinates(h) - q).T)) for h, q in zip(hit, p)])
    calm = out
    for size in ALONG_M:
        calm = ndimage.median_filter(calm, size | 1, mode="wrap")
    lab, m = ndimage.label(np.abs(out - calm) > 1.0)
    if m > 1 and lab[0] and lab[-1]:
        lab[lab == lab[-1]] = lab[0]
    for k in range(1, m + 1):                             # a real corner sticks out further than any stair tower
        if (lab == k).any() and np.abs(out - calm)[lab == k].max() > TOWER_M:
            calm[lab == k] = out[lab == k]
    new = shapely.Polygon(p + way * calm[:, None]).simplify(0.6)
    return new if new.is_valid and 0.88 < new.area / whole.area < 1.12 else whole


def build(geom, points, frame: Frame, kind: str = "stadium") -> tuple[list[dict], list[dict]] | None:
    """One outline round a pitch (bowls_in) in the scene's axes, or None where the laser saw too little of it."""
    poly = geom.simplify(0.5)
    pitch = max((shapely.Polygon(r) for r in poly.interiors), key=lambda p: p.area)
    whole = shapely.Polygon(poly.exterior)
    lx, lz = frame.to_local(*np.asarray(pitch.exterior.coords).T)
    whole = grown(whole, points, float(np.median(frame.ground_at(lx, lz))) + frame.ground_min)
    whole = straight(shapely.Polygon(max(shapely.get_parts(whole), key=lambda p: p.area).exterior), pitch)
    ring = whole.difference(pitch)
    x0, y0, x1, y1 = np.floor(whole.buffer(3).bounds)
    m = np.isin(points.cls, (1, 6)) & (points.x > x0) & (points.x < x1) & (points.y > y0) & (points.y < y1)
    x, y, z = points.x[m], points.y[m], points.z[m].astype("float64")
    m = shapely.contains_xy(ring, x, y)
    x, y, z = x[m], y[m], z[m]
    if len(x) < 0.5 * ring.area:
        return None
    lx, lz = frame.to_local(*np.asarray(pitch.exterior.coords).T)
    grass = float(np.median(frame.ground_at(lx, lz))) + frame.ground_min
    g = (points.cls == 2) & (points.x > x0) & (points.x < x1) & (points.y > y0) & (points.y < y1)
    g = np.flatnonzero(g)[shapely.contains_xy(pitch, points.x[g], points.y[g])]
    if len(g) > 50:
        grass = float(np.median(points.z[g]))

    # what is highest, metre by metre, with the clear bays filled in from the roof beside them
    w, h = int(np.ceil((x1 - x0) / RES)) + 1, int(np.ceil((y1 - y0) / RES)) + 1
    top = np.full((h, w), -1e3)
    np.maximum.at(top, (((y - y0) / RES).astype(int), ((x - x0) / RES).astype(int)), z)
    gx, gy = np.meshgrid(x0 + (np.arange(w) + 0.5) * RES, y0 + (np.arange(h) + 0.5) * RES)
    inside, over_pitch = shapely.contains_xy(ring, gx, gy), shapely.contains_xy(pitch, gx, gy)
    top[~inside] = -1e3
    high = ndimage.grey_closing(top, size=(HOLE_M, HOLE_M))
    high[~inside] = -1e3
    known = high > grass - 5
    if known.sum() < 0.6 * inside.sum():
        return None
    near = ndimage.distance_transform_edt(~known, return_distances=False, return_indices=True)
    high = high[tuple(near)]
    smooth = ndimage.median_filter(high, size=5)

    # stand by stand: parts of the roof with no step between them
    calm = ndimage.maximum_filter(smooth, 3) - ndimage.minimum_filter(smooth, 3) < STEP_M
    lab, n = ndimage.label(calm & inside)
    size = np.bincount(lab.ravel(), minlength=n + 1)
    size[0] = 0
    keep = np.flatnonzero(size * RES * RES >= STAND_M2)
    if not len(keep):
        return None
    lab[~np.isin(lab, keep)] = 0
    lab = lab[tuple(ndimage.distance_transform_edt(lab == 0, return_distances=False, return_indices=True))]
    edge = np.asarray(pitch.exterior.coords)
    k = int(np.argmax(np.hypot(*np.diff(edge, axis=0).T)))
    turn = float(np.arctan2(*(edge[k + 1] - edge[k])[::-1]))
    back = whole.difference(whole.buffer(-BACK_M))

    from_wall = shapely.distance(shapely.points(gx, gy), whole.exterior)

    def seats(px, py, cap=None):
        s = grass + FRONT_M + RAKE * shapely.distance(shapely.points(px, py), pitch)
        return s if cap is None else np.minimum(s, cap - THICK_M - HEAD_M)

    b, canopy, stands = [], ([], []), ([], [])
    for i in keep:
        cells = shapely.union_all(shapely.box(
            gx[lab == i] - RES / 2, gy[lab == i] - RES / 2, gx[lab == i] + RES / 2, gy[lab == i] + RES / 2))
        zone = shapely.make_valid(cells.buffer(1.5).buffer(-1.5).simplify(1.5)).intersection(ring)
        # not the metres next to a step or the outer edge: they hold some of both roofs, or of the wall
        own = (lab == i) & inside
        core = ndimage.binary_erosion(own | (~inside & over_pitch), iterations=4) & own & calm
        core = core if core.sum() > 0.4 * own.sum() else own
        rim, deep = core & (from_wall < RIM_M), core & (from_wall >= RIM_M)
        if rim.any() and deep.sum() > 50:              # stair towers and struts under the edge of the roof don't pull it down
            _, j = cKDTree(np.c_[gx[deep], gy[deep]]).query(np.c_[gx[rim], gy[rim]], k=25)
            low = np.zeros_like(core)
            low[rim] = smooth[rim] < np.median(smooth[deep][j], axis=1) - STEP_M
            core = core & ~low
        at = np.flatnonzero(core.ravel())
        tree, zs = cKDTree(np.c_[gx.ravel()[at], gy.ravel()[at]]), smooth.ravel()[at]

        def roof(px, py):
            """Smoothed over a dozen metres or so: ribs and lamps go, the slope stays."""
            d, j = tree.query(np.c_[px, py], k=min(120, len(zs)))
            q = np.c_[np.ones(j.size), (gx.ravel()[at][j] - np.asarray(px)[:, None]).ravel(), (gy.ravel()[at][j] - np.asarray(py)[:, None]).ravel()].reshape(*j.shape, 3)
            w = (zs[j] > np.median(zs[j], axis=1, keepdims=True) - STEP_M).astype("float64")      # a hole in the roof isn't a dip
            A = np.einsum("nki,nk,nkj->nij", q, w, q) + np.diag([1e-6, 2.0, 2.0])
            fit = np.linalg.solve(A, np.einsum("nki,nk->ni", q, w * zs[j])[..., None])[:, 0, 0]
            return np.clip(fit, zs[j].min(1), zs[j].max(1))

        for part in (p for p in shapely.get_parts(zone) if p.geom_type == "Polygon" and p.area > 20):
            roofed = float(np.median(zs - seats(gx.ravel()[at], gy.ravel()[at]))) > 2.0 or float(np.median(zs)) > grass + 12
            rear, front = shapely.make_valid(part.intersection(back)), shapely.make_valid(part.difference(back))
            for q in (p for p in shapely.get_parts(rear) if p.geom_type == "Polygon" and p.area > 4):
                t = _cells(q, turn)
                sunk = SUNK_M if roofed else 0.0        # the stand's own roof runs on over it
                v, f = _surface(t, roof, True, frame, sunk)
                if not f:
                    continue
                w_ = []
                for nth, r in enumerate((q.exterior, *q.interiors)):
                    e = np.asarray(shapely.segmentize(r, CELL_M).coords)[:-1]
                    ex, ez = frame.to_local(e[:, 0], e[:, 1])
                    if bool(shapely.is_ccw(r)) != (nth == 0):          # outside to the right of travel, seen from above
                        e, ex, ez = e[::-1], ex[::-1], ez[::-1]
                    w_.append(cm(np.c_[ex, ez, roof(e[:, 0], e[:, 1]) - sunk - frame.ground_min].ravel()))
                ys = [e[1] for e in v]
                base = cm(min(frame.ground_at(*(np.asarray(w_[0], float).reshape(-1, 3)[:, :2].T / 100))))
                b.append({"t": "complex", "k": kind, "m": "metal" if max(ys) - int(base) > 3000 else "concrete", "base": int(base), "eave": int(np.percentile(ys, 25)), "ridge": max(ys), "err": 0,
                          "v": [e for p in v for e in p], "f": f, "w": w_})
                if roofed:
                    v, f = _surface(t, roof, True, frame)
                    n = len(canopy[0])
                    canopy[0].extend(v)
                    canopy[1].extend(e + n for e in f)
                    for r in (q.exterior, *q.interiors):
                        _curtain(r, roof, lambda px, py: roof(px, py) - 2 * SUNK_M, frame, canopy)
            for q in (p for p in shapely.get_parts(front) if p.geom_type == "Polygon" and p.area > 8):
                t = _cells(q, turn)

                def rows(px, py):
                    return seats(px, py, roof(px, py)) if roofed else roof(px, py)
                for up, drop, height, to in ((True, 0, rows, stands), *(((True, 0, roof, canopy), (False, THICK_M, roof, canopy)) if roofed else ())):
                    v, f = _surface(t, height, up, frame, drop)
                    n = len(to[0])
                    to[0].extend(v)
                    to[1].extend(e + n for e in f)
                for r in (q.exterior, *q.interiors):
                    _curtain(r, rows, lambda px, py: np.full(len(px), grass - 0.5), frame, stands)
                    if roofed:                         # its rim; closed down to the seats where the next stand is lower
                        def under(px, py):
                            p = shapely.points(px, py)
                            end = (shapely.distance(p, pitch) > 1.5) & (shapely.distance(p, back) > 1.5)
                            return np.where(end, rows(px, py), roof(px, py) - THICK_M)
                        _curtain(r, roof, under, frame, canopy)
    br = [{"k": k, "v": [e for p in v for e in p], "f": [int(e) for e in f]} for k, (v, f) in (("canopy", canopy), ("seats", stands)) if f]
    return (b, br) if b and br else None


def within(part: dict, geom, frame: Frame, points=None) -> bool:
    """Is this "unmapped building" the edge of a stand's roof? Then it's about as high as the roof next to it."""
    v = np.asarray(part["v"], dtype="float64").reshape(-1, 3) / 100
    top, v, near = v[:, 1].max(), v[:, [0, 2]].mean(0), 2.0
    if points is not None and top - part.get("base", 0) / 100 > BEYOND_UP_M:                   # see grown()
        x, y = frame.to_bng(*v)
        m = (np.abs(points.x - x) < 25) & (np.abs(points.y - y) < 25) & np.isin(points.cls, (1, 6))
        m[m] = shapely.contains_xy(geom, points.x[m], points.y[m])
        up = part.get("base", 0) / 100
        if m.sum() > 50 and top - up > BEYOND_SHARE * (np.percentile(points.z[m], 90) - frame.ground_min - up):
            near = BEYOND_M
    whole = shapely.union_all([shapely.Polygon(p.exterior) for p in shapely.get_parts(geom) if p.geom_type == "Polygon"])
    return bool(whole.buffer(near).contains(shapely.Point(*frame.to_bng(*v))))


def sweep(scene: dict, geom, frame: Frame) -> None:
    """Takes out the trees and loose blocks the laser "found" among the stands and on the pitch."""
    whole = shapely.union_all([shapely.Polygon(p.exterior) for p in shapely.get_parts(geom) if p.geom_type == "Polygon"]).buffer(1.0)
    if scene.get("bush"):                       # a square's hedges, by 2 m cell
        r = np.asarray(scene["bush"], dtype="float64").reshape(-1, 3)
        gone = shapely.contains_xy(whole, *frame.to_bng((r[:, 0] + 0.5) * 2 - frame.half, (r[:, 1] + 0.5) * 2 - frame.half))
        scene["bush"] = [q for q, g in zip(scene["bush"], np.repeat(gone, 3)) if not g]
    for key, n in (("trees", 5), ("blk", 3)):
        r = np.asarray(scene.get(key) or [], dtype="float64").reshape(-1, n)
        if not len(r):
            continue
        gone = shapely.contains_xy(whole, *frame.to_bng(r[:, 0] / 100, r[:, 1] / 100))
        if key == "trees":                       # lift towers and floodlights along the wall
            gone |= (r[:, 2] > 1500) & (r[:, 3] < 0.15 * r[:, 2]) & shapely.contains_xy(whole.buffer(BEYOND_M), *frame.to_bng(r[:, 0] / 100, r[:, 1] / 100))
        if gone.any():
            scene[key] = [q for q, g in zip(scene[key], np.repeat(gone, n)) if not g]
            if key == "trees" and scene.get("tk"):
                scene["tk"] = [q for q, g in zip(scene["tk"], gone) if not g]


def round_about(geom, box) -> bool:
    """Is this stadium near enough to a square or spot for its loose edges to be in there?"""
    return geom.distance(box) < BEYOND_M + 10


def dress(scene: dict, bowls: list, to_bng, mapped=()) -> int:
    """Lift towers, stairs and edges of a stand the laser saw outside its outline came out as buildings nobody mapped, in brick with
    windows. They are the stadium: same walls. Slivers of them go. mapped: outlines of the other buildings the maps do know (many without a kind):
    what's in one of those stays. to_bng(x, z) -> easting, northing. -> parts changed."""
    out, n = [], 0
    round_ = shapely.union_all([shapely.Polygon(p.exterior) for g in bowls for p in bowls_in(g)[0]]).buffer(BEYOND_M + 10)
    known = shapely.union_all([g for g in mapped if g.intersects(round_)]) if len(mapped) else shapely.Polygon()
    for p in scene.get("b", []):
        top = max(p["eave"], p["ridge"]) - p["base"]
        if p["k"] == "" and top > 1200:
            v = np.asarray(p["v"], dtype="float64").reshape(-1, 3) / 100
            at = shapely.Point(*to_bng(*v[:, [0, 2]].mean(0)))
            if round_.contains(at) and not known.contains(at):
                n += 1
                w = [shapely.Polygon(np.asarray(r, dtype="float64").reshape(-1, 3)[:, :2] / 100) for r in p["w"] if len(r) >= 9]
                if sum(q.area for q in w) < SLIVER_M2:
                    continue
                p = {**p, "k": "stadium", "m": "metal"}
        out.append(p)
    if n:
        scene["b"] = out
    return n


def refit(region: str, folder, web, write: bool) -> None:
    """Makes the grounds again in finished files that hold one: a square's whole, a spot's cut at its edge. Before borders.py."""
    import json
    from pathlib import Path

    from . import borders, world
    from .laz_points import iter_spot_points
    from .scene3d import discover_previews
    folder, builder = Path(folder), world.Builder(region, web)
    spots = {k: v for k, v in discover_previews(web).items()} if any("-" in f.stem for f in folder.glob("*.json")) else {}
    scenes, frames, near, also = {}, {}, {}, {}
    for f in sorted(folder.glob("*.json")):
        if f.stem not in spots if spots else not f.stem.replace("_", "").isdigit():
            continue
        raw = f.read_text()
        if '"canopy"' not in raw and '"seats"' not in raw:
            continue
        k = f.stem
        if spots:
            frames[k] = Frame.from_preview(spots[k].png, spots[k].preview, spots[k].cx, spots[k].cy)
            near[k] = [g for g in builder.bowls if g.intersects(shapely.box(*frames[k].bounds))]
        else:
            tx, ty = map(int, k.split("_"))
            own = builder.own(tx, ty)
            frames[k] = builder.roof_frame(builder.frame(tx, ty), own)
            near[k] = [g for g, c in zip(own.geometry, own["class"]) if c == "stadium" and is_stadium(g, "stadium")]
        if near[k]:
            scenes[k] = json.loads(raw)
            also[k] = shapely.union_all(near[k]).buffer(BEYOND_M + 6).bounds
    for k, points in iter_spot_points(builder.region, {k: frames[k] for k in scenes}, also=also):
        bowls = [g for ground in near[k] for g in bowls_in(ground)[0]]
        got = [build(g, points, frames[k]) for g in bowls] if points.src == "laz" else []
        if not got or not all(got):
            print(k, "left as it was: too few laser points", flush=True)
            continue
        b, br = [p for x, _ in got for p in x], [p for _, x in got for p in x]
        if spots:
            h = round(frames[k].half * 100)
            box = (-h, -h, h, h)
            b, br = [q for p in b for q in borders.piece(p, box)], [q for p in br if (q := borders.faces_in(p, box))]
        s = scenes[k]
        fitted = [p for p in s["b"] if p["k"] == "stadium" and p["t"] == "complex" and p.get("err") == 0]
        rest = [p for p in s["b"] if p not in fitted]
        keep = [p for p in rest if p["k"] != "stadium" or not any(within(p, g, frames[k], points) for g in bowls)]
        s["b"], s["br"] = keep + b, [p for p in s["br"] if p["k"] not in ("canopy", "seats")] + br
        print(k, len(fitted), "->", len(b), "parts,", len(rest) - len(keep), "loose edges out", flush=True)
        if write:
            tmp = folder / f".{k}.json.tmp"
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(folder / f"{k}.json")


def lent(scene: dict, east: float, north: float, ground_cm: int, half_cm: int, squares) -> int:
    """A spot sees only a corner of a ground, and what it fits to that doesn't meet the country round it. It takes the
    squares' one instead, cut at its edge. east, north: the spot's middle; ground_cm: its height zero above the sea.
    squares: (east, north of the middle, scene) of the published squares round about. -> parts lent, 0 = left as it was."""
    from . import borders
    box, b, br = (-half_cm, -half_cm, half_cm, half_cm), [], []
    for e, n, s in squares:
        dx, dz = round((e - east) * 100), round((north - n) * 100)

        def here(p):
            q = borders.moved(p, dx, dz)
            q["v"] = [c - ground_cm if i % 3 == 1 else c for i, c in enumerate(q["v"])]
            if "w" in q:
                q["w"] = [[c - ground_cm if i % 3 == 2 else c for i, c in enumerate(r)] for r in q["w"]]
                q.update({k: q[k] - ground_cm for k in ("base", "eave", "ridge")})
            q.pop("o", None)                     # nothing is drawn of them on a stadium
            return q

        b += [q for p in s.get("b", []) if p["k"] == "stadium" for q in borders.piece(here(p), box)]
        br += [q for p in s.get("br", []) if p["k"] in ("canopy", "seats") and (q := borders.faces_in(here(p), box))]
    if not any(p["t"] == "complex" for p in b) or not any(p["k"] == "canopy" for p in br):
        return 0
    scene["b"] = [p for p in scene["b"] if p["k"] != "stadium"] + b
    scene["br"] = [p for p in scene.get("br", []) if p["k"] not in ("canopy", "seats")] + br
    return len(b) + len(br)


def lend(folder, web, world, write: bool) -> None:
    """python -m spotfinder.stands <region> <spots' files> --web <web data dir> --from <published squares>: after borders.py."""
    import json
    from pathlib import Path

    from .scene3d import discover_previews
    folder, world, step, done = Path(folder), Path(world), 320, 0
    for k, sp in sorted(discover_previews(web).items()):
        f = folder / f"{k}.json"
        if not f.exists():
            continue
        raw = f.read_text()
        if '"canopy"' not in raw and '"stadium"' not in raw:
            continue
        s, e, n = json.loads(raw), sp.cx, sp.cy
        half = s["size"] / 200
        near = [(tx * step + step / 2, ty * step + step / 2, json.loads(t.read_text()))
                for tx in range(int((e - half) // step), int((e + half) // step) + 1) for ty in range(int((n - half) // step), int((n + half) // step) + 1)
                if (t := world / f"{tx}_{ty}.json").exists()]
        want = len(range(int((e - half) // step), int((e + half) // step) + 1)) * len(range(int((n - half) // step), int((n + half) // step) + 1))
        if len(near) < want:          # a square is missing: half a stadium is worse than its own
            print(k, "left as it was: a square is missing", flush=True)
            continue
        got = lent(s, e, n, round(sp.preview["ground_min"] * 100), round(half * 100), near)
        print(k, got, "parts from the squares" if got else "left as it was", flush=True)
        done += bool(got)
        if got and write:
            tmp = folder / f".{k}.json.tmp"
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
    print("DONE", done)


def main(argv=None) -> None:
    """On finished files: python -m spotfinder.stands <region> <dir> [--web <web data dir>, for the spots' files]. Before borders.py."""
    import argparse
    import json
    from pathlib import Path

    from .config import load_region
    from .rooftops import square_frame
    from .scene3d import discover_previews
    from .sources import overture
    ap = argparse.ArgumentParser()
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--web", type=Path)
    ap.add_argument("--refit", action="store_true", help="only make the grounds themselves again (needs --web)")
    ap.add_argument("--from", dest="squares", type=Path, help="published squares: the spots' grounds are taken from them (needs --web)")
    ap.add_argument("--write", action="store_true", help="with --refit or --from")
    a = ap.parse_args(argv)
    if a.squares:
        return lend(a.dir, a.web, a.squares, a.write)
    if a.refit:
        return refit(a.region, a.dir, a.web, a.write)
    b = gather(overture.load_layer(load_region(a.region), "buildings"))
    ours = np.array([c == "stadium" and is_stadium(g, "stadium") for g, c in zip(b.geometry, b["class"])])
    bowls, others = list(b.geometry[ours]), b.geometry[~ours]
    if a.web:
        frames = {k: Frame.from_preview(s.png, s.preview, s.cx, s.cy) for k, s in discover_previews(a.web).items()}
    else:
        frames = {f.stem: square_frame(*map(int, f.stem.split("_"))) for f in a.dir.glob("[0-9]*_*.json")}
    done = 0
    for k, frame in sorted(frames.items()):
        f = a.dir / f"{k}.json"
        near = [g for g in bowls if round_about(g, shapely.box(*frame.bounds))]
        if not near or not f.exists():
            continue
        s = json.loads(f.read_text())
        n = dress(s, near, frame.to_bng, others.iloc[others.sindex.query(shapely.box(*frame.bounds))].values)
        if n:
            tmp = f.with_name(f".{f.name}.tmp")
            tmp.write_text(json.dumps(s, separators=(",", ":"), allow_nan=False))
            tmp.replace(f)
            print(k, n, "parts", flush=True)
            done += n
    print("DONE", done)


if __name__ == "__main__":
    main()
