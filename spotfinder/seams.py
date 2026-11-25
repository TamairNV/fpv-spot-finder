"""Seams between regions: score each region with its neighbours' cells around it, and give every place
exactly one region.

Regions are separate boxes (the country grid abuts 40 km boxes; hand-made regions overlap the grid and
each other). Scoring looks around each cell: spot windows (win_sum, win_max...), field size, the 2 km
skyline towards the sunset. Cut off at the box edge, a place near a seam was scored as if the world
stopped there, so it came out lower than the same place in the middle of a box, and a viaduct on the
seam could vanish from both regions.

So score_and_export works on the region's cells plus a HALO of cells all round, taken from the
neighbouring regions' cells.npz where they have been computed (each 50 m cell lies on the same BNG grid
in every region, so they paste straight in), and mirrored from the region's own edge where nothing has
(better than empty: a mirrored edge looks like what's beside it). Every score is then cropped back to the
region's box. The legal and context grids are padded the same way when they're built (legal.SEAM_PAD_M),
since the OSM and Overture extracts already reach 1 km past the box.

Overlaps: a cell belongs to one region (`owner`): of the computed regions whose box holds its centre,
hand-made ones (regions.toml) before grid boxes, then the one whose centre is nearest, then the first
listed. A region only picks spots on cells it owns, and export.owner_of uses the same rule for the
national map, so a place is never listed twice with two different scores.
"""

from __future__ import annotations

import logging

import numpy as np

from .config import Region, load_regions

log = logging.getLogger(__name__)

CELL = 50
# The longest look-around in scoring: the 2 km sunset skyline (derived.SUNSET_D), then a spot window
# (up to radius + 1 cells, the busy sum) over that, so a cell by the seam sees exactly what it would
# in the middle of one big region.
HALO = 40 + 5
HALO_M = HALO * CELL


def computed(region: Region) -> bool:
    from . import config

    return (config.DATA_DIR / "out" / region.key / "cells.npz").exists()  # (out_dir would create the folder)


def _overlap(a: tuple, b: tuple) -> tuple | None:
    x0, y0 = max(a[0], b[0]), max(a[1], b[1])
    x1, y1 = min(a[2], b[2]), min(a[3], b[3])
    return (x0, y0, x1, y1) if x0 < x1 and y0 < y1 else None


def neighbours(region: Region, regions: dict[str, Region] | None = None, pad_m: int = HALO_M) -> list[Region]:
    """Computed regions on the same 50 m grid whose boxes reach into this one's padded box."""
    regions = load_regions() if regions is None else regions
    xmin, ymin, xmax, ymax = region.bbox
    big = (xmin - pad_m, ymin - pad_m, xmax + pad_m, ymax + pad_m)
    out = []
    for r in regions.values():
        if r.key == region.key or not _overlap(big, r.bbox):
            continue
        if (r.bbox[0] - xmin) % CELL or (r.bbox[3] - ymax) % CELL:
            log.warning("seams: %s isn't on %s's 50 m grid; not used for its halo", r.key, region.key)
            continue
        if computed(r):
            out.append(r)
    return out


def _window(xmin_out: int, ymax_out: int, part: tuple) -> tuple[slice, slice]:
    """Rows/cols of `part` (a BNG box) in an array whose top-left corner is (xmin_out, ymax_out)."""
    r0, r1 = (ymax_out - part[3]) // CELL, (ymax_out - part[1]) // CELL
    c0, c1 = (part[0] - xmin_out) // CELL, (part[2] - xmin_out) // CELL
    return slice(r0, r1), slice(c0, c1)


