"""Phase 3 tests: barrier gaps + 8-direction axes, axis-aware links, tricks, 3 styles, v2 export contract."""

import json
import math
import types

import numpy as np
import pandas as pd
import pytest

from spotfinder import config, derived, export, features, lines
from spotfinder.heights import Tile
from spotfinder.rasterize import HOMES_CODE, VIADUCT_CODE


def _tile(ohm, trees=None, bld=None, bldh=None, other=None, land=None, x0=420000, y1=None):
    n = ohm.shape[0]
    z = np.zeros((n, n), dtype=bool)
    zf = np.zeros((n, n), dtype="float32")
    return Tile(
        x0=x0, y1=(560000 + n) if y1 is None else y1,
        ohm=ohm.astype("float32"),
        trees=(ohm if trees is None else trees).astype("float32"),
        bldh=zf if bldh is None else bldh.astype("float32"),
        bld=z if bld is None else bld,
        water=z.copy(),
        ways=np.zeros((n, n), "uint8"),
        porosity=None,
        lidar=z.copy(),
        land=land,
        other=None if other is None else other.astype("float32"),
    )


def _analyse_small(t: Tile, want_lines: bool = False):
    n = t.ohm.shape[0]
    m = 40
    return features.analyse(t, margin=m, size=n - 2 * m, want_lines=want_lines)


def test_diagonal_hedge_gap_is_barrier_with_right_axis():
    """A 45-degree diagonal hedge (5.5 m tall) with a 6 m gap gives gtype='hedge' and a NW-SE axis."""
    n = 280
    rr, cc = np.mgrid[:n, :n]
    # Hedge along SW-NE: r + c = 280, thickness ~4 m, length ~44 m, with a ~6 m break at the centre.
    d_across = np.abs((rr - 140) + (cc - 140)) / math.sqrt(2)
    d_along = np.abs((rr - 140) - (cc - 140)) / math.sqrt(2)
    hedge = (d_across <= 2.0) & (d_along <= 22.0) & (d_along >= 3.0)
    ohm = np.where(hedge, 5.5, 0.0)
    _, gaps, _ = _analyse_small(_tile(ohm))
    assert len(gaps) == 1
    g = gaps[0]
    assert len(g) == len(features.GAP_COLUMNS)
    # Through-axis is perpendicular to SW-NE hedge: NW-SE = (-1/sqrt2, +1/sqrt2) in BNG (up to sign).
    ux, uy, gtype, open_h, open_run = g[7], g[8], g[9], g[10], g[11]
    assert g[5] is True  # through
    assert gtype == "hedge"
    assert abs(math.hypot(ux, uy) - 1.0) < 1e-6
    dot = abs(ux * (-math.sqrt(0.5)) + uy * math.sqrt(0.5))
    assert dot > 0.99, (ux, uy)  # exact 135 deg direction from the 8 axes
    assert 5.0 <= open_h <= 6.0 and open_run >= features.THROUGH_R

    # Also prove 22.5-degree resolution (not just 4 cardinal/45-deg): a 22.5-deg-tilted tree line.
    ang = math.radians(22.5)
    # Barrier runs along (cos 22.5, sin 22.5) in BNG -> in rc: (-sin, cos); through axis is 112.5 deg BNG.
    tx, ty = math.cos(ang), math.sin(ang)
    dr, dc = rr - 140.0, cc - 140.0
    x_bng, y_bng = dc, -dr
    along = np.abs(x_bng * tx + y_bng * ty)
    across = np.abs(-x_bng * ty + y_bng * tx)
    belt = (across <= 2.0) & (along <= 24.0) & (along >= 3.0)
    _, gaps2, _ = _analyse_small(_tile(np.where(belt, 10.0, 0.0)))
    assert len(gaps2) == 1
    ux2, uy2, gt2 = gaps2[0][7], gaps2[0][8], gaps2[0][9]
    assert gt2 == "tree_line"
    expected_u = (-ty, tx)  # 112.5 deg in BNG
    assert abs(ux2 * expected_u[0] + uy2 * expected_u[1]) > 0.99, (ux2, uy2)


def test_two_trees_20m_apart_give_no_gap():
    n = 280
    ohm = np.zeros((n, n))
    ohm[137:143, 120:126] = 10
    ohm[137:143, 146:152] = 10  # 20 m open space between them
    _, gaps, _ = _analyse_small(_tile(ohm))
    assert gaps == []


def test_two_tall_trees_6m_apart_give_tree_pair_with_discounted_quality():
    n = 280
    ohm = np.zeros((n, n))
    ohm[137:143, 130:136] = 10  # 6x6 m tree, 10 m tall (< BARRIER_MIN_M)
    ohm[137:143, 142:148] = 10  # 6 m gap between them
    _, gaps, _ = _analyse_small(_tile(ohm))
    assert len(gaps) == 1
    g = gaps[0]
    assert g[5] is True and g[9] == "tree_pair"
    assert abs(g[7]) < 0.01 and abs(g[8]) > 0.99  # N-S through axis
    # Quality is scaled by TREE_PAIR_Q (0.6) compared to an identical barrier gap.
    g_pair = (140.0, 139.0, 6.0, 10.0, 20.0, True, 1.0, 0.0, 1.0, "tree_pair", 10.0, 20.0)
    g_line = (140.0, 139.0, 6.0, 10.0, 20.0, True, 1.0, 0.0, 1.0, "tree_line", 10.0, 20.0)
    nd = lines.nodes_from([g_pair, g_line], [], np.zeros((n, n), bool), lines.FREESTYLE)
    assert math.isclose(nd[0, 3], nd[1, 3] * lines.TREE_PAIR_Q, rel_tol=1e-6)
    # Two short (6 m) trees 6 m apart are neither a barrier nor tall enough for tree_pair -> dropped.
    ohm[ohm > 0] = 6.0
    _, gaps_short, _ = _analyse_small(_tile(ohm))
    assert gaps_short == []


def test_hole_inside_one_15m_crown_is_dropped():
    n = 280
    rr, cc = np.mgrid[:n, :n]
    crown = np.hypot(rr - 140, cc - 140) <= 7.5  # 15 m diameter (~177 m^2 < CROWN_MAX_M2)
    # Carve a 3 m hole right through the middle (connected at top/bottom, or an interior hole)
    hole = (np.abs(rr - 140) <= 1.5) & (np.abs(cc - 140) <= 1.5)
    ohm = np.where(crown & ~hole, 12.0, 0.0)
    _, gaps, _ = _analyse_small(_tile(ohm))
    assert gaps == []
    # Even a through-slot in a single U-shaped 15 m crown (same connected component < 600 m^2) is dropped.
    slot = (np.abs(cc - 140) <= 1.5) & (rr >= 135)
    ohm2 = np.where(crown & ~slot, 12.0, 0.0)
    _, gaps2, _ = _analyse_small(_tile(ohm2))
    assert gaps2 == []


