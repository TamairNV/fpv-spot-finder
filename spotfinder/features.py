"""Turn 1 m heights into the things an FPV pilot actually looks for.

Per 50 m cell we count gaps you can fly through, lone trees to power-loop,
tree lines and building edges to skim, open ground to carry speed, and so on.
Everything is geometry on the height grid; no imagery, no labels.
"""

from __future__ import annotations

import logging
import warnings
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy import ndimage
from tqdm import tqdm

from .config import Region
from . import lines
from .heights import HeightReader, Tile
from .rasterize import KEEP_OFF, VIADUCT_CODE

try:
    import edt as _edt_mod
except ImportError:
    _edt_mod = None

log = logging.getLogger(__name__)

CELL = 50        # metres per output cell
TILE = 1000      # metres per processing tile (core)
MARGIN = 40      # metres of context around each tile
ARCH_W = 8.0     # how wide we take a viaduct arch to be, for the gap counts

TALL_M = 4.0     # anything this tall is an obstacle to weave around
OPEN_M = 1.5     # below this counts as open ground
GAP_FILL_R = 5.0  # gaps up to ~2 x this wide get found
GAP_MIN_W = 2.0
GAP_MAX_W = 12.0
GAP_MIN_FLANK = 5.0
LONE_RING = 10.0
ORBIT_R = 10.0       # an orbit needs this much clear air all round the crown...
ORBIT_BLOCK_H = 3.0  # ...with nothing this tall in it (another tree, a bush, a wall)
ORBIT_MAX_BLOCKED = 0.03
THROUGH_R = 8     # metres out from a gap's middle that must be open on both sides to fly through it
TREELINE_MIN_LEN = 40.0  # a tree belt this long and...
TREELINE_MAX_W = 15.0    # ...this narrow is a tree line / hedgerow to skim
RAY_MAX = 20             # metres out along a gap's axis we look for open air (its open run is capped here)
GAP_CAP = 400            # most surviving through gaps kept per tile (highest quality first)
BARRIER_MIN_M = 8        # a flank reaching this far from the gap, across the axis, makes it a barrier gap
FLANK_NEAR = 4           # metres of flank beside the gap read for its height and what it is
CROWN_MAX_M2 = 600.0     # a hole with both sides in one tall blob smaller than this is in a crown or clump
TREE_PAIR_MIN_H = 8.0    # two separate trees both this tall...
TREE_PAIR_MAX_W = 8.0    # ...and at most this far apart are a gap too, if not a barrier (worth less)
HEDGE_MAX_H = 6.0        # vegetation flanks below this are a hedge, above it a tree line
AXES_BNG = np.stack([np.cos(np.radians(np.arange(8) * 22.5)), np.sin(np.radians(np.arange(8) * 22.5))],
                    axis=1)  # the 8 axes tried through a gap, (ux, uy): 0, 22.5, ... 157.5 degrees from east

CELL_FEATURES = [
    "tall_frac", "open_frac", "tree_frac", "bld_frac", "water_frac", "road_frac", "path_frac", "lowobs_frac",
    "h_p90", "tree_h_p90", "bld_h_mean", "bld_h_max", "bld_h_std",
    "edge_tree_m", "edge_bld_m", "gaps", "gaps_whoop", "gap_flank_h", "lone", "lone_h_max",
    "under_frac", "lidar_frac", "vom_frac", "gaps_all", "treeline_m", "edge_w_m",
    "line5", "line5_m", "line5_n", "linew", "linew_m", "linew_n",
]
GAP_COLUMNS = [
    "x", "y", "width_m", "flank_h_m", "area_m2", "through", "tree_frac",
    "ux", "uy", "gtype", "open_h_m", "open_run_m",
]

_reader: HeightReader | None = None


def _init(region: Region, use_lidar: bool):
    global _reader
    warnings.filterwarnings("ignore", category=RuntimeWarning)
    _reader = HeightReader(region, use_lidar=use_lidar)


