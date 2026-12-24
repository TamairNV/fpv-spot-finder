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
    assert [str(p["v"]) for p in s["b"]][:4] == was[:4] and s["b"][4]["v"][2] == 800 and [p["k"] for p in s["b"]] == ["house"] * 3 + [""] * 5
    assert N.extensions(s) == 0
    from spotfinder.borders import anchors
    assert [anchors(s["b"])[k] for k in (0, 1, 3, 4)] == [[400, 400, 900]] * 4


def test_a_long_row_of_sheds_goes_with_the_house_at_once():
    row = [{**box(8 + 2 * i, 0, 10 + 2 * i, 2, 3), "m": "concrete"} for i in range(6)]
    s = {"size": 32000, "b": [box(0, 0, 8, 8, 7, "house"), *row]}
    assert (N.extensions(s), N.extensions(s)) == (6, 0)


def test_a_bay_on_a_metal_shed_is_metal_too():
    def part(x0, z0, x1, z1, up, m="concrete", k=""):
        return {**box(x0, z0, x1, z1, up, k), "m": m}
    s = {"size": 32000, "b": [part(0, 0, 40, 30, 9, "metal"), {**part(0, 30, 40, 34, 9), "o": [[N.CHIMNEY, 0, 0, 1, 1]]}, part(0, 34, 20, 44, 8), part(40, 0, 44, 4, 14), part(-60, 0, -0.5, 30, 9), part(70, 0, 74, 4, 5)]}
    assert (N.extensions(s), N.extensions(s)) == (2, 0)          # the long edge and the bay behind it; not the tower, what's bigger than the shed, or what stands apart
    assert [p["m"] for p in s["b"]] == ["metal"] * 3 + ["concrete"] * 3 and "o" not in s["b"][1]
    assert s["b"][0]["s"] == s["b"][1]["s"] == s["b"][2]["s"]


def test_a_given_name_stays_next_to_a_tower():
    from spotfinder.borders import anchors
    s = {"size": 32000, "b": [box(150, 0, 156, 8, 7, "house"), {**box(156, 1, 161, 5, 3), "m": "concrete"}, box(156, 5, 162, 11, 22), box(162, 5, 168, 11, 22)]}
    assert N.extensions(s) == 1
    assert [round(a) for a in anchors(s["b"])[1]] == s["b"][1]["s"] == [15300, 400, 700]


def test_an_extension_a_little_way_off_is_pulled_up_to_its_house():
    away = {**box(8.6, 2, 12, 6, 3), "m": "concrete"}
    away["v"] = [round(q) for q in away["v"]]
    away["w"] = [[860, 200, 1300, 1200, 200, 1300, 1200, 600, 1300, 860, 600, 1300]]
    s = {"size": 32000, "b": [box(0, 0, 8, 8, 7, "house"), away]}
    assert N.extensions(s) == 1
    p = s["b"][1]
    assert p["v"][0::3] == [800, 1200, 1200, 800] and p["v"][2::3] == [200, 200, 600, 600] and p["v"][1::3] == [1300] * 4
    assert p["w"][0] == [800, 200, 1300, 1200, 200, 1300, 1200, 600, 1300, 800, 600, 1300]


