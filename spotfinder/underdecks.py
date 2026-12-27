"""The newer laser surveys call many bridge decks "ground", so in heights made from them the bridge is a dam and nothing can be flown under.

Where a road, railway or path is mapped as being on a bridge and the ground drops away on BOTH sides of it, the ground under it is
taken from beside it, or from an older survey that has it right (--older: the EA's own 2 m heights, where a region has them).
They also call some big flat roofs ground (a warehouse is a hill then, with the picture of its roof on it): floors(), with --older.
Everything else stays as it was measured.

    python -m spotfinder.underdecks <region> <dtm in> <dtm out> [--ndsm <in> <out>] [--older <dtm>]

A new file each time, never the one that was read: other projects share the heights.
"""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage

log = logging.getLogger(__name__)
DROP_M = 1.6         # lower than the deck by this much is off the deck
REACH_M = 22.0       # half of the widest deck, seen from the mapped line
BESIDE_M = 9.0       # how far beyond its edge the ground is looked at
STEP_M = 1.0
WALL_M, SHEER = 4, 0.8
NEAR = 4             # steps along the bridge
DECK_M, ROUND_M, AGREE = 26.0, 50.0, 0.8          # opened(): how far from the line a gap may reach, where the two surveys are compared, how much of it must match
HILL_M, HILL_CELLS, HILL_ROUND = 7.0, 30, 100          # lifted(): water this much higher than it was, in cells: the smallest hill, how far round it to look
HOLE_M = 3.0         # the sea's own level is nobody's ground from here up
ROOF_M, ROOF_CELLS, ROOF_AREA_M2, YARD_M = 1.2, 40, 300.0, 20.0          # floors(): the ground in a building this much too high, on so many cells; the smallest building; how far round it to look
PIECE_M, SPAN_M = 300.0, 60.0          # roads that may have a bridge: looked at in pieces, a gap is no longer than this along the road


def lines(region, maybe=False) -> list:
    """Every mapped stretch on a bridge, as lines in BNG. maybe: instead the roads of which the map only says that there is a bridge
    somewhere along them, in pieces for passes()."""
    from . import bridges
    from .sources import overture
    if maybe:
        whole = {g.wkb: g for s in bridges.sites(region)[0] if s.rank == 2 for g in shapely.get_parts(s.geom) if g.geom_type == "LineString"}
        return [q for g in whole.values() for q in pieces(g)]
    out = [g for g in overture.load_bridges(region).geometry]
    for s in bridges.sites(region)[0]:
        g = s.along if s.outline else s.geom if s.rank == 1 else None          # rank 2: Overture's whole segments, most of them no bridge
        out += [p for p in shapely.get_parts(g) if p.geom_type == "LineString"] if g is not None else []
    return [g for g in out if g.length > 2]


def pieces(line, long=PIECE_M, lap=2 * SPAN_M) -> list:
    """A long line in stretches that overlap: any gap lies whole in one of them."""
    from shapely.ops import substring
    n = max(1, int(np.ceil((line.length - lap) / (long - lap))))
    return [substring(line, k * (long - lap), min(line.length, k * (long - lap) + long)) for k in range(n)]