def _blocks(a: np.ndarray, n: int) -> np.ndarray:
    """(H, W) -> (H/n, W/n, n*n) so we can reduce per cell."""
    h, w = a.shape
    return a.reshape(h // n, n, w // n, n).transpose(0, 2, 1, 3).reshape(h // n, w // n, n * n)


def _edt(mask: np.ndarray) -> np.ndarray:
    """Distance to the nearest False pixel; the edt package is the same transform, several times faster."""
    if _edt_mod is not None:
        return _edt_mod.edt(mask, black_border=False, parallel=1)
    return ndimage.distance_transform_edt(mask)


class _Labels:
    """Per-label count / max / mean / centre from ndimage.label output with bincount, which beats
    ndimage.sum/maximum/center_of_mass several times over (they sort or loop per call)."""

    def __init__(self, lab: np.ndarray, n: int):
        self.rows, self.cols = np.nonzero(lab)
        self.lab = lab[self.rows, self.cols]
        self.n = n
        self.count = np.bincount(self.lab, minlength=n + 1)[1:].astype("float64")

    def _vals(self, a):
        return a[self.rows, self.cols]

    def max(self, a: np.ndarray) -> np.ndarray:
        out = np.full(self.n + 1, -np.inf)
        np.maximum.at(out, self.lab, self._vals(a))
        return out[1:]

    def mean(self, a: np.ndarray) -> np.ndarray:
        return np.bincount(self.lab, weights=self._vals(a), minlength=self.n + 1)[1:] / self.count

    def centre(self) -> tuple[np.ndarray, np.ndarray]:
        w = lambda v: np.bincount(self.lab, weights=v, minlength=self.n + 1)[1:] / self.count
        return w(self.rows), w(self.cols)


@dataclass
class TileResult:
    ix: int
    iy: int
    cells: dict[str, np.ndarray]
    gaps: list[tuple]
    lone: list[tuple]


def analyse(t: Tile, margin: int = MARGIN, size: int = TILE, want_lines: bool = False):
    """Per-cell features, gaps and lone trees for one tile. With want_lines, also the flyable runs found
    in it: {style name: (nodes, scores, paths, keep-out mask, bends)} in tile pixels, plus "solid" (heights
    of everything but tree canopy) and "open" (open ground)."""
    ohm, trees = leaf_on(t)
    tall = ohm >= TALL_M
    road = t.ways == 1
    rail = t.ways == 3
    open_ = (ohm < OPEN_M) & ~t.water & ~road & ~rail
    lowobs = (ohm >= OPEN_M) & (ohm < TALL_M)
    home = np.isin(t.land, KEEP_OFF) if t.land is not None else None

    # Distance from every non-tall pixel to the nearest tall one, and which tall pixel that is.
    dt_tall, inds = ndimage.distance_transform_edt(~tall, return_indices=True)
    tlab, tn = ndimage.label(tall, structure=np.ones((3, 3)))
    tl = _Labels(tlab, tn) if tn else None

    # --- Gaps: morphological closing of the tall mask, minus the tall mask itself; then each one's axis and
    # flanks decide whether it's a gap in a barrier you fly through (or between two big trees) or noise.
    dil = dt_tall <= GAP_FILL_R
    closed = _edt(dil) > GAP_FILL_R
    gap = closed & ~tall & (ohm < 2.5) & ~t.water & (dt_tall >= GAP_MIN_W / 2)
    glab, gn = ndimage.label(gap, structure=np.ones((3, 3)))
    gaps = []
    if gn:
        g = _Labels(glab, gn)
        area = g.count
        width = 2 * g.max(dt_tall)
        flank_src = ndimage.grey_dilation(np.where(tall, ohm, 0), size=(7, 7))
        flank = g.mean(flank_src)
        tree_frac = g.mean(ndimage.grey_dilation((trees >= TALL_M).astype("float32"), size=(7, 7)))
        cr, cc = g.centre()
        idx = np.flatnonzero((area >= 3) & (area <= 400) & (width >= GAP_MIN_W) & (width <= GAP_MAX_W)
                             & (flank >= GAP_MIN_FLANK))
        if home is not None and len(idx):
            ri = np.clip(np.rint(cr[idx]).astype(int), 0, home.shape[0] - 1)
            ci = np.clip(np.rint(cc[idx]).astype(int), 0, home.shape[1] - 1)
            idx = idx[~home[ri, ci]]
        if len(idx):
            comp_area = np.r_[0.0, tl.count]
            gaps = _classify_gaps(np.stack([cr[idx], cc[idx]], axis=1), width[idx], flank[idx], area[idx],
                                  tree_frac[idx], t, ohm, trees, tall, tlab, comp_area, dt_tall)

    # --- Lone tall objects with open space all round (trees to power-loop, pillars, towers).
    lone = []
    if tn:
        area = tl.count
        hmax = tl.max(ohm)
        nearest = tlab[inds[0], inds[1]]
        ring = (dt_tall > 0) & (dt_tall <= LONE_RING)
        ring_n = np.bincount(nearest[ring], minlength=tn + 1)[1:]
        ring_open = np.bincount(nearest[ring & open_], minlength=tn + 1)[1:]
        cand = (area >= 4) & (area <= 300) & (hmax >= 5) & (ring_n > 0) & (ring_open >= 0.8 * np.maximum(ring_n, 1))
        # That ring only covers the ground closer to this crown than to any other, so a tree in a
        # loose clump passes it. An orbit needs a full circle of clear air round the crown.
        ok, clear = _orbit_clear(tlab, ohm, cand)
        cand &= ok
        if cand.any():
            cr, cc = tl.centre()
            for r, c, h, a, cl in zip(cr[cand], cc[cand], hmax[cand], area[cand], clear[cand]):
                lone.append((r, c, float(h), float(a), float(cl)))

    # --- Edges: tall pixels touching open ground (tree lines, building walls).
    nb_open = np.zeros_like(open_)
    nb_open[1:, :] |= open_[:-1, :]
    nb_open[:-1, :] |= open_[1:, :]
    nb_open[:, 1:] |= open_[:, :-1]
    nb_open[:, :-1] |= open_[:, 1:]
    edge = tall & nb_open
    is_tree = trees >= TALL_M
    edge_tree = edge & is_tree
    edge_bld = edge & t.bld
    # Edges lit by the setting sun with open ground in front to film from: open to the west.
    west_open = np.zeros_like(open_)
    west_open[:, 3:] = open_[:, :-3]
    edge_w = tall & west_open

    # --- Tree lines: long, narrow belts of trees (hedgerow trees, avenues).
    tree_tall = is_tree & ~t.bld
    blab, bn = ndimage.label(tree_tall, structure=np.ones((3, 3)))
    treeline = np.zeros_like(tree_tall)
    belt = np.zeros_like(tree_tall)
    if bn:
        objs = ndimage.find_objects(blab)
        b_area = np.bincount(blab.ravel(), minlength=bn + 1)[1:]
        line_ids = np.zeros(bn + 1, dtype=bool)
        for i, sl in enumerate(objs):
            if sl is None or b_area[i] < 40:
                continue
            length = float(np.hypot(sl[0].stop - sl[0].start, sl[1].stop - sl[1].start))
            if length >= TREELINE_MIN_LEN and b_area[i] / length <= TREELINE_MAX_W:
                line_ids[i + 1] = True
        belt = line_ids[blab]
        treeline = edge_tree & belt
    # --- Walls to skim from the open a few metres off them: the edge of a wood along a field, and for the whoop
    # a building's side along a square too. (A tree line's skim nodes sit on the belt itself.)
    near_r, near_c = inds
    wood = tree_tall[near_r, near_c] & ~belt[near_r, near_c]
    wall_h = {False: np.where(wood, trees[near_r, near_c], np.float32(0)),
              True: np.where(wood | t.bld[near_r, near_c], ohm[near_r, near_c], np.float32(0))}

    # --- Under-canopy room (LiDAR only): last returns reach well below the canopy top.
    if t.porosity is not None:
        tree_px = trees >= 5
        under = tree_px & (np.nan_to_num(t.porosity) >= 0.5 * trees)
    else:
        tree_px = trees >= 5
        under = np.zeros_like(tree_px)

    m = margin
    core = (slice(m, m + size), slice(m, m + size))
    n = CELL
    B = lambda a: _blocks(a[core], n)
    mean = lambda a: B(a.astype("float32")).mean(axis=2)
    ssum = lambda a: B(a.astype("float32")).sum(axis=2)

    def pct(vals, mask, q):
        v = B(np.where(mask, vals, np.nan))
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            out = np.nanpercentile(v, q, axis=2)
        return np.nan_to_num(out)

    def masked_stat(vals, mask, fn):
        v = B(np.where(mask, vals, np.nan))
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return np.nan_to_num(fn(v, axis=2))

    cells = {
        "tall_frac": mean(tall), "open_frac": mean(open_), "tree_frac": mean(trees >= 3),
        "bld_frac": mean(t.bld), "water_frac": mean(t.water), "road_frac": mean(road),
        "path_frac": mean(t.ways == 2), "lowobs_frac": mean(lowobs),
        "h_p90": pct(ohm, tall, 90), "tree_h_p90": pct(trees, trees >= 3, 90),
        "bld_h_mean": masked_stat(t.bldh, t.bld, np.nanmean), "bld_h_max": masked_stat(t.bldh, t.bld, np.nanmax),
        "bld_h_std": masked_stat(t.bldh, t.bld, np.nanstd),
        "edge_tree_m": ssum(edge_tree), "edge_bld_m": ssum(edge_bld),
        "under_frac": np.nan_to_num(ssum(under) / np.maximum(ssum(tree_px), 1)),
        "lidar_frac": mean(t.lidar),
        "vom_frac": mean(t.vom & ~t.lidar if t.vom is not None else np.zeros_like(t.lidar)),  # VOM trees where no 1 m nDSM
        "treeline_m": ssum(treeline), "edge_w_m": ssum(edge_w),
    }
    grid_n = size // n
    for key in ("gaps", "gaps_all", "gaps_whoop", "gap_flank_h", "lone", "lone_h_max"):
        cells[key] = np.zeros((grid_n, grid_n), dtype="float32")
    # Nothing in people's gardens, on car parks, in school grounds, playgrounds or by the tracks or a power line
    # counts, and a viaduct's arches are gaps too. (Gaps already excluded KEEP_OFF before classification.)
    at_home = lambda r, c: home is not None and bool(home[min(int(round(r)), home.shape[0] - 1),
                                                         min(int(round(c)), home.shape[1] - 1)])
    lone = [o for o in lone if not at_home(o[0], o[1])]
    arch = []
    if t.land is not None:
        deck = t.land == VIADUCT_CODE
        arch = [(r, c, h, *lines.arch_axis(deck, r, c)) for r, c, h in lines.arches(deck, t.ohm)]
    # an arch is a gap too: (r, c, w, deck h, area, through, tree share, ux, uy, gtype, opening h, open run)
    arch_gaps = [(r, c, ARCH_W, h, ARCH_W * 10, True, 0.0, ac, -ar, "arch", h, float(RAY_MAX))
                 for r, c, h, ar, ac in arch]
    keep_gaps, keep_lone = [], []
    for r, c, w, f, a, th, tf, *rest in gaps + arch_gaps:
        rr, cc = r - m, c - m
        if 0 <= rr < size and 0 <= cc < size:
            i, j = int(rr // n), int(cc // n)
            cells["gaps_all"][i, j] += 1
            # Only gaps with open air on both sides count: a hole in a wood's canopy isn't a line.
            if th:
                cells["gaps"][i, j] += 1
                if w <= 6:
                    cells["gaps_whoop"][i, j] += 1
                cells["gap_flank_h"][i, j] = max(cells["gap_flank_h"][i, j], f)
            keep_gaps.append((t.x0 + c + 0.5, t.y1 - r - 0.5, w, f, a, th, tf, *rest))
    for r, c, h, a, cl in lone:
        rr, cc = r - m, c - m
        if 0 <= rr < size and 0 <= cc < size:
            i, j = int(rr // n), int(cc // n)
            cells["lone"][i, j] += 1
            cells["lone_h_max"][i, j] = max(cells["lone_h_max"][i, j], h)
            keep_lone.append((t.x0 + c + 0.5, t.y1 - r - 0.5, h, a, cl))
    # --- Flyable lines: chain the obstacles into runs and keep the best run starting in each cell.
    runs = {}
    # Over a river the heights are zeroed (bridges, water noise), but a line flown low along it still can't
    # go through the trees hanging over it.
    air = np.maximum(ohm, t.over_water) if t.over_water is not None else ohm
    d_bld = ndimage.distance_transform_edt(~t.bld) if t.bld.any() else None
    d_road = ndimage.distance_transform_edt(~road) if road.any() else None
    for name, style in (("line5", lines.FREESTYLE), ("linew", lines.WHOOP)):
        blocked = lines.keep_out(t.land, d_bld, d_road, style)
        h = wall_h[style.lane.buildings] if style.lane else None
        lane = (lines.lane_mask(style.lane, dt_tall, h, open_), h) if style.lane else None
        nodes = lines.nodes_from(gaps, lone, treeline, style, blocked, arch, lane)
        via: dict = {}
        nb = lines.links(nodes, air, style, blocked, t.land == VIADUCT_CODE if t.land is not None else None, via)
        scores, paths = lines.all_runs(nodes, nb, via, gap_spin=style.gap_spin)
        runs[name] = (nodes, scores, paths, blocked, via, nb)
        for k in (name, name + "_m", name + "_n"):
            cells[k] = np.zeros((grid_n, grid_n), dtype="float32")
        for i in np.argsort(scores):  # best last, so it wins the cell
            rr, cc = nodes[i, 0] - m, nodes[i, 1] - m
            if 0 <= rr < size and 0 <= cc < size:
                ci, cj = int(rr // n), int(cc // n)
                cells[name][ci, cj] = scores[i]
                cells[name + "_m"][ci, cj] = lines.path_length(nodes, paths[i], via, nb=nb)
                cells[name + "_n"][ci, cj] = len(paths[i])
    out = {k: v.astype("float32") for k, v in cells.items()}
    if want_lines:
        runs["solid"], runs["open"], runs["tall"] = np.where(trees >= lines.CLEAR_H, np.float32(0), ohm), open_, tall
        return out, keep_gaps, keep_lone, runs
    return out, keep_gaps, keep_lone


def leaf_on(t: Tile) -> tuple[np.ndarray, np.ndarray]:
    """Summer canopy from winter LiDAR. Much of the EA survey was flown with no leaves on, so bushy
    deciduous crowns come out speckled with 1-2 m holes that aren't there when you fly. Close the tree
    canopy by a metre (fills those holes, not real gaps, which are 2 m+ wide) and give the filled
    pixels the height of the crown round them. Only LiDAR pixels; the canopy model is already smooth."""
    canopy = t.trees >= 3.0
    if not t.lidar.any():
        return t.ohm, t.trees
    filled = ndimage.binary_closing(canopy, structure=np.ones((3, 3)), border_value=0) & ~canopy & t.lidar & ~t.bld
    if t.other is not None:
        filled &= ~(t.other > 0)  # don't grow a crown over the wall or van next to it
    if not filled.any():
        return t.ohm, t.trees
    crown = ndimage.grey_closing(t.trees, size=(3, 3))
    trees = np.where(filled, crown, t.trees)
    return np.maximum(t.ohm, trees), trees


def _orbit_clear(tlab: np.ndarray, ohm: np.ndarray, cand: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For each candidate blob: is the band ORBIT_R m round its crown free of anything over ORBIT_BLOCK_H
    (other trees, bushes, walls)? A 3 m max filter stops LiDAR speckle in a hedge reading as gaps. Also how
    far it is from the crown's edge to anything else TALL_M or taller (capped at ORBIT_R + 2 m)."""
    ok = np.zeros(len(cand), dtype=bool)
    clear = np.zeros(len(cand))
    blocked_all = ndimage.maximum_filter(ohm, size=3) >= ORBIT_BLOCK_H
    pad = int(ORBIT_R) + 2
    h, w = ohm.shape
    for i, sl in enumerate(ndimage.find_objects(tlab)):
        if sl is None or not cand[i]:
            continue
        r0, r1 = max(sl[0].start - pad, 0), min(sl[0].stop + pad, h)
        c0, c1 = max(sl[1].start - pad, 0), min(sl[1].stop + pad, w)
        own = tlab[r0:r1, c0:c1] == i + 1
        # the crown itself plus a metre of its own fringe, then the band round it
        d = ndimage.distance_transform_edt(~own)
        band = (d > 1.5) & (d <= ORBIT_R)
        blocked = blocked_all[r0:r1, c0:c1] & band
        ok[i] = blocked.sum() <= ORBIT_MAX_BLOCKED * max(band.sum(), 1)
        other = (ohm[r0:r1, c0:c1] >= TALL_M) & ~own
        clear[i] = min(float(d[other].min()), pad) if other.any() else float(pad)
    return ok, clear


def _sample(a: np.ndarray, r: np.ndarray, c: np.ndarray, fill) -> np.ndarray:
    """a at the pixels nearest (r, c) (arrays of any shape), `fill` off the array."""
    ri, ci = np.rint(r).astype(int), np.rint(c).astype(int)
    inb = (ri >= 0) & (ri < a.shape[0]) & (ci >= 0) & (ci < a.shape[1])
    out = np.full(ri.shape, fill, dtype=a.dtype)
    out[inb] = a[ri[inb], ci[inb]]
    return out


def _gap_axis(rc: np.ndarray, dt_tall: np.ndarray, ohm: np.ndarray):
    """For each gap centre (rows of row, col): of the 8 AXES_BNG, the one with the longest open run on both
    sides (open: local half-width clearance dt_tall >= GAP_MIN_W / 2 at each step and nothing CLEAR_H tall on
    the ray), ties to the one with the most room. Returns the axis as (row, col) unit vectors (K, 2) and the
    open run on each side, m up to RAY_MAX (K, 2)."""
    d_rc = np.stack([-AXES_BNG[:, 1], AXES_BNG[:, 0]], axis=1)
    s = (np.array([1.0, -1.0])[:, None] * np.arange(1, RAY_MAX + 1))[None, None]  # (1, 1, 2, S)
    r = rc[:, 0, None, None, None] + s * d_rc[None, :, None, None, 0]           # (K, 8, 2, S)
    c = rc[:, 1, None, None, None] + s * d_rc[None, :, None, None, 1]
    dt = _sample(dt_tall, r, c, 0.0)
    open_ = (dt >= GAP_MIN_W / 2) & (_sample(ohm, r, c, np.float32(99)) < lines.CLEAR_H)
    run = np.where(open_.all(-1), RAY_MAX, np.argmin(open_, axis=-1)).astype(float)  # (K, 8, 2)
    room = np.minimum(dt[..., :THROUGH_R], 10.0).mean(axis=(-1, -2))
    best = np.argmax(run.min(-1) * 100 + room, axis=1)
    k = np.arange(len(rc))
    return d_rc[best], run[k, best]


def _gap_flanks(rc: np.ndarray, axis: np.ndarray, hw: np.ndarray, tall: np.ndarray, tlab: np.ndarray):
    """For each gap and side (K, 2): the first tall pixel straight across the axis within hw + 3 m (on the
    centre line, else a metre either way along the axis), as (row, col) (K, 2, 2), and its blob label (0:
    nothing there)."""
    perp = np.stack([axis[:, 1], -axis[:, 0]], axis=1)
    s = np.arange(0.5, GAP_MAX_W / 2 + 3.01, 0.5)
    side = np.array([1.0, -1.0])[None, :, None, None, None]
    off = np.array([0.0, -1.0, 1.0])[None, None, :, None, None]
    pos = (rc[:, None, None, None, :] + side * s[None, None, None, :, None] * perp[:, None, None, None, :]
           + off * axis[:, None, None, None, :])                                   # (K, 2, 3, S, 2)
    hit = _sample(tall, pos[..., 0], pos[..., 1], False) & (s <= hw[:, None, None, None] + 3)
    first = np.where(hit.any(-1), np.argmax(hit, axis=-1), len(s))                 # (K, 2, 3)
    o = np.argmin(first, axis=-1)                                                   # (K, 2)
    k, sd = np.meshgrid(np.arange(len(rc)), [0, 1], indexing="ij")
    f = first[k, sd, o]
    pt = np.rint(pos[k, sd, o, np.minimum(f, len(s) - 1)])
    lab = np.where(f < len(s), _sample(tlab, pt[..., 0], pt[..., 1], 0), 0)
    return pt, lab


def _pct95(vals: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Vectorized 95th percentile along the last axis over pixels where `mask` is True (0 where none)."""
    m = vals.shape[-1]
    v = np.sort(np.where(mask, vals, np.float32(-np.inf)), axis=-1)
    cnt = mask.sum(axis=-1)
    pos = np.where(cnt > 0, (m - cnt) + 0.95 * (cnt - 1), 0.0)
    lo = np.floor(pos).astype(int)
    hi = np.minimum(lo + 1, m - 1)
    frac = pos - lo
    v_lo = np.take_along_axis(v, lo[..., None], axis=-1)[..., 0]
    v_hi = np.take_along_axis(v, hi[..., None], axis=-1)[..., 0]
    with np.errstate(invalid="ignore"):
        return np.where(cnt > 0, v_lo + frac * (v_hi - v_lo), 0.0)


def _flank_stats(hit: np.ndarray, out: np.ndarray, axis: np.ndarray, lab: np.ndarray,
                 tlab: np.ndarray, ohm: np.ndarray, trees: np.ndarray, bld: np.ndarray, other: np.ndarray | None):
    """Per gap and side (K, 2), from the flank's first pixel `hit` going `out` (away from the gap, across the
    axis): does the flank's own component (`tlab == lab`) carry on BARRIER_MIN_M m (within 2 m either way
    along the axis)? And of the flank's own blob within FLANK_NEAR m: its 95th percentile height and the
    share of it that's building, hard non-building object, combined solid (building|hard) and vegetation."""
    a = np.arange(-2.0, 3.0)
    s = np.arange(0.0, BARRIER_MIN_M + 1)
    pos = (hit[:, :, None, None, :] + s[None, None, :, None, None] * out[:, :, None, None, :]
           + a[None, None, None, :, None] * axis[:, None, None, None, :])          # (K, 2, S, A, 2)
    own_all = (_sample(tlab, pos[..., 0], pos[..., 1], 0) == lab[:, :, None, None]) & (lab[:, :, None, None] > 0)
    cov = own_all.any(-1)
    long_ = (cov.mean(-1) >= 0.75) & cov[..., -2:].any(-1)
    nr, nc = pos[:, :, :FLANK_NEAR + 1, :, 0], pos[:, :, :FLANK_NEAR + 1, :, 1]
    own = own_all[:, :, :FLANK_NEAR + 1, :]
    n_own = np.maximum(own.sum(axis=(-1, -2)), 1)
    share = lambda m: (own & m).sum(axis=(-1, -2)) / n_own
    h = _pct95(_sample(ohm, nr, nc, np.float32(0)).reshape(*lab.shape, -1), own.reshape(*lab.shape, -1))
    bld_m = _sample(bld, nr, nc, False)
    hard_m = (_sample(other, nr, nc, np.float32(0)) > 0) if other is not None else np.zeros(nr.shape, dtype=bool)
    return {"long": long_, "h": h, "bld": share(bld_m), "hard": share(hard_m), "solid": share(bld_m | hard_m),
            "veg": share(_sample(trees, nr, nc, np.float32(0)) >= TALL_M)}


def _gtype(long_, bld, hard, veg, h, same: bool, blob_area: float, w: float) -> str | None:
    """What a gap is from its two flanks (per-side arrays: carries on BARRIER_MIN_M, mostly building, mostly
    a hard object, mostly vegetation, height), or None when it's not one to fly: a hole in one crown or
    clump, or two small things that happen to stand close."""
    solid = bld | hard
    if same and blob_area < CROWN_MAX_M2 and not solid.any():
        return None
    if np.all(long_ | solid):
        if bld.any():
            return "building"
        if hard.any():
            return "wall"
        if veg.all():
            return "hedge" if h.min() < HEDGE_MAX_H else "tree_line"
        return "mixed"
    if not same and veg.all() and h.min() >= TREE_PAIR_MIN_H and w <= TREE_PAIR_MAX_W:
        return "tree_pair"
    return None


def _gap_rank(g: tuple) -> tuple[float, float, float]:
    """Sort key (ascending = best) for capping surviving through gaps to GAP_CAP by quality."""
    q = float(np.clip((g[3] - 4) / 8, 0.2, 1.0)) * (lines.TREE_PAIR_Q if g[9] == "tree_pair" else 1.0)
    return -q, -g[3], -g[11]


def _classify_gaps(rc, width, flank, area, tree_frac, t: Tile, ohm, trees, tall, tlab, blob_area, dt_tall) -> list[tuple]:
    """The through gap candidates worth keeping, as (r, c, width, flank, area, through, tree share, ux, uy,
    gtype, opening h, open run): axis (BNG unit vector) by _gap_axis, filtered to through (open THROUGH_R m
    both ways along it with open ground there), type by _gtype, opening height the lower flank's, capped to
    GAP_CAP highest-quality survivors."""
    # Fast pre-filter: a candidate can only be through if at least one axis has open ground at +/-THROUGH_R.
    d_rc = np.stack([-AXES_BNG[:, 1], AXES_BNG[:, 0]], axis=1)
    ends8 = rc[:, None, None, :] + (np.array([1.0, -1.0])[None, None, :, None] * THROUGH_R
                                    * d_rc[None, :, None, :])
    may_through = (_sample(ohm, ends8[..., 0], ends8[..., 1], np.float32(99)) < OPEN_M).all(-1).any(-1)
    if not may_through.any():
        return []
    rc, width, flank, area, tree_frac = (a[may_through] for a in (rc, width, flank, area, tree_frac))
    axis, run = _gap_axis(rc, dt_tall, ohm)
    ends = rc[:, None, :] + np.array([1.0, -1.0])[None, :, None] * THROUGH_R * axis[:, None, :]
    through = (run.min(axis=1) >= THROUGH_R) & (_sample(ohm, ends[..., 0], ends[..., 1], np.float32(99)) < OPEN_M).all(1)
    if not through.any():
        return []
    rc, width, flank, area, tree_frac, axis, run = (
        a[through] for a in (rc, width, flank, area, tree_frac, axis, run)
    )
    hw = width / 2
    hit, lab = _gap_flanks(rc, axis, hw, tall, tlab)
    perp = np.stack([axis[:, 1], -axis[:, 0]], axis=1)
    out = np.array([1.0, -1.0])[None, :, None] * perp[:, None, :]
    st = _flank_stats(hit, out, axis, lab, tlab, ohm, trees, t.bld | (t.bldh > 0), t.other)
    gaps = []
    for k in range(len(rc)):
        if (lab[k] == 0).any():
            continue  # open on one side: not between two things
        solid = st["solid"][k] >= 0.5
        is_bld = solid & (st["bld"][k] >= st["hard"][k])
        is_hard = solid & (st["hard"][k] > st["bld"][k])
        gt = _gtype(st["long"][k], is_bld, is_hard, st["veg"][k] > 0.5, st["h"][k],
                    bool(lab[k, 0] == lab[k, 1]), float(blob_area[lab[k, 0]]), float(width[k]))
        if gt is None:
            continue
        h = float(st["h"][k].min()) or float(flank[k])
        gaps.append((float(rc[k, 0]), float(rc[k, 1]), float(width[k]), float(flank[k]), float(area[k]),
                     True, float(tree_frac[k]), float(axis[k, 1]), float(-axis[k, 0]), gt, h,
                     float(run[k].min())))
    if len(gaps) > GAP_CAP:
        gaps.sort(key=_gap_rank)
        gaps = gaps[:GAP_CAP]
    return gaps


def _work(args) -> TileResult:
    ix, iy, x0, y0 = args
    t = _reader.tile(x0, y0, TILE, MARGIN)
    cells, gaps, lone = analyse(t)
    return TileResult(ix, iy, cells, gaps, lone)


def run(region: Region, workers: int = 4, use_lidar: bool = True,
        only: set[tuple[int, int]] | None = None) -> tuple[dict[str, np.ndarray], pd.DataFrame, pd.DataFrame]:
    """Region-wide (rows, cols) arrays per feature at 50 m (row 0 = north), plus gap and lone-tree points.
    With `only` (1 km squares by their south-west corner, as lidar_wcs names them), just those tiles are
    computed and the rest of the arrays stay zero (pipeline.update_height_tiles patches them in)."""
    xmin, ymin, xmax, ymax = region.bbox
    nx, ny = (xmax - xmin) // TILE, (ymax - ymin) // TILE
    per = TILE // CELL
    out = {k: np.zeros((ny * per, nx * per), dtype="float32") for k in CELL_FEATURES}
    jobs = [(ix, iy, xmin + ix * TILE, ymax - (iy + 1) * TILE) for iy in range(ny) for ix in range(nx)]
    if only is not None:
        jobs = [j for j in jobs if (j[2], j[3]) in only]
    gaps, lone = [], []
    with ProcessPoolExecutor(max_workers=workers, initializer=_init, initargs=(region, use_lidar)) as pool:
        for res in tqdm(pool.map(_work, jobs, chunksize=4), total=len(jobs), desc="height features"):
            sl = (slice(res.iy * per, (res.iy + 1) * per), slice(res.ix * per, (res.ix + 1) * per))
            for k in CELL_FEATURES:
                out[k][sl] = res.cells[k]
            gaps.extend(res.gaps)
            lone.extend(res.lone)
    gaps_df = pd.DataFrame(gaps, columns=GAP_COLUMNS)
    lone_df = pd.DataFrame(lone, columns=["x", "y", "height_m", "area_m2", "clear_m"])
    return out, gaps_df, lone_df
