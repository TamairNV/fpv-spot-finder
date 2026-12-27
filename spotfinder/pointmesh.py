"""Detailed building models straight from the LiDAR point cloud (level 2: bandos, industry, odd roofs).

A roof that isn't one of the standard shapes is cut into the flat surfaces it's really made of:

1. grow planes over the roof points (sawtooth bays, lean-tos, towers and stair heads each get their own);
2. give every half-metre cell of the footprint to the surface its nearest points belong to. Cells where
   the laser reached the floor are HOLES (a collapsed roof, a yard); cells with no returns at all are
   filled from next door, because wet or dark roofs swallow the pulse and that isn't a hole;
3. turn the cells into polygons that share simplified edges, pull ridges onto the line where the two
   planes really cross, and weld corners that nearly meet;
4. each surface becomes one building part of the scene file (docs/scene3d-contract.md): roof + walls to
   the ground, so a step in the roof is a wall.

LiDAR looks down: no overhangs, no interiors, and only the openings that show from the sky."""

from __future__ import annotations

import numpy as np
import shapely
import shapely.affinity
from rasterio.features import rasterize, shapes
from rasterio.transform import from_origin
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

from .scene_frame import Frame, cm

CELL = 0.5
PAD = 1.0            # labels run past the outline, then get cut on it, so the walls are the mapped ones
NEAR = 0.18          # a point this close to a plane is on it...
ANGLE = np.cos(np.radians(18))   # ...if its own surface leans the same way
MIN_PLANE = 4.0      # m2; smaller surfaces are rubble or plant
MIN_PART = 2.0       # m2
WELD = 0.45          # corners closer than this in height are one corner
MIN_ABOVE = 1.2      # lower than this over the ground is floor, not roof
ROUGH = 3.0          # m; rubble is faceted in blocks this big
HOLE, NONE = -1, -2


def _plane(p: np.ndarray) -> np.ndarray:
    """Least-squares z = a x + b y + c, refitted once without the worst points."""
    A = np.empty((len(p), 3))
    A[:, :2] = p[:, :2]
    A[:, 2] = 1
    w, *_ = np.linalg.lstsq(A, p[:, 2], rcond=None)
    r = np.abs(A @ w - p[:, 2])
    k = r <= max(0.1, 2.5 * np.median(r))
    if 4 <= np.count_nonzero(k) < len(p):
        w, *_ = np.linalg.lstsq(A[k], p[k, 2], rcond=None)
    return w


def _growth_plane(p):
    """Fit a plane in centred coordinates during region growth."""
    def fit(points):
        centre = points.mean(axis=0)
        x, y, z = (points - centre).T
        xx, yy, xy = x @ x, y @ y, x @ y
        det = xx * yy - xy * xy
        if det <= 1e-10 * max(xx, yy, 1.0) ** 2:
            return None
        xz, yz = x @ z, y @ z
        a, b = (yy * xz - xy * yz) / det, (xx * yz - xy * xz) / det
        return np.array([a, b, centre[2] - a * centre[0] - b * centre[1]])

    w = fit(p)
    if w is None:
        return _plane(p)
    r = np.abs(_z(w, p[:, 0], p[:, 1]) - p[:, 2])
    lo, hi = (len(r) - 1) // 2, len(r) // 2
    middle = np.partition(r, (lo, hi))
    k = r <= max(0.1, 1.25 * (middle[lo] + middle[hi]))
    if 4 <= np.count_nonzero(k) < len(p):
        w = fit(p[k])
        if w is None:
            return _plane(p)
    return w


def _z(w, x, y):
    return w[0] * x + w[1] * y + w[2]