def across(z: np.ndarray, at, line, sheer_only=True, reach=REACH_M, beside=BESIDE_M):
    """The cells under one line -> rows, columns, the ground there. z: heights; at(x, y) -> row, column as numbers with a fraction"""
    n = max(2, int(np.ceil(line.length / STEP_M)) + 1)
    s = np.linspace(0, line.length, n)
    p = shapely.get_coordinates(shapely.line_interpolate_point(line, s))
    a = shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(0, s - 3)))
    b = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(line.length, s + 3)))
    d = b - a
    d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    off = np.arange(-(reach + beside), reach + beside + 0.1, STEP_M)
    r, c = at(p[:, :1] - d[:, 1:] * off, p[:, 1:] + d[:, :1] * off)
    r, c = np.floor(r).astype(int), np.floor(c).astype(int)
    ok = (r >= 0) & (c >= 0) & (r < z.shape[0]) & (c < z.shape[1])
    v = np.where(ok, z[np.clip(r, 0, z.shape[0] - 1), np.clip(c, 0, z.shape[1] - 1)], np.nan)
    mid = len(off) // 2
    with np.errstate(all="ignore"):
        top = np.nanmedian(v[:, mid - 1:mid + 2], axis=1)
    low = v < top[:, None] - DROP_M
    got = []
    for side in (slice(mid, None, -1), slice(mid, None)):          # from the middle outwards, left and right
        w = low[:, side]
        edge = np.where(w.any(1), w.argmax(1), 10 ** 6)
        k = np.arange(w.shape[1])[None]
        beyond = np.where((k > edge[:, None]) & (k <= edge[:, None] + beside), v[:, side], np.nan)
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            g = np.nanpercentile(beyond, 30, axis=1)
        # a deck ends at once, a bank slopes away: how much of the way down is done within WALL_M round the edge
        e = np.minimum(edge, w.shape[1] - 1)
        far = np.minimum(e + WALL_M // 2 + 1, w.shape[1] - 1)
        h, q = np.arange(n), v[:, side]
        with np.errstate(all="ignore"):
            sheer = (q[h, np.maximum(0, e - WALL_M // 2)] - np.fmin(q[h, far], q[h, np.maximum(0, far - 1)])) > SHEER * (top - g)
        sheer = ndimage.maximum_filter1d((sheer & (edge < reach)).astype("uint8"), 2 * NEAR + 1) > 0          # a pier or a tree on the edge hides it here and there
        got.append((np.where(sheer, edge, 10 ** 6) if sheer_only else edge, g))
    (el, gl), (er, gr) = got
    on = (el < reach) & (er < reach) & np.isfinite(gl) & np.isfinite(gr)
    if not on.any():
        return None
    k = np.arange(len(off))[None] - mid
    inside = on[:, None] & (k >= -el[:, None] - 1) & (k <= er[:, None] + 1) & ok
    el, er = np.where(on, el, 1), np.where(on, er, 1)
    t = np.clip((k + el[:, None]) / np.maximum(1, el + er)[:, None], 0, 1)
    new = gl[:, None] * (1 - t) + gr[:, None] * t
    return r[inside], c[inside], new[inside]


def passes(hole, d, z, older, line, x, y, far) -> bool:
    """Whether one gap looks like a way under the road and not like a bank or a road built since the older survey: short along the road,
    and on both sides it comes out on ground that the newer survey has just as low."""
    r, c = np.nonzero(hole)
    s = shapely.line_locate_point(line, shapely.points(x[c], y[r]))
    if np.ptp(s) > SPAN_M or s.min() < 1 or s.max() > line.length - 1:          # at the end of a piece: the next one has it whole
        return False
    floor, deck = np.median(older[hole]), np.median(z[hole & (far < 6)]) if (hole & (far < 6)).any() else np.nan
    rim = ndimage.binary_dilation(hole, np.ones((3, 3)), 4) & ~hole & (abs(np.nan_to_num(d, nan=9.0)) < 0.7) & (z < min(deck - DROP_M, floor + 1.5))
    r, c = np.nonzero(rim)
    if not len(r):
        return False
    p = shapely.points(x[c], y[r])
    s = shapely.line_locate_point(line, p)
    a, b = (shapely.get_coordinates(shapely.line_interpolate_point(line, np.clip(s + k, 0, line.length))) for k in (-2, 2))
    side = (b[:, 0] - a[:, 0]) * (y[r] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (x[c] - a[:, 0])
    return min((side > 0).sum(), (side < 0).sum()) >= 3


def opened(z: np.ndarray, older: np.ndarray, at, line, maybe=False):
    """Where the older survey has a gap under this bridge that the newer one lacks -> rows, columns. A road that crosses a railway at a
    slant drops away on one side only wherever you cut across it, so across() can't see those. None unless the two agree round about:
    an older survey with holes in it was filled with coarse terrain. maybe: nobody says the bridge is here, so passes() has to agree."""
    (r0, c0), (r1, c1) = at(0.0, 0.0), at(1.0, 1.0)
    ry, cx = r1 - r0, c1 - c0          # row by y, column by x
    x0, y0, x1, y1 = line.buffer(ROUND_M).bounds
    rows, cols = sorted((r0 + ry * y0, r0 + ry * y1)), sorted((c0 + cx * x0, c0 + cx * x1))
    a, b = (slice(max(0, int(q[0])), max(0, min(n, int(q[1]) + 1))) for q, n in ((rows, z.shape[0]), (cols, z.shape[1])))
    if a.stop <= a.start or b.stop <= b.start:
        return None
    x, y = (np.arange(b.start, b.stop) + 0.5 - c0) / cx, (np.arange(a.start, a.stop) + 0.5 - r0) / ry
    far = shapely.distance(line, shapely.points(*np.meshgrid(x, y)))
    d = z[a, b] - older[a, b]
    known, gap = np.isfinite(d), np.nan_to_num(d) > DROP_M
    round_ = known & (far < ROUND_M) & ~(gap & (far < DECK_M))
    if round_.sum() < 20 or (abs(d[round_]) < 0.7).mean() < AGREE:
        return None
    lab, _ = ndimage.label(gap & (far < DECK_M), np.ones((3, 3)))
    touch = np.setdiff1d(np.unique(lab[far < 4]), [0])          # it has to pass under the mapped line itself
    if maybe:
        touch = [k for k in touch if passes(lab == k, d, z[a, b], older[a, b], line, x, y, far)]
    # its sloping rim too, or a kerb of the old bank is left standing
    hole = ndimage.binary_dilation(np.isin(lab, touch), np.ones((3, 3)), 2) & (np.nan_to_num(d) > 0.4) & (far < DECK_M + 4) if len(touch) else np.zeros(d.shape, bool)
    r, c = np.nonzero(hole)
    return (r + a.start, c + b.start) if len(r) else None


def holes(older: np.ndarray, z: np.ndarray) -> np.ndarray:
    """Where the older survey has nothing and says 0.0 for it, on land well above the sea: true cells. Taken for ground, a bridge in the
    Pennines had a pit of 150 m under it. A river that really lies at 0.0 is as low in the newer survey, off its bridges."""
    lab, _ = ndimage.label(older == 0, np.ones((3, 3)))
    bad = np.zeros(z.shape, bool)
    for k, at in enumerate(ndimage.find_objects(lab), 1):
        a, b = (slice(max(0, q.start - 5), q.stop + 5) for q in at)
        m = lab[a, b] == k
        ring = older[a, b][ndimage.binary_dilation(m, np.ones((3, 3)), 5) & (older[a, b] != 0) & np.isfinite(older[a, b])]
        now = z[a, b][m & np.isfinite(z[a, b])]
        if len(ring) and len(now) and np.median(ring) > HOLE_M and np.median(now) > HOLE_M:
            bad[a, b] |= ndimage.binary_dilation(m, np.ones((3, 3)), 2)          # its rim is a mix of both
    return bad


def cut(z: np.ndarray, at, bridges: list, older: np.ndarray | None = None, maybe: list = ()) -> np.ndarray:
    """The heights without the decks in them. older: heights of the same cells that never had them, NaN where unknown.
    maybe: roads that may have a bridge somewhere, only looked at together with older"""
    def under(sheer_only):
        out = np.full(z.shape, np.inf, "float32")
        for g in bridges:
            got = across(z, at, g, sheer_only)
            if got is not None:
                np.minimum.at(out, (got[0], got[1]), got[2].astype("float32"))
        return out
    new = under(True)
    if older is not None:
        new = np.where(np.isfinite(older), np.where(np.isfinite(under(False)), older, np.inf), new)
        for g, m in [*((g, False) for g in bridges), *((g, True) for g in maybe)]:
            q = opened(z, older, at, g, m)
            if q is not None:
                new[q] = np.minimum(new[q], older[q])
    return np.where(z > new + 0.4, new, z).astype(z.dtype)


def lifted(z: np.ndarray, older: np.ndarray, water: np.ndarray) -> np.ndarray:
    """The heights without hills of water: high girders over a river, taken for ground, pull the whole surface up to them (the Tees
    Transporter Bridge, 52 m). The two surveys saw different tides, so the water is compared with the water round about, not with the
    older survey as such. water: where the map has some, same cells"""
    d = np.nan_to_num(z - older)
    lab, n = ndimage.label(water & (d > HILL_M), np.ones((3, 3)))
    out = z.copy()
    for k, at in enumerate(ndimage.find_objects(lab), 1):
        if (lab[at] == k).sum() < HILL_CELLS:
            continue
        a, b = (slice(max(0, q.start - HILL_ROUND), q.stop + HILL_ROUND) for q in at)
        dd, w = d[a, b], water[a, b] & np.isfinite(older[a, b])
        near = w & ~ndimage.binary_dilation(lab[a, b] == k, np.ones((3, 3)), 3)
        if near.sum() < HILL_CELLS:
            continue
        tide = float(np.median(dd[near]))
        if np.median(dd[lab[a, b] == k]) - tide < HILL_M / 2:          # all the water is that much higher: a tide, or a new reservoir
            continue
        over = np.isfinite(older[a, b]) & (dd - np.where(w, max(tide, 0.0), 0.0) > np.where(w, 1.5, 0.5))
        m = ndimage.label(over, np.ones((3, 3)))[0]
        hill = np.isin(m, np.setdiff1d(np.unique(m[lab[a, b] == k]), [0]))
        if not hill.any() or w[hill].mean() < 0.5:          # mostly land: ground that has been built up or dug out since
            continue
        out[a, b][hill] = np.minimum(out[a, b], older[a, b] + np.where(w, max(tide, 0.0), 0.0))[hill]
    return out


def floors(z: np.ndarray, older: np.ndarray, houses: np.ndarray, cell: float = 2.0) -> np.ndarray:
    """houses: 1, 2, ... = the cells of each group of buildings that touch, 0 = open. The ground in a building that stands well above the
    older survey's AND above what the ground round the building leads to is its roof: there the older survey is believed, or, where it
    has nothing, the ground round it (big buildings on even ground only). A castle on its mound is high in both surveys and stays."""
    new, open_, pad = z.copy(), houses == 0, int(round((YARD_M + 2) / cell))
    with np.errstate(invalid="ignore"):
        odd = np.bincount(houses[(z - older > ROOF_M) | ~np.isfinite(older)], minlength=houses.max() + 1)
    for k, w in enumerate(ndimage.find_objects(houses), 1):
        if w is None or odd[k] < ROOF_CELLS:
            continue
        w = tuple(slice(max(0, q.start - pad), q.stop + pad) for q in w)
        a, o, mine = z[w], older[w], houses[w] == k
        far = ndimage.distance_transform_edt(~mine) * cell
        ring = (far > 4) & (far <= YARD_M) & open_[w] & np.isfinite(a)
        if ring.sum() < 30:
            continue
        r, c = np.indices(a.shape)
        A, keep = np.stack([r.ravel(), c.ravel(), np.ones(a.size)], 1).astype(float), ring.ravel().copy()
        for _ in range(2):          # the ground round it as a plane; what a roof has spilt over its edge doesn't count
            plane = (A @ np.linalg.lstsq(A[keep], a.ravel()[keep].astype(float), rcond=None)[0]).reshape(a.shape)
            left = np.abs(a - plane)
            keep = (ring & (left <= max(0.5, 2 * float(np.median(left[ring]))))).ravel()
        known = ring & np.isfinite(o)
        if known.sum() >= 30 and np.isfinite(o[mine]).mean() > 0.7:
            floor = o + float(np.median((a - o)[known]))
        elif mine.sum() * cell * cell > 2000 and float(np.std((a - plane)[ring])) < 1.7 and np.nanpercentile((a - plane)[mine], 90) > 2 * ROOF_M:
            floor = plane
        else:
            continue
        with np.errstate(invalid="ignore"):
            up = (far <= 8) & (a - floor > 0.4) & (mine | open_[w])
            roof = mine & (a - floor > ROOF_M) & (a - plane > ROOF_M)
        lab, n = ndimage.label(up)
        size = np.bincount(lab[roof], minlength=n + 1)
        hit = (size >= ROOF_CELLS)[lab] & up
        new[w] = np.where(hit, np.minimum(new[w], floor), new[w])
    return new.astype(z.dtype)


def grouped(region, shape: tuple, transform) -> np.ndarray:
    """The mapped buildings of ROOF_AREA_M2 and more as cells, those that touch under one number; the smaller ones each on their own"""
    from rasterio.features import rasterize

    from .sources import overture
    g = overture.load_layer(region, "buildings").to_crs(27700).geometry.values
    g = g[shapely.area(g) > 20]
    u = shapely.get_parts(shapely.union_all(shapely.buffer(g, 0.6, join_style="mitre")))
    u = u[np.argsort(shapely.area(u) < ROOF_AREA_M2, kind="stable")]          # find_objects() then looks at the big ones first
    return rasterize(((p, i) for i, p in enumerate(u, 1)), out_shape=shape, transform=transform, dtype="int32")


def higher(ndsm: np.ndarray, by: np.ndarray) -> np.ndarray:
    """Heights above the ground after the ground went down `by` metres. The file holds quarter metres in a byte, 255 = unknown"""
    up = np.where(by > 0.4, np.round(by * 4), 0)
    return np.where(ndsm == 255, 255, np.minimum(254, ndsm.astype("float32") + up)).astype(ndsm.dtype)


def clash(read: list[Path], write: list[Path]) -> bool:
    """Would writing one of these destroy one that is read, or another that is written?"""
    return len({p.resolve() for p in write}) < len(write) or any(b.exists() and os.path.samefile(a, b) for a in read for b in write)


def main(argv=None) -> None:
    import rasterio
    import rasterio.transform
    import rasterio.windows

    from .config import DATA_DIR, load_region
    argv = list(sys.argv[1:] if argv is None else argv)
    region, jobs = load_region(argv[0]), [(Path(argv[1]), Path(argv[2]))]
    if "--ndsm" in argv:
        i = argv.index("--ndsm")
        jobs.append((Path(argv[i + 1]), Path(argv[i + 2])))
    old = Path(argv[argv.index("--older") + 1]) if "--older" in argv else None
    if clash([a for a, _ in jobs] + ([old] if old else []), [b for _, b in jobs]):
        raise SystemExit("the same file: write a new one")
    todo = lines(region)
    a, b = jobs[0]
    with rasterio.open(a) as src:
        z, meta, t = src.read(1), src.profile, src.transform
    was = None
    if old:
        with rasterio.open(old) as src:
            if src.shape != z.shape or src.transform != t:
                raise SystemExit("the older heights are on another grid")
            was = src.read(1, masked=True).astype("float32").filled(np.nan)
        was[holes(was, z)] = np.nan
    new = cut(z, lambda x, y: ((t.f - y) / -t.e, (x - t.c) / t.a), todo, was, lines(region, True) if old else ())
    if old:
        from rasterio.enums import Resampling
        f = Path(a).parent / "water_1m.tif"
        f = f if f.exists() else DATA_DIR / "cache" / argv[0] / "water_1m.tif"
        with rasterio.open(f) as src:
            if tuple(round(v) for v in src.bounds) != tuple(round(v) for v in rasterio.transform.array_bounds(*z.shape, t)):
                raise SystemExit("the map's water is on another grid")
            new = lifted(new, was, src.read(1, out_shape=z.shape, resampling=Resampling.nearest) > 0)
        new = floors(new, was, grouped(region, z.shape, t), t.a)
    del was
    with np.errstate(invalid="ignore"):
        d = np.where(np.isfinite(z) & (z - new > 0.4), z - new, 0).astype("float32")
    some = d[d > 0]
    print(f"{len(todo)} mapped stretches; ground under decks and in buildings put right on {len(some) * t.a * t.a / 1e4:.1f} ha, by {np.median(some) if len(some) else 0:.1f} m")
    tmp = b.with_name(f".{b.name}.tmp")
    with rasterio.open(tmp, "w", **meta) as dst:
        dst.write(new.astype(meta["dtype"]), 1)
    tmp.replace(b)
    del z, new
    for a, b in jobs[1:]:          # heights above the ground: what stands there is that much higher above it now. In strips: these are big
        tmp = b.with_name(f".{b.name}.tmp")
        with rasterio.open(a) as src, rasterio.open(tmp, "w", **src.profile) as dst:
            u, n = src.transform, 2048
            c = np.clip(np.floor((u.c + u.a * (np.arange(src.width) + 0.5) - t.c) / t.a).astype(int), 0, d.shape[1] - 1)
            for r0 in range(0, src.height, n):
                w = rasterio.windows.Window(0, r0, src.width, min(n, src.height - r0))
                r = np.clip(np.floor((t.f - (u.f + u.e * (r0 + np.arange(w.height) + 0.5))) / -t.e).astype(int), 0, d.shape[0] - 1)
                dst.write(higher(src.read(1, window=w), d[np.ix_(r, c)]), 1, window=w)
        tmp.replace(b)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
