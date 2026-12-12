"""Flyable lines: what makes a spot fun is a run you can chain together, not how many trees it has.

Every gap you can fly through, lone tree to orbit, tall thing to dive and stretch of tree line or
wood's edge (for the whoop, a building's side too) to skim is a node. Two nodes are linked when they're a sensible distance apart and the
air between them is clear at low height (the 1 m height grid says nothing taller than ~3 m is in the
way), flying straight or with one bend round whatever's in the way. From each node a small beam search
(BEAM runs at a time) walks the links, preferring good obstacles, a change of move and a smooth heading,
and keeps the best run. A
spot's line score is the best run that starts in it.

Lines stay off people's homes and gardens, car parks, school and hospital grounds, playgrounds, roads,
working railways and power lines, and the 5 inch keeps clear of buildings altogether. A viaduct's
arches are obstacles too: LiDAR only sees the deck, so where the deck stands high above the ground
there's an arch every few metres to fly through, and a run can weave from one arch to the next under
the deck.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from .rasterize import KEEP_OFF

# Node kinds and what each is worth in a run.
GAP, LONE, DIVE, SKIM, ARCH = 0, 1, 2, 3, 4
KIND_NAME = {GAP: "gap", LONE: "orbit", DIVE: "dive", SKIM: "skim", ARCH: "arch"}
VALUE = {GAP: 1.0, LONE: 0.65, DIVE: 1.0, SKIM: 0.35, ARCH: 1.2}

CLEAR_H = 3.0       # flying low between obstacles: anything taller than this blocks a link
END_SKIP = 6.0      # metres at each end of a link that belong to a gap or tree line (trees use their crown)
SKIM_STEP = 25.0    # one skim node per this many metres of tree line
DIVE_H = 18.0       # a lone tree or pillar this tall is a dive target too
MAX_TURN = 115.0    # degrees: sharper than this and it's not a flowing line
MAX_NODES = 12
ARCH_MIN_H = 8.0    # a viaduct deck this high above the ground has arches you can fly through
ARCH_STEP = 15.0    # one arch node per this many metres of deck
ARCH_R = 8.0        # metres round an arch node that are the viaduct itself
ARCH_W = 8.0        # assumed arch opening width (m), matching features.ARCH_W
WEAVE_MAX = 1.6 * ARCH_STEP  # arches this close are side by side: a run weaves from one to the next
WEAVE_ROOM = 4.0    # ...if there are this many metres of open air beside the deck, both sides, to turn in
MAX_ARCHES = 4      # ...for this many, so a long viaduct doesn't swamp every other line
MAX_SKIMS = 2       # at most this many skims per line (never two in a row, each on a distinct edge)
BENDS = (0.25, -0.25, 0.4, -0.4)  # where a link that can't fly straight may bend: off its midpoint, by this
                                  # share of its length either side (at 0.4 it's 28% longer)
BEND_COST = 0.85    # a bend in the way there costs a little against flying straight
TAKEOFF_MIN = 8.0   # metres from the take-off to the first move's obstacle: not on top of it...
TAKEOFF_MAX = 90.0  # ...and close enough to see it
PREFER_M = 40.0     # ...though one this much further off wins if it's on public ground (a park, a common, a beach)
                    # rather than a field or land nobody's mapped: off those you need the landowner's OK

# Node columns past the first five (row, col, kind, quality, radius). Arrays with only five still work.
AXR, AXC = 5, 6     # a gap's or arch's through axis as a (row, col) unit vector; 0, 0 for none
NH = 7              # height: a gap's opening, a tree's crown top, an arch's deck (m)
NW = 8              # a gap's or arch's width, a tree's crown area (m / m^2)
NGT = 9             # index into GTYPES (-1: not a gap)
NROOM = 10          # a gap's open run on each side along its axis, or a lone tree's clear radius (m)
NCOMP = 11          # connected edge component id for SKIM nodes (> 0; 0 when unknown/legacy)
NCOL = 12
GTYPES = ("hedge", "tree_line", "tree_pair", "wall", "building", "arch", "mixed")
TECH_TRICKS = frozenset(("gap", "gap_spin", "weave", "power_loop", "split_s"))  # tricks technical style seeks
FALLBACK_LINK = {"line5": 120.0, "linew": 85.0}  # wider link reach used only when normal links yield no line
TREE_PAIR_Q = 0.6   # two trees with a gap between them are worth less than a gap in a hedge or wall
LEAD = 8.0          # straight entry/exit leg (m) along a gap's or arch's through axis (clipped to open_run)
AXIS_MAX = 45.0     # degrees: preferred takeoff cone on the entry side of a starting gap
AXIS_FREE = 20.0    # kept for legacy axis_factor callers

# Tricks (contract v2): what the pilot does at each move, and how hard it is.
TRICK_NAME = {"gap": "Gap", "gap_spin": "Gap + yaw spin", "orbit": "Orbit", "power_loop": "Power loop",
              "split_s": "Split-S", "dive": "Dive", "skim": "Proximity skim", "arch": "Arch", "weave": "Arch weave"}
SPIN_MIN_W = 6.0        # a gap this wide...
SPIN_ROOM = 10.0        # ...with this much open run each side takes a yaw spin (technical)
ORBIT_H = 6.0           # minimum lone tree height for an orbit (contract v2)
POWER_LOOP_H = 12.0     # a lone tree this tall...
POWER_LOOP_CLEAR = 10.0 # ...with nothing tall this close round it takes a power loop
SKIM_RUN = 20.0         # metres of edge a skim flies along
SKIM_OFF = 2.0          # metres off the edge it flies (beginners: SKIM_OFF_EASY)
SKIM_OFF_EASY = 4.0
SKIM_WIN = 12           # radius (m) round the nearest edge pixel read for the edge's principal direction
SKIM_EIG_RATIO = 1.5    # min major/minor edge-PCA eigenvalue ratio (rejects isotropic blobs)
SKIM_EDGE_BAND = 2.5    # metres from the outer face plane counted as that skim edge
SKIM_EDGE_GAP = 3.0     # largest break along the edge (m) before splitting contiguous runs


@dataclass(frozen=True)
class Lane:
    """A wall skimmed from the open beside it: `near`..`far` m off it, where it stands `wall` m or taller, with
    open air `room` m from it close by (along a field or a square, not down a ride through a wood or an alley)."""
    near: float
    far: float
    wall: float
    room: float
    r: float                 # metres round a lane node a link may skip: it's in the open, not on the wall
    buildings: bool = False  # a building's side too, not just the edge of a wood


WOOD_EDGE = Lane(near=3.5, far=6.0, wall=6.0, room=12.0, r=2.0)
WALLS = Lane(near=2.5, far=4.5, wall=6.0, room=8.0, r=1.5, buildings=True)  # a whoop's: closer in, and architecture


@dataclass(frozen=True)
class Style:
    min_link: float
    max_link: float
    gap_max_w: float
    corridor: int      # metres of clear air across the flight path (a quad plus margin)
    bld_clear: float   # metres a line keeps from any building (0: the whoop flies round architecture)
    road_clear: float  # ...and from a road, where the cars are
    lane: Lane | None = None  # walls it skims besides tree lines
    gap_spin: bool = True     # 5" freestyle yaw-spins through wide open gaps; a whoop flies them straight


FREESTYLE = Style(min_link=10.0, max_link=70.0, gap_max_w=12.0, corridor=3, bld_clear=12.0, road_clear=6.0,
                  lane=WOOD_EDGE, gap_spin=True)
WHOOP = Style(min_link=5.0, max_link=50.0, gap_max_w=8.0, corridor=3, bld_clear=0.0, road_clear=3.0, lane=WALLS,
              gap_spin=False)


@dataclass(frozen=True)
class RunStyle:
    """How a run is flown: what each move is worth and the limits (the vehicle is Style, this is the pilot)."""
    name: str
    value: dict          # node kind -> worth in a run
    max_turn: float      # degrees
    max_diff: int        # hardest trick allowed (1..3)
    min_gap_w: float     # narrowest gap flown (m)
    min_link: float = 0.0  # shortest link flown (m), on top of the vehicle's
    turn_pen: float = 0.3  # share of edge value lost at max_turn (higher = stronger preference for smooth lines)


TECHNICAL = RunStyle("technical", dict(VALUE), MAX_TURN, 3, 0.0)  # seeks gaps, gap_spin, weave, power_loop, split_s
FLOWY = RunStyle("flowy", {GAP: 0.65, LONE: 1.0, DIVE: 1.1, SKIM: 0.39, ARCH: 0.55}, 70.0, 2, 4.0, turn_pen=0.55)
BEGINNER = RunStyle("beginner", {GAP: 0.8, LONE: 0.9, DIVE: 0.7, SKIM: 0.45, ARCH: 0.0}, 60.0, 1, 5.0, 15.0,
                    turn_pen=0.45)
RUN_STYLES = (TECHNICAL, FLOWY, BEGINNER)


def keep_out(land: np.ndarray | None, d_bld: np.ndarray | None, d_road: np.ndarray | None, style: Style) -> np.ndarray | None:
    """Pixels a line can't use: homes and gardens, car parks, school and hospital grounds, working railways,
    playgrounds and power lines (rasterize.KEEP_OFF), near a road, and for the 5 inch near any building.
    d_bld / d_road are metres to the nearest building / road pixel (None: there's none)."""
    out = None
    for m in (np.isin(land, KEEP_OFF) if land is not None else None,
              d_road <= style.road_clear if d_road is not None else None,
              d_bld <= style.bld_clear if d_bld is not None and style.bld_clear > 0 else None):
        if m is not None:
            out = m if out is None else out | m
    return out


def arches(deck: np.ndarray, ohm: np.ndarray) -> list[tuple]:
    """Arch positions under a viaduct deck: (row, col, deck height) every ARCH_STEP metres where the deck
    is ARCH_MIN_H or more above the ground."""
    high = deck & (ohm >= ARCH_MIN_H)
    if not high.any():
        return []
    # middle of the deck first, then keep any point ARCH_STEP from those already kept
    mid = ndimage.distance_transform_edt(deck)
    rr, cc = np.nonzero(high)
    out: list[tuple] = []
    for i in np.argsort(-mid[rr, cc], kind="stable"):
        r, c = rr[i], cc[i]
        if all((r - a) ** 2 + (c - b) ** 2 >= ARCH_STEP ** 2 for a, b, _ in out):
            out.append((float(r), float(c), float(ohm[r, c])))
    return out


def arch_axis(deck: np.ndarray, r: float, c: float, reach: int = 12) -> tuple[float, float]:
    """The way through an arch at (r, c): across the deck, its narrow direction there, as a (row, col) unit
    vector (the minor axis of the deck pixels within `reach` m)."""
    r0, c0 = max(int(r) - reach, 0), max(int(c) - reach, 0)
    rr, cc = np.nonzero(deck[r0:int(r) + reach + 1, c0:int(c) + reach + 1])
    if len(rr) < 3:
        return 1.0, 0.0
    _, vec = np.linalg.eigh(np.cov(np.stack([rr, cc]).astype(float)))
    return float(vec[0, 0]), float(vec[1, 0])  # eigh sorts ascending: column 0 is the narrow way


def lane_mask(lane: Lane, dt_tall: np.ndarray, wall_h: np.ndarray, open_: np.ndarray) -> np.ndarray:
    """Where to skim a wall from: open ground `lane.near`..`lane.far` m off it, beside a field or a square
    rather than in a ride through a wood. `dt_tall` is metres to the nearest tall pixel and `wall_h` that
    pixel's height when it's a wall this lane skims (0 otherwise, and for a tree line, whose skim nodes sit
    on the belt itself)."""
    room = ndimage.maximum_filter(dt_tall, size=int(2 * lane.room + 1)) >= lane.room
    return open_ & (dt_tall >= lane.near) & (dt_tall <= lane.far) & (wall_h >= lane.wall) & room


def _thin(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """One pixel of `mask` per SKIM_STEP square, so a long edge gives a chain of skim nodes."""
    rr, cc = np.nonzero(mask)
    key = (rr // SKIM_STEP).astype(np.int64) * 100000 + (cc // SKIM_STEP).astype(np.int64)
    _, first = np.unique(key, return_index=True)
    return rr[first], cc[first]


def _edge_components(mask: np.ndarray, offset: int = 0, bridge: bool = False,
                     min_span: float = 0.0) -> tuple[np.ndarray, int]:
    """Connected component ids (offset + 1 .. offset + n) for a skim edge/lane mask; with `bridge`, bridges
    1-2 m speckle breaks along a 1 px tree line without merging separate edges. Components whose bounding box
    is shorter than `min_span` m (e.g. a ring round a lone tree or shed) are dropped (label 0)."""
    if not mask.any():
        return np.zeros(mask.shape, dtype=np.int32), offset
    src = ndimage.binary_dilation(mask, structure=np.ones((3, 3))) if bridge else mask
    lab, n = ndimage.label(src, structure=np.ones((3, 3)))
    if min_span > 0 and n:
        keep = np.zeros(n + 1, dtype=bool)
        for i, sl in enumerate(ndimage.find_objects(lab), start=1):
            if sl is not None and max(sl[0].stop - sl[0].start, sl[1].stop - sl[1].start) >= min_span:
                keep[i] = True
        lab = np.where(keep[lab], lab, 0)
    return np.where(mask & (lab > 0), lab + offset, 0), offset + n


def _row(r, c, kind, q, rad, axis=(0.0, 0.0), h=0.0, w=0.0, gt=-1, room=0.0, comp=0) -> tuple:
    return (float(r), float(c), kind, float(q), float(rad), float(axis[0]), float(axis[1]), float(h), float(w),
            float(gt), float(room), float(comp))


def nodes_from(gaps: list[tuple], lone: list[tuple], treeline: np.ndarray, style: Style,
               blocked: np.ndarray | None = None, arch: list[tuple] = (),
               lane: tuple[np.ndarray, np.ndarray] | None = None) -> np.ndarray:
    """(N, NCOL) array: row, col, kind, quality (0..1), radius (m around it that's the obstacle itself), then
    the axis, height, width, gap type, room and edge component id (see AXR..NCOMP), in tile pixels (1 m).
    Nothing inside `blocked`. `lane` is (lane_mask, wall heights) for a style that skims walls. A gap is
    (r, c, width, flank, area, through, tree share[, ux, uy, gtype, opening h, open run]) with the axis in
    BNG (x east, y north); a lone tree (r, c, h, area[, clear radius]); an arch (r, c, deck h[, axis row,
    axis col])."""
    out = []
    for g in gaps:
        r, c, w, f, _a, th, _tf = g[:7]
        if not (th and w <= style.gap_max_w):
            continue
        q = float(np.clip((f - 4) / 8, 0.2, 1.0))
        axis, gt, h, room = (0.0, 0.0), -1, f, 0.0
        if len(g) >= 12:
            axis = (-g[8], g[7])  # BNG (ux, uy) -> (row, col)
            gt = GTYPES.index(g[9]) if g[9] in GTYPES else -1
            h, room = g[10], g[11]
            if g[9] == "tree_pair":
                q *= TREE_PAIR_Q
        out.append(_row(r, c, GAP, q, END_SKIP, axis, h, w, gt, room))
    lone_rings = []
    for o in lone:
        r, c, h, a = o[:4]
        rad_crown = float(np.sqrt(a / np.pi))
        crown = rad_crown + style.corridor / 2 + 1.0
        lone_rings.append((r, c, rad_crown))
        out.append(_row(r, c, DIVE if h >= DIVE_H else LONE, np.clip((h - 4) / 10, 0.2, 1.0), max(crown, END_SKIP),
                        h=h, w=a, room=o[4] if len(o) > 4 else 0.0))
    tl_lab, next_comp = _edge_components(treeline, 0, bridge=True)
    out.extend(_row(r, c, SKIM, 1.0, END_SKIP, comp=int(tl_lab[r, c])) for r, c in zip(*_thin(treeline)))
    if lane is not None and style.lane:
        ln_lab, _ = _edge_components(lane[0], next_comp, bridge=False, min_span=SKIM_RUN)
        rr, cc = _thin(ln_lab > 0)
        q = np.clip((lane[1][rr, cc] - 4) / 8, 0.2, 1.0)  # a taller wall is a better skim
        for r, c, v in zip(rr, cc, q):
            # A lone tree has 10 m clear air round its crown, so any lane pixel hugging it is the tree itself.
            if any((r - lr) ** 2 + (c - lc) ** 2 <= (lrad + style.lane.far + 1.5) ** 2
                   for lr, lc, lrad in lone_rings):
                continue
            out.append(_row(r, c, SKIM, v, style.lane.r, h=lane[1][r, c], comp=int(ln_lab[r, c])))
    for a in arch:
        r, c, h = a[:3]
        axis = (a[3], a[4]) if len(a) >= 5 else (0.0, 0.0)
        out.append(_row(r, c, ARCH, np.clip((h - 4) / 12, 0.3, 1.0), ARCH_R, axis, h, ARCH_W,
                        GTYPES.index("arch"), ARCH_R))
    nodes = np.array(out, dtype="float64").reshape(-1, NCOL)
    if blocked is not None and len(nodes):
        ri = np.clip(np.rint(nodes[:, 0]).astype(int), 0, blocked.shape[0] - 1)
        ci = np.clip(np.rint(nodes[:, 1]).astype(int), 0, blocked.shape[1] - 1)
        nodes = nodes[~blocked[ri, ci]]
    return nodes


def axis_cos(nodes: np.ndarray, idx: np.ndarray, d: np.ndarray) -> np.ndarray:
    """|cos| of the angle between each leg direction `d` (rows of (row, col), any length) and the through axis
    of node idx; 1 where the node is not a gap or has no axis."""
    out = np.ones(len(idx))
    if nodes.shape[1] <= AXC or not len(idx):
        return out
    ax = nodes[idx][:, AXR:AXC + 1]
    has = (nodes[idx, 2] == GAP) & (np.abs(ax).sum(axis=1) > 0)
    n = np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)
    out[has] = np.abs((ax[has] * d[has]).sum(axis=1)) / n[has]
    return out


def axis_factor(cos: float) -> float:
    """What a link keeps of its value for meeting a gap at this |cos| to its axis: all of it within AXIS_FREE,
    the cosine up to AXIS_MAX, nothing past that."""
    if cos >= np.cos(np.radians(AXIS_FREE)):
        return 1.0
    return float(cos) if cos >= np.cos(np.radians(AXIS_MAX)) - 1e-9 else 0.0



def room_to_weave(p: np.ndarray, q: np.ndarray, ohm: np.ndarray, deck: np.ndarray | None,
                  blocked: np.ndarray | None) -> bool:
    """Is there open air beside the deck, on both sides, between the arches at p and q (row, col)? A weave
    goes out through one arch, turns round the pier and comes back through the next, a third of the way up
    the arches, so anything lower than that doesn't matter but trees crowding the viaduct do."""
    h, w = ohm.shape
    at = lambda xy: (min(max(int(round(xy[0])), 0), h - 1), min(max(int(round(xy[1])), 0), w - 1))
    fly_h = max(CLEAR_H, 0.4 * min(ohm[at(p)], ohm[at(q)]))
    u = (q - p) / max(float(np.hypot(*(q - p))), 1e-6)
    m, n = (p + q) / 2, np.array([-u[1], u[0]])
    for side in (1, -1):
        for s in np.arange(ARCH_R, ARCH_R + WEAVE_ROOM + 1):
            rc = at(m + side * s * n)
            if deck is not None and deck[rc]:
                continue  # still under the deck
            if ohm[rc] >= fly_h or (blocked is not None and blocked[rc]):
                return False
    return True


def _clear(ohm: np.ndarray, a: np.ndarray, b: np.ndarray, ra: np.ndarray, rb: np.ndarray,
           max_len: float) -> np.ndarray:
    """For each segment a -> b (rows of (row, col)), is nothing CLEAR_H or taller on it, sampled every metre
    and skipping ra / rb metres at the ends (the obstacles themselves)?"""
    d = np.hypot(*(b - a).T)
    steps = np.arange(0.0, max_len + 1.0)
    t = steps[None, :] / np.maximum(d, 1e-6)[:, None]
    inside = (steps[None, :] >= ra[:, None]) & (steps[None, :] <= d[:, None] - rb[:, None])
    h, w = ohm.shape
    ri = np.clip(np.rint(a[:, :1] + t * (b[:, :1] - a[:, :1])).astype(int), 0, h - 1)
    ci = np.clip(np.rint(a[:, 1:2] + t * (b[:, 1:2] - a[:, 1:2])).astype(int), 0, w - 1)
    return ~((ohm[ri, ci] >= CLEAR_H) & inside).any(axis=1)


def _off(blocked: np.ndarray, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """For each segment a -> b, does it keep off `blocked` ground all the way, sampled every half metre? Unlike
    the heights nothing is skipped at the ends: a link may leave the tree line it skims, but not over the
    school field beside it."""
    if not len(a):
        return np.ones(0, bool)
    t = np.linspace(0.0, 1.0, int(2 * np.hypot(*(b - a).T).max()) + 2)
    h, w = blocked.shape
    ri = np.clip(np.rint(a[:, :1] + t * (b[:, :1] - a[:, :1])).astype(int), 0, h - 1)
    ci = np.clip(np.rint(a[:, 1:2] + t * (b[:, 1:2] - a[:, 1:2])).astype(int), 0, w - 1)
    return ~blocked[ri, ci].any(axis=1)


class _Links(list):
    """Adjacency list (list[list[int]]) carrying valid gap/arch port combos per undirected pair (i < j):
    ports[(i, j)] maps (p_i, p_j) -> bend waypoint (r, c) or None, where p_k in {-1, 0, +1} is the side of
    node k's axis used by the link (exit sign when leaving k, negated entry sign when entering k)."""
    def __init__(self, items: list[list[int]], ports: dict):
        super().__init__(items)
        self.ports = ports


def _node_axes(nodes: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Per-node (has_axis, unit axis (row, col), lead length m) for GAP and ARCH nodes with a through axis."""
    n = len(nodes)
    has = np.zeros(n, dtype=bool)
    ax = np.zeros((n, 2), dtype=float)
    lead = np.zeros(n, dtype=float)
    if not n or nodes.shape[1] <= AXC:
        return has, ax, lead
    raw = nodes[:, AXR:AXC + 1]
    norm = np.hypot(raw[:, 0], raw[:, 1])
    has = np.isin(nodes[:, 2], (GAP, ARCH)) & (norm > 1e-9)
    ax[has] = raw[has] / norm[has, None]
    if nodes.shape[1] > NROOM:
        room = nodes[has, NROOM]
        lead[has] = np.where(room > 0, np.minimum(LEAD, room), LEAD)
    else:
        lead[has] = LEAD
    return has, ax, lead


def _node_axis_one(node: np.ndarray) -> tuple[np.ndarray, float]:
    """Single-node (unit axis (row, col), lead m), or ((0, 0), 0.0) when the node has no gap/arch axis."""
    if len(node) <= AXC or int(node[2]) not in (GAP, ARCH):
        return np.zeros(2, dtype=float), 0.0
    ar, ac = float(node[AXR]), float(node[AXC])
    norm = float(np.hypot(ar, ac))
    if norm <= 1e-9:
        return np.zeros(2, dtype=float), 0.0
    room = float(node[NROOM]) if len(node) > NROOM else 0.0
    return np.array([ar / norm, ac / norm], dtype=float), (min(LEAD, room) if room > 0 else LEAD)


def _port_endpoints_vec(ci: np.ndarray, cj: np.ndarray, vi: np.ndarray, vj: np.ndarray,
                        li: np.ndarray, lj: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Offset link endpoints P (at ci + li*vi) and Q (at cj + lj*vj), symmetrically clipped along ci->cj
    only when both leads would meet or overshoot each other (guarantees (Q - P) . u >= 1 m)."""
    diff = cj - ci
    dc = np.hypot(diff[:, 0], diff[:, 1])
    u = diff / np.maximum(dc, 1e-9)[:, None]
    proj = (vi * u).sum(axis=1) * li - (vj * u).sum(axis=1) * lj
    scale = np.where(proj > dc - 1.0, np.maximum(dc - 1.0, 0.0) / np.maximum(proj, 1e-9), 1.0)
    li_e, lj_e = li * scale, lj * scale
    return ci + li_e[:, None] * vi, cj + lj_e[:, None] * vj, li_e, lj_e


def _port_endpoints(ci: np.ndarray, cj: np.ndarray, vi: np.ndarray, vj: np.ndarray,
                    li: float, lj: float) -> tuple[np.ndarray, np.ndarray, float, float]:
    """Scalar version of _port_endpoints_vec for one directed link i -> j."""
    diff = cj - ci
    dc = float(np.hypot(diff[0], diff[1]))
    u = diff / max(dc, 1e-9)
    proj = float(vi @ u) * li - float(vj @ u) * lj
    scale = max(dc - 1.0, 0.0) / max(proj, 1e-9) if proj > dc - 1.0 else 1.0
    li_e, lj_e = li * scale, lj * scale
    return ci + li_e * vi, cj + lj_e * vj, li_e, lj_e


def links(nodes: np.ndarray, ohm: np.ndarray, style: Style, blocked: np.ndarray | None = None,
          deck: np.ndarray | None = None, via: dict | None = None) -> list[list[int]]:
    """Neighbour lists: pairs within range with clear air between them, and not over `blocked` ground.
    GAP and ARCH nodes with a through axis connect from their offset exit/entry legs (LEAD m along the axis,
    clipped to open_run) with turn <= MAX_TURN. `deck` is the viaduct decks, where arches are. Pass a dict as
    `via` and a pair that can't fly straight may link with one bend round what's in the way (BENDS):
    via[(i, j)], i < j, is where it bends."""
    n = len(nodes)
    nb: list[list[int]] = [[] for _ in range(n)]
    ports: dict[tuple[int, int], dict[tuple[int, int], tuple[float, float] | None]] = {}
    if n < 2:
        return _Links(nb, ports)
    has_ax, ax, lead = _node_axes(nodes)
    pairs = cKDTree(nodes[:, :2]).query_pairs(style.max_link, output_type="ndarray")
    if not len(pairs):
        return _Links(nb, ports)
    a, b = nodes[pairs[:, 0], :2], nodes[pairs[:, 1], :2]
    d = np.hypot(*(b - a).T)
    # Two arches of one viaduct sit side by side under the deck: neighbours link when there's room beside
    # the deck to weave between them (out through one arch, round the pier, back through the next), and
    # arches further apart don't link at all.
    both = (nodes[pairs[:, 0], 2] == ARCH) & (nodes[pairs[:, 1], 2] == ARCH)
    for i, j in pairs[both & (d <= WEAVE_MAX)]:
        if room_to_weave(nodes[i, :2], nodes[j, :2], ohm, deck, blocked):
            ii_, jj_ = int(i), int(j)
            nb[ii_].append(jj_)
            nb[jj_].append(ii_)
            if has_ax[ii_] and has_ax[jj_]:
                same = 1 if float(ax[ii_] @ ax[jj_]) >= 0 else -1
                ports[(ii_, jj_)] = {(1, same): None, (-1, -same): None}
            elif has_ax[ii_]:
                ports[(ii_, jj_)] = {(1, 0): None, (-1, 0): None}
            elif has_ax[jj_]:
                ports[(ii_, jj_)] = {(0, 1): None, (0, -1): None}
            else:
                ports[(ii_, jj_)] = {(0, 0): None}
    keep = (d >= style.min_link) & ~both
    pairs = pairs[keep]
    if not len(pairs):
        return _Links(nb, ports)
    h, w_img = ohm.shape
    # Check each axis node's +1 / -1 lead leg stays inside the tile and off blocked ground.
    lead_ok = np.ones((n, 2), dtype=bool)  # col 0 -> side -1, col 1 -> side +1
    ax_idx = np.flatnonzero(has_ax)
    if len(ax_idx):
        for s_col, s in ((0, -1.0), (1, 1.0)):
            end = nodes[ax_idx, :2] + (s * lead[ax_idx])[:, None] * ax[ax_idx]
            inb = (end[:, 0] >= 0) & (end[:, 0] <= h - 1) & (end[:, 1] >= 0) & (end[:, 1] <= w_img - 1)
            if blocked is not None and inb.any():
                k = np.flatnonzero(inb)
                inb[k] = _off(blocked, nodes[ax_idx[k], :2], end[k])
            lead_ok[ax_idx, s_col] = inb
    # Expand each candidate pair into its port combinations (1, 2 or 4 depending on whether endpoints have axes).
    hi, hj = has_ax[pairs[:, 0]], has_ax[pairs[:, 1]]
    parts = []
    for mi, mj, combos in (
        (~hi & ~hj, None, ((0, 0),)),
        (hi & ~hj, None, ((1, 0), (-1, 0))),
        (~hi & hj, None, ((0, 1), (0, -1))),
        (hi & hj, None, ((1, 1), (1, -1), (-1, 1), (-1, -1))),
    ):
        idx = np.flatnonzero(mi)
        if not len(idx):
            continue
        for pi_v, pj_v in combos:
            parts.append((idx, np.full(len(idx), pi_v, dtype=np.int8), np.full(len(idx), pj_v, dtype=np.int8)))
    if not parts:
        return _Links(nb, ports)
    pidx = np.concatenate([p[0] for p in parts])
    pi = np.concatenate([p[1] for p in parts])
    pj = np.concatenate([p[2] for p in parts])
    ii, jj = pairs[pidx, 0], pairs[pidx, 1]
    side_ok = np.where(pi == 0, True, lead_ok[ii, np.where(pi > 0, 1, 0)]) & np.where(
        pj == 0, True, lead_ok[jj, np.where(pj > 0, 1, 0)]
    )
    if not side_ok.any():
        return _Links(nb, ports)
    ii, jj, pi, pj = ii[side_ok], jj[side_ok], pi[side_ok], pj[side_ok]
    vi = pi[:, None].astype(float) * ax[ii]
    vj = pj[:, None].astype(float) * ax[jj]
    li = np.where(pi != 0, lead[ii], 0.0)
    lj = np.where(pj != 0, lead[jj], 0.0)
    P, Q, _, _ = _port_endpoints_vec(nodes[ii, :2], nodes[jj, :2], vi, vj, li, lj)
    # Turn between each gap/arch axis and the link segment from X (or into E) must be <= MAX_TURN.
    lim = np.cos(np.radians(MAX_TURN)) - 1e-9
    def _aim(da: np.ndarray, db: np.ndarray) -> np.ndarray:
        na = np.maximum(np.hypot(da[:, 0], da[:, 1]), 1e-9)
        nb_ = np.maximum(np.hypot(db[:, 0], db[:, 1]), 1e-9)
        ci_ = np.where(pi != 0, (vi * da).sum(axis=1) / na, 1.0)
        cj_ = np.where(pj != 0, -(vj * db).sum(axis=1) / nb_, 1.0)
        return (ci_ >= lim) & (cj_ >= lim)
    dv = Q - P
    d_pq = np.hypot(dv[:, 0], dv[:, 1])
    aligned = _aim(dv, dv)
    if not aligned.any():
        return _Links(nb, ports)
    # Sample every metre along each link, skipping non-offset obstacle radii, across the corridor.
    if blocked is not None:
        ohm = np.where(blocked, np.float32(99), ohm)
    ohm = ndimage.maximum_filter(ohm, size=style.corridor)
    ra = np.where(pi != 0, 0.0, nodes[ii, 4])
    rb = np.where(pj != 0, 0.0, nodes[jj, 4])
    ok = aligned.copy()
    max_seg = float(np.ceil(d_pq[ok].max()))
    ok[ok] = _clear(ohm, P[ok], Q[ok], ra[ok], rb[ok], max_seg)
    if blocked is not None and ok.any():
        k = np.flatnonzero(ok)
        ok[k] = _off(blocked, P[k], Q[k])
    for i_, j_, pi_, pj_ in zip(ii[ok], jj[ok], pi[ok], pj[ok]):
        ports.setdefault((int(i_), int(j_)), {})[(int(pi_), int(pj_))] = None
    if via is not None:
        # Aligned offset pairs blocked straight ahead may bend once off their midpoint when both bend legs
        # stay clear, off blocked ground, and within MAX_TURN of any gap/arch axis.
        u = dv / np.maximum(d_pq, 1e-9)[:, None]
        normal = np.stack([-u[:, 1], u[:, 0]], axis=1)
        left = aligned & ~ok
        zero = np.zeros(len(ii))
        for f in BENDS:
            if not left.any():
                break
            w = (P + Q) / 2 + f * d_pq[:, None] * normal
            inside = (w[:, 0] >= 0) & (w[:, 0] <= h - 1) & (w[:, 1] >= 0) & (w[:, 1] <= w_img - 1)
            k = np.flatnonzero(left & inside & _aim(w - P, Q - w))
            if not len(k):
                continue
            lw = max(float(np.ceil(np.hypot(*(w[k] - P[k]).T).max())),
                     float(np.ceil(np.hypot(*(Q[k] - w[k]).T).max())))
            bent = _clear(ohm, P[k], w[k], ra[k], zero[k], lw) & _clear(ohm, w[k], Q[k], zero[k], rb[k], lw)
            if blocked is not None and bent.any():
                j_ = np.flatnonzero(bent)
                bent[j_] = _off(blocked, P[k[j_]], w[k[j_]]) & _off(blocked, w[k[j_]], Q[k[j_]])
            for i_, j_, pi_, pj_, wp in zip(ii[k[bent]], jj[k[bent]], pi[k[bent]], pj[k[bent]], w[k[bent]]):
                ports.setdefault((int(i_), int(j_)), {})[(int(pi_), int(pj_))] = (float(wp[0]), float(wp[1]))
            ok[k[bent]] = True
            left[k[bent]] = False
    seen_pairs = {(int(i), int(j)) for i in range(n) for j in nb[i] if i < j}
    for (i_, j_), pmap in ports.items():
        if (i_, j_) not in seen_pairs:
            nb[i_].append(j_)
            nb[j_].append(i_)
        if via is not None and all(wp is not None for wp in pmap.values()):
            via[(i_, j_)] = next(iter(pmap.values()))
    return _Links(nb, ports)


def _heading(frm: np.ndarray, to: np.ndarray) -> float:
    dv = to - frm
    return float(np.degrees(np.arctan2(dv[1], -dv[0])))


def _heading_vec(dv: np.ndarray) -> float:
    return float(np.degrees(np.arctan2(dv[1], -dv[0])))


def _angle_diff(a: float, b: float) -> float:
    return abs((a - b + 180.0) % 360.0 - 180.0)


def _legs(nodes: np.ndarray, i: int, j: int, via: dict | None,
          pi: int = 0, pj: int = 0, wp: tuple[float, float] | None = None) -> list[np.ndarray]:
    """The points flown from node i to node j (including offset exit/entry points and any bend)."""
    ci, cj = nodes[i, :2], nodes[j, :2]
    if wp is None and via:
        wp = via.get((min(i, j), max(i, j)))
    if pi or pj:
        axi, li = _node_axis_one(nodes[i])
        axj, lj = _node_axis_one(nodes[j])
        vi = float(pi) * axi if pi else np.zeros(2)
        vj = float(pj) * axj if pj else np.zeros(2)
        P, Q, li_e, lj_e = _port_endpoints(ci, cj, vi, vj, li if pi else 0.0, lj if pj else 0.0)
        pts = [ci]
        if li_e > 1e-6:
            pts.append(P)
        if wp is not None:
            pts.append(np.asarray(wp, float))
        if lj_e > 1e-6:
            pts.append(Q)
        pts.append(cj)
        return pts
    return [ci, cj] if wp is None else [ci, np.asarray(wp, float), cj]


BEAM = 4  # runs kept at each step of the search from a node (1 = the old greedy walk)


def trick_of(node: np.ndarray, style: RunStyle = TECHNICAL, weave: bool = False,
             gap_spin: bool = True) -> tuple[str | None, int]:
    """The trick flown at a node in this style and its difficulty (contract v2), or (None, 0) when the node
    doesn't qualify for a trick (e.g. lone tree < ORBIT_H). `weave`: an arch with another arch next to it in
    the run, flown in and out under the deck. `gap_spin`: 5" freestyle only (False for whoop)."""
    col = lambda k, default=0.0: float(node[k]) if len(node) > k else default
    kind = int(node[2])
    if kind == ARCH:
        return ("weave", 3) if weave else ("arch", 2)
    if kind == GAP:
        w = col(NW, 99.0)
        if gap_spin and style.name == "technical" and w >= SPIN_MIN_W and col(NROOM) >= SPIN_ROOM:
            return "gap_spin", 3
        return "gap", 1 if w >= 5 else 2 if w >= 3 else 3
    if kind in (LONE, DIVE):
        h = col(NH, DIVE_H if kind == DIVE else ORBIT_H)
        if h < ORBIT_H:
            return None, 0
        if style.name == "technical":
            if h >= DIVE_H:
                return "split_s", 2
            if h >= POWER_LOOP_H and col(NROOM) >= POWER_LOOP_CLEAR:
                return "power_loop", 2
            return "orbit", 1
        return ("dive", 1) if h >= DIVE_H else ("orbit", 1)
    return "skim", 1 if style.name == "beginner" else 2


def allowed(nodes: np.ndarray, style: RunStyle = TECHNICAL, gap_spin: bool = True) -> np.ndarray:
    """Which nodes a run in this style may fly: worth something to it, qualifies for a trick no harder than
    it takes, gaps no narrower than it flies."""
    if not len(nodes):
        return np.zeros(0, bool)
    ok = np.array([
        style.value.get(int(nd[2]), 0.0) > 0
        and (tr := trick_of(nd, style, gap_spin=gap_spin))[0] is not None
        and tr[1] <= style.max_diff
        for nd in nodes
    ], dtype=bool)
    if nodes.shape[1] > NW:
        ok &= ~((nodes[:, 2] == GAP) & (nodes[:, NW] < style.min_gap_w))
    return ok


def has_tech_trick(nodes: np.ndarray, path: list[int], gap_spin: bool = True) -> bool:
    """Does `path` contain at least one technical trick (gap, gap_spin, weave, power_loop, split_s)?"""
    n = len(path)
    for k, j in enumerate(path):
        nd = nodes[j]
        weave = int(nd[2]) == ARCH and (
            (k > 0 and int(nodes[path[k - 1], 2]) == ARCH)
            or (k + 1 < n and int(nodes[path[k + 1], 2]) == ARCH)
        )
        if trick_of(nd, TECHNICAL, weave=weave, gap_spin=gap_spin)[0] in TECH_TRICKS:
            return True
    return False


def _node_value(node: np.ndarray, style: RunStyle, gap_spin: bool = True) -> float:
    """Worth of flying `node` in `style` (technical lifts gap_spin and power_loop over plain orbits)."""
    k = int(node[2])
    base = style.value[k]
    if style.name == "technical" and len(node) > NROOM:
        tr = trick_of(node, style, gap_spin=gap_spin)[0]
        if tr == "gap_spin":
            base = 1.15
        elif tr == "power_loop":
            base = 1.0
    return float(base * node[3])


def _edge_for_port(nodes: np.ndarray, i: int, j: int, pi: int, pj: int, wp: tuple[float, float] | None,
                   style: RunStyle = TECHNICAL, gap_spin: bool = True) -> tuple:
    """Build one directed edge i -> j for port combo (pi, pj) and optional bend waypoint wp.
    Returns (out_hd, arr_hd, value, s_i, s_j, length, bend_turn, ok_turns, wp)."""
    ci, cj = nodes[i, :2], nodes[j, :2]
    axi, li = _node_axis_one(nodes[i]) if pi else (np.zeros(2), 0.0)
    axj, lj = _node_axis_one(nodes[j]) if pj else (np.zeros(2), 0.0)
    si = pi if li > 0 else 0
    sj = -pj if lj > 0 else 0
    vi = float(pi) * axi if si else np.zeros(2)
    vj = float(pj) * axj if sj else np.zeros(2)
    P, Q, li_e, lj_e = _port_endpoints(ci, cj, vi, vj, li if si else 0.0, lj if sj else 0.0)
    link_pts = [P, Q] if wp is None else [P, np.asarray(wp, float), Q]
    out_hd = _heading(link_pts[0], link_pts[1])
    in_hd = _heading(link_pts[-2], link_pts[-1])
    bend_turn = _angle_diff(in_hd, out_hd) if wp is not None else 0.0
    fi = fj = 1.0
    ok_turns = True
    if si:
        turn_i = _angle_diff(out_hd, _heading_vec(float(si) * axi))
        if turn_i > style.max_turn + 1e-9:
            ok_turns = False
            fi = 0.0
        else:
            fi = 1.0 - style.turn_pen * turn_i / style.max_turn
    arr_hd = in_hd
    if sj:
        ax_hd_j = _heading_vec(float(sj) * axj)
        turn_j = _angle_diff(ax_hd_j, in_hd)
        if turn_j > style.max_turn + 1e-9:
            ok_turns = False
            fj = 0.0
        else:
            fj = 1.0 - style.turn_pen * turn_j / style.max_turn
        arr_hd = ax_hd_j
    k = int(nodes[j, 2])
    v = _node_value(nodes[j], style, gap_spin=gap_spin) * (BEND_COST if wp is not None else 1.0)
    if k != int(nodes[i, 2]):
        v *= 1.25  # a change of move: gap, then orbit, then a skim...
    link_len = sum(float(np.hypot(*(q - p))) for p, q in zip(link_pts, link_pts[1:]))
    length = li_e + link_len + lj_e
    return (out_hd, arr_hd, float(v * fi * fj), si, sj, float(length), float(bend_turn), ok_turns, wp)


def _port_combos(nodes: np.ndarray, nb: list[list[int]] | None, via: dict | None,
                 i: int, j: int) -> list[tuple[int, int, tuple[float, float] | None]]:
    """Valid (pi, pj, wp) combos for directed link i -> j from nb.ports if present, else geometric combos."""
    ports = getattr(nb, "ports", None) if nb is not None else None
    key = (i, j) if i < j else (j, i)
    if ports is not None and key in ports:
        pmap = ports[key]
        return [(p_lo, p_hi, wp) if i < j else (p_hi, p_lo, wp) for (p_lo, p_hi), wp in pmap.items()]
    wp = via.get(key) if via else None
    _, li = _node_axis_one(nodes[i])
    _, lj = _node_axis_one(nodes[j])
    pis = (1, -1) if li > 0 else (0,)
    pjs = (1, -1) if lj > 0 else (0,)
    return [(pi, pj, wp) for pi in pis for pj in pjs]


def _edges(cache: dict, nodes: np.ndarray, nb: list[list[int]] | None, via: dict | None, i: int, j: int,
           style: RunStyle = TECHNICAL, gap_spin: bool = True) -> list[tuple]:
    """Cached candidate edge tuples for i -> j across its valid gap/arch port combos."""
    es = cache.get((i, j))
    if es is None:
        es = cache[(i, j)] = [
            _edge_for_port(nodes, i, j, pi, pj, wp, style, gap_spin=gap_spin)
            for pi, pj, wp in _port_combos(nodes, nb, via, i, j)
        ]
    return es


def _edge(cache: dict, nodes: np.ndarray, via: dict | None, i: int, j: int,
          style: RunStyle = TECHNICAL, gap_spin: bool = True) -> tuple:
    """Best single directed edge i -> j (for direct callers/tests without multi-port search)."""
    key = ("one", i, j)
    e = cache.get(key)
    if e is None:
        cands = [_edge_for_port(nodes, i, j, pi, pj, wp, style, gap_spin=gap_spin)
                 for pi, pj, wp in _port_combos(nodes, None, via, i, j)]
        e = cache[key] = max(cands, key=lambda c: (c[7], c[2]))
    return e


def _step(edge: tuple, heading: float | None, through: int = 0, style: RunStyle = TECHNICAL) -> float | None:
    """What flying this link adds after arriving on `heading` (and through the current node's gap the
    `through` way): less for a sharper turn, None past the style's max turn (at the node, at gap exit/entry,
    or at an interior bend), for a link shorter than it flies, or for leaving a gap back the way it came in."""
    out_hd, _, v = edge[:3]
    if len(edge) > 7 and not edge[7]:
        return None
    si = edge[3] if len(edge) > 3 else 0
    if through and si and si != through:
        return None
    if style.min_link and len(edge) > 5 and edge[5] < style.min_link:
        return None
    if len(edge) > 6 and edge[6] > style.max_turn + 1e-9:
        return None
    if heading is None or si:
        return v
    turn = _angle_diff(out_hd, heading)
    return None if turn > style.max_turn + 1e-9 else v * (1.0 - style.turn_pen * turn / style.max_turn)


def _variety(score: float, kinds) -> float:
    # Variety: a run of four different moves beats twelve skims along one hedge.
    return score * (1.0 + 0.15 * (len(kinds) - 1))


def _skim_comp(nodes: np.ndarray, j: int) -> int:
    return int(nodes[j, NCOMP]) if nodes.shape[1] > NCOMP else 0


def _may(nodes: np.ndarray, ok: np.ndarray, i: int, j: int, n_arch: int, style: RunStyle,
         n_skim: int = 0, skim_comps: frozenset[int] = frozenset()) -> bool:
    """May a run go on from i to j: j allowed in the style, not past MAX_ARCHES / MAX_SKIMS, never two skims
    in a row or on the same edge component, and arch-to-arch weave only where the style takes it."""
    if not ok[j]:
        return False
    kj = int(nodes[j, 2])
    if kj == ARCH and (n_arch >= MAX_ARCHES or (nodes[i, 2] == ARCH and style.max_diff < 3)):
        return False
    if kj == SKIM:
        if n_skim >= MAX_SKIMS or int(nodes[i, 2]) == SKIM:
            return False
        comp = _skim_comp(nodes, j)
        if comp > 0 and comp in skim_comps:
            return False
    return True


def greedy_run(start: int, nodes: np.ndarray, nb: list[list[int]], via: dict | None = None,
               cache: dict | None = None, style: RunStyle = TECHNICAL, ok: np.ndarray | None = None,
               gap_spin: bool = True) -> tuple[float, list[int]]:
    """Greedy walk from one node: best next obstacle by value, variety and a smooth heading. A link with a
    bend (`via`, from links) leaves along its first leg and arrives along its second."""
    cache = {} if cache is None else cache
    ok = allowed(nodes, style, gap_spin=gap_spin) if ok is None else ok
    path = [start]
    seen = {start}
    k0 = int(nodes[start, 2])
    score = _node_value(nodes[start], style, gap_spin=gap_spin)
    heading, through = None, 0
    kinds = {k0}
    n_arch = int(k0 == ARCH)
    n_skim = int(k0 == SKIM)
    c0 = _skim_comp(nodes, start) if k0 == SKIM else 0
    skim_comps: frozenset[int] = frozenset((c0,)) if c0 > 0 else frozenset()
    while len(path) < MAX_NODES:
        cur = path[-1]
        best, best_v, best_e = None, 0.0, None
        for j in nb[cur]:
            if j in seen or not _may(nodes, ok, cur, j, n_arch, style, n_skim, skim_comps):
                continue
            for e in _edges(cache, nodes, nb, via, cur, j, style, gap_spin=gap_spin):
                v = _step(e, heading, through, style)
                if v is not None and v > best_v:
                    best, best_v, best_e = j, v, e
        if best is None:
            break
        path.append(best)
        seen.add(best)
        kb = int(nodes[best, 2])
        kinds.add(kb)
        n_arch += int(kb == ARCH)
        if kb == SKIM:
            n_skim += 1
            cb = _skim_comp(nodes, best)
            if cb > 0:
                skim_comps = skim_comps | {cb}
        score += best_v
        heading, through = best_e[1], best_e[4]
    return float(_variety(score, kinds)), path


def beam_run(start: int, nodes: np.ndarray, nb: list[list[int]], via: dict | None = None, width: int = BEAM,
             cache: dict | None = None, style: RunStyle = TECHNICAL, ok: np.ndarray | None = None,
             gap_spin: bool = True) -> tuple[float, list[int]]:
    """The best run from one node by a small beam search: at each step every run kept is extended by every
    link it may fly next (same terms as the greedy walk: value, a smooth heading, a change of move, at most
    MAX_ARCHES arches, MAX_SKIMS distinct-edge non-consecutive skims and MAX_NODES nodes) and the `width`
    best so far, variety included, are kept. The greedy walk takes the best next move and can walk into a
    dead end; this keeps a few other lines going."""
    cache = {} if cache is None else cache
    ok = allowed(nodes, style, gap_spin=gap_spin) if ok is None else ok
    k0 = int(nodes[start, 2])
    s0 = _node_value(nodes[start], style, gap_spin=gap_spin)
    c0 = _skim_comp(nodes, start) if k0 == SKIM else 0
    comps0: frozenset[int] = frozenset((c0,)) if c0 > 0 else frozenset()
    # (sum of moves, path, kinds, arches, skims, skim edge comps, heading, which way through the current gap)
    beam = [(s0, (start,), frozenset((k0,)), int(k0 == ARCH), int(k0 == SKIM), comps0, None, 0)]
    best_score, best_path = _variety(s0, beam[0][2]), [start]
    for _ in range(MAX_NODES - 1):
        cand: dict = {}
        for s, path, kinds, n_arch, n_skim, skim_comps, heading, through in beam:
            cur = path[-1]
            for j in nb[cur]:
                if j in path or not _may(nodes, ok, cur, j, n_arch, style, n_skim, skim_comps):
                    continue
                k = int(nodes[j, 2])
                cj = _skim_comp(nodes, j) if k == SKIM else 0
                comps = (skim_comps | {cj}) if cj > 0 else skim_comps
                for e in _edges(cache, nodes, nb, via, cur, j, style, gap_spin=gap_spin):
                    v = _step(e, heading, through, style)
                    if v is None:
                        continue
                    st = (s + v, path + (j,), kinds | {k}, n_arch + (k == ARCH), n_skim + (k == SKIM), comps, e[1], e[4])
                    # one run per (end, nodes used, through sign): the same obstacles in another order is the same line
                    key = (j, frozenset(st[1]), e[4])
                    if key not in cand or _variety(st[0], st[2]) > _variety(cand[key][0], cand[key][2]):
                        cand[key] = st
        if not cand:
            break
        beam = sorted(cand.values(), key=lambda st: -_variety(st[0], st[2]))[:width]
        top = _variety(beam[0][0], beam[0][2])
        if top > best_score:
            best_score, best_path = top, list(beam[0][1])
    return float(best_score), best_path


def best_run(start: int, nodes: np.ndarray, nb: list[list[int]], via: dict | None = None,
             width: int = BEAM, cache: dict | None = None, style: RunStyle = TECHNICAL,
             ok: np.ndarray | None = None, gap_spin: bool = True) -> tuple[float, list[int]]:
    """The best run from one node: the beam search, or the greedy walk where that happens to do better
    (a beam can drop the greedy line), so it never scores below the old greedy walk."""
    cache = {} if cache is None else cache
    ok = allowed(nodes, style, gap_spin=gap_spin) if ok is None else ok
    g = greedy_run(start, nodes, nb, via, cache, style, ok, gap_spin=gap_spin)
    if width <= 1:
        return g
    b = beam_run(start, nodes, nb, via, width, cache, style, ok, gap_spin=gap_spin)
    return b if b[0] > g[0] else g


def all_runs(nodes: np.ndarray, nb: list[list[int]], via: dict | None = None, width: int = BEAM,
             style: RunStyle = TECHNICAL, starts=None, gap_spin: bool = True) -> tuple[np.ndarray, list[list[int]]]:
    """The best run in `style` from every node (or just from `starts`; the rest score 0). A node the style
    doesn't fly scores 0 with no run."""
    scores = np.zeros(len(nodes))
    paths: list[list[int]] = [[i] for i in range(len(nodes))]
    cache: dict = {}
    ok = allowed(nodes, style, gap_spin=gap_spin)
    for i in (range(len(nodes)) if starts is None else starts):
        if not ok[i]:
            continue
        if nb[i]:
            scores[i], paths[i] = best_run(i, nodes, nb, via, width, cache, style, ok, gap_spin=gap_spin)
        else:
            scores[i] = _node_value(nodes[i], style, gap_spin=gap_spin)
    return scores, paths


def _rc_to_bng(v) -> np.ndarray:
    return np.array([v[1], -v[0]], dtype=float)  # (row, col) direction -> (x east, y north)


def _skim_clear(tall: np.ndarray, blocked: np.ndarray | None, a: np.ndarray, b: np.ndarray,
                length: float) -> bool:
    """Is the 3 m corridor along a -> b inside the grid, clear of `tall` and off `blocked`?"""
    h, w = tall.shape
    if not (0 <= a[0] <= h - 1 and 0 <= a[1] <= w - 1 and 0 <= b[0] <= h - 1 and 0 <= b[1] <= w - 1):
        return False
    t = np.linspace(0.0, 1.0, int(np.ceil(length * 2)) + 1)
    ri = np.rint(a[0] + t * (b[0] - a[0])).astype(int)
    ci = np.rint(a[1] + t * (b[1] - a[1])).astype(int)
    if blocked is not None and blocked[ri, ci].any():
        return False
    br0, br1 = max(int(ri.min()) - 1, 0), min(int(ri.max()) + 2, h)
    bc0, bc1 = max(int(ci.min()) - 1, 0), min(int(ci.max()) + 2, w)
    cor = ndimage.maximum_filter(tall[br0:br1, bc0:bc1], size=3)
    return not cor[ri - br0, ci - bc0].any()


def _skim_span(fa: np.ndarray, target: float) -> tuple[float, float] | None:
    """Contiguous edge span (lo, hi) along `fa` (no break > SKIM_EDGE_GAP) containing the pixel nearest
    `target` (within 4 m), or None."""
    if not len(fa):
        return None
    s = np.sort(fa)
    k = int(np.argmin(np.abs(s - target)))
    if abs(float(s[k]) - target) > 4.0:
        return None
    lo = hi = k
    while lo > 0 and s[lo] - s[lo - 1] <= SKIM_EDGE_GAP:
        lo -= 1
    while hi + 1 < len(s) and s[hi + 1] - s[hi] <= SKIM_EDGE_GAP:
        hi += 1
    return float(s[lo]) - 0.5, float(s[hi]) + 0.5


def skim_run(tall: np.ndarray, node: np.ndarray, flight: np.ndarray, off: float = SKIM_OFF,
             length: float = SKIM_RUN, approach: np.ndarray | None = None,
             blocked: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray, int] | None:
    """Where a skim at `node` (row, col) flies: `length` m along the principal direction of the nearest tall
    component's edge pixels, `off` m out on the approach side (the side `approach` arrives from, else the
    open side `node` sits on), in the direction of `flight` (row, col). Returns (from, to) in (row, col) and
    the side the edge is on (1 left, -1 right of the flight direction), or None when the edge is isotropic,
    shorter than `length`, or obstructed by `tall`/`blocked`."""
    h, w = tall.shape
    r, c = int(round(node[0])), int(round(node[1]))
    win_r = max(SKIM_WIN, int(np.ceil(length)) + 6)
    r0, r1 = max(r - win_r, 0), min(r + win_r + 1, h)
    c0, c1 = max(c - win_r, 0), min(c + win_r + 1, w)
    win = tall[r0:r1, c0:c1]
    rr, cc = np.nonzero(win)
    if len(rr) < 3:
        return None
    lab, _ = ndimage.label(win, structure=np.ones((3, 3)))
    k = int(np.argmin((rr + r0 - node[0]) ** 2 + (cc + c0 - node[1]) ** 2))
    comp = lab == lab[rr[k], cc[k]]
    # Edge pixels of `comp`: those touching ~tall in the full grid (not clipped window borders).
    pr0, pr1 = max(r0 - 1, 0), min(r1 + 1, h)
    pc0, pc1 = max(c0 - 1, 0), min(c1 + 1, w)
    pad = np.ones((r1 - r0 + 2, c1 - c0 + 2), dtype=bool)
    pad[pr0 - r0 + 1:pr1 - r0 + 1, pc0 - c0 + 1:pc1 - c0 + 1] = tall[pr0:pr1, pc0:pc1]
    edge_mask = comp & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    er, ec = np.nonzero(edge_mask)
    if len(er) < 3:
        return None
    edge_pts = np.stack([er + r0, ec + c0], axis=1).astype(float)
    p = np.asarray(node[:2], float)
    p_edge = edge_pts[int(np.argmin(((edge_pts - p) ** 2).sum(axis=1)))]
    pca_pts = edge_pts[((edge_pts - p_edge) ** 2).sum(axis=1) <= SKIM_WIN ** 2]
    if len(pca_pts) < 3:
        return None
    vals, vec = np.linalg.eigh(np.cov(pca_pts.T))
    if vals[1] < 1e-6 or vals[1] <= SKIM_EIG_RATIO * max(vals[0], 0.0):
        return None
    e = vec[:, 1]
    f = np.asarray(flight, float)
    if float(f @ e) < 0:
        e = -e
    n = np.array([e[1], -e[0]])
    cr, cc_comp = np.nonzero(comp)
    centre = np.array([float(cr.mean()) + r0, float(cc_comp.mean()) + c0])
    side_dot = float((np.asarray(approach[:2], float) - centre) @ n) if approach is not None else 0.0
    if abs(side_dot) < 1e-3:
        side_dot = float((p - centre) @ n)
    sides = [n if side_dot > 0 else -n] if abs(side_dot) >= 1e-3 else [n, -n]
    along = (edge_pts - centre) @ e
    p_along = float((p - centre) @ e)
    for sn in sides:
        across = (edge_pts - centre) @ sn
        near = np.abs(along - p_along) <= 4.0
        edge_pos = float(np.max(across[near] if near.any() else across))
        face = np.abs(across - edge_pos) <= SKIM_EDGE_BAND
        # Refine direction on the chosen face alone so opposite sides of a belt don't tilt an endpoint.
        e_use, sn_use = e, sn
        face_pts = edge_pts[face]
        if len(face_pts) >= 3:
            fvals, fvec = np.linalg.eigh(np.cov(face_pts.T))
            if fvals[1] > 1e-6 and fvals[1] > SKIM_EIG_RATIO * max(fvals[0], 0.0):
                e_use = fvec[:, 1]
                if float(e_use @ e) < 0:
                    e_use = -e_use
                sn_use = np.array([e_use[1], -e_use[0]])
                if float(sn_use @ sn) < 0:
                    sn_use = -sn_use
        along_u = (edge_pts - centre) @ e_use
        across_u = (edge_pts - centre) @ sn_use
        p_along_u = float((p - centre) @ e_use)
        near_u = np.abs(along_u - p_along_u) <= 4.0
        edge_pos_u = float(np.max(across_u[near_u] if near_u.any() else across_u))
        face_u = np.abs(across_u - edge_pos_u) <= SKIM_EDGE_BAND
        span = _skim_span(along_u[face_u], p_along_u)
        if span is None or span[1] - span[0] < length:
            continue
        mid = float(np.clip(p_along_u, span[0] + length / 2, span[1] - length / 2))
        on_run = face_u & (along_u >= mid - length / 2 - 1.0) & (along_u <= mid + length / 2 + 1.0)
        edge_run = float(np.max(across_u[on_run])) if on_run.any() else edge_pos_u
        base = centre + e_use * mid + sn_use * (edge_run + 0.5 + off)
        a, b = base - e_use * (length / 2), base + e_use * (length / 2)
        if not _skim_clear(tall, blocked, a, b, length):
            continue
        fb, nb_ = _rc_to_bng(e_use), _rc_to_bng(-sn_use)
        left = np.array([-fb[1], fb[0]])
        return a, b, 1 if float(nb_ @ left) > 0 else -1
    return None


def path_detail(nodes: np.ndarray, path: list[int], nb: list[list[int]] | None = None,
                via: dict | None = None, style: RunStyle = TECHNICAL, gap_spin: bool = True
                ) -> tuple[list[int], list[tuple[float, float] | None], list[float]]:
    """Resolve the best valid through-direction signs (per move), bend waypoints (per leg) and leg lengths
    along `path`, consistent with gap-leg port rules and continue-through."""
    m = len(path)
    if m < 2:
        return [0] * m, [], []
    # State at step k: (score, heading, through_sign, signs_tuple, bends_tuple, lens_tuple)
    states: list[tuple] = [(0.0, None, 0, (), (), ())]
    cache: dict = {}
    for k in range(m - 1):
        i, j = path[k], path[k + 1]
        cands = _edges(cache, nodes, nb, via, i, j, style, gap_spin=gap_spin)
        nxt: list[tuple] = []
        for sc, hd, th, sg, bn, ln in states:
            for e in cands:
                v = _step(e, hd, th, style)
                if v is None:
                    continue
                sg_new = (e[3], e[4]) if k == 0 else (sg + (e[4],))
                nxt.append((sc + v, e[1], e[4], sg_new, bn + (e[8],), ln + (e[5],)))
        if not nxt:
            # Fallback if called with a relaxed/unlinked path: pick highest-scoring port per step.
            for sc, hd, th, sg, bn, ln in states:
                e = max(cands, key=lambda c: (c[7], c[2]))
                sg_new = (e[3], e[4]) if k == 0 else (sg + (e[4],))
                nxt.append((sc + e[2], e[1], e[4], sg_new, bn + (e[8],), ln + (e[5],)))
        # Keep top states per through sign so both exit directions survive when needed.
        by_th: dict[int, list[tuple]] = {}
        for st in nxt:
            by_th.setdefault(st[2], []).append(st)
        states = [s for grp in by_th.values() for s in sorted(grp, key=lambda x: -x[0])[:4]]
    best = max(states, key=lambda x: x[0])
    return list(best[3]), list(best[4]), list(best[5])


def path_length(nodes: np.ndarray, path: list[int], via: dict | None = None,
                nb: list[list[int]] | None = None, style: RunStyle = TECHNICAL) -> float:
    if len(path) < 2:
        return 0.0
    _, _, lens = path_detail(nodes, path, nb, via, style)
    return float(sum(lens))


def takeoff(first: np.ndarray, first_r: float, solid: np.ndarray, open_: np.ndarray, style: Style,
            blocked: np.ndarray | None, hint: tuple[float, float] | None = None,
            prefer: np.ndarray | None = None, entry_axis: tuple[float, float] | None = None
            ) -> tuple[int, int] | None:
    """Where to stand for a run starting at `first` (row, col, with `first_r` metres round it that are the
    obstacle itself): open ground off homes, car parks and roads, with a straight leg to the first move that
    stays off them too and doesn't go through anything `solid` (heights of walls, buildings, a viaduct deck:
    trees are left out, as the quad hops over those on the way in), as close to the first move, and to
    `hint` (the path-side place picked from the cells), as can be, and on `prefer` ground (public) if there's
    some up to PREFER_M further off. When `entry_axis` (row, col direction flown through a starting gap) is
    given, stands on the entry side (behind -entry_axis), preferring within AXIS_MAX of it."""
    ok = open_ & ~blocked if blocked is not None else open_
    rr, cc = np.nonzero(ok[::3, ::3])
    rr, cc = rr * 3, cc * 3
    d = np.hypot(rr - first[0], cc - first[1])
    keep = (d >= first_r + TAKEOFF_MIN) & (d <= TAKEOFF_MAX)
    rr, cc, d = rr[keep], cc[keep], d[keep]
    if not len(rr):
        return None
    in_cone = None
    if entry_axis is not None:
        ax = np.asarray(entry_axis, float)
        ax_n = float(np.hypot(ax[0], ax[1]))
        if ax_n > 1e-9:
            ax = ax / ax_n
            cos = ((first[0] - rr) * ax[0] + (first[1] - cc) * ax[1]) / np.maximum(d, 1e-9)
            entry = cos > 0
            if not entry.any():
                return None
            rr, cc, d, cos = rr[entry], cc[entry], d[entry], cos[entry]
            in_cone = cos >= np.cos(np.radians(AXIS_MAX)) - 1e-9
    cost = d if hint is None else d + 0.5 * np.hypot(rr - hint[0], cc - hint[1])
    if prefer is not None:
        cost = cost - PREFER_M * prefer[rr, cc]
    if in_cone is not None:
        cone_i = np.flatnonzero(in_cone)
        rest_i = np.flatnonzero(~in_cone)
        order = np.concatenate([cone_i[np.argsort(cost[cone_i], kind="stable")][:200],
                                rest_i[np.argsort(cost[rest_i], kind="stable")][:100]])
    else:
        order = np.argsort(cost, kind="stable")[:300]
    clear = ndimage.maximum_filter(np.where(blocked, np.float32(99), solid) if blocked is not None else solid,
                                   size=style.corridor)
    h, w = solid.shape
    for i in order:
        t = np.arange(0.0, max(d[i] - first_r, 0.0) + 1.0) / d[i]
        pr = np.clip(np.rint(rr[i] + t * (first[0] - rr[i])).astype(int), 0, h - 1)
        pc = np.clip(np.rint(cc[i] + t * (first[1] - cc[i])).astype(int), 0, w - 1)
        if not (clear[pr, pc] >= CLEAR_H).any() and (
                blocked is None or _off(blocked, np.array([[rr[i], cc[i]]], dtype=float), first[None, :2])[0]):
            return int(rr[i]), int(cc[i])
    return None