def grow_planes(p: np.ndarray, density: float, *, tree: cKDTree | None = None) -> tuple[np.ndarray, list[np.ndarray]]:
    """Label each roof point with the plane it lies on (-1 = none), and the planes. Deterministic."""
    n = len(p)
    lab = np.full(n, -1)
    need = max(6, int(MIN_PLANE * density * 0.6))
    if n < need:
        return lab, []
    k = min(10, n)
    if tree is None:
        tree = cKDTree(p[:, :2])
    dist, nb = tree.query(p[:, :2], k=k)
    q = p[nb]
    q -= q.mean(axis=1, keepdims=True)
    val, vec = np.linalg.eigh(np.einsum("nki,nkj->nij", q, q))
    nrm = vec[:, :, 0] * np.where(vec[:, 2:3, 0] < 0, -1, 1)
    rough = np.sqrt(np.maximum(val[:, 0], 0) / k)
    reach = 3.0 / np.sqrt(max(density, 0.5))
    planes = []
    seeds = np.flatnonzero((rough <= 0.15) & (nrm[:, 2] >= 0.35))
    unlabelled = n
    fits = {}
    failed_seeds = set()
    for s in seeds[np.argsort(rough[seeds], kind="stable")]:
        if lab[s] >= 0:
            continue
        member = np.zeros(n, bool)
        member[nb[s][(lab[nb[s]] < 0) & (np.abs((p[nb[s]] - p[s]) @ nrm[s]) < NEAR)]] = True
        initial = np.packbits(member).tobytes()
        if initial in failed_seeds:
            continue
        history = []
        seen = {}
        for step in range(60):
            count = np.count_nonzero(member)
            if count < 4:
                break
            # Adjacent seeds often grow into the same set of points.
            key = initial if step == 0 else np.packbits(member).tobytes()
            previous = seen.get(key)
            if previous is not None:
                # The update depends only on the current members until this
                # seed is done. Jump to the state the 60th update would produce.
                final = history[previous + (60 - previous) % (step - previous)]
                member = np.unpackbits(np.frombuffer(final, dtype=np.uint8), count=n).astype(bool)
                break
            seen[key] = step
            history.append(key)
            w = fits.get(key)
            if w is None:
                w = _growth_plane(p[member])
                if len(fits) == 512:
                    fits.clear()
                fits[key] = w
            up = np.array([-w[0], -w[1], 1.0])
            up /= np.linalg.norm(up)
            edge = nb[member][dist[member] < reach]
            new = member.copy()
            new[edge] = True
            new &= lab < 0
            candidates = np.flatnonzero(new)
            q = p[candidates]
            ok = np.abs(_z(w, q[:, 0], q[:, 1]) - q[:, 2]) * up[2] < NEAR
            # Near a ridge the local normal is no guide.
            ok &= (nrm[candidates] @ up > ANGLE) | (rough[candidates] > 0.12)
            new[candidates] = ok
            if (new == member).all():
                break
            member = new
        count = np.count_nonzero(member)
        if count < need:
            if len(failed_seeds) == 512:
                failed_seeds.clear()
            failed_seeds.add(initial)
            continue
        lab[member] = len(planes)
        planes.append(_plane(p[member]))
        failed_seeds.clear()
        unlabelled -= count
        if unlabelled < need:
            break
    return _merge(p, lab, planes, tree, reach)


def _merge(p, lab, planes, tree, reach):
    """Join touching planes that are one surface (split by a gutter, a chimney or a scan-line gap)."""
    if len(planes) < 2:
        return lab, planes
    pairs = tree.query_pairs(reach, output_type="ndarray")
    a, b = lab[pairs[:, 0]], lab[pairs[:, 1]]
    t = (a != b) & (a >= 0) & (b >= 0)
    n = len(planes)
    codes = np.minimum(a[t], b[t]) * n + np.maximum(a[t], b[t])
    touching = {divmod(int(code), n) for code in np.unique(codes)}
    rejected = set()
    while touching:
        for i, j in sorted(touching - rejected):
            both = p[(lab == i) | (lab == j)]
            w = _plane(both)
            if np.sqrt(np.mean((_z(w, both[:, 0], both[:, 1]) - both[:, 2]) ** 2)) < 0.12:
                lab[lab == j] = i
                planes[i] = w
                planes[j] = None
                # Original IDs retain their order as planes merge. A failed fit
                # needs revisiting only when one of its two planes gains points.
                touching.remove((i, j))
                touching = {
                    tuple(sorted((i if a == j else a, i if b == j else b)))
                    for a, b in touching
                }
                rejected = {pair for pair in rejected if i not in pair and j not in pair}
                break
            rejected.add((i, j))
        else:
            break
    keep = [q for q in range(len(planes)) if planes[q] is not None]
    remap = np.full(len(planes) + 1, -1)
    remap[keep] = np.arange(len(keep))
    return remap[lab], [planes[q] for q in keep]


def _vote(lab: np.ndarray, mask: np.ndarray, rounds: int = 2) -> np.ndarray:
    """3 x 3 majority, inside the mask: straightens the edges between surfaces."""
    for _ in range(rounds):
        boxes = ndimage.find_objects(np.where(mask, lab - HOLE + 1, 0))
        best, score = lab.copy(), np.zeros(lab.shape)
        for index, box in enumerate(boxes):
            if box is None:
                continue
            v = index + HOLE
            rows, cols = box
            region = (slice(max(0, rows.start - 1), rows.stop + 1),
                      slice(max(0, cols.start - 1), cols.stop + 1))
            same = lab[region] == v
            s = ndimage.uniform_filter((same & mask[region]).astype("float32"), 3, mode="constant") * 9
            s += same * 0.5   # a tie stays as it was
            best_region, score_region = best[region], score[region]
            take = s > score_region + 1e-3
            best_region[take], score_region[take] = v, s[take]
        lab = np.where(mask, best, NONE)
    return lab


