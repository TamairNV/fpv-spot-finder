import numpy as np
import shapely

from spotfinder import cliffs as C


def part(x, z, w, h, k=""):
    v = [int(c * 100) for y in (0, h) for a, b in ((x, z), (x + w, z), (x + w, z + w), (x, z + w)) for c in (a, y, b)]
    return {"k": k, "v": v, "base": 0, "eave": int(h * 100), "ridge": int(h * 100)}


def cliff():                       # the ground climbs 20 m at x = 100
    dtm = np.zeros((60, 60), "float32"); dtm[:, 20:] = 20
    return C.Ground(dtm, (0, 0, 300, 300))


def to_bng(x, z):
    return np.asarray(x), 300 - np.asarray(z)


def run(parts, **more):
    s = {"b": parts, **more}
    return s, C.clear(s, cliff(), to_bng, C.Known(np.array([shapely.box(80, 0, 95, 100)], dtype=object)))


def test_a_rock_face_goes_whole_and_a_building_stays_whole():
    rubble = [part(88 + 4 * (q % 2), 40 + 4 * (q // 2), 4, 14 + q % 3) for q in range(20)]
    s, got = run(list(rubble)); assert got["b"] == 20 and not s["b"]
    s, got = run([part(87, 210, 4, 30)] + [part(91, 210 + 4 * q, 4, 14) for q in range(3)]); assert got["b"] == 0        # beside a mapped one
    s, got = run([part(70, 20, 12, 14), part(82, 20, 12, 14), part(70, 32, 12, 14)]); assert got["b"] == 0                # big pieces: a shed
    s, got = run([part(20, 40, 4, 14)]); assert got["b"] == 0                                                              # on the flat
    s, got = run([part(90, 40, 4, 60)]); assert got["b"] == 0                                                              # a tower


def test_only_what_stands_in_the_rubble_goes_with_it():
    trees = [int(v * 100) for v in (92, 50, 14, 2, 2,  92, 50, 14, 5, 2,  92, 120, 14, 2, 2)]
    rubble = [part(90, 40 + 4 * q, 4, 14) for q in range(5)]
    s, got = run(rubble, trees=list(trees), tk=[0, 1, 1], blk=[9200, 5500, 300, 9200, 12000, 300])
    assert got["trees"] == 1 and s["tk"] == [1, 1] and got["blk"] == 1
    s, got = run([], blk=[9200, 12000, 1500, 9200, 9000, 300, 2000, 5000, 1500]); assert got["blk"] == 1 and s["blk"][0:3] == [9200, 9000, 300]
    s, got = run([], trees=list(trees)); assert got["trees"] == 0 and len(s["trees"]) == 15


def test_by_the_open_sea_slopes_carry_no_lumps_or_lone_trees():
    sea = shapely.box(105, -2000, 4000, 2000)                 # 5 m beyond the cliff foot's far side
    wood = np.array([shapely.box(80, 0, 100, 60)], dtype=object)
    coast = C.Coast(sea, wood)
    g = cliff()
    trees = [int(v * 100) for v in (92, 270, 6, 2, 2,  92, 100, 6, 2, 2,  40, 100, 6, 2, 2)]       # in the wood (z 270 is north 30), on the slope, on the flat
    s = {"trees": trees, "tk": [0, 1, 0], "blk": [9200, 10000, 400, 4000, 10000, 400]}
    assert C.by_the_sea(s, g, to_bng, coast) == {"blk": 1, "trees": 1}
    assert s["trees"] == trees[:5] + trees[10:] and s["tk"] == [0, 0] and s["blk"] == [4000, 10000, 400]
    # a harbour 200 m wide is no open sea
    s = {"trees": list(trees), "blk": []}
    assert C.by_the_sea(s, g, to_bng, C.Coast(shapely.box(105, -2000, 305, 2000), wood)) == {}
    assert coast.near((0, 0, 300, 300)) and not coast.near((-900, 0, -600, 300))


def test_crags_nobody_mapped_become_rock_by_the_open_sea_only():
    crag = lambda: [dict(part(76 + 4 * q, 40, 4, 40), o=[1]) for q in range(6)]          # a 40 m stack, half of it on steep ground: too high to be the face
    known = C.Known(np.array([shapely.box(200, 0, 210, 9)], dtype=object)); by = lambda e, n: np.ones(len(e), bool)
    s = {"b": crag()}; got = C.clear(s, cliff(), to_bng, known, by)
    assert got["rock"] == 6 and all(p["k"] == "rock" and "o" not in p for p in s["b"])
    s = {"b": [dict(part(88, 40, 10, 6), t="flat")]}; assert C.clear(s, cliff(), to_bng, known, by)["rock"] == 0          # a boathouse
    s = {"b": crag()}; assert C.clear(s, cliff(), to_bng, known, lambda e, n: ~by(e, n))["rock"] == 0
    s = {"b": crag()}; assert C.clear(s, cliff(), to_bng, C.Known(np.array([shapely.box(70, 0, 80, 300)], dtype=object)), by)["rock"] == 0


def test_a_stack_the_newer_survey_has_no_ground_for_is_rock_all_the_same():
    known, by = C.Known(np.array([shapely.box(200, 0, 210, 10)], dtype=object)), lambda e, n: np.ones(len(e), bool)
    flat = C.Ground(np.zeros((60, 60), "float32"), (0, 0, 300, 300))
    stack = lambda: {"b": [part(90 + 4 * q, 40, 4, 14) for q in range(6)]}
    s = stack(); assert C.clear(s, flat, to_bng, known, by)["rock"] == 0
    s = stack(); got = C.clear(s, flat, to_bng, known, by, C.Either(flat, cliff()))
    assert got["rock"] == 6 and got["b"] == 0 and len(s["b"]) == 6          # kept: the ground has nothing there
