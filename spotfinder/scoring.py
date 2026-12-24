"""Score every 50 m cell for each drone profile, then pick the best spots.

Two ingredients, blended:
- rules: what FPV pilots look for, written down as numbers (gaps, lone trees,
  tree lines, open space, relief, bandos... for the 5 inch; architecture,
  whoop-sized gaps, water and bridges for the 85 mm);
- taste: how much a place resembles your seed spots, on the same features.
Legality is a gate, not a weight: illegal cells never become spots.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .config import COUNTRY
from scipy import ndimage

CELL = 50
# Bump SCORING_VERSION whenever a change here (or in the features the rules read) moves the rule scores:
# config/score_scale.json records the version it was set with, and `queue` refuses a stale scale.
SCORING_VERSION = 3  # 3: rules slice (noisy-OR subjects, caps, places_w) merged with taste slice
TASTE = 0.4       # most of the final score that is "like your seed spots and ratings"; the rest is the rules...
TASTE_MIN = 0.15  # ...with seed spots alone it's this much, rising to TASTE once a profile has TASTE_FULL_AT ratings
TASTE_FULL_AT = 10
SIM_SIGMA = 0.18  # style distance (RMS over the 0..1 style components) at which taste has fallen to ~60%:
                  # in Newcastle that leaves the median cell 0.05-0.14 and the top 1% 0.6-0.87
MIN_LIST = 0.4    # a spot needs at least this final score (0..1) to be listed: a dull region lists few
                  # (Newcastle, the reference, still fills all 250 per drone at 0.4; at 0.5 cine5 only listed 127)
INSTITUTION_MAX = 0.25  # a cell this much school, hospital or prison ground is never a spot or a take-off
ANCHOR_REACH = 0.85   # a spot's pin moves onto a viaduct, landmark... up to this much of the spacing away
ANCHOR_MARGIN = 0.06  # ...if it scores at most this much less there
ANCHOR_PULL = 0.01    # ...and each step up in subject (beach, bando, bridge, icon) counts as this much more score
SUBJECT_LIFT = 1.5    # one perfect subject on its own is worth this many times its weight (a second adds less)


def sat(x, k):
    """0..1, saturating: k is the value that gets you ~63% of the way."""
    return 1.0 - np.exp(-np.maximum(x, 0) / k)


def ramp(x, lo, hi):
    return np.clip((x - lo) / (hi - lo), 0.0, 1.0)


def near(dist_m, full, zero):
    """1 when closer than `full` metres, fading to 0 at `zero` metres."""
    return np.clip((zero - dist_m) / (zero - full), 0.0, 1.0)


def win_sum(a, r):
    k = 2 * r + 1
    return ndimage.uniform_filter(a.astype("float64"), size=k, mode="constant") * k * k


def win_mean(a, r):
    return ndimage.uniform_filter(a.astype("float64"), size=2 * r + 1, mode="nearest")


def ban_free(a1_frac, r):
    """Cells whose spot (radius r) is mostly outside banned land and air."""
    return win_mean(a1_frac, r) >= BAN_FREE_MIN


def win_max(a, r):
    return ndimage.maximum_filter(a, size=2 * r + 1, mode="nearest")


def win_min(a, r):
    return ndimage.minimum_filter(a, size=2 * r + 1, mode="nearest")


def win_or(a, r):
    """Bitwise OR over the window (a max filter would lose bits)."""
    a = a.astype("int64")
    p = np.pad(a, r)
    out = np.zeros_like(a)
    h, w = a.shape
    for dy in range(2 * r + 1):
        for dx in range(2 * r + 1):
            out |= p[dy:dy + h, dx:dx + w]
    return out


def permission(flags, r):
    """How much of the spot is on land that needs the owner's OK, all of it from half: you can take off
    beside Penshaw Monument (National Trust) or Tynemouth Priory (English Heritage), not on a golf course."""
    from . import legal

    return np.clip(2 * win_mean(((flags.astype("int64") & legal.PERMISSION_BITS) > 0).astype("float64"), r), 0, 1)


@dataclass
class Profile:
    key: str
    label: str
    short: str                 # name on the phone's drone switch
    drone: str
    category: str
    radius_cells: int          # neighbourhood that makes up "a spot"
    spacing_m: float           # minimum distance between reported spots
    legal_key: str             # which legal fraction gates it
    legal_min: float           # ...at the spot's own cell
    legal_window_min: float = 0.0  # ...averaged over the whole spot
    weights: dict[str, float] = field(default_factory=dict)
    style_features: list[str] = field(default_factory=list)
    anchors: dict[str, float] = field(default_factory=dict)  # what a pin snaps onto: distance feature -> metres,
                                                              # strongest subject first
    # What the spot is about (a bando, a viaduct, a beach, a landmark). These don't simply add up: one great
    # subject carries a spot, a second adds less (noisy-OR, see rule_parts). Each subject's weight in `weights`
    # is its share; together they're worth `subject_weight` (default: their weights summed).
    subjects: tuple[str, ...] = ()
    subject_weight: float = 0.0
    # Obstacles the best line (`flow`) already flies through: at full flow they count only this much less.
    flow_overlap: dict[str, float] = field(default_factory=dict)
    # Things at the spot's very middle that sink it whatever else is there (a power line across the field,
    # a dual carriageway): component -> how much of the score goes at full strength (multiplied, not added).
    caps: dict[str, float] = field(default_factory=dict)

    def anchor(self, f: dict[str, np.ndarray]) -> np.ndarray | None:
        """Cells on something worth flying, for pick_spots: 0 for none, else higher for a stronger subject."""
        if not self.anchors:
            return None
        out = np.zeros(next(iter(f.values())).shape, dtype="int8")
        for i, (k, m) in enumerate(self.anchors.items()):
            if k in f:
                out = np.maximum(out, np.where(f[k] <= m, len(self.anchors) - i, 0).astype("int8"))
        return out


PROFILES = {
    "freestyle5": Profile(
        key="freestyle5", label="5\" freestyle", short="5\"", drone="5 inch, 800 g (no class mark)",
        category="Open A3", radius_cells=2, spacing_m=400, legal_key="a3_frac", legal_min=0.6, legal_window_min=0.5,
        # "flow" is the best run you can chain through the spot; gaps, trees and edges still count on their own.
        # Viaducts and bridges are dive and gap spots in their own right, and a derelict building still
        # standing is the classic freestyle spot; public land is where you can turn up.
        weights={"flow": 0.146, "gaps": 0.076, "lone": 0.05, "edges": 0.049, "space": 0.033, "mix": 0.108, "vertical": 0.069, "relief": 0.137, "bando": 0.171, "water": 0.075, "bridge": 0.125, "beach": 0.099, "public": 0.195, "sunset": 0.087, "busy": -0.119, "hazard": -0.162, "permission": -0.08, "wet": -0.154, "remote": -0.078, "farm": -0.044, "road": -0.107},
        style_features=["flow", "gaps", "lone", "edges", "space", "mix", "vertical", "relief", "water", "public"],
        anchors={"dist_bridge_fly": 50, "dist_bando": 50, "dist_landmark": 50, "dist_beach": 25},
        # a bando, a viaduct or a beach is a spot on its own; two of them aren't twice the spot
        subjects=("bando", "bridge", "beach"),
        # the line is made of the gaps, orbits round lone trees and skims along edges: what's left over
        # (more of them than the line uses, a second way through) still counts
        flow_overlap={"gaps": 0.5, "lone": 0.5, "edges": 0.4},
        # a power line or a main road through the middle: a crash or a fall onto it, whatever else is there
        caps={"hazard_core": 0.6, "road_core": 0.4},
    ),
    "cine5": Profile(
        key="cine5", label="5\" cinematic", short="5\" cine", drone="5 inch, 800 g (no class mark)",
        category="Open A3", radius_cells=3, spacing_m=600, legal_key="a3_frac", legal_min=0.6, legal_window_min=0.5,
        # Long smooth lines over big scenery (rivers, coast, hills, a sunset to fly into) round a subject: a
        # lighthouse, castle, viaduct, bridge or ruin. Busy only costs a little: you film at first light.
        weights={"water": 0.194, "relief": 0.163, "bridge": 0.138, "landmark": 0.197, "hero": 0.173, "sunset": 0.08, "space": 0.055, "edges": 0.077, "bando": 0.078, "coast": 0.164, "busy": -0.045, "hazard": -0.176, "permission": -0.08, "wet": -0.175, "remote": -0.07, "road": -0.081},
        style_features=["water", "relief", "bridge", "landmark", "sunset", "space", "edges", "bando"],
        anchors={"dist_icon": 50, "dist_bridge": 50, "dist_bando": 50, "dist_beach": 25},
        # the shot is built round one subject: a lighthouse on the coast is a lighthouse, a landmark and the
        # coast at once, and the Angel needs no beach (hero and landmark overlap: one icon, one subject)
        subjects=("landmark", "hero", "coast", "bridge", "bando"),
        caps={"hazard_core": 0.5},
    ),
    "cine85": Profile(
        key="cine85", label="85 mm cinematic", short="85 mm", drone="85 mm whoop, under 250 g", category="Open A1",
        radius_cells=1, spacing_m=250, legal_key="a1_frac", legal_min=0.9,
        # Busy places only cost a little: a whoop at a quiet hour is how the Helix gets flown.
        weights={"architecture": 0.24, "flow": 0.14, "gaps": 0.06, "trees": 0.14, "under": 0.03, "water": 0.14,
                 "bridge": 0.12, "landmark": 0.10, "plaza": 0.06, "relief": 0.04, "bando": 0.06, "sunset": 0.04,
                 "public": 0.04,
                 "busy": -0.06, "crowds": -0.08, "permission": -0.08, "wet": -0.2, "remote": -0.04},
        style_features=["architecture", "flow", "gaps", "trees", "under", "water", "bridge", "plaza", "relief"],
        anchors={"dist_bridge": 25, "dist_landmark": 25},
        subjects=(),  # the whoop is about architecture and lines; its subjects are light and stay additive
        flow_overlap={"gaps": 0.5},
    ),
}

# The US bans drones parcel by parcel, so there are slivers of unbanned land between bans. A spot there is one gust
# from trouble: this much of the area it covers must be free.
BAN_FREE_MIN = 0.8

if COUNTRY == "us":     # no A3 or A1 there: the map's grey is land that isn't confirmed open (legal_us.py), for every drone
    for _p in PROFILES.values():
        _p.category = "Open land"

COMPONENT_TEXT = {
    "flow": "a run you can chain: gaps, orbits, dives and skims with clear air between",
    "gaps": "gaps between trees or buildings to fly through",
    "lone": "lone trees or pillars to orbit and power-loop",
    "edges": "tree lines and edges to skim along",
    "space": "open ground to carry speed",
    "mix": "a good mix of obstacles and open space",
    "vertical": "tall stuff to dive and climb",
    "relief": "slopes, banks or cliffs to dive",
    "bando": "abandoned / ruined structures nearby",
    "water": "water nearby for reflections",
    "bridge": "a bridge or viaduct nearby",
    "beach": "a beach: open sand to carry speed along the water",
    "coast": "the coast: a beach or the sea in shot",
    "architecture": "interesting buildings and edges",
    "trees": "trees to weave through",
    "under": "tall, see-through trees that may have room underneath",
    "landmark": "a landmark in shot",
    "hero": "a castle, lighthouse or monument to fly round",
    "plaza": "open plazas between buildings",
    "sunset": "a clear view of the sunset or sunrise for golden hour",
    "public": "public open space to fly from",
    "busy": "busy with people",
    "hazard": "power lines, masts or cranes close by",
    "permission": "land that needs the owner's permission",
    "wet": "mostly water",
    "remote": "a long walk from any path or road",
    "farm": "farmland: crops or livestock, ask the farmer",
    "road": "a fast main road right next to it",
    "crowds": "a crowded place",
}


def components(f: dict[str, np.ndarray], p: Profile, legal_only: bool = True) -> dict[str, np.ndarray]:
    """Component scores per cell. With legal_only, the A3 profiles only count features in the part of
    the neighbourhood they may actually fly; without, it's the place's style regardless of rules,
    which is what the taste match compares (your seed spots needn't be A3-legal)."""
    r = p.radius_cells
    flags = f["flags"].astype("int64")
    from . import legal

    if p.legal_key == "a3_frac" and legal_only:
        L = f["a3_frac"].astype("float64")
        f = dict(f)
        for k in ("gaps", "gq5", "lone", "edge_tree_m", "edge_bld_m", "treeline_m", "open_frac", "line5"):
            f[k] = f[k] * L
        for k in ("h_p90", "relief_250", "steep_frac"):
            f[k] = np.where(L >= 0.5, f[k], 0.0)

    c: dict[str, np.ndarray] = {}
    c["permission"] = permission(flags, r)
    # Power lines and main roads: one through the middle of the spot caps its score (Profile.caps), one
    # crossing a corner only costs up to half its weight, by how much of the spot is near it: a pylon in
    # the next field doesn't sink a viaduct.
    # The things a spot is about (a bridge, a bando, a beach, a landmark) are measured from its middle,
    # so the best cell, and the pin, is on the viaduct rather than in the field next to it.
    wet = ramp(np.clip(f["water_frac"] - f.get("beach_frac", 0), 0, 1), 0.3, 0.8)  # the beach isn't the sea
    # Golden hour: either you look down on the sunset, or there's a tree line / wall facing the sunset with
    # open ground in front to film from. The sunrise counts half (any open hill sees one, and few fly at
    # dawn) except on the coast, which here faces east, and for 5" cine, which films at first light anyway.
    dawn = 1.0 if p.key == "cine5" else 0.5 + 0.5 * near(win_min(f["dist_sea"], r), 500, 2000)
    c["sunset"] = np.maximum.reduce([ramp(-win_min(f["sunset_horizon"], r), 0.0, 3.0),
                                     dawn * ramp(-win_min(f["sunrise_horizon"], r), 0.0, 3.0),
                                     0.6 * sat(win_sum(f["edge_w_m"], r), 600 * (2 * r + 1))])
    # Paths mean you can walk in (this), not that it's crowded (busy is shops, cafés and pedestrian areas).
    c["remote"] = ramp(win_min(f["dist_access"], r), 250, 600)
    # A power line or mast at the middle caps the score (Profile.caps); one in the corner costs a bit.
    c["hazard"] = 0.5 * win_mean(near(f["dist_hazard"], 15, 50), r)
    c["hazard_core"] = near(f["dist_hazard"], 10, 30)  # through this 50 m cell, not the next one
    # Crowds: shops, cafés, pubs... weighted by how many people they bring (an office or a plumber's
    # registered address brings none), and pedestrianised streets and squares.
    places = f["places_w"] if "places_w" in f else f["places_n"]
    ped = win_mean(((flags & legal.FLAG_CROWDS) > 0).astype("float64"), r)
    if p.key == "freestyle5":
        c["flow"] = ramp(win_max(f["line5"], r), 5, 13)  # (runs got longer when links could bend, and skim wood edges)
        c["gaps"] = sat(win_sum(f["gq5"], r), 20)
        c["lone"] = sat(win_sum(f["lone"] * ramp(f["lone_h_max"], 5, 12), r), 12)
        c["edges"] = 0.6 * sat(win_sum(f["treeline_m"], r), 250) + 0.4 * sat(win_sum(f["edge_tree_m"] + f["edge_bld_m"], r), 700)
        open_m = win_mean(f["open_frac"], r)
        tall_m = win_mean(f["tall_frac"], r)
        c["space"] = 0.5 * ramp(open_m, 0.3, 0.7) + 0.5 * ramp(win_max(f["open_r_m"], r), 50, 200)
        c["mix"] = np.clip(1 - np.abs(tall_m - 0.25) / 0.25, 0, 1)
        # Height only counts with open air beside it to dive into: tree faces at a wood's edge, a grassy
        # hill. Inside a wood, or down a valley side that's trees all the way, it's canopy to hop over.
        c["vertical"] = ramp(win_max(f["h_p90"] * ramp(f["open_frac"], 0.15, 0.4), r), 10, 25)
        dive_air = ramp(f["open_frac"], 0.2, 0.5)
        c["relief"] = np.maximum(ramp(win_max(f["relief_250"] * dive_air, r), 8, 45),
                                 0.6 * win_max(f["steep_frac"] * dive_air, r) ** 0.5)
        c["bando"] = near(f["dist_bando"], 30, 350)  # a derelict building LiDAR says is still standing
        c["water"] = near(win_min(f["dist_water"], r), 50, 250)
        c["bridge"] = near(f.get("dist_bridge_fly", f["dist_bridge"]), 20, 250)  # not one still carrying trains
        c["beach"] = near(f["dist_beach"], 0, 200)
        c["public"] = ramp(win_mean(np.maximum(f["public_frac"], f["beach_frac"]), r), 0.1, 0.5)
        c["busy"] = 0.75 * sat(win_sum(places, r + 1), 5) + 0.25 * ramp(ped, 0.0, 0.3)
        c["wet"] = wet
        c["farm"] = ramp(win_mean(f["farm_frac"], r), 0.3, 0.9)
        c["road"] = 0.5 * win_mean(near(f["dist_road_busy"], 30, 120), r)
        c["road_core"] = near(f["dist_road_busy"], 15, 50)  # the road runs through this cell
    elif p.key == "cine5":
        # a river or the sea in shot, and how much of it: a big river or the sea fills the frame, a burn doesn't
        c["water"] = (0.6 * near(win_min(f["dist_water"], r), 30, 300)
                      + 0.4 * ramp(win_mean(np.clip(f["water_frac"] - f["beach_frac"], 0, 1), r), 0.03, 0.2))
        c["relief"] = np.maximum(ramp(win_max(f["relief_250"], r), 10, 60), 0.7 * win_max(f["steep_frac"], r) ** 0.5)
        c["bridge"] = near(f["dist_bridge"], 60, 450)
        # a named lighthouse, castle, monument, pier... counts in full; a viewpoint or water tower only partly
        c["landmark"] = np.maximum(near(f["dist_icon"], 60, 600), 0.6 * near(f["dist_landmark"], 80, 550))
        # ...and one that stands up is a shot on its own: the Angel of the North needs no beach to be worth it
        c["hero"] = near(f["dist_hero"] if "dist_hero" in f else f["dist_icon"], 40, 250)
        c["space"] = ramp(win_max(f["open_r_m"], r), 75, 300)
        c["edges"] = sat(win_sum(f["treeline_m"], r), 400)
        c["bando"] = near(f["dist_bando"], 40, 400)
        # a beach by the sea (a river's shingle isn't the coast), or the sea itself
        c["coast"] = np.maximum(near(f["dist_beach"], 0, 300) * near(f["dist_sea"], 300, 1000), near(f["dist_sea"], 50, 500))
        c["busy"] = 0.75 * sat(win_sum(places, r + 1), 6) + 0.25 * ramp(ped, 0.0, 0.3)
        c["wet"] = wet
        # filming from the air, a main road beside the subject only matters as far as it fills the spot
        c["road"] = win_mean(near(f["dist_road_busy"], 30, 120), r)
    else:
        c["architecture"] = (0.5 * sat(win_sum(f["edge_bld_m"], r), 300)
                             + 0.25 * ramp(win_max(f["bld_h_std"], r), 2, 10)
                             + 0.25 * ramp(win_max(f["bld_h_max"], r), 10, 30))
        c["flow"] = ramp(win_max(f["linew"], r), 1.5, 8)
        c["gaps"] = sat(win_sum(f["gqw"], r), 10)
        c["trees"] = sat(win_sum(f["edge_tree_m"], r), 300) * ramp(win_max(f["tree_h_p90"], r), 4, 12)
        # First-minus-last return only says light gets through the crown, not where the branches start,
        # so this is a hint, kept small, and only for tall trees (low bushy ones are never "under-able").
        c["under"] = (ramp(win_mean(f["under_frac"], r), 0.2, 0.6) * ramp(win_mean(f["tree_frac"], r), 0.05, 0.3)
                      * ramp(win_max(f["tree_h_p90"], r), 12, 18))
        c["water"] = near(win_min(f["dist_water"], r), 20, 150)
        c["bridge"] = np.maximum(near(win_min(f["dist_bridge"], r), 40, 200),
                                 0.5 * near(win_min(f["dist_footbridge"], r), 15, 60))
        c["landmark"] = near(win_min(f["dist_landmark"], r), 50, 250)
        bld_m = win_mean(f["bld_frac"], r)
        c["plaza"] = ramp(win_mean(f["open_frac"], r), 0.2, 0.5) * ramp(bld_m, 0.05, 0.25)
        c["relief"] = ramp(win_max(f["relief_250"], r), 8, 40)
        c["bando"] = near(win_min(f["dist_bando"], r), 40, 200)
        c["public"] = ramp(win_mean(f["public_frac"], r), 0.1, 0.5)
        c["busy"] = sat(win_sum(places, r + 1), 8) * 0.7 + sat(win_sum(f["road_frac"], r), 2) * 0.3
        c["crowds"] = ((win_or(flags, r) & legal.FLAG_CROWDS) > 0).astype("float64")
        c["wet"] = ramp(f["water_frac"], 0.5, 0.9)
    return c


def subject_budget(p: Profile) -> float:
    return p.subject_weight or sum(p.weights[k] for k in p.subjects)


def rule_total(p: Profile) -> float:
    """What a perfect cell scores before normalising: the flight terms' weights plus the subjects' budget."""
    add = sum(w for k, w in p.weights.items() if w > 0 and k not in p.subjects)
    return add + (subject_budget(p) if p.subjects else 0.0)


def rule_parts(c: dict, p: Profile) -> dict[str, np.ndarray]:
    """The rule score taken apart, one term per weight, in the same units: rule_score is their sum / rule_total.

    - Flight terms (flow, space, relief...) and penalties add, weight x component; the obstacles the best
      line already flies through (Profile.flow_overlap) count only the part it doesn't explain.
    - Subjects don't add: their combined strength is 1 - prod(1 - a_k c_k) (noisy-OR, a_k = SUBJECT_LIFT x
      weight / budget), worth the budget (the subjects' weights summed), shared out between them by a_k c_k.
      So one brilliant subject alone earns SUBJECT_LIFT x its weight, a second one adds less than its weight,
      and one great bando beats a so-so bando, bridge and beach together.
    - Caps: something at the very middle (a power line, a main road) takes a share of all the good points,
      booked against that component's own term, so `why` shows it as one big minus."""
    a = {k: np.asarray(v, dtype="float64") for k, v in c.items()}
    flow = a.get("flow", 0.0)
    out: dict[str, np.ndarray] = {}
    for k, w in p.weights.items():
        if k in p.subjects:
            continue
        v = a[k]
        if w > 0 and k in p.flow_overlap:
            v = v * (1 - p.flow_overlap[k] * flow)
        out[k] = w * v
    if p.subjects:
        budget = subject_budget(p)
        strength = {k: min(1.0, SUBJECT_LIFT * p.weights[k] / budget) * np.clip(a[k], 0, 1) for k in p.subjects}
        miss = np.ones(np.broadcast(*strength.values()).shape)
        for v in strength.values():
            miss = miss * (1 - v)
        tot = sum(strength.values())
        share = np.where(tot > 0, budget * (1 - miss) / np.where(tot > 0, tot, 1), 0.0)
        for k, v in strength.items():
            out[k] = share * v
    if p.caps:
        good = sum(v for k, v in out.items() if p.weights.get(k, 0) > 0)
        keep = {k: 1 - cut * np.clip(a.get(k, 0.0), 0, 1) for k, cut in p.caps.items()}
        f = 1.0
        for v in keep.values():
            f = f * v
        logs = {k: np.log(np.maximum(v, 1e-9)) for k, v in keep.items()}
        lsum = sum(logs.values())
        for k in p.caps:
            book = k.removesuffix("_core")  # hazard_core is booked against hazard
            lost = np.where(lsum < 0, (f - 1) * good * logs[k] / np.where(lsum < 0, lsum, -1), 0.0)
            out[book] = out.get(book, 0.0) + lost
    return out


def rule_score(c: dict[str, np.ndarray], p: Profile) -> np.ndarray:
    return np.clip(sum(rule_parts(c, p).values()) / rule_total(p), 0, 1)


def similarity(c: dict[str, np.ndarray], p: Profile, groups, valid: np.ndarray | None = None) -> np.ndarray | None:
    """0..1, how close each cell's style is to the nearest seed: 1 on it, ~0.6 at SIM_SIGMA away.

    The style components are already 0..1 in every region, so the distance is measured in them directly,
    on a fixed scale: a typical cell is far from every seed and gets next to nothing, only places that
    really look like one score high, and a 0.7 means the same in Durham as in Newcastle. (It used to be
    scaled by the region's median distance, which gave half the map ~0.5 and made more seeds lift
    everything.) `valid` is no longer used; it's kept for callers.

    `groups` is a list of seeds, each a list of (row, col) cells or, for a seed in another region, its
    mean raw style vector (see `style_vector`); a flat list of cells is one seed.
    Each seed is compared on its own, so two different favourite spots don't blur into a third style."""
    if not groups:
        return None
    if isinstance(groups[0], tuple):
        groups = [groups]
    feats = np.stack([c[k] for k in p.style_features], axis=-1).astype("float32")
    best = None
    for cells in groups:
        if isinstance(cells, np.ndarray):
            seed = cells.astype("float32")  # raw features are in the same units in every region
        elif not cells:
            continue
        else:
            seed = np.mean([feats[r, cc] for r, cc in cells], axis=0)
        d2 = ((feats - seed) ** 2).mean(axis=-1)
        sim = np.exp(-0.5 * d2 / SIM_SIGMA ** 2)
        best = sim if best is None else np.maximum(best, sim)
    return None if best is None else best.astype("float64")


def taste_share(n_ratings: int) -> float:
    """How much of the final score taste gets: TASTE_MIN with seed spots alone (a handful of places
    shouldn't decide a whole map), growing with every rating to TASTE at TASTE_FULL_AT of them."""
    return TASTE_MIN + (TASTE - TASTE_MIN) * min(max(n_ratings, 0) / TASTE_FULL_AT, 1.0)


def pct_rank(a: np.ndarray, valid: np.ndarray) -> np.ndarray:
    out = np.zeros_like(a, dtype="float64")
    vals = a[valid]
    order = vals.argsort().argsort()
    out[valid] = order / max(len(vals) - 1, 1)
    return out


def pick_spots(score: np.ndarray, eligible: np.ndarray, spacing_m: float, n: int,
               anchor: np.ndarray | None = None, anchor_margin: float = ANCHOR_MARGIN,
               min_score: float = 0.0) -> list[tuple[int, int]]:
    """Greedy non-max suppression on the score grid, best first, stopping at n spots or at the first
    one scoring under `min_score`, so a dull region lists a few good spots rather than 250 poor ones.

    `anchor` marks cells on something worth flying (a viaduct, landmark, bando, beach), higher for a
    stronger subject. When one is within reach of a spot and scores nearly as well, the pin goes there,
    with a stronger subject pulling a little harder: the best cell of a spot is often the field next to
    the viaduct, or the beach below the lighthouse, but the viaduct or the lighthouse is the spot."""
    cand = np.argwhere(eligible)
    order = np.argsort(-score[eligible])
    picked: list[tuple[int, int]] = []
    min_d = spacing_m / CELL
    taken = np.zeros_like(eligible)
    rad = int(np.ceil(min_d))
    yy, xx = np.mgrid[-rad:rad + 1, -rad:rad + 1]
    disk = (yy ** 2 + xx ** 2) <= min_d ** 2
    reach = (yy ** 2 + xx ** 2) <= (ANCHOR_REACH * min_d) ** 2
    on = np.where(eligible, anchor, 0) if anchor is not None else None
    H, W = score.shape

    def window(r, c):
        r0, r1 = max(r - rad, 0), min(r + rad + 1, H)
        c0, c1 = max(c - rad, 0), min(c + rad + 1, W)
        return (slice(r0, r1), slice(c0, c1)), (slice(r0 - r + rad, r1 - r + rad), slice(c0 - c + rad, c1 - c + rad))

    for i in order:
        r, c = cand[i]
        if score[r, c] < min_score:
            break
        if taken[r, c]:
            continue
        win, k = window(r, c)
        pin = (int(r), int(c))
        if on is not None:
            ok = (on[win] > 0) & reach[k] & ~taken[win] & (score[win] >= score[r, c] - anchor_margin)
            if ok.any():
                j = np.argmax(np.where(ok, score[win] + ANCHOR_PULL * on[win], -np.inf))
                pin = (win[0].start + j // ok.shape[1], win[1].start + j % ok.shape[1])
        picked.append(pin)
        taken[win] |= disk[k]
        if pin != (r, c):
            win, k = window(*pin)
            taken[win] |= disk[k]
        if len(picked) >= n:
            break
    return sorted(picked, key=lambda rc: -score[rc])


def style_vector(c: dict[str, np.ndarray], p: Profile, cells) -> np.ndarray:
    """A seed's mean raw style features over its cells, to carry it into another region."""
    feats = np.stack([c[k] for k in p.style_features], axis=-1)
    return np.mean([feats[r, cc] for r, cc in cells], axis=0)


def blend(rule_n: np.ndarray, sim: np.ndarray | None, taste: float = TASTE) -> np.ndarray:
    """The final score: rules, plus taste (its share, see taste_share) when there are seed spots or
    ratings to compare with."""
    return rule_n if sim is None else (1 - taste) * rule_n + taste * sim


def soft_cap(x: np.ndarray, knee: float = 0.9) -> np.ndarray:
    """Clip to 0..1 but bend smoothly above `knee`, so places better than the reference region's best
    still rank above each other instead of all tying at 100."""
    x = np.clip(x, 0, None)
    return np.where(x <= knee, x, knee + (1 - knee) * (1 - np.exp(-(x - knee) / (1 - knee))))


# --- How far to trust the obstacle detail where there's no LiDAR (see lidar_confidence).
LIDAR_DETAIL = ("gaps", "lone", "flow", "under")  # components found on the 1 m height grid
CANOPY_TRUST = 0.5  # share of a detail score kept where the heights are all the canopy model's
LIDAR_FULL = 0.8    # a spot this much under LiDAR is trusted in full
LIDAR_MIN = 0.02    # a region with less LiDAR than this has nothing to be more sure of: left as it is
VOM_TRUST = 0.5     # a pixel with VOM trees but no nDSM counts this much as LiDAR (real crowns, no walls/hedges)


def lidar_confidence(c: dict[str, np.ndarray], f: dict[str, np.ndarray], p: Profile,
                     valid: np.ndarray | None = None, keys=LIDAR_DETAIL, trust: float = CANOPY_TRUST,
                     full: float = LIDAR_FULL) -> dict[str, np.ndarray]:
    """The obstacle-detail components (gaps, lone trees, runs, room under trees) shrunk towards a neutral
    value where the spot has little LiDAR. Gap, orbit and run finding is tuned for 1 m LiDAR; on the smooth
    canopy model (open country under `--lidar built`) it finds some gaps that aren't there and misses
    others, so a canopy-only place keeps `trust` of how far it sits from the neutral value and a LiDAR one
    all of it, in proportion to the spot's LiDAR cover (win_mean of lidar_frac, full marks at `full`).
    Neutral is the component's mean over the region's (valid) cells weighted by how little LiDAR they
    have: the canopy model's own average, so a canopy place neither gains nor loses on average, it just
    stops ranking on detail the model can't see. Returns a new dict; other components are untouched."""
    if "lidar_frac" not in f:
        return c
    if "vom_frac" in f:
        f = dict(f, lidar_frac=f["lidar_frac"] + VOM_TRUST * f["vom_frac"])
    valid = np.ones(f["lidar_frac"].shape, bool) if valid is None else valid
    if not valid.any() or float(f["lidar_frac"][valid].mean()) < LIDAR_MIN:
        return c
    conf = np.clip(win_mean(f["lidar_frac"], p.radius_cells) / full, 0.0, 1.0)
    w = (1.0 - conf)[valid]
    if w.sum() <= 0:
        return c
    keep = trust + (1.0 - trust) * conf
    out = dict(c)
    for k in keys:
        if k in c:
            neutral = float((c[k][valid] * w).sum() / w.sum())
            out[k] = neutral + keep * (c[k] - neutral)
    return out
