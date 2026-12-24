"""Trees taken for buildings"""
import numpy as np

from spotfinder import nothouses as N


class T:          # 1 m cells, row 0 in the north
    a, e, c, f = 1.0, -1.0, 0.0, 200.0


def box(x0, z0, x1, z1, up=8, k=""):
    v = [c for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1)) for c in (x * 100, 1000 + up * 100, z * 100)]
    return {"k": k, "m": "brick", "t": "flat", "base": 1000, "eave": 1000 + up * 100, "v": v, "f": [0, 1, 2, 0, 2, 3], "w": []}


def run(b, wood, mapped=(), **kw):
    veg = np.zeros((200, 200), np.uint8)
    for x0, z0, x1, z1 in wood:
        veg[100 + z0:100 + z1, 100 + x0:100 + x1] = 90
    import shapely
    tree = shapely.STRtree([shapely.box(100 + x0, 100 - z1, 100 + x1, 100 - z0) for x0, z0, x1, z1 in mapped])

    def known(p):
        hit = np.zeros(len(p), bool)
        hit[tree.query(p, predicate="dwithin", distance=N.AWAY_M)[0]] = True
        return hit
    s = {"size": 32000, "b": b, **kw}
    got = N.clear(s, lambda x, z: (100 + np.asarray(x), 100 - np.asarray(z)), known, N.Trees(veg, T))
    return s, got


def test_a_tower_in_a_wood_becomes_a_tree():
    s, got = run([box(0, 0, 4, 4), box(4, 0, 6, 4, 6)], [(-20, -20, 20, 20)], tk=[1], trees=[5000, 0, 900, 300, 200])
    assert got == (1, 1) and s["b"] == []
    x, z, h, r, c = s["trees"][5:]
    assert (x, z, h) == (300, 200, 800) and 120 <= r <= 360 and 0 < c < h
    assert s["tk"] == [1, 0]


def test_houses_extensions_and_what_stands_in_the_open_stay():
    wood = [(-20, -20, 20, 20)]
    assert run([box(0, 0, 4, 4)], wood, mapped=[(7, 0, 15, 9)])[1] == (0, 0)          # by a mapped house
    assert run([box(0, 0, 4, 4)], [])[1] == (0, 0)                                     # no trees in the tree map
    assert run([box(0, 0, 4, 4)], [(0, 0, 4, 4)])[1] == (0, 0)                         # on it, but none round it
    assert run([box(0, 0, 4, 4, k="ship")], wood)[1] == (0, 0)
    assert run([box(0, 0, 4, 4, 4)], wood)[1] == (0, 0)                                # a garage under a tree


def test_a_tree_that_is_there_already_isnt_doubled_and_a_big_one_is_several():
    s, got = run([box(0, 0, 4, 4)], [(-20, -20, 20, 20)], trees=[200, 100, 700, 300, 200])
    assert got == (1, 0) and len(s["trees"]) == 5
    s, got = run([box(-8, -8, 8, 8)], [(-30, -30, 30, 30)])
    assert got == (1, 9)


def test_trees_stay_in_the_square_off_a_courtyard_and_as_high_as_what_they_replace():
    s, _ = run([box(36, -8, 57, 8)], [(10, -30, 90, 30)], size=10000)
    assert s["trees"] and max(map(abs, s["trees"][0::5])) <= 5000
    ring = [box(-6, -6, 6, -5, 10), box(-6, 5, 6, 6, 10), box(-6, -5, -5, 5, 10), box(5, -5, 6, 5, 10)]
    s, got = run(ring, [(-30, -30, 30, 30)])
    assert got == (1, 1) and max(abs(s["trees"][0]), abs(s["trees"][1])) >= 500
    s, got = run([box(0, 0, 7, 7, 1), box(7, 0, 8, 1, 8)], [(-30, -30, 30, 30)], tk=[], trees=[])
    assert got[0] == 1 and got[1] == len(s["tk"]) == len(s["trees"]) // 5 > 0 and s["trees"][2] == 800


def test_at_the_border_no_tree_stands_twice_or_in_a_courtyard():
    wood = [(10, -30, 90, 30)]
    s, _ = run([box(36, -8, 63, 8)], wood, size=10000)
    at = list(zip(s["trees"][0::5], s["trees"][1::5]))
    assert len(at) == len(set(at)) and max(x for x, _ in at) <= 5000
    ring = [box(38, -8, 54, -5, 9), box(38, 5, 54, 8, 9), box(38, -5, 41, 5, 9), box(50, -5, 54, 5, 9)]
    s, got = run(ring, wood, size=10000)
    assert got[1] and not any(4100 < x < 5000 and -500 < z < 500 for x, z in zip(s["trees"][0::5], s["trees"][1::5]))


def test_the_highest_part_keeps_a_tree_of_its_height():
    s, got = run([box(0, 0, 7, 7, 3), box(7, 0, 8, 1, 8)], [(-30, -30, 30, 30)], trees=[250, 250, 200, 90, 40])
    assert got == (1, 1) and s["trees"][7] == 800