def test_wall_flank_other_and_building_flank_gtypes():
    n = 280
    ohm = np.zeros((n, n))
    ohm[138:142, 120:136] = 6.0  # wall flanks with a 6 m opening
    ohm[138:142, 142:158] = 6.0
    _, gaps_wall, _ = _analyse_small(_tile(ohm, trees=np.zeros((n, n)), other=ohm))
    assert len(gaps_wall) == 1 and gaps_wall[0][9] == "wall"

    # Even short solid walls (< BARRIER_MIN_M) still count as a wall gap.
    ohm_short = np.zeros((n, n))
    ohm_short[138:142, 132:137] = 6.0  # 5 m wide gate piers
    ohm_short[138:142, 143:148] = 6.0
    _, gaps_short_wall, _ = _analyse_small(_tile(ohm_short, trees=np.zeros((n, n)), other=ohm_short))
    assert len(gaps_short_wall) == 1 and gaps_short_wall[0][9] == "wall"

    # Building flanks (bldh > 0) -> gtype 'building'.
    _, gaps_bld, _ = _analyse_small(_tile(ohm, trees=np.zeros((n, n)), bldh=ohm, bld=ohm > 0))
    assert len(gaps_bld) == 1 and gaps_bld[0][9] == "building"


def test_links_respect_gap_axis_and_continue_through():
    ohm = np.zeros((240, 240), "float32")
    # Gap at (120, 120) with east-west through axis (row=0, col=1).
    gap_node = lines._row(120, 120, lines.GAP, 1.0, lines.END_SKIP, axis=(0.0, 1.0), h=10.0, w=6.0, gt=0, room=15.0)
    # Candidate neighbours 40 m away:
    # 1: 10 deg off east -> accepted, full weight (<= 20 deg)
    # 2: 60 deg off east -> rejected (> 45 deg)
    # 3: 35 deg off east -> accepted, cos(35 deg) scaled
    # 4: straight west (180 deg = 0 deg off -axis) -> accepted
    # 5: 30 deg off west (same side as 4!) -> accepted as a link, but run 4->0->5 must NOT turn back
    pt = lambda deg, d=40.0: (120.0 - d * math.sin(math.radians(deg)), 120.0 + d * math.cos(math.radians(deg)))
    nodes = np.array([
        gap_node,
        lines._row(*pt(10), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(*pt(60), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(*pt(35), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(*pt(180), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(*pt(150), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
    ], dtype="float64")
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    assert 1 in nb[0] and 3 in nb[0] and 4 in nb[0] and 5 in nb[0]
    # Pass 3 (exit legs): a link leaves along the axis for LEAD m and then turns, so 60 deg off is a link now;
    # whether a style may fly that turn is decided per style in the run search (see test_exit_leg_turn_per_style).
    assert 2 in nb[0]

    # Edge value scaling: 10 deg keeps 1.0, 35 deg scales by cos(35 deg).
    cache: dict = {}
    e10 = lines._edge(cache, nodes, None, 0, 1)
    e35 = lines._edge(cache, nodes, None, 0, 3)
    # Pass 3: off-axis value is the turn penalty after the exit leg, not the old cosine: sharper is worth less.
    assert e35[2] < e10[2]

    # Continue-through check: entering gap 0 from west (node 4) may exit east (node 1), NOT back west (node 5).
    e_in = lines._edge(cache, nodes, None, 4, 0)
    e_out_east = lines._edge(cache, nodes, None, 0, 1)
    e_out_west = lines._edge(cache, nodes, None, 0, 5)
    assert lines._step(e_out_east, e_in[1], e_in[4]) is not None
    assert lines._step(e_out_west, e_in[1], e_in[4]) is None
    # A run on just {4, 0, 5} cannot bounce 4 -> 0 -> 5 back out the west side.
    sub_nodes = nodes[[4, 0, 5]]
    sub_nb = [[1], [0, 2], [1]]
    _, path = lines.best_run(0, sub_nodes, sub_nb)
    assert path == [0, 1]


def test_trick_assignment_rules():
    # Power loop needs h >= 12 AND open ground radius >= 10 m (technical only).
    tree_pl_ok = lines._row(50, 50, lines.LONE, 1.0, 6.0, h=14.0, room=12.0)
    tree_pl_tight = lines._row(50, 50, lines.LONE, 1.0, 6.0, h=14.0, room=8.0)
    tree_small = lines._row(50, 50, lines.LONE, 1.0, 6.0, h=9.0, room=12.0)
    assert lines.trick_of(tree_pl_ok, lines.TECHNICAL) == ("power_loop", 2)
    assert lines.trick_of(tree_pl_tight, lines.TECHNICAL) == ("orbit", 1)
    assert lines.trick_of(tree_small, lines.TECHNICAL) == ("orbit", 1)
    assert lines.trick_of(tree_pl_ok, lines.FLOWY) == ("orbit", 1)
    assert lines.trick_of(tree_pl_ok, lines.BEGINNER) == ("orbit", 1)

    # Split-S only >= 18 m (technical); dive in flowy/beginner.
    tree_17 = lines._row(50, 50, lines.LONE, 1.0, 6.0, h=17.5, room=12.0)
    tree_18 = lines._row(50, 50, lines.DIVE, 1.0, 6.0, h=18.0, room=12.0)
    assert lines.trick_of(tree_17, lines.TECHNICAL) == ("power_loop", 2)
    assert lines.trick_of(tree_18, lines.TECHNICAL) == ("split_s", 2)
    assert lines.trick_of(tree_18, lines.FLOWY) == ("dive", 1)
    assert lines.trick_of(tree_18, lines.BEGINNER) == ("dive", 1)

    # Gap difficulty & gap_spin.
    g_wide_open = lines._row(50, 50, lines.GAP, 1.0, 6.0, h=10.0, w=7.0, room=12.0)
    g_wide_short = lines._row(50, 50, lines.GAP, 1.0, 6.0, h=10.0, w=7.0, room=8.0)
    g_mid = lines._row(50, 50, lines.GAP, 1.0, 6.0, h=10.0, w=4.0, room=12.0)
    g_tight = lines._row(50, 50, lines.GAP, 1.0, 6.0, h=10.0, w=2.5, room=12.0)
    assert lines.trick_of(g_wide_open, lines.TECHNICAL) == ("gap_spin", 3)
    assert lines.trick_of(g_wide_open, lines.FLOWY) == ("gap", 1)
    assert lines.trick_of(g_wide_short, lines.TECHNICAL) == ("gap", 1)
    assert lines.trick_of(g_mid, lines.TECHNICAL) == ("gap", 2)
    assert lines.trick_of(g_tight, lines.TECHNICAL) == ("gap", 3)

    # Skim and arch / weave.
    sk = lines._row(50, 50, lines.SKIM, 1.0, 6.0)
    assert lines.trick_of(sk, lines.TECHNICAL) == ("skim", 2)
    assert lines.trick_of(sk, lines.FLOWY) == ("skim", 2)
    assert lines.trick_of(sk, lines.BEGINNER) == ("skim", 1)
    ar = lines._row(50, 50, lines.ARCH, 1.0, 8.0, h=15.0, w=8.0)
    assert lines.trick_of(ar, lines.TECHNICAL, weave=False) == ("arch", 2)
    assert lines.trick_of(ar, lines.TECHNICAL, weave=True) == ("weave", 3)


def _synthetic_scene():
    """380x380 tile (300 m core + 40 m margin) with a tight gap, wide gap, lone 20 m tree, lone 14 m tree,
    and a 120 m tree line so all 3 styles find valid, distinct lines."""
    n = 380
    ohm = np.zeros((n, n), "float32")
    # 1. A 3 m (tight, diff 2) north-south hedge barrier at col 130, opening rows 189..191 -> technical likes it, beginner skips it
    ohm[165:189, 128:132] = 10.0
    ohm[192:216, 128:132] = 10.0
    # 2. A 7 m (wide, diff 1, open run >= 10 m) tree-line barrier at col 170, opening rows 187..193 -> gap_spin in technical, gap in flowy/beginner
    ohm[160:187, 168:172] = 10.0
    ohm[194:220, 168:172] = 10.0
    # 3. Lone 20 m tree at (190, 210) -> split_s in technical, dive in flowy/beginner
    ohm[188:193, 208:213] = 20.0
    # 4. Lone 14 m tree at (190, 245) -> power_loop in technical, orbit in flowy/beginner
    ohm[188:193, 243:248] = 14.0
    # 4b. Lone 10 m tree at (162, 258): ~65 deg turn off east from (190, 245) -> flowy (<=70) takes it, beginner (<=60) stops
    ohm[160:165, 256:261] = 10.0
    # 5. Long east-west tree line along row 225..230, cols 135..265 (130 m long, 6 m wide) -> skim nodes
    ohm[225:231, 135:265] = 10.0
    return _tile(ohm, x0=420000, y1=560000 + n)


def _check_v2_line_contract(ln: dict, min_moves: int = 2):
    assert ln["v"] == 2
    assert ln["style"] in ("flowy", "technical", "beginner")
    assert isinstance(ln["score"], (int, float))
    assert isinstance(ln["length_m"], (int, float))
    assert len(ln["takeoff_xy"]) == 2
    assert len(ln["moves"]) >= min_moves
    max_diff = {"technical": 3, "flowy": 2, "beginner": 1}[ln["style"]]
    for m in ln["moves"]:
        # v1 readers: indices 0-4 unchanged, index 5 bend or None, index 6 x object
        assert len(m) == 7
        kind, lon, lat, dx, dy, bend, x = m
        assert kind in ("gap", "orbit", "dive", "skim", "arch", "edge", "wall")
        assert -10 < lon < 5 and 49 < lat < 62
        assert isinstance(dx, (int, float)) and isinstance(dy, (int, float))
        assert bend is None or (isinstance(bend, list) and len(bend) == 4)
        if x is None:
            continue  # plain move fallback (e.g. edge node without a clear >= 20 m skim)
        assert x["trick"] in lines.TRICK_NAME
        assert x["name"] == lines.TRICK_NAME[x["trick"]]
        assert x["diff"] in (1, 2, 3) and x["diff"] <= max_diff
        if x["trick"] in ("gap", "gap_spin", "arch", "weave"):
            assert set(x.keys()) == {"trick", "name", "diff", "axis", "w", "h", "gtype"}
            ux, uy = x["axis"]
            assert abs(math.hypot(ux, uy) - 1.0) < 1e-3
            assert x["w"] > 0 and x["h"] > 0
            assert x["gtype"] in lines.GTYPES
        elif x["trick"] in ("orbit", "power_loop", "split_s", "dive"):
            assert set(x.keys()) == {"trick", "name", "diff", "tree"}
            assert len(x["tree"]) == 3 and x["tree"][2] >= 6.0
        else:
            assert x["trick"] == "skim"
            assert set(x.keys()) == {"trick", "name", "diff", "from", "to", "side"}
            assert len(x["from"]) == 2 and len(x["to"]) == 2
            assert math.hypot(x["to"][0] - x["from"][0], x["to"][1] - x["from"][1]) >= 19.5
            assert x["side"] in (1, -1)


def test_three_styles_and_exported_json_contract():
    t = _synthetic_scene()
    cx = t.x0 + t.ohm.shape[1] / 2
    cy = t.y1 - t.ohm.shape[0] / 2
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)

    all_lines = export.spot_lines(reader, cx, cy, "line5", radius=120.0)
    assert len(all_lines) == 3
    styles = {ln["style"] for ln in all_lines}
    assert styles == {"technical", "flowy", "beginner"}
    # Best first (non-increasing scores) and no duplicate move-kind sequences.
    scores = [ln["score"] for ln in all_lines]
    assert scores == sorted(scores, reverse=True)
    sigs = [tuple(m[0] for m in ln["moves"]) for ln in all_lines]
    assert len(set(sigs)) == len(sigs)

    by_style = {ln["style"]: ln for ln in all_lines}
    for ln in all_lines:
        _check_v2_line_contract(ln)
    # Technical should contain at least one advanced trick (gap_spin / power_loop / split_s).
    tech_tricks = {m[6]["trick"] for m in by_style["technical"]["moves"] if m[6] is not None}
    assert tech_tricks & {"gap_spin", "power_loop", "split_s"}, tech_tricks
    # Beginner only has diff 1 tricks and wide gaps (w >= 5).
    for m in by_style["beginner"]["moves"]:
        if m[6] is None:
            continue
        assert m[6]["diff"] == 1
        if m[6]["trick"] == "gap":
            assert m[6]["w"] >= 5.0
    # Valid JSON round-trip (no NaN / numpy types).
    dumped = json.dumps({"line": all_lines[0], "lines": all_lines}, allow_nan=False)
    reloaded = json.loads(dumped)
    assert reloaded["line"] == reloaded["lines"][0]


def test_arch_weave_and_gaps_dataframe_columns():
    n = 280
    deck = np.zeros((n, n), "uint8")
    deck[138:143, 80:200] = VIADUCT_CODE  # east-west viaduct deck
    ohm = np.zeros((n, n), "float32")
    ohm[138:143, 80:200] = 20.0
    t = _tile(ohm, trees=np.zeros((n, n)), land=deck, x0=420000, y1=560000 + n)
    _, gaps, lone = _analyse_small(t)
    assert len(gaps) >= 4
    df = pd.DataFrame(gaps, columns=features.GAP_COLUMNS)
    assert (df["gtype"] == "arch").all()
    # Arches under an E-W deck have a N-S through axis (ux ~ 0, |uy| ~ 1).
    assert (df["ux"].abs() < 0.05).all() and (df["uy"].abs() > 0.99).all()

    # Exported line on the viaduct produces weave moves in technical with alternating axis directions.
    t300 = _tile(
        np.pad(ohm, 50), trees=np.zeros((380, 380)), land=np.pad(deck, 50), x0=420000, y1=560000 + 380
    )
    cx, cy = t300.x0 + 190.0, t300.y1 - 190.0
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t300)
    tech = export.spot_line(reader, cx, cy, "line5", radius=120.0, run_style=lines.TECHNICAL)
    assert tech is not None
    _check_v2_line_contract(tech)
    weaves = [m[6] for m in tech["moves"] if m[6]["trick"] == "weave"]
    assert len(weaves) >= 2
    # Consecutive weave arches alternate through-direction (dot < 0).
    a0, a1 = weaves[0]["axis"], weaves[1]["axis"]
    assert a0[0] * a1[0] + a0[1] * a1[1] < -0.9
    # Flowy allows single arch (diff <= 2) but no weave (diff 3); beginner has no arches.
    flowy = export.spot_line(reader, cx, cy, "line5", radius=120.0, run_style=lines.FLOWY)
    assert flowy is None or all(m[6]["trick"] != "weave" for m in flowy["moves"])
    beg = export.spot_line(reader, cx, cy, "line5", radius=120.0, run_style=lines.BEGINNER)
    assert beg is None


def test_skim_geometry_side_and_beginner_offset():
    tall = np.zeros((100, 100), bool)
    tall[20:41, 10:90] = True  # wood on north side (rows 20..40), open field south (rows 41..99)
    node = np.array([44.0, 50.0, lines.SKIM, 1.0, lines.WOOD_EDGE.r])

    # Flying east: wood is on the left (side == 1), 2 m off south face (row 40.5 + 2.0 = 42.5).
    a, b, side = lines.skim_run(tall, node, np.array([0.0, 1.0]), off=lines.SKIM_OFF)
    assert side == 1
    assert abs(a[0] - 42.5) < 0.2 and abs(b[0] - 42.5) < 0.2
    assert b[1] > a[1] and abs((b[1] - a[1]) - lines.SKIM_RUN) < 0.2

    # Flying west: wood is on the right (side == -1).
    a_w, b_w, side_w = lines.skim_run(tall, node, np.array([0.0, -1.0]), off=lines.SKIM_OFF)
    assert side_w == -1 and b_w[1] < a_w[1]

    # Beginner offset is 4 m off (row 40.5 + 4.0 = 44.5).
    a_b, b_b, side_b = lines.skim_run(tall, node, np.array([0.0, 1.0]), off=lines.SKIM_OFF_EASY)
    assert side_b == 1 and abs(a_b[0] - 44.5) < 0.2 and abs(b_b[0] - 44.5) < 0.2


def test_power_loop_open_ground_and_gaps_list_v2():
    n = 280
    ohm = np.zeros((n, n), "float32")
    ohm[137:143, 137:143] = 14.0  # 14 m lone tree in open field
    _, _, lone_open = _analyse_small(_tile(ohm))
    assert len(lone_open) == 1 and lone_open[0][4] >= lines.POWER_LOOP_CLEAR
    nd_open = lines.nodes_from([], [(140.0, 140.0, lone_open[0][2], lone_open[0][3], lone_open[0][4])],
                               np.zeros((n, n), bool), lines.FREESTYLE)
    assert lines.trick_of(nd_open[0], lines.TECHNICAL) == ("power_loop", 2)

    # Put a narrow 5 m post 7 m away: still passes _orbit_clear (small fraction of ring) but < 10 m clear radius.
    ohm[139:141, 150:151] = 5.0
    _, _, lone_tight = _analyse_small(_tile(ohm))
    assert len(lone_tight) == 1 and lone_tight[0][4] < lines.POWER_LOOP_CLEAR
    nd_tight = lines.nodes_from([], [(140.0, 140.0, lone_tight[0][2], lone_tight[0][3], lone_tight[0][4])],
                                np.zeros((n, n), bool), lines.FREESTYLE)
    assert lines.trick_of(nd_tight[0], lines.TECHNICAL) == ("orbit", 1)

    # gaps_list v2 has 9 elements: [lon, lat, width_m, flank_h_m, dx, dy, ux, uy, gtype] and DETAIL_KEYS has lines.
    assert "lines" in export.DETAIL_KEYS
    df = pd.DataFrame(
        [(424010.0, 564020.0, 6.0, 10.0, 24.0, True, 1.0, 0.7071, -0.7071, "hedge", 5.5, 16.0)],
        columns=features.GAP_COLUMNS,
    )
    entries = export._format_gaps(df, 424000.0, 564000.0)
    assert len(entries) == 1 and len(entries[0]) == 9
    lon, lat, w, fh, dx, dy, ux, uy, gt = entries[0]
    assert -10 < lon < 5 and 49 < lat < 62
    assert (w, fh, dx, dy) == (6.0, 10.0, 10.0, 20.0)
    assert (ux, uy, gt) == (0.7071, -0.7071, "hedge")


def test_gap_axis_and_bend_turn_limits_with_via():
    """Bug 1 & missing via={} test: bent links must not bypass the 45-deg gap-axis limit or style max_turn."""
    ohm = np.zeros((240, 240), "float32")
    gap_node = lines._row(120, 120, lines.GAP, 1.0, lines.END_SKIP, axis=(0.0, 1.0), h=10.0, w=6.0, gt=0, room=15.0)
    pt = lambda deg, d=40.0: (120.0 - d * math.sin(math.radians(deg)), 120.0 + d * math.cos(math.radians(deg)))
    nodes = np.array([
        gap_node,
        lines._row(*pt(10), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(*pt(60), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(*pt(80), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
    ], dtype="float64")
    # With via={}, open-air 60-deg and 80-deg off-axis nodes must still be rejected (no fake bend round nothing).
    via_open: dict = {}
    nb_open = lines.links(nodes, ohm, lines.FREESTYLE, via=via_open)
    assert 1 in nb_open[0]
    # Pass 3: off-axis nodes link through the exit leg + a turn (no fake bend needed); styles limit the turn.
    assert 2 in nb_open[0] and 3 in nb_open[0]
    assert (0, 2) not in via_open and (0, 3) not in via_open

    # Blocked straight path at 35 deg off-axis: only a bend whose leg into/out of the gap is <= 45 deg may link.
    nodes_35 = np.array([
        gap_node,
        lines._row(*pt(35, 50.0), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
    ], dtype="float64")
    a_pt, b_pt = nodes_35[0, :2], nodes_35[1, :2]
    u = (b_pt - a_pt) / np.hypot(*(b_pt - a_pt))
    normal = np.array([-u[1], u[0]])  # north-west side (deflects away from east -> > 45 deg)
    # Block straight AND the south bends (f < 0), leaving only the north bend (f > 0, leg = 35 + 26.6 = 61.6 deg > 45).
    ohm_blk = np.zeros((240, 240), "float32")
    mid = (a_pt + b_pt) / 2
    for f in (0.0, -0.25, -0.4):
        wp = mid + f * 50.0 * normal
        r0, c0 = int(round(wp[0])), int(round(wp[1]))
        ohm_blk[r0 - 4:r0 + 5, c0 - 4:c0 + 5] = 12.0
    via_bad_leg: dict = {}
    nb_bad = lines.links(nodes_35, ohm_blk, lines.FREESTYLE, via=via_bad_leg)
    # Pass 3: the link leaves along the axis first, so it exists; the style's max turn judges it in the run.
    assert nb_bad == [[1], [0]]

    # Block straight only on a 0-deg aligned pair with a wide clump forcing f = +/-0.4 (77.3 deg interior bend turn).
    nodes_wide = np.array([
        lines._row(120, 80, lines.GAP, 1.0, 6.0, axis=(0.0, 1.0), h=10.0, w=6.0, gt=0, room=15.0),
        lines._row(120, 130, lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
    ], dtype="float64")
    ohm_wide = np.zeros((240, 240), "float32")
    # Pass 3: links start at the gap exit (120, 88); this clump blocks straight and f = +/-0.25, f = +/-0.4 bends clear.
    ohm_wide[110:131, 106:112] = 12.0
    via_sharp: dict = {}
    nb_sharp = lines.links(nodes_wide, ohm_wide, lines.FREESTYLE, via=via_sharp)
    assert nb_sharp == [[1], [0]] and (0, 1) in via_sharp
    # Technical (max_turn=115) accepts the 77.3-deg bend; flowy (<=70) and beginner (<=60) must reject it.
    assert lines.beam_run(0, nodes_wide, nb_sharp, via_sharp, style=lines.TECHNICAL)[1] == [0, 1]
    assert lines.beam_run(0, nodes_wide, nb_sharp, via_sharp, style=lines.FLOWY)[1] == [0]
    assert lines.beam_run(0, nodes_wide, nb_sharp, via_sharp, style=lines.BEGINNER)[1] == [0]

    # Manually populated via whose bend leg exceeds 45 deg off gap axis is rejected by _step and beam_run.
    via_manual = {(0, 1): (85.0, 85.0)}  # leg from (120, 80) to (85, 85) is ~82 deg off east axis
    cache: dict = {}
    e_bad = lines._edge(cache, nodes_wide, via_manual, 0, 1, lines.TECHNICAL)
    assert lines._step(e_bad, None, 0, lines.TECHNICAL) is None
    # Pass 3: beam_run tries both ports of the gap; every candidate that flies this 133-deg bend is refused,
    # but leaving through the other side of the gap is a legal run, so it isn't asserted away here.
    for e in lines._edges({}, nodes_wide, [[1], [0]], via_manual, 0, 1, lines.TECHNICAL):
        if len(e) > 6 and e[6] > lines.TECHNICAL.max_turn:
            assert lines._step(e, None, 0, lines.TECHNICAL) is None


def test_skim_run_approach_side_pca_length_and_clearance():
    """Bug 2: skim_run uses approach side, edge PCA, >= 20 m edge length, clear corridor, and falls back to plain move."""
    # (a) Treeline node sits on north edge (as _thin picks): approaching from south puts skim on the SOUTH side.
    tall = np.zeros((100, 100), bool)
    tall[40:46, 10:90] = True  # 6 m thick E-W treeline
    node_tl = np.array([40.0, 50.0, lines.SKIM, 1.0, lines.END_SKIP])
    sk_south = lines.skim_run(tall, node_tl, np.array([0.0, 1.0]), off=lines.SKIM_OFF, approach=np.array([75.0, 50.0]))
    assert sk_south is not None
    a_s, b_s, side_s = sk_south
    assert a_s[0] > 45.5 and b_s[0] > 45.5 and abs(a_s[0] - 47.5) < 0.2
    assert side_s == 1  # flying east, treeline is to the north (left)
    sk_north = lines.skim_run(tall, node_tl, np.array([0.0, 1.0]), off=lines.SKIM_OFF, approach=np.array([10.0, 50.0]))
    assert sk_north is not None
    assert sk_north[0][0] < 39.5 and abs(sk_north[0][0] - 37.5) < 0.2 and sk_north[2] == -1

    # 1-px hedge: approach side decides north vs south unambiguously.
    hedge = np.zeros((100, 100), bool)
    hedge[40, 10:90] = True
    sk_h_s = lines.skim_run(hedge, node_tl, np.array([0.0, 1.0]), off=lines.SKIM_OFF, approach=np.array([70.0, 50.0]))
    sk_h_n = lines.skim_run(hedge, node_tl, np.array([0.0, 1.0]), off=lines.SKIM_OFF, approach=np.array([10.0, 50.0]))
    assert sk_h_s is not None and abs(sk_h_s[0][0] - 42.5) < 0.2
    assert sk_h_n is not None and abs(sk_h_n[0][0] - 37.5) < 0.2

    # (b) Isotropic shapes (square 10x10 building, 5 m lone tree) are rejected; 25x25 building gets E-W south face.
    sq10 = np.zeros((100, 100), bool)
    sq10[30:40, 45:55] = True
    assert lines.skim_run(sq10, np.array([43.0, 50.0, lines.SKIM, 1.0, lines.WALLS.r]), np.array([0.0, 1.0])) is None
    tree5 = np.zeros((100, 100), bool)
    tree5[35:40, 48:53] = True
    assert lines.skim_run(tree5, np.array([44.0, 50.0, lines.SKIM, 1.0, lines.WOOD_EDGE.r]), np.array([0.0, 1.0])) is None
    sq25 = np.zeros((100, 100), bool)
    sq25[15:40, 38:63] = True
    sk_b = lines.skim_run(sq25, np.array([43.0, 50.0, lines.SKIM, 1.0, lines.WALLS.r]), np.array([0.0, 1.0]))
    assert sk_b is not None and abs(sk_b[0][0] - 41.5) < 0.2 and abs(sk_b[1][0] - 41.5) < 0.2

    # (c) Short edge (< 20 m) and tall/blocked corridor obstructions are rejected.
    short_wall = np.zeros((100, 100), bool)
    short_wall[36:40, 43:57] = True  # only 14 m long
    assert lines.skim_run(short_wall, np.array([43.0, 50.0, lines.SKIM, 1.0, lines.WALLS.r]), np.array([0.0, 1.0])) is None
    obstructed = np.zeros((100, 100), bool)
    obstructed[36:40, 20:80] = True
    obstructed[42, 55] = True  # tall obstacle right on the skim path (row 41.5)
    assert lines.skim_run(obstructed, np.array([43.0, 50.0, lines.SKIM, 1.0, lines.WALLS.r]), np.array([0.0, 1.0])) is None
    clear_wall = np.zeros((100, 100), bool)
    clear_wall[36:40, 20:80] = True
    blocked = np.zeros((100, 100), bool)
    blocked[41:43, 54:58] = True
    assert lines.skim_run(
        clear_wall, np.array([43.0, 50.0, lines.SKIM, 1.0, lines.WALLS.r]), np.array([0.0, 1.0]), blocked=blocked
    ) is None

    # (d) Export falls back to plain move (x=None) when skim_run returns None instead of fabricating from/to.
    t = _tile(np.where(short_wall, 10.0, 0.0))
    nodes = np.array([
        lines._row(70, 50, lines.LONE, 1.0, 6.0, h=10.0, room=12.0),
        lines._row(43, 50, lines.SKIM, 1.0, lines.WALLS.r),
    ], dtype="float64")
    px = t.x0 + nodes[:, 1] + 0.5
    py = t.y1 - nodes[:, 0] - 0.5
    extra, _ = export._move_extra(
        t, short_wall, nodes, [0, 1], 1, {}, (80, 50), t.x0 + 50.0, t.y1 - 50.0, px, py, lines.TECHNICAL, None
    )
    assert extra is None


def test_gap_cap_applied_after_home_and_through_filtering(monkeypatch):
    """Bug 3: wood holes and keep-off housing gaps must not consume GAP_CAP slots before real hedge gaps."""
    # Small tile with 12 tall non-through wood holes + 12 tall home-ground gaps + 5 real 5.5 m hedge gaps,
    # with GAP_CAP lowered to 8 so pre-filter truncation drops all 5 hedge gaps.
    monkeypatch.setattr(features, "GAP_CAP", 8)
    n = 380
    ohm = np.zeros((n, n), "float32")
    land = np.zeros((n, n), "uint8")
    # 12 canopy holes (14 m wood) in north-west quadrant -> non-through, tall flanks
    ohm[45:145, 45:165] = 14.0
    for i in range(4):
        for j in range(3):
            r0, c0 = 55 + i * 22, 55 + j * 30
            ohm[r0:r0 + 4, c0:c0 + 4] = 0.0
    # 12 gaps on HOMES_CODE (keep-off) in north-east quadrant -> through=True, 12 m flanks, but at_home
    land[45:165, 190:335] = HOMES_CODE
    for i in range(3):
        r0 = 60 + i * 36
        ohm[r0:r0 + 4, 195:330] = 12.0
        for j in range(4):
            c0 = 212 + j * 28
            ohm[r0:r0 + 4, c0:c0 + 6] = 0.0
    # 5 real 5.5 m hedge gaps in the south open field (through=True, not at_home)
    ohm[250:254, 60:320] = 5.5
    for j in range(5):
        c0 = 80 + j * 45
        ohm[250:254, c0:c0 + 6] = 0.0
    _, gaps, _ = _analyse_small(_tile(ohm, land=land))
    hedge_gaps = [g for g in gaps if g[9] == "hedge"]
    assert len(hedge_gaps) == 5

    # When more than GAP_CAP real through gaps exist, cap keeps only the top GAP_CAP by quality.
    monkeypatch.setattr(features, "GAP_CAP", 3)
    ohm2 = np.zeros((n, n), "float32")
    for k, h in enumerate((5.5, 6.5, 9.0, 12.0, 15.0)):
        r0 = 65 + k * 52
        ohm2[r0:r0 + 4, 100:177] = h
        ohm2[r0:r0 + 4, 183:260] = h
    _, gaps2, _ = _analyse_small(_tile(ohm2))
    assert len(gaps2) == 3
    assert sorted(round(g[3], 1) for g in gaps2) == [9.0, 12.0, 15.0]


def test_flared_asymmetric_gap_keeps_through_and_axis():
    """Bug 4: a flared gap (wide on one side, narrower flyable choke on the other) stays through with right axis."""
    n = 280
    ohm = np.zeros((n, n), "float32")
    # E-W barrier (through axis N-S) with a flared opening:
    # north choke (rows 136..139): 4 m wide (cols 138..141 open)
    # south flare (rows 140..146): 10 m wide (cols 135..144 open -> hw = 5.0, choke dt = 2.0 < hw - 1.0)
    ohm[136:140, 110:138] = 10.0
    ohm[136:140, 142:170] = 10.0
    ohm[140:147, 110:135] = 10.0
    ohm[140:147, 145:170] = 10.0
    _, gaps, _ = _analyse_small(_tile(ohm))
    assert len(gaps) == 1
    g = gaps[0]
    assert g[5] is True  # through
    assert g[11] >= features.THROUGH_R  # open_run_m
    assert abs(g[7]) < 0.05 and abs(g[8]) > 0.99  # N-S through axis


def test_flank_own_component_and_split_building_wall_flanks():
    """Bug 5: disconnected bushes do not form a tree_line barrier; split building+wall flanks classify by combined share."""
    n = 280
    # (a) Disconnected 4x4 m bushes (7 m tall, < TREE_PAIR_MIN_H) spaced 2 m apart on each side of a 6 m opening.
    ohm = np.zeros((n, n), "float32")
    for c0 in (121, 127, 133, 143, 149, 155):
        ohm[138:142, c0:c0 + 4] = 7.0
    _, gaps_bushes, _ = _analyse_small(_tile(ohm))
    assert gaps_bushes == []

    # (b) Short (5 m, < BARRIER_MIN_M) split flanks: 40% building + 40% wall + 20% tree (neither > 0.5 alone,
    #     combined 0.80 >= 0.5). Larger share picks building vs wall.
    def _split_tile(bld_cols_off, hard_cols_off):
        o = np.zeros((n, n), "float32")
        tr = np.zeros((n, n), "float32")
        bld = np.zeros((n, n), bool)
        bldh = np.zeros((n, n), "float32")
        oth = np.zeros((n, n), "float32")
        # Two 5x5 flanks (rows 138..142) with a 6 m opening (cols 137..142)
        for base_c, step in ((136, -1), (143, 1)):
            for k in range(5):
                c = base_c + step * k
                o[138:143, c] = 8.0
                if k in bld_cols_off:
                    bld[138:143, c] = True
                    bldh[138:143, c] = 8.0
                elif k in hard_cols_off:
                    oth[138:143, c] = 8.0
                else:
                    tr[138:143, c] = 8.0
        return _tile(o, trees=tr, bld=bld, bldh=bldh, other=oth)

    # 2/5 (40%) bld + 2/5 (40%) wall + 1/5 (20%) tree -> solid 80% >= 50%, bld >= hard -> building
    # Wait: test asymmetric 45% vs 35% too, or 2 cols bld (40%) + 2 cols hard (40%) -> building;
    # and 1 col bld (20%) + 2 cols hard (40%) -> solid 60% >= 50%, hard > bld -> wall!
    _, gaps_bld, _ = _analyse_small(_split_tile({0, 1}, {2, 3}))
    assert len(gaps_bld) == 1 and gaps_bld[0][9] == "building"
    _, gaps_wall, _ = _analyse_small(_split_tile({0}, {1, 2}))
    assert len(gaps_wall) == 1 and gaps_wall[0][9] == "wall"


def test_lone_tree_below_6m_has_no_orbit_trick():
    """Bug 6: lone trees 5 <= h < 6 must not get trick='orbit' per contract (h >= 6)."""
    tree_5_5 = lines._row(50, 50, lines.LONE, 1.0, 6.0, h=5.5, room=12.0)
    tree_6_0 = lines._row(50, 50, lines.LONE, 1.0, 6.0, h=6.0, room=12.0)
    for rs in lines.RUN_STYLES:
        assert lines.trick_of(tree_5_5, rs)[0] is None
        assert lines.trick_of(tree_6_0, rs) == ("orbit", 1)
        assert lines.allowed(np.array([tree_5_5, tree_6_0]), rs).tolist() == [False, True]

    # End-to-end: a 5.5 m lone tree next to two 12 m lone trees never exports as trick='orbit'.
    n = 380
    ohm = np.zeros((n, n), "float32")
    ohm[188:193, 148:153] = 5.5   # below 6 m: no orbit trick
    ohm[188:193, 188:193] = 12.0  # valid orbit / power_loop
    ohm[188:193, 228:233] = 12.0  # valid orbit / power_loop
    t = _tile(ohm, x0=420000, y1=560000 + n)
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)
    all_lines = export.spot_lines(reader, t.x0 + 190.0, t.y1 - 190.0, "line5", radius=120.0)
    assert all_lines
    for ln in all_lines:
        for m in ln["moves"]:
            x = m[6]
            if x is not None and x["trick"] in ("orbit", "power_loop", "split_s", "dive"):
                assert x["tree"][2] >= 6.0


def test_takeoff_for_first_move_gap_stands_on_entry_side():
    """Bug 7: when path[0] is a GAP, takeoff stands on the entry side (behind -axis), not the exit side."""
    # Direct takeoff check: gap at (100, 100), flying east (0, 1), hint strongly on the east (exit) side.
    solid = np.zeros((200, 200), "float32")
    open_ = np.ones((200, 200), bool)
    tk = lines.takeoff(
        np.array([100.0, 100.0]), 6.0, solid, open_, lines.FREESTYLE, None,
        hint=(100.0, 160.0), entry_axis=(0.0, 1.0),
    )
    assert tk is not None and tk[1] < 100  # west of the gap (behind -axis)

    # End-to-end export check: N-S stone wall at col 150 with E-W gap at (190, 150), lone tree EAST at (190, 195).
    n = 380
    ohm = np.zeros((n, n), "float32")
    wall = np.zeros((n, n), "float32")
    tr = np.zeros((n, n), "float32")
    wall[100:188, 148:152] = 6.0  # > 300 m^2 hard wall (not lone, not treeline, not wood edge)
    wall[194:280, 148:152] = 6.0
    tr[188:193, 193:198] = 14.0   # lone tree east of gap -> path [gap, tree] flies east (+x)
    ohm = np.maximum(wall, tr)
    t = _tile(ohm, trees=tr, other=wall, x0=420000, y1=560000 + n)
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)
    gap_x = t.x0 + 150.0
    gap_y = t.y1 - 191.0
    # Hint placed far EAST (exit side) and radius tight around the gap so path starts at the gap.
    ln = export.spot_line(reader, gap_x, gap_y, "line5", radius=15.0, hint=(gap_x + 60.0, gap_y))
    assert ln is not None
    m0 = ln["moves"][0]
    assert m0[0] == "gap" and m0[6]["axis"][0] > 0.9  # flying east through gap
    tk_x, tk_y = ln["takeoff_xy"]
    ux, uy = m0[6]["axis"]
    # Vector from takeoff to gap must align with +axis (takeoff is on the entry side, behind -axis).
    assert (gap_x - tk_x) * ux + (gap_y - tk_y) * uy > 0


def test_derived_gap_quality_discounts_tree_pair(monkeypatch, tmp_path):
    """Missing item: derived.gap_quality applies TREE_PAIR_Q (0.6) to tree_pair gaps in both gq5 and gqw."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    reg = config.Region("t", "t", (0, 0, 200, 200))
    pd.DataFrame({
        "x": [25.0, 125.0],
        "y": [175.0, 175.0],
        "width_m": [4.5, 4.5],
        "flank_h_m": [13.0, 13.0],
        "through": [True, True],
        "gtype": ["tree_line", "tree_pair"],
    }).to_parquet(reg.out_dir / "gaps.parquet")
    gq = derived.gap_quality(reg, (4, 4))
    assert gq["gq5"][0, 0] > 0 and gq["gqw"][0, 0] > 0
    assert gq["gq5"][0, 2] == pytest.approx(gq["gq5"][0, 0] * lines.TREE_PAIR_Q, rel=1e-5)
    assert gq["gqw"][0, 2] == pytest.approx(gq["gqw"][0, 0] * lines.TREE_PAIR_Q, rel=1e-5)


def test_skim_limits_max_two_no_consecutive_distinct_components():
    """Follow-up 1 & 4: <= 2 skims per line, never two in a row, distinct edge components, skim <= 0.6 x gap,
    and technical includes a gap on a scene with a long tree line + 2 gaps + a lone tree."""
    # Every style values skims at <= 0.6 x gap value.
    assert lines.VALUE[lines.SKIM] <= 0.6 * lines.VALUE[lines.GAP]
    for rs in lines.RUN_STYLES:
        assert rs.value[lines.SKIM] <= 0.6 * rs.value[lines.GAP] + 1e-9

    # Scene with a 200 m long tree line + 2 barrier gaps + 1 lone tree.
    n = 380
    ohm = np.zeros((n, n), "float32")
    # Long 200 m east-west tree line along rows 228..233 (spawns 8 skim nodes on 1 component).
    ohm[228:234, 90:290] = 10.0
    # Second separate 80 m tree line north at rows 135..140 (distinct edge component).
    ohm[135:141, 120:200] = 10.0
    # Two barrier gaps along row 185 (through axis E-W) at col 130 and col 175.
    ohm[162:183, 128:132] = 10.0
    ohm[189:210, 128:132] = 10.0
    ohm[162:183, 173:177] = 10.0
    ohm[189:210, 173:177] = 10.0
    # Lone 14 m tree at (186, 220).
    ohm[184:189, 218:223] = 14.0
    t = _tile(ohm, x0=420000, y1=560000 + n)

    # Check node-level run invariants across all styles (all_runs).
    _, _, _, runs = features.analyse(t, size=300, want_lines=True)
    nodes, _, _, _, via, nb = runs["line5"]
    for rs in lines.RUN_STYLES:
        _, paths = lines.all_runs(nodes, nb, via, style=rs)
        for p in paths:
            skims = [j for j in p if int(nodes[j, 2]) == lines.SKIM]
            assert len(skims) <= 2
            assert all(not (int(nodes[a, 2]) == lines.SKIM and int(nodes[b, 2]) == lines.SKIM)
                       for a, b in zip(p, p[1:]))
            comps = [int(nodes[j, lines.NCOMP]) for j in skims if int(nodes[j, lines.NCOMP]) > 0]
            assert len(comps) == len(set(comps))

    # Check exported lines: <= 2 skims, never two skims in a row, technical includes a gap.
    cx, cy = t.x0 + n / 2, t.y1 - n / 2
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)
    all_lines = export.spot_lines(reader, cx, cy, "line5", radius=125.0)
    assert all_lines
    skim_kinds = {"skim", "edge", "wall"}
    for ln in all_lines:
        _check_v2_line_contract(ln)
        ks = [m[0] for m in ln["moves"]]
        assert sum(k in skim_kinds for k in ks) <= 2
        assert all(not (a in skim_kinds and b in skim_kinds) for a, b in zip(ks, ks[1:]))
    tech = export.spot_line(reader, cx, cy, "line5", radius=125.0, run_style=lines.TECHNICAL)
    assert tech is not None
    assert any(m[0] == "gap" for m in tech["moves"])


def test_styles_differ_and_dedupe_same_move_kinds():
    """Follow-up 2: technical requires a reachable technical trick when available; duplicate move-kind orders are deduped."""
    # Scene with a reachable gap AND a separate 2-orbit + skim cluster (where orbits are 8 m, non-tech).
    # Technical must pick a line containing the gap; duplicate move-kind sequences across styles are collapsed.
    n = 380
    ohm = np.zeros((n, n), "float32")
    # 2 non-tech 8 m lone trees + long tree line (flowy likes orbits + skim).
    ohm[188:193, 130:135] = 8.0
    ohm[188:193, 175:180] = 8.0
    ohm[225:231, 100:260] = 9.0
    # One barrier gap (5.5 m hedge, E-W axis) reachable from the trees.
    ohm[140:187, 218:222] = 5.5
    ohm[193:220, 218:222] = 5.5
    t = _tile(ohm, x0=420000, y1=560000 + n)
    cx, cy = t.x0 + n / 2, t.y1 - n / 2
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)

    tech = export.spot_line(reader, cx, cy, "line5", radius=125.0, run_style=lines.TECHNICAL)
    assert tech is not None
    tech_tricks = {m[6]["trick"] for m in tech["moves"] if m[6] is not None}
    assert tech_tricks & lines.TECH_TRICKS

    # Scene with ONLY two 9 m lone trees (all 3 styles fly ['orbit', 'orbit']): spot_lines keeps only 1 (the best).
    ohm_same = np.zeros((n, n), "float32")
    ohm_same[188:193, 165:170] = 9.0
    ohm_same[188:193, 210:215] = 9.0
    t_same = _tile(ohm_same, x0=420000, y1=560000 + n)
    reader_same = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t_same)
    deduped = export.spot_lines(reader_same, cx, cy, "line5", radius=125.0)
    assert len(deduped) == 1
    assert [m[0] for m in deduped[0]["moves"]] == ["orbit", "orbit"]


def test_no_gaps_scene_still_gives_a_line():
    """Follow-up 3 & 4: scenes with zero gaps still build a valid line from orbits / dives / one skim / fallback reach."""
    n = 380
    cx, cy = 420000 + n / 2, 560000 + n / 2

    # (a) No gaps: 2 lone trees + a long tree line -> valid 3-move line with <= 1 skim on the tree line.
    ohm = np.zeros((n, n), "float32")
    ohm[188:193, 145:150] = 10.0  # orbit
    ohm[188:193, 225:230] = 20.0  # dive / split_s
    ohm[225:231, 100:280] = 10.0  # long tree line
    t = _tile(ohm, x0=420000, y1=560000 + n)
    _, gaps, _ = _analyse_small(t)
    assert gaps == []
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)
    all_lines = export.spot_lines(reader, cx, cy, "line5", radius=125.0)
    assert all_lines
    for ln in all_lines:
        _check_v2_line_contract(ln)
        ks = [m[0] for m in ln["moves"]]
        assert len(ks) >= 2
        assert sum(k in ("skim", "edge", "wall") for k in ks) <= 2

    # (b) No gaps and sparse lone trees 95 m apart (> FREESTYLE.max_link = 70 m): fallback reach still gives a line.
    ohm_sparse = np.zeros((n, n), "float32")
    ohm_sparse[188:193, 140:145] = 10.0
    ohm_sparse[188:193, 235:240] = 14.0  # 95 m east
    t_sparse = _tile(ohm_sparse, x0=420000, y1=560000 + n)
    reader_sparse = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t_sparse)
    sparse_lines = export.spot_lines(reader_sparse, cx, cy, "line5", radius=125.0)
    assert sparse_lines and len(sparse_lines[0]["moves"]) == 2

    # (c) cine85 (WHOOP) with a 6.5 m gap + lone tree 45 m away (previously dropped by gap_max_w=5 & max_link=35).
    ohm_w = np.zeros((n, n), "float32")
    ohm_w[165:187, 168:172] = 10.0
    ohm_w[194:216, 168:172] = 10.0  # ~6.5 m gap
    ohm_w[188:193, 212:217] = 10.0  # 44 m east
    t_w = _tile(ohm_w, x0=420000, y1=560000 + n)
    reader_w = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t_w)
    whoop_lines = export.spot_lines(reader_w, cx, cy, "linew", radius=75.0)
    assert whoop_lines and any(m[0] == "gap" for m in whoop_lines[0]["moves"])





def test_lone_move_is_still_a_line():
    """A spot whose only feature is one hedge gap (nothing to chain it to) gets a one-move line, not none."""
    n = 380
    cx, cy = 420000 + n / 2, 560000 + n / 2
    ohm = np.zeros((n, n), "float32")
    ohm[100:280, 186:189] = 3.0   # a long north-south hedge ...
    ohm[187:193, 186:189] = 0.0   # ... with one 6 m gap in it, by the spot
    ohm[100:280, 186:189] = np.where(ohm[100:280, 186:189] > 0, 5.5, 0.0)
    t = _tile(ohm, x0=420000, y1=560000 + n)
    reader = types.SimpleNamespace(tile=lambda x0, y0, size, margin: t)
    out = export.spot_lines(reader, cx, cy, "line5", radius=60.0)
    assert out, "a single barrier gap should still give a line"
    for ln in out:
        _check_v2_line_contract(ln, min_moves=1)
    assert any(m[6] and m[6]["trick"] in ("gap", "gap_spin") for ln in out for m in ln["moves"])


def test_exit_leg_turn_per_style():
    """Pass 3: through a gap and out along its axis, then an 80 deg turn to the next tree: technical (115) flies it,
    beginner (60) doesn't."""
    ohm = np.zeros((240, 240), "float32")
    gap_node = lines._row(120, 120, lines.GAP, 1.0, lines.END_SKIP, axis=(0.0, 1.0), h=10.0, w=6.0, gt=0, room=15.0)
    pt = lambda deg, d=40.0: (120.0 - d * math.sin(math.radians(deg)), 120.0 + d * math.cos(math.radians(deg)))
    nodes = np.array([
        gap_node,
        lines._row(*pt(180), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),  # west: the way in
        lines._row(*pt(80), lines.LONE, 1.0, 6.0, h=10.0, room=12.0),   # 80 deg off the way out
    ], dtype="float64")
    nb = lines.links(nodes, ohm, lines.FREESTYLE)
    tech = lines.beam_run(1, nodes, nb, None, style=lines.TECHNICAL)[1]
    beg = lines.beam_run(1, nodes, nb, None, style=lines.BEGINNER)[1]
    assert tech[:3] == [1, 0, 2]
    assert beg[:2] != [1, 0] or 2 not in beg
