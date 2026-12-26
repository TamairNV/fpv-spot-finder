"""gates.py: barriers open where something goes through them, and only there."""
import numpy as np
import shapely

from spotfinder import gates
from spotfinder.rooftops import square_frame

F = square_frame(1000, 1000)          # its middle: 320160, 320160


def run(bar, *roads):
    lines, widths = [shapely.LineString(np.asarray(r, float) + [F.cx, F.cy]) for r, _ in roads], np.array([w for _, w in roads], float)
    s = {"bar": [{"k": "fence", "h": 180, "p": (np.asarray(bar, float) * [100, -100]).astype(int).ravel().tolist()}]}
    n = gates.cut(s, F, shapely.STRtree(np.array(lines, dtype=object)), widths)
    return n, [shapely.LineString(np.asarray(b["p"]).reshape(-1, 2) / [100, -100]) for b in s["bar"]], s, (lines, widths)


def test_a_road_through_a_fence():
    n, parts, s, (lines, widths) = run([(-20, 0), (20, 0)], ([(0, -30), (0, 30)], 5.0))
    assert n == 1 and len(parts) == 2 and abs(sum(p.length for p in parts) - (40 - 6)) < 0.05
    assert all(b["k"] == "fence" and b["h"] == 180 for b in s["bar"])
    assert gates.cut(s, F, shapely.STRtree(np.array(lines, dtype=object)), widths) == 0, "a second run changes nothing"


def test_a_fence_beside_a_road_stays():
    assert run([(-40, 2.0), (40, 2.4)], ([(-60, 0), (60, 0)], 5.0))[0] == 0          # inside its guessed width all the way
    assert run([(-20, 6), (20, 6)], ([(-60, 0), (60, 0)], 5.0))[0] == 0


def test_the_other_half_of_an_opening_at_the_edge():
    # the road runs 1 m beyond the square: its half of the opening is made here all the same
    n, parts, _, _ = run([(130, 0), (160, 0)], ([(161, -30), (161, 30)], 5.0))
    assert n == 1 and abs(parts[0].bounds[2] - 158) < 0.05


def test_two_roads_close_together_make_one_opening():
    n, parts, _, _ = run([(-20, 0), (20, 0)], ([(-3, -30), (-3, 30)], 5.0), ([(3, -30), (3, 30)], 5.0))
    assert n == 1 and len(parts) == 2


def box(x, z, w, d, h, **more):
    v = [(x - w / 2, h, z - d / 2), (x + w / 2, h, z - d / 2), (x + w / 2, h, z + d / 2), (x - w / 2, h, z + d / 2)]
    return {"v": [int(c * 100) for p in v for c in p], "f": [0, 1, 2, 0, 2, 3], "base": 0, "ridge": int(h * 100), **more}


def test_vehicles_in_a_road_go_and_buildings_stay():
    road = lambda z: shapely.LineString(np.array([(-100, -z), (100, -z)], float) + [F.cx, F.cy])
    tree, widths, kinds = shapely.STRtree(np.array([road(0), road(40)], dtype=object)), np.array([7.3, 3.6]), np.array([0, 2])
    bus, mapped, beside = box(0, 1.5, 11, 2.6, 3.2), box(30, 0, 11, 2.6, 3.2, k="house"), box(0, 6.5, 11, 5, 3.2)
    van, gatehouse, hall = box(0, 40, 6, 2.2, 2.6), box(20, 40, 3, 3, 9.0), box(-40, 0, 40, 30, 8)
    house, corner = box(70, 8, 10, 8, 7, k="house"), box(70, 2.4, 4, 3, 3)
    porch, lorries = box(70, 0.0, 3, 1.8, 3), [box(-80, 0, 8, 2.5, 3.5), box(-71.8, 0, 8, 2.5, 3.5)]          # an extension reaching into a road drawn too wide
    s = {"b": [bus, mapped, beside, van, gatehouse, hall, house, corner, porch, *lorries]}
    assert gates.parked(s, F, tree, widths, kinds) == 4 and s["b"] == [mapped, beside, gatehouse, hall, house, corner, porch]


def test_a_gate_by_the_corner_a_ring_ends_in_opens_only_itself():
    ring = [(0, 0), (40, 0), (40, -40), (0, -40), (0, 0)]
    n, parts, *_ = run(ring, ([(-20, -1), (20, -1)], 5.0))
    assert n >= 1 and sum(p.length for p in parts) > 140
