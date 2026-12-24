"""The ground of a spot's 3D view, painted from the laser's own brightness (docs/scene3d-contract.md, "ground").

Every laser point says how strongly the ground sent the pulse back: tarmac hardly, road paint and lush grass a lot.
That picture has no sun shadows, and it sees the ground under the trees. It has no colour, so the map says roughly
what a place is (road, path, grass, wood) and the brightness says exactly where its edges, lines and worn patches are.
Each survey, and each strip a plane flew, has its own scale: only ratios inside one square mean anything."""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

from .scene_frame import Frame

RES = 0.5            # metres per pixel: points are ~0.7 m apart
GROUND, WATER, ROAD, PATH, TREE = 0, 1, 2, 3, 4
BEACH = 9            # not in a preview: what its scene says is dry at half tide (spotfinder/tide.py)
MIN_POINTS = 0.3     # ground points per m2 below which there's nothing worth painting
MIN_CONTRAST = 1.25  # grass must be this much brighter than tarmac for the brightness to say which is which

# sRGB, dark to bright, in the look of the plain view (CLASS_COLOUR in preview3d.js)
RAMPS = {
    "tarmac": [(0.0, (66, 69, 74)), (0.6, (92, 95, 99)), (1.0, (122, 124, 126))],
    "path": [(0.0, (158, 136, 98)), (0.6, (196, 172, 128)), (1.0, (216, 198, 158))],
    "grass": [(0.0, (124, 118, 78)), (0.35, (112, 134, 78)), (0.7, (124, 158, 84)), (1.0, (156, 184, 104))],
    "wood": [(0.0, (116, 108, 74)), (0.5, (114, 122, 78)), (1.0, (126, 146, 86))],
    "water": [(0.0, (58, 92, 104)), (1.0, (70, 108, 120))],
    "sand": [(0.0, (134, 120, 97)), (0.5, (168, 152, 124)), (1.0, (194, 177, 147))],
}
PAINT = np.array([222, 220, 210], dtype="float32")


def _ramp(name: str, t: np.ndarray) -> np.ndarray:
    at, col = zip(*RAMPS[name])
    return np.stack([np.interp(t, at, [c[k] for c in col]) for k in range(3)], axis=-1).astype("float32")