def test_what_is_highest_outside_the_square_counts_for_nothing_in_it():
    s, _ = run([box(43, 0, 50, 7, 3), box(50, 0, 52, 2, 12)], [(20, -30, 90, 30)], size=10000)
    assert max(s["trees"][2::5]) == 300
    s, _ = run([box(42.1, 0, 50, 6, 3), box(50, 0, 52, 6, 12)], [(20, -30, 90, 30)], size=10000)
    assert not s.get("trees") or max(s["trees"][2::5]) == 300


def test_a_slim_tower_nobody_measured_is_a_hut():
    import shapely

    def one(p, mapped, slope=0, est=1):
        p = {**p, "ridge": p["eave"], "w": [[p["v"][0], p["v"][2], p["v"][1]]], "o": [1], "est": est}
        s = {"size": 32000, "b": [p]}
        args = (lambda x, z: (x, -z), N.Footprints([shapely.box(x0, -z1, x1, -z0) for x0, z0, x1, z1 in mapped]), lambda x, z: 1000 + np.asarray(x) * slope)
        n = N.huts(s, *args)
        assert N.huts(s, *args) == 0
        return n, s["b"][0]["ridge"], s["b"][0]
    n, top, p = one(box(0, 0, 7, 7, 15), [(0, 0, 7, 7)])
    assert (n, top, p["v"][1], p["w"][0][2], "o" in p) == (1, 1300, 1300, 1300, False)
    assert one(box(0, 0, 7, 7, 15), [(0, 0, 7, 7)], est=0)[0] == 0          # the laser saw it
    assert one(box(0, 0, 7, 7, 8), [(0, 0, 7, 7)])[0] == 0                  # as wide as it's tall
    assert one(box(0, 0, 5, 6, 8, "house"), [(0, 0, 5, 6)])[0] == 0         # a narrow house
    assert one(box(0, 0, 3, 3, 8, "storage_tank"), [(0, 0, 3, 3)])[0] == 0
    assert one(box(0, 0, 4, 4, 12), [(0, 0, 4, 4), (4, 0, 20, 12)])[0] == 0          # part of something, wherever that is kept
    assert one(box(0, 0, 2, 10, 10), [(0, 0, 10, 10)])[0] == 0              # a strip of a wide one at a spot's edge
    assert one(box(0, 0, 4, 4, 12), [])[0] == 0
    assert one(box(0, 0, 4, 4, 12), [(0, 0, 4, 4)], slope=1)[1] == 1550     # on a slope: over the highest ground


def test_an_extension_is_part_of_its_house():
    def part(x0, z0, x1, z1, up, m="concrete", k=""):
        return {**box(x0, z0, x1, z1, up, k), "m": m}
    house, far = part(0, 0, 8, 8, 7, "render", "house"), part(100, 0, 108, 8, 7, "brick", "house")
    s = {"size": 32000, "b": [house, part(0, 0, 8, 8, 9, "render", "house"), far, part(2, 11, 4, 13, 2.5), part(2, 8.5, 6, 11, 3), part(20, 0, 23, 3, 3), part(0, -4, 4, -0.2, 12), part(8, 0, 30, 8, 5)]}
    was = [str(p["v"]) for p in s["b"]]
    assert N.extensions(s) == 2
    assert [p["m"] for p in s["b"]] == ["render", "render", "brick", "render", "render"] + ["concrete"] * 3          # its porch and the kitchen; not the shed, the tower, the hall
    assert [p.get("s") for p in s["b"]] == [[400, 400, 900]] * 2 + [None] + [[400, 400, 900]] * 2 + [None] * 3
    assert [str(p["v"]) for p in s["b"]] == was and [p["k"] for p in s["b"]] == ["house"] * 3 + [""] * 5
    assert N.extensions(s) == 0
    from spotfinder.borders import anchors
    assert [anchors(s["b"])[k] for k in (0, 1, 3, 4)] == [[400, 400, 900]] * 4


def test_a_long_row_of_sheds_goes_with_the_house_at_once():
    row = [{**box(8 + 2 * i, 0, 10 + 2 * i, 2, 3), "m": "concrete"} for i in range(6)]
    s = {"size": 32000, "b": [box(0, 0, 8, 8, 7, "house"), *row]}
    assert (N.extensions(s), N.extensions(s)) == (6, 0)


def test_a_given_name_stays_next_to_a_tower():
    from spotfinder.borders import anchors
    s = {"size": 32000, "b": [box(150, 0, 156, 8, 7, "house"), {**box(156, 1, 161, 5, 3), "m": "concrete"}, box(156, 5, 162, 11, 22), box(162, 5, 168, 11, 22)]}
    assert N.extensions(s) == 1
    assert [round(a) for a in anchors(s["b"])[1]] == s["b"][1]["s"] == [15300, 400, 700]
