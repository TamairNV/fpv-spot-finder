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