def level_strips(x: np.ndarray, y: np.ndarray, v: np.ndarray, strip: np.ndarray, cell: float = 8.0) -> np.ndarray:
    """Bring every flight strip to the scale of the biggest one, by the ground both have seen. Two surveys that only
    meet along a line share no ground: those are matched by what lies within ~15 m either side of it."""
    ids, n = np.unique(strip, return_counts=True)
    if len(ids) < 2:
        return v
    v = v.astype("float32").copy()
    cx, cy = ((x - x.min()) // cell).astype(int), ((y - y.min()) // cell).astype(int)
    key, w = cy * (cx.max() + 1) + cx, (cy.max() + 1) * (cx.max() + 1)

    def means(m):
        c = np.bincount(key[m], minlength=w)
        return np.where(c >= 5, np.bincount(key[m], v[m], minlength=w) / np.maximum(c, 1), np.nan)

    def beside(a, b):
        """Ratios of a's cells to the b cells one or two steps away."""
        a, b = (q.reshape(cy.max() + 1, -1) for q in (a, b))
        out = []
        for d in (1, 2):
            for p, q in ((a[d:], b[:-d]), (a[:-d], b[d:]), (a[:, d:], b[:, :-d]), (a[:, :-d], b[:, d:])):
                out.append((p / np.maximum(q, 1e-3)).ravel())
        return np.concatenate(out)

    todo = list(ids[np.argsort(-n)])
    done = strip == todo.pop(0)
    while todo:
        ref, best = means(done), None
        for s in todo:                       # the strip that shares most ground with what's settled goes next
            r = ref / np.maximum(means(strip == s), 1e-3)
            k = np.isfinite(r).sum()
            if best is None or k > best[0]:
                best = (k, s, r)
        k, s, r = best
        m = strip == s
        if k < 10:
            r = beside(ref, means(m))
        if np.isfinite(r).sum() >= 10:
            v[m] *= np.nanmedian(r)
        done |= m
        todo.remove(s)
    return v


def brightness(x: np.ndarray, y: np.ndarray, v: np.ndarray, size_m: float) -> np.ndarray:
    """Points at local x (east), y (south), both 0 to size_m, to a picture: RES per pixel, row 0 = north.
    Gaps (under buildings, water) fill from around them."""
    n = int(round(size_m / RES))
    i, j = np.clip((y / RES).astype(int), 0, n - 1), np.clip((x / RES).astype(int), 0, n - 1)
    k = i * n + j
    c = np.bincount(k, minlength=n * n).reshape(n, n).astype("float32")
    s = np.bincount(k, v, minlength=n * n).reshape(n, n).astype("float32")
    out, have = np.zeros((n, n), "float32"), np.zeros((n, n), bool)
    for sigma in (0.7, 1.2, 2.5, 6, 15, 40):
        w = ndimage.gaussian_filter(c, sigma)
        ok = ~have & (w * 2 * np.pi * sigma ** 2 > 0.6)
        out[ok] = (ndimage.gaussian_filter(s, sigma)[ok] / w[ok])
        have |= ok
    out[~have] = np.average(v) if len(v) else 0
    return out


def _soft(mask: np.ndarray, metres: float = 1.2) -> np.ndarray:
    """A 2 m class mask without its staircase edges (0 to 1)."""
    return ndimage.gaussian_filter(mask.astype("float32"), metres / RES)


def _streaks(mask: np.ndarray, min_m: float = 4.0) -> np.ndarray:
    """Only blobs that are long: lane markings, not the odd bright car or cat's eye."""
    lab, n = ndimage.label(mask, structure=np.ones((3, 3)))
    if not n:
        return mask
    long_ = [max(q.stop - q.start for q in sl) * RES >= min_m for sl in ndimage.find_objects(lab)]
    return np.concatenate([[False], long_])[lab]


def paint(b: np.ndarray, cls: np.ndarray) -> np.ndarray | None:
    """Brightness picture + the preview's classes on the same grid -> RGB, or None when the brightness can't tell tarmac from grass."""
    road, path, tree, water = (_soft(cls == c) for c in (ROAD, PATH, TREE, WATER))
    grass_ref = b[_soft(cls == GROUND) > 0.9]
    if len(grass_ref) < 400:
        return None
    hi = float(np.percentile(grass_ref, 60))
    core = b[road > 0.9]
    if len(core) >= 200:
        lo = float(np.percentile(core, 30))
        if hi < lo * MIN_CONTRAST:
            return None
    else:
        lo = float(np.percentile(b, 3))
    t = np.clip((b - lo) / max(hi - lo, 1e-3), 0, 1.6)
    g = np.clip(t / 1.35, 0, 1)

    out = _ramp("grass", g)
    mix = lambda a, col: out * (1 - a[..., None]) + col * a[..., None]
    out = mix(np.clip(_soft(cls == TREE, 2.0) * 0.8, 0, 1), _ramp("wood", np.clip(g * 1.25, 0, 1)))
    near_path = np.clip(path * 1.6, 0, 1)
    out = mix(near_path, _ramp("path", g))
    # Tarmac is where the map has a road nearby AND the laser saw something dark: the map's line is up to a few
    # metres off, the laser's edge isn't. A thin bright line inside it is paint.
    near_road = np.clip(_soft(ndimage.binary_dilation(cls == ROAD, iterations=int(1.5 / RES)), 0.8) * 1.3, 0, 1)
    smooth = ndimage.median_filter(t, size=int(3 / RES) | 1)
    dark = 1 / (1 + np.exp((smooth - 0.45) / 0.07))
    tar = near_road * np.maximum(dark, 0.0)
    out = mix(tar, _ramp("tarmac", np.clip(t, 0, 1)))
    bright = np.clip((t - smooth - 0.12) / 0.3, 0, 1) * (tar > 0.75) * (ndimage.minimum_filter(dark, size=3) > 0.7)
    line = bright * _streaks(bright > 0.15)
    out = out * (1 - 0.8 * line[..., None]) + PAINT * 0.8 * line[..., None]
    if (cls == BEACH).any():
        out = mix(np.clip((_soft(cls == BEACH, 2.0) - 0.2) * 2, 0, 1), _ramp("sand", g))
    out = mix(np.clip((water - 0.35) * 3, 0, 1), _ramp("water", g))
    return np.clip(out, 0, 255).astype("uint8")


def texture(frame: Frame, x: np.ndarray, y: np.ndarray, intensity: np.ndarray, strip: np.ndarray) -> np.ndarray | None:
    """Ground points (BNG) -> the picture the browser lays on the ground. It covers the preview's cell centres,
    corner to corner (preview3d.js buildTerrain's uv), so it's one preview cell smaller than the square."""
    pad = frame.res / 2
    lx, lz = frame.to_local(x, y)
    lx, lz, size = lx + frame.half - pad, lz + frame.half - pad, frame.size_m - 2 * pad
    m = (lx >= 0) & (lz >= 0) & (lx < size) & (lz < size) & (intensity > 0)
    if m.sum() < MIN_POINTS * size * size:
        return None
    lx, lz, v = lx[m], lz[m], intensity[m].astype("float32")
    v = np.minimum(v, np.percentile(v, 99.5))        # cat's eyes, number plates
    b = brightness(lx, lz, level_strips(lx, lz, v, strip[m]), size)
    n = b.shape[0]
    # classes on the same extent: drop the half cell round the edge
    k = int(round(frame.res / RES))
    fine = np.kron(frame.cls, np.ones((k, k), dtype="uint8"))
    q = int(round(pad / RES))
    fine = fine[q:q + n, q:q + n]
    return paint(b, fine)


def save(rgb: np.ndarray, dest: Path) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgb).save(dest, "WEBP", quality=82, method=6)
    return dest.stat().st_size


def read_squares(laz: Path, squares: dict[str, tuple[float, float, float, float]]) -> dict[str, tuple]:
    """Ground points of several squares of one tile, read once: {name: (x, y, intensity, flight strip)}.
    Synthetic, withheld and overlap points stay out."""
    import laspy

    parts: dict[str, list] = {k: [] for k in squares}
    with laspy.open(laz) as f:
        for c in f.chunk_iterator(4_000_000):
            m = np.asarray(c.classification) == 2
            for flag in ("withheld", "synthetic", "overlap"):
                if flag in c.point_format.dimension_names:
                    m &= np.asarray(c[flag]) == 0
            if not m.any():
                continue
            x, y = np.asarray(c.x)[m], np.asarray(c.y)[m]
            v, s = np.asarray(c.intensity)[m], np.asarray(c.point_source_id)[m]
            for k, (x0, y0, x1, y1) in squares.items():
                q = np.flatnonzero((x >= x0) & (x < x1) & (y >= y0) & (y < y1))
                if len(q):
                    parts[k].append((x[q], y[q], v[q], s[q]))
    return {k: tuple(np.concatenate(p) for p in zip(*ps)) for k, ps in parts.items() if ps}
