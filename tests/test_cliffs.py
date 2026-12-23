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