def test_pulling_up_folds_nothing_and_pushes_into_nothing():
    import shapely
    house = shapely.box(0, 0, 8, 8)

    def ext(v, f, w):
        return {"k": "", "m": "concrete", "t": "flat", "base": 0, "eave": 300, "v": [q for x, z in v for q in (x, 300, z)], "f": f, "w": [[q for x, z in w for q in (x, z, 300)]]}
    c = [(860, 600), (1200, 600), (1200, 1000), (860, 1000)]
    fan = ext([*c, (880, 800)], [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4], c)
    loose = ext(c, [0, 1, 2, 0, 2, 3], [*c, (860, 800)])
    plain = [(860, 200), (1200, 200), (1200, 600), (860, 600)]
    for p, others in ((fan, []), (loose, []), (ext(plain, [0, 1, 2, 0, 2, 3], plain), [shapely.box(8.1, 4, 8.5, 9)])):
        was = str(p)
        assert not N.lean(p, house, others) and str(p) == was
    assert N.lean(ext(plain, [0, 1, 2, 0, 2, 3], plain), house, [])
    house, c, f = shapely.box(-5, -5, 0, 0), [(80, -300), (300, -300), (300, 70), (80, 70)], [0, 1, 2, 0, 2, 3]
    flat, loose = ext([*c, (80, 10)], [0, 1, 2, 0, 2, 4, 4, 2, 3], c), ext(c, f, [*c[:3], (175, 70), c[3]])
    for p, others in ((flat, []), (loose, []), (ext(c, f, c), [shapely.box(0.01, 0.01, 3.5, 2)])):
        was = str(p)
        assert not N.lean(p, house, others) and str(p) == was
    assert N.lean(ext(c, f, c), house, [])


def test_what_comes_within_reach_is_seen_to_at_once():
    part = lambda x0, z0, x1, z1, up: {**box(x0, z0, x1, z1, up), "m": "concrete", "v": [round(q) for q in box(x0, z0, x1, z1, up)["v"]]}  # noqa: E731
    s = {"size": 32000, "b": [box(0, 0, 8, 8, 7, "house"), part(8.9, 4, 12, 8, 7.5), part(6, 8.9, 8.3, 11, 8)]}
    assert (N.extensions(s), N.extensions(s)) == (2, 0)


def test_big_low_buildings_of_no_known_sort_are_sheds():
    import shapely
    ground = [(0, 0, 40, 30), (50, 0, 90, 30), (100, 0, 160, 50), (170, 0, 230, 14), (240, 0, 280, 30), (290, 0, 330, 30), (340, 0, 380, 30), (400, 0, 440, 30)]
    maps = N.Footprints([shapely.box(x0, -z1, x1, -z0) for x0, z0, x1, z1 in ground])
    make = lambda i, up, t, kind="", m="concrete": {**box(*ground[i], up, kind), "t": t, "m": m, "eave": 1000 + up * 100, "base": 1000}  # noqa: E731
    b = [make(0, 8, "gable"), make(1, 8, "flat"), make(2, 8, "flat"), make(3, 8, "gable"), make(4, 16, "gable"), make(5, 8, "gable", "school", "brick"), make(6, 11, "hip", "retail", "brick"), make(7, 8, "gable")]
    b[7]["o"] = [[N.CHIMNEY, x, 1, 1, 1, 1, 1] for x in range(8)]
    b[2]["o"] = [[N.CHIMNEY, 1, 1, 1, 1, 1, 1], [1, 5, 5, 1, 1, 1, 1]]
    s = {"size": 80000, "b": b}
    at = lambda x, z: (x, -z)  # noqa: E731
    ids = N.shed_ids(s, at, maps)
    assert ids == {0, 2}
    strip = {"size": 80000, "b": [{**make(2, 8, "flat"), "v": box(100, 0, 103, 50)["v"], "o": [[N.CHIMNEY, 1, 1, 1, 1, 1, 1]]}]}
    assert N.sheds(strip, at, maps, ids) == 1 and "o" not in strip["b"][0]          # a spot that sees a strip of it goes by the whole
    assert N.sheds(s, at, maps, ids) == 2
    # a gabled shed, and a very large flat one; not a flat one of office size, a narrow block, a tall one, a school, a tall shop, one full of chimneys
    assert [p["m"] for p in b] == ["metal", "concrete", "metal", "concrete", "concrete", "brick", "brick", "concrete"]
    assert b[2]["o"] == [[1, 5, 5, 1, 1, 1, 1]]          # its chimneys went, the plant on its roof didn't
    assert N.sheds(s, at, maps, ids) == 0