def _absorb(lab: np.ndarray, min_cells: int) -> np.ndarray:
    """Crumbs under min_cells join whatever is next to them."""
    crumbs = np.zeros(lab.shape, bool)
    for index, region in enumerate(ndimage.find_objects(lab - NONE)):
        if region is None:
            continue
        c, n = ndimage.label(lab[region] == index + NONE + 1)
        if n:
            size = np.bincount(c.ravel())
            size[0] = min_cells
            crumbs[region] |= size[c] < min_cells
    src = (lab != NONE) & ~crumbs
    if not crumbs.any() or not src.any():
        return lab
    i = ndimage.distance_transform_edt(~src, return_distances=False, return_indices=True)
    return np.where(crumbs, lab[tuple(i)], lab)


def register(p: np.ndarray, fp, reach: float = 2.0) -> tuple[float, float]:
    """How far to move the points so the roof fills the mapped outline: maps and LiDAR are often 1-2 m apart."""
    if len(p) < 20:
        return 0.0, 0.0
    q = p[:, :2]
    if len(q) > 3000:
        q = q[:: len(q) // 3000 + 1]
    shapely.prepare(fp)
    best, at = -1.0, (0.0, 0.0)
    steps = np.arange(-reach, reach + 0.01, 0.5)
    for dx in steps:
        for dy in steps:
            s = shapely.contains_xy(fp, q[:, 0] + dx, q[:, 1] + dy).mean() - 0.004 * np.hypot(dx, dy)
            if s > best + 1e-9:
                best, at = s, (float(dx), float(dy))
    return at


TIDY = 1.3           # m; a chimney, a dormer or an aerial stands this far off its slope. More is a tower or a spire...
TIDY_CELLS = 24      # ...unless it's smaller than this (6 m2)


def _tidy(cell, planes, at, z, ij, shape):
    """A roof that still stands isn't rubble: cells whose points fit no surface (chimneys, dormers, aerials, noise) go to
    the surface that passes closest among those near them. Changes `cell` in place."""
    ids, known = np.flatnonzero(cell == -1), np.flatnonzero(cell >= 0)
    if not len(known):
        return
    d, i = cKDTree(at[known]).query(at[ids], k=min(40, len(known)))
    d, own = d.reshape(len(ids), -1), cell[known[i]].reshape(len(ids), -1)
    w = np.array(planes)[own]
    miss = np.abs(w[..., 0] * at[ids, :1] + w[..., 1] * at[ids, 1:] + w[..., 2] - z[ids, None])
    best = np.argmin(np.minimum(miss, 3.0) + 0.25 * d, axis=1)
    row = np.arange(len(ids))
    far = (miss[row, best] > TIDY) | (d[row, best] > 6.0)
    grid = np.zeros(shape, bool)
    grid[ij[0][ids], ij[1][ids]] = far
    comp, _ = ndimage.label(grid, np.ones((3, 3)))
    size = np.bincount(comp.ravel())
    stays = far & (size[comp[ij[0][ids], ij[1][ids]]] >= TIDY_CELLS)
    cell[ids[~stays]] = own[row, best][~stays]


def surfaces(p: np.ndarray, low: np.ndarray, fp, density: float, *, padded=None, roof_tree=None, rubble=True):
    """Points on the roof `p`, points on the floor `low` (x, y, z), outline -> [(polygon, plane)], shared edges."""
    if roof_tree is None:
        roof_tree = cKDTree(p[:, :2])
    lab, planes = grow_planes(p, density, tree=roof_tree)
    x0, y0, x1, y1 = fp.buffer(PAD + CELL).bounds
    x0, y1 = np.floor(x0), np.ceil(y1)
    w, h = int(np.ceil((x1 - x0) / CELL)), int(np.ceil((y1 - y0) / CELL))
    tr = from_origin(x0, y1, CELL, CELL)
    if padded is None:
        padded = fp.buffer(PAD)
    mask = rasterize([(padded, 1)], (h, w), transform=tr, dtype="uint8", all_touched=True).astype(bool)
    ii, jj = np.nonzero(mask)
    cx, cy = x0 + (jj + 0.5) * CELL, y1 - (ii + 0.5) * CELL
    gap = 1.4 / np.sqrt(max(density, 0.5))
    centres = np.c_[cx, cy]
    droof, nroof = roof_tree.query(centres, k=min(5, len(p)))
    droof, nroof = droof.reshape(len(cx), -1), nroof.reshape(len(cx), -1)
    # the nearest few points vote, near ones more
    votes = np.zeros((len(cx), len(planes) + 1), "float32")
    for q in range(nroof.shape[1]):
        np.add.at(votes, (np.arange(len(cx)), lab[nroof[:, q]] + 1), 1 / (0.3 + droof[:, q]))
    cell = votes.argmax(axis=1) - 1
    if not rubble and planes and (cell == -1).any():
        _tidy(cell, planes, centres, np.median(p[nroof, 2], axis=1), (ii, jj), (h, w))
    # rubble: facets of ROUGH metres, each with its own plane
    loose = cell == -1
    if loose.any():
        ids = np.flatnonzero(loose)
        key = np.floor(cx[ids] / ROUGH).astype(int) * 100_000 + np.floor(cy[ids] / ROUGH).astype(int)
        order = np.argsort(key, kind="stable")
        starts = np.flatnonzero(np.diff(key[order])) + 1
        for group in np.split(ids[order], starts):
            near = np.unique(nroof[group].ravel())
            near = near[lab[near] < 0]
            if not len(near):
                continue
            pts = p[near]
            pl = _plane(pts) if len(pts) >= 6 else np.array([0, 0, np.median(pts[:, 2])])
            if np.hypot(pl[0], pl[1]) > 1.2:
                pl = np.array([0, 0, np.median(pts[:, 2])])
            cell[group] = len(planes)
            planes.append(pl)
    if len(low):
        dlow, _ = cKDTree(low[:, :2]).query(centres)
        open_ = np.zeros((h, w), bool)
        open_[ii, jj] = (dlow < gap) & (dlow < 0.8 * droof[:, 0])
        # ground seen along the foot of the wall isn't a hole: one needs floor returns well inside
        deep = low[shapely.contains_xy(fp.buffer(-1.0), low[:, 0], low[:, 1])]
        comp, n = ndimage.label(open_)
        hits = np.bincount(comp[((y1 - deep[:, 1]) / CELL).astype(int), ((deep[:, 0] - x0) / CELL).astype(int)], minlength=n + 1)
        cell[((hits >= 3) & (np.arange(n + 1) > 0))[comp[ii, jj]]] = HOLE
    grid = np.full((h, w), NONE)
    grid[ii, jj] = cell
    grid = _absorb(_vote(grid, mask), int(MIN_PART / CELL ** 2))
    polys, ids = [], []
    for g, v in shapes(grid.astype("int32"), mask=mask, transform=tr):
        polys.append(shapely.geometry.shape(g))
        ids.append(int(v))
    simple = shapely.coverage_simplify(np.array(polys, dtype=object), 0.9)
    ids = np.asarray(ids)
    active = ids >= 0
    simple = simple[active]
    invalid = ~shapely.is_valid(simple)
    simple[invalid] = shapely.make_valid(simple[invalid])
    clipped = shapely.set_precision(shapely.intersection(simple, fp), 0.01)
    out, crumbs = [], []
    for g, v in zip(clipped, ids[active]):
        for part in shapely.get_parts(g):
            if part.geom_type == "Polygon":
                (out if part.area >= MIN_PART / 2 else crumbs).append((part, planes[v]))
    return _share(_sweep(out, crumbs))


def _sweep(parts, crumbs):
    """A crumb joins the surface it shares most of its edge with; dropped, it would be a hole in the roof."""
    parts, left = list(parts), [g for g, _ in crumbs if g.area >= 0.01]
    while parts and left:
        rest = []
        for g in left:
            near = [(shapely.intersection(g, q).length, -i) for i, (q, _) in enumerate(parts) if g.distance(q) < 0.02]
            long, i = max(near, default=(0, 0))
            both = shapely.union(parts[-i][0], g) if long >= 0.2 else None
            if both is not None and both.geom_type == "Polygon":
                parts[-i] = (both, parts[-i][1])
            else:
                rest.append(g)
        if len(rest) == len(left):
            break
        left = rest
    return parts


def _key(c):
    return round(c[0], 2), round(c[1], 2)


def _share(parts):
    """Every corner that lies on another surface's edge becomes a corner of that surface too (cutting drops the ones on a straight
    line). Otherwise the edge stays behind when the corner moves, and the roof gapes there."""
    rings = [[[_key(c) for c in q.coords[:-1]] for q in (g.exterior, *g.interiors)] for g, _ in parts]
    xy = np.array(sorted({c for g in rings for q in g for c in q}), float).reshape(-1, 2)
    tree = shapely.STRtree(shapely.points(xy))
    out = []
    for (g, w), mine in zip(parts, rings):
        new = []
        for q in mine:
            q = [c for i, c in enumerate(q) if c != q[i - 1]]
            if len(q) < 3:
                continue
            a = np.array(q, float)
            b = np.roll(a, -1, axis=0)
            edge, corner = tree.query(shapely.linestrings(np.stack([a, b], axis=1)), predicate="dwithin", distance=0.015)
            d = b[edge] - a[edge]
            t = ((xy[corner] - a[edge]) * d).sum(axis=1) / (d ** 2).sum(axis=1)
            between = np.flatnonzero((t > 1e-6) & (t < 1 - 1e-6))
            order = between[np.lexsort((t[between], edge[between]))]
            more: dict[int, list] = {}
            for i in order:
                c = tuple(xy[corner[i]].tolist())
                if c not in (q[edge[i]], q[(edge[i] + 1) % len(q)]):
                    more.setdefault(int(edge[i]), []).append(c)
            new.append([c for i, k in enumerate(q) for c in (k, *more.get(i, ()))])
        poly = Polygon(new[0], new[1:]) if new else Polygon()
        out.append((poly if poly.is_valid and not poly.is_empty else g, w))
    return out


def _move(parts, moved):
    """The surfaces with their shared corners moved. A corner that would turn a surface inside out goes back for EVERY surface
    that has it: moved for some only, it would tear a gap. `moved` is changed to what was really done."""
    while True:
        out, undo = [], set()
        for g, w in parts:
            rings = [[moved[_key(c)] for c in q.coords[:-1]] for q in (g.exterior, *g.interiors)]
            rings = [[c for i, c in enumerate(q) if c != q[i - 1]] for q in rings]
            new = Polygon(rings[0], [q for q in rings[1:] if len(q) > 2]) if len(rings[0]) > 2 else Polygon()
            if not new.is_valid or new.area < 0.5 * g.area:
                undo |= {k for q in (g.exterior, *g.interiors) for k in map(_key, q.coords) if moved[k] != k}
            out.append((new, w))
        if not undo:
            return out
        for k in undo:
            moved[k] = k


SQUARE = 0.27        # an edge this close to a wall's direction (15 degrees)...
BUMP = 1.5           # m; where one surface stands above the other a longer piece may be a step of the grid: it isn't a hip or a ridge
SQUARE_M = 0.8       # ...and this little out of line runs along it. Shorter edges, and one cell out of line, are steps of the grid


def _square(parts, fp):
    """Edges between surfaces that nearly follow the walls (the x and y axes here) follow them exactly, and the grid's little
    steps go. The outline stays."""
    count, corners = {}, {}
    for g, w in parts:
        for q in (g.exterior, *g.interiors):
            k = [_key(c) for c in q.coords]
            for a, b in zip(k[:-1], k[1:]):
                corners.setdefault(a, len(corners))
                e = (a, b) if a < b else (b, a)
                count.setdefault(e, []).append(w)
    rim = {c for e, w in count.items() if len(w) == 1 for c in e}
    count = {e: w for e, w in count.items() if len(w) == 2}
    if not count:
        return parts
    names = list(corners)
    xy = np.array(names, float)
    # on the outline a corner may only slide along a wall that runs along an axis
    held = np.zeros((len(xy), 2), bool)
    pts = shapely.points(xy)
    for q in (fp.exterior, *fp.interiors):
        c = np.asarray(q.coords)
        for a, b in zip(c[:-1], c[1:]):
            on = shapely.dwithin(pts, shapely.LineString([a, b]), 0.03)
            d = np.abs(b - a) / max(np.hypot(*(b - a)), 1e-9)
            held[on, 0] |= d[0] < 0.9999
            held[on, 1] |= d[1] < 0.9999
        held[shapely.dwithin(pts, shapely.multipoints(c), 0.03)] = True
    wall = shapely.dwithin(pts, fp.boundary, 0.03)
    held[[c in rim and not w for c, w in zip(names, wall)]] = True      # the rim of a yard or a light well, as the laser saw it
    new = xy.copy()
    for axis in (0, 1):                 # first the edges along y share an x, then the other way
        up = list(range(len(xy)))

        def root(i):
            while up[i] != i:
                up[i] = i = up[up[i]]
            return i
        weight = np.full(len(xy), 1e-3)
        for (a, b), (wa, wb) in count.items():
            i, j = corners[a], corners[b]
            mid = (xy[i] + xy[j]) / 2
            bump, most = (BUMP, 2.1 * CELL) if abs(_z(wa, *mid) - _z(wb, *mid)) > WELD else (SQUARE_M, SQUARE_M)
            off, along = abs(xy[i, axis] - xy[j, axis]), abs(xy[i, 1 - axis] - xy[j, 1 - axis])
            if off <= 1.1 * CELL or off <= min(most, SQUARE * along) or np.hypot(off, along) < bump:
                up[root(i)] = root(j)
                if off <= SQUARE * along:
                    weight[[i, j]] += along
        groups: dict[int, list[int]] = {}
        for i in range(len(xy)):
            groups.setdefault(root(i), []).append(i)
        for ids in groups.values():
            if len(ids) < 2:
                continue
            v, h = xy[ids, axis], held[ids, axis]
            to = v[h].mean() if h.any() and np.ptp(v[h]) < 0.02 else np.average(v, weights=weight[ids])
            if np.abs(v - to).max() > 1.1:
                continue
            new[np.array(ids)[~h], axis] = to
    moved = {k: (k if np.allclose(new[i], xy[i]) else (float(round(new[i, 0], 2)), float(round(new[i, 1], 2)))) for k, i in corners.items()}
    out = _move(parts, moved)
    before, after = sum(g.area for g, _ in parts), sum(g.area for g, _ in out)
    whole = shapely.union_all([g for g, _ in out]).area
    if abs(before - after) > 0.005 * before or abs(after - whole) > 0.005 * before:      # something folded over its neighbour
        return parts
    return [(g, w) for g, w in out if g.area > 0.05]


def _wall_angle(fp) -> float:
    """The direction most of the outline runs in, radians, within a quarter turn."""
    c = np.asarray(fp.exterior.coords)
    d = np.diff(c, axis=0)
    size, a = np.hypot(d[:, 0], d[:, 1]), np.arctan2(d[:, 1], d[:, 0]) % (np.pi / 2)
    apart = np.abs((a[:, None] - a[None] + np.pi / 4) % (np.pi / 2) - np.pi / 4)
    best = int(np.argmax((size[None] * (apart < 0.09)).sum(axis=1)))
    near = apart[best] < 0.09
    return float(a[best] + np.average(((a - a[best] + np.pi / 4) % (np.pi / 2) - np.pi / 4)[near], weights=size[near]))


def _corners(parts, fp):
    """Where surfaces meet: move a shared corner onto the planes' crossing line, then weld its heights.
    Returns {(x, y) before: (x, y) after} and a height function."""
    at: dict[tuple, list[int]] = {}
    sides: dict[tuple, int] = {}
    for i, (g, _) in enumerate(parts):
        for r in (g.exterior, *g.interiors):
            k = [_key(c) for c in r.coords]
            for c, d in zip(k[:-1], k[1:]):
                at.setdefault(c, []).append(i)
                e = (c, d) if c < d else (d, c)
                sides[e] = sides.get(e, 0) + 1
    rim = {c for e, n in sides.items() if n == 1 for c in e}         # beside a yard or a light well (or on the outline)
    moved = {}
    rings = [np.asarray(r.coords) for r in (fp.exterior, *fp.interiors)]
    fixed = shapely.STRtree(shapely.points(np.concatenate(rings)))
    walls = shapely.STRtree([shapely.LineString(e) for r in rings for e in zip(r[:-1], r[1:])])
    for c, who in at.items():
        who = sorted(set(who))
        moved[c] = c
        if len(who) != 2:
            continue
        a, b = parts[who[0]][1], parts[who[1]][1]
        d = a - b
        s = np.hypot(d[0], d[1])
        if s < 0.12:
            continue
        off = (d[0] * c[0] + d[1] * c[1] + d[2]) / s   # metres from the line where a = b
        n = np.array([d[0], d[1]]) / s
        pt = shapely.Point(c)
        on = walls.query(pt, predicate="dwithin", distance=0.03)
        if len(on):          # on the outside wall: slide along it, and leave the building's own corners alone
            if len(fixed.query(pt, predicate="dwithin", distance=0.03)):
                continue
            wall = walls.geometries[on[0]]
            e = np.asarray(wall.coords)
            t = (e[1] - e[0]) / np.hypot(*(e[1] - e[0]))
            if abs(t @ n) < 0.3:
                continue
            step = -off / (t @ n) * t
            if wall.distance(shapely.Point(c[0] + step[0], c[1] + step[1])) > 0.02:
                continue
        else:
            step = -off * n
        if np.hypot(*step) < (0.5 if c in rim and not len(on) else 1.6):
            moved[c] = (c[0] + step[0], c[1] + step[1])
    return moved, _heights(parts, moved)


def _heights(parts, moved):
    """The height or heights (a step) of the surfaces at each shared corner; corners that ended up in one place share them."""
    at: dict[tuple, set[int]] = {}
    for i, (g, _) in enumerate(parts):
        for r in (g.exterior, *g.interiors):
            for c in r.coords[:-1]:
                at.setdefault(moved[_key(c)], set()).add(i)
    place: dict[tuple, list[float]] = {}
    for m, who in at.items():
        zs = sorted(float(_z(parts[i][1], *m)) for i in who)
        groups = [[zs[0]]]
        for z in zs[1:]:
            if z - groups[-1][-1] < WELD:
                groups[-1].append(z)
            else:
                groups.append([z])
        place[m] = [g[0] if len(g) == 1 else float(np.mean(g)) for g in groups]
    return {c: place[m] for c, m in moved.items() if m in place}


def _rebuild(parts, fp):
    moved, heights = _corners(parts, fp)
    want = dict(moved)
    _move(parts, moved)
    if moved != want:            # some corners stayed: their heights are those of where they are
        heights = _heights(parts, moved)
    out = []
    for g, w in parts:
        def ring(r):
            pts = []
            for c in r.coords[:-1]:
                k = _key(c)
                m = moved[k]
                expected = float(_z(w, *m))
                z = min(heights[k], key=lambda v: abs(v - expected))
                if not pts or pts[-1][:2] != (m[0], m[1]):
                    pts.append((m[0], m[1], z))
            return pts[:-1] if len(pts) > 1 and pts[0][:2] == pts[-1][:2] else pts
        shell, holes = ring(g.exterior), [q for q in map(ring, g.interiors) if len(q) > 2]
        if len(shell) > 2:
            out.append((orient(Polygon(shell, holes), 1.0), w))
    return out


def _turned(c: np.ndarray, m: np.ndarray) -> np.ndarray:
    """c @ m for points (x, y), but the same point always comes out as the same numbers. A matrix product rounds its last rows
    differently on some processors (Apple's), and then a ring no longer ends where it began."""
    x, y = c[:, 0], c[:, 1]
    return np.column_stack((x * m[0, 0] + y * m[1, 0], x * m[0, 1] + y * m[1, 1]))


def _triangles(g: Polygon) -> tuple[np.ndarray, np.ndarray]:
    """Corners (x, y, z) and counter-clockwise triangles of a polygon with heights."""
    pts = np.array([c for r in (g.exterior, *g.interiors) for c in r.coords[:-1]])
    idx = {(round(x, 4), round(y, 4)): i for i, (x, y, _) in enumerate(pts)}
    f = []
    flat = shapely.force_2d(g)
    for a in (0.0, 0.3, 1.1, 2.0):      # GEOS now and then gives up on a surface with a hair-thin neck: turned a little, it manages
        m = np.array([[np.cos(a), np.sin(a)], [-np.sin(a), np.cos(a)]])
        try:
            triangles = shapely.get_parts(shapely.constrained_delaunay_triangles(shapely.transform(flat, lambda c: _turned(c, m)) if a else flat))
        except shapely.GEOSException:
            continue
        if a:
            triangles = shapely.transform(triangles, lambda c: _turned(c, m.T))
        break
    else:
        triangles = shapely.get_parts(shapely.delaunay_triangles(flat))
        triangles = triangles[shapely.contains(flat.buffer(0.02), triangles)]
    rings = shapely.get_coordinates(shapely.orient_polygons(triangles)).reshape(-1, 4, 2)
    for c in rings[:, :3].tolist():
        k = [idx.get((round(x, 4), round(y, 4))) for x, y in c]
        if None not in k and len(set(k)) == 3:
            f.append(k)
    return pts, np.array(f, dtype=int).reshape(-1, 3)


def _clip_heights(parts, p):
    """No corner may leave the range the laser saw near its surface (a steep plane run out to a far corner)."""
    lo, hi = p[:, 2].min() - 0.5, p[:, 2].max() + 0.5
    geoms = shapely.transform([g for g, _ in parts], lambda c: np.c_[c[:, :2], np.clip(c[:, 2], lo, hi)], include_z=True)
    return list(zip(geoms, (w for _, w in parts)))


def mesh_building(pts: dict, fp, frame: Frame, kind: str = "", material: str = "ruin", shift=None, *,
                  accept=None, rubble: bool = True) -> list[dict]:
    """One footprint (BNG) -> building parts for the scene file; [] when the laser saw too little of it.

    pts: x, y, z (BNG, metres above sea level) and cls (ASPRS), covering the outline and 3 m round it.
    If given, accept tests the candidate vertex and face arrays before computing wall rings and errors.
    """
    if not fp.is_valid:
        fp = shapely.make_valid(fp)
    if shift is None:   # from the WHOLE outline: a building cut by the square's edge would look shifted
        x, y, c = (np.asarray(pts[k]) for k in ("x", "y", "cls"))
        x0, y0, x1, y1 = fp.buffer(3).bounds
        m = (c == 6) & (x > x0) & (x < x1) & (y > y0) & (y < y1)
        shift = register(np.c_[x[m], y[m]], fp) if m.any() else (0.0, 0.0)
    fp = fp.intersection(shapely.box(*frame.bounds))
    patches = []
    for poly in shapely.get_parts(fp):
        if poly.geom_type == "Polygon" and poly.area >= 6:
            patches.extend(_mesh_polygon(pts, poly.simplify(0.3), frame, shift, rubble))
    meshes = [patch[0] for patch in patches]
    if not meshes or (accept is not None and not accept(meshes)):
        return []

    out = []
    for mesh, g, w, v, f, p, ox, oy in patches:
        near = p[shapely.contains_xy(g, p[:, 0], p[:, 1])]
        err = float(np.sqrt(np.nanmean(np.clip(surface_z(v, f, near) - near[:, 2], -5, 5) ** 2))) if len(near) else 0.0
        vy = v[:, 2] - frame.ground_min
        walls = []
        base = np.inf
        for ring in (g.exterior, *g.interiors):
            r = np.asarray(ring.coords)[:-1]
            rx, rz = frame.to_local(r[:, 0] + ox, r[:, 1] + oy)
            base = min(base, float(np.min(frame.ground_at(rx, rz))))
            walls.append(cm(np.c_[rx, rz, r[:, 2] - frame.ground_min].ravel()))
        slope = np.degrees(np.arctan(np.hypot(w[0], w[1])))
        out.append({"t": "flat" if slope < 4 else "complex", "k": kind, "m": material, "base": cm(base),
                    "eave": cm(vy.min()), "ridge": cm(vy.max()), "err": cm(err),
                    "v": mesh["v"], "f": mesh["f"], "w": walls})
    return out


def _mesh_polygon(pts, fp, frame, shift: tuple[float, float], rubble: bool = True):
    ox, oy = fp.centroid.x, fp.centroid.y        # work near zero: BNG squared loses digits
    fp = shapely.affinity.translate(fp, -ox, -oy)
    x = np.asarray(pts["x"], dtype=np.float64) - ox
    y = np.asarray(pts["y"], dtype=np.float64) - oy
    # work with the walls along the axes: the grid's edges then run along them too
    turn = _wall_angle(fp)
    co, si = np.cos(turn), np.sin(turn)
    back = np.array([[co, si], [-si, co]])           # row vectors: turned @ back = as mapped
    fp = shapely.transform(fp, lambda c: _turned(c, back.T))
    x, y = x * co + y * si, y * co - x * si
    x0, y0, x1, y1 = fp.buffer(4).bounds
    near = (x > x0) & (x < x1) & (y > y0) & (y < y1)
    a = np.column_stack((x[near], y[near], np.asarray(pts["z"])[near]))
    c = np.asarray(pts["cls"])[near].astype(int)
    if len(a) < 8:
        return
    ground = a[(c == 2)]
    ground_tree = cKDTree(ground[:, :2]) if len(ground) >= 5 else None
    floor = a[:, 2].min() if ground_tree is None else None

    def g_at(q):
        if ground_tree is None:
            return np.full(len(q), floor)
        _, indices = ground_tree.query(q[:, :2], k=5)
        return ground[indices, 2].mean(axis=1)
    solid = np.isin(c, (1, 6))
    high = a[solid]
    high = high[high[:, 2] - g_at(high) > MIN_ABOVE] if len(high) else high
    move = np.array([*(np.asarray(shift, float) @ back.T), 0.0])
    high, low = high + move, np.concatenate([ground, a[solid & (c == 1)]]) + move
    low = low[low[:, 2] - g_at(low - move) <= MIN_ABOVE]
    padded = fp.buffer(PAD)
    inside = shapely.contains_xy(padded, high[:, 0], high[:, 1])
    p = high[inside]
    core = shapely.contains_xy(fp, p[:, 0], p[:, 1])
    if core.sum() < 8:
        return
    # lone returns (birds, wires, an aerial) aren't roof
    roof_tree = None
    if not np.ptp(p[:, 2]) < 4.0:
        roof_tree = cKDTree(p[:, :2])
        _, i = roof_tree.query(p[:, :2], k=min(8, len(p)))
        keep = np.abs(p[:, 2] - np.median(p[i, 2], axis=1)) < 4.0
        if not keep.all():
            p = p[keep]
            roof_tree = None
    density = float(np.clip(core.sum() / fp.area, 0.5, 12))
    parts = surfaces(p, low, fp, density, padded=padded, roof_tree=roof_tree, rubble=rubble)
    if not parts:
        return
    parts = _clip_heights(_rebuild(_square(parts, fp), fp), p)
    p = np.c_[_turned(p, back), p[:, 2]]
    parts = [(shapely.transform(g, lambda c: np.c_[_turned(c, back), c[:, 2]], include_z=True), np.array([*(np.asarray(w[:2]) @ back), w[2]])) for g, w in parts]
    for g, w in parts:
        v, f = _triangles(g)
        if not len(f):
            continue
        lx, lz = frame.to_local(v[:, 0] + ox, v[:, 1] + oy)
        vy = v[:, 2] - frame.ground_min
        mesh = {"v": cm(np.c_[lx, vy, lz].ravel()), "f": f.ravel().tolist()}
        yield mesh, g, w, v, f, p, ox, oy


def surface_z(v: np.ndarray, f: np.ndarray, q: np.ndarray) -> np.ndarray:
    """Height of a triangle mesh (x, y, z corners) under/over each query x, y; NaN outside it."""
    out = np.full(len(q), np.nan)
    for a, b, c in v[f]:
        d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(d) < 1e-9:
            continue
        s = ((q[:, 0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (q[:, 1] - a[1])) / d
        t = ((b[0] - a[0]) * (q[:, 1] - a[1]) - (q[:, 0] - a[0]) * (b[1] - a[1])) / d
        m = (s >= -1e-6) & (t >= -1e-6) & (s + t <= 1 + 1e-6)
        z = a[2] + s * (b[2] - a[2]) + t * (c[2] - a[2])
        out[m] = np.fmax(out[m], z[m])
    return out