def with_halo(region: Region, cells: dict[str, np.ndarray], regions: dict[str, Region] | None = None,
              halo: int = HALO, extra=None) -> tuple[dict[str, np.ndarray], tuple[slice, slice]]:
    """The region's cells padded by `halo` cells on every side: neighbours' cells where they've been
    computed, the region's own edge mirrored where not. Returns (padded cells, the slices of the region's
    own box in them). `extra(neighbour, shape)` adds per-region arrays that aren't in cells.npz (gap quality)."""
    H, W = next(iter(cells.values())).shape
    xmin, ymin, xmax, ymax = region.bbox
    hm = halo * CELL
    big = (xmin - hm, ymin - hm, xmax + hm, ymax + hm)
    core = (slice(halo, halo + H), slice(halo, halo + W))
    out = {k: np.empty((H + 2 * halo, W + 2 * halo), dtype=v.dtype) for k, v in cells.items()}
    filled = np.zeros((H + 2 * halo, W + 2 * halo), bool)
    filled[core] = True
    for k, v in cells.items():
        out[k][core] = v
    used = []
    for nb in neighbours(region, regions, hm) if halo else []:
        part = _overlap(big, nb.bbox)
        win = _window(big[0], big[3], part)
        src = _window(nb.bbox[0], nb.bbox[3], part)
        todo = ~filled[win]
        if not todo.any():
            continue
        with np.load(nb.out_dir / "cells.npz") as z:
            have = set(z.files)
            more = extra(nb, (nb.height // CELL, nb.width // CELL)) if extra else {}
            if not all(k in have or k in more for k in cells):
                log.warning("seams: %s's cells lack %s; not used for %s's halo", nb.key,
                            sorted(k for k in cells if k not in have and k not in more), region.key)
                continue
            for k in cells:
                a = more[k] if k in more else z[k]
                out[k][win] = np.where(todo, a[src], out[k][win])
        filled[win] = True
        used.append(nb.key)
    if not filled.all():
        for k, v in cells.items():
            out[k] = np.where(filled, out[k], np.pad(v, halo, mode="symmetric"))
    log.info("seams: %s halo of %d cells from %s%s", region.key, halo, used or "no neighbours",
             "" if filled.all() else ", the rest mirrored")
    return out, core


def crop(d: dict[str, np.ndarray], core: tuple[slice, slice]) -> dict[str, np.ndarray]:
    return {k: v[core] if isinstance(v, np.ndarray) and v.ndim == 2 else v for k, v in d.items()}


def _priority(regions: dict[str, Region], hand: set[str]):
    """Sort key for who owns a point: hand-made first, then nearest centre, then listing order."""
    order = {k: i for i, k in enumerate(regions)}

    def key(r: Region, x, y):
        cx, cy = (r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2
        return (0 if r.key in hand else 1, (x - cx) ** 2 + (y - cy) ** 2, order.get(r.key, 1 << 30))
    return key


def contains(bbox: tuple, x, y):
    return (bbox[0] <= x) & (x < bbox[2]) & (bbox[1] <= y) & (y < bbox[3])


def owner(x: float, y: float, candidates: list[Region], regions: dict[str, Region] | None = None,
          hand: set[str] | None = None) -> Region | None:
    """The region a BNG point belongs to, of `candidates` (see the module docstring)."""
    regions = load_regions() if regions is None else regions
    hand = set(load_regions(grid=False)) if hand is None else hand
    key = _priority(regions, hand)
    inside = [r for r in candidates if contains(r.bbox, x, y)]
    return min(inside, key=lambda r: key(r, x, y)) if inside else None


def owned(region: Region, shape: tuple[int, int], regions: dict[str, Region] | None = None,
          hand: set[str] | None = None) -> np.ndarray:
    """Cells of this region that it owns: False where a computed region that overlaps it ranks first."""
    regions = load_regions() if regions is None else regions
    hand = set(load_regions(grid=False)) if hand is None else hand
    H, W = shape
    xmin, _, _, ymax = region.bbox
    xs = xmin + (np.arange(W) + 0.5) * CELL
    ys = ymax - (np.arange(H) + 0.5) * CELL
    X, Y = np.meshgrid(xs, ys)
    out = np.ones(shape, bool)
    key = _priority(regions, hand)

    def pri(r: Region):
        cx, cy = (r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2
        tier, _, idx = key(r, cx, cy)
        return tier, (X - cx) ** 2 + (Y - cy) ** 2, idx

    mine = pri(region)
    for r in regions.values():
        if r.key == region.key or not _overlap(region.bbox, r.bbox) or not computed(r):
            continue
        t, d, i = pri(r)
        beats = (t < mine[0]) | ((t == mine[0]) & ((d < mine[1]) | ((d == mine[1]) & (i < mine[2]))))
        out &= ~(contains(r.bbox, X, Y) & beats)
    return out