def test_a_second_run_changes_no_shed():
    import shapely
    part = lambda x0, z0, x1, z1, up, t: {**box(x0, z0, x1, z1, up), "m": "concrete", "t": t, "v": [round(q) for q in box(x0, z0, x1, z1, up)["v"]]}  # noqa: E731
    s = {"size": 80000, "b": [box(-8, 0, 0, 12, 7, "house"), part(0.9, 1, 5.4, 11, 3, "gable"), part(5.4, 1, 10.4, 11, 3, "flat")]}
    at, maps, was = (lambda x, z: (x, -z)), N.Footprints([shapely.box(0, -30, 40, 0)]), None
    for _ in range(2):
        N.sheds(s, at, maps, N.shed_ids(s, at, maps))
        N.extensions(s)
        assert was in (None, str(s))
        was = str(s)


def test_pulling_up_goes_round_what_sticks_out_of_the_house():
    import shapely
    house = shapely.union_all([shapely.box(0, 0, 8, 8), shapely.box(8, 3, 8.3, 5)])
    p = {**box(8.8, 2, 12, 6, 3), "v": [round(q) for q in box(8.8, 2, 12, 6, 3)["v"]]}
    assert not N.lean(p, house, [])


def test_a_metal_hall_in_pieces_has_one_colour():
    import shapely
    b = [{**box(x, 0, x + 15, 40, up), "m": "metal"} for x, up in ((10, 8), (25, 9), (60, 8))]
    s, maps = {"size": 80000, "b": b}, N.Footprints([shapely.box(10, -40, 40, 0), shapely.box(60, -40, 82, 0)])
    assert N.one_colour(s, lambda x, z: (x, -z), maps) == 2 and N.one_colour(s, lambda x, z: (x, -z), maps) == 0
    assert b[0]["s"] == b[1]["s"] == [2500, 2000, 900] and "s" not in b[2]


def test_a_rejected_hall_stays_rejected():
    import shapely
    part = lambda x0, z0, x1, z1, up, t: {**box(x0, z0, x1, z1, up), "m": "concrete", "t": t, "v": [round(q) for q in box(x0, z0, x1, z1, up)["v"]]}  # noqa: E731
    small = {**part(0, 10, 4, 20, 5, "flat"), "o": [[N.CHIMNEY, 1, 1, 1, 1, 1, 1]]}
    s = {"size": 80000, "b": [box(-8, 8, 0, 22, 8, "house"), small, part(4, 0, 40, 30, 8, "gable")]}
    at, maps = (lambda x, z: (x, -z)), N.Footprints([shapely.box(0, -30, 40, 0)])
    for m in ("brick", "stone"):
        s["b"][0]["m"], small["m"] = m, "concrete"
        small.pop("s", 0)
        for _ in range(2):
            assert N.shed_ids(s, at, maps) == set()
            N.extensions(s)
        assert small["s"] and small["m"] == m


def test_what_nobody_knows_or_measured_is_a_hut_away_from_new_homes():
    import shapely
    make = lambda x, k="", up=7: {**box(x, 0, x + 9, 9, up, k), "est": 1, "eave": 1000 + up * 100, "ridge": 1000 + up * 100, "v": [round(q) for q in box(x, 0, x + 9, 9, up)["v"]]}  # noqa: E731
    at, maps = (lambda x, z: (x, -z)), N.Footprints([shapely.box(x, -9, x + 9, 0) for x in (0, 30, 50, 62, 200)])
    s = {"size": 80000, "b": [make(0), make(30, "house", 8), make(50, "house", 8), make(62), make(200)]}
    homes = N.new_homes(s, at)
    assert len(homes) == 2
    estate = lambda e, n: sum(np.hypot(e - q[0], n - q[1]) < N.ESTATE_M for q in homes) >= N.ESTATE_N  # noqa: E731
    ground = lambda x, z: np.full(len(x), 1000)  # noqa: E731
    assert N.huts(s, at, maps, ground, estate) == 2 and N.huts(s, at, maps, ground, estate) == 0
    assert [p["eave"] for p in s["b"]] == [1300, 1800, 1800, 1700, 1300]
    told = N.Footprints(maps.g, [True] * 5)
    assert N.huts({"size": 80000, "b": [make(0, "", 7.5)]}, at, told, ground, estate) == 0          # the maps say two floors
