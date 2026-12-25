import numpy as np
import shapely

from spotfinder import stations as S

RAILS = shapely.STRtree(np.array([shapely.LineString([(0, 0), (90, 0)]), shapely.LineString([(90, 0), (200, 0)]), shapely.LineString([(0, 3.4), (200, 3.4)])], dtype=object))
SOUTH = shapely.box(50, -6, 130, -2.4)


def flat(x, y):
    return np.full(len(np.atleast_1d(x)), 20.0)


def scene():
    hut = {"base": 2000, "eave": 2250, "ridge": 2280, "v": [-1000, 2250, 400, -600, 2250, 400, -600, 2250, 560, -1000, 2250, 560], "f": [0, 1, 2]}
    house = {"base": 2000, "eave": 2600, "ridge": 2900, "v": [0, 2600, 3000, 900, 2600, 3000, 900, 2600, 3900], "f": [0, 1, 2]}
    return {"size": 32000, "b": [hut, house], "trees": [0, 450, 700, 200, 100, 0, 3000, 700, 200, 100], "blk": [500, 420, 200], "bush": [80, 82, 10, 80, 100, 10], "br": [{"k": "deck", "v": [0] * 9, "f": [0, 1, 2]}]}


def test_a_platform_reaches_up_to_its_track_and_no_further():
    shape, track, side = S.outline(SOUTH, RAILS)
    x0, y0, x1, y1 = shape.bounds
    assert abs(y1 + S.CLEAR_M) < 0.1 and abs(y0 + 6) < 0.1 and side == -1 and abs(track.length - 80) < 0.5
    assert S.outline(shapely.box(50, -26, 130, -22), RAILS) is None          # no track beside it: under the ground, or long gone
    assert S.outline(shapely.box(50, -6, 60, -2.4), RAILS) is None
    assert S.outline(shapely.LineString([(50, 6.2), (130, 6.2)]), RAILS)[2] == 1


def test_faces_look_up_and_out_and_it_stands_at_the_right_height():
    shape, track, _ = S.outline(SOUTH, RAILS)
    parts = S.mesh(shape, track.buffer(S.CLEAR_M + S.LINE_M), S.level(track, flat))
    assert {p[0] for p in parts} == {"platform", "edge"}
    area = 0
    for _, v, f in parts:
        n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
        top = np.abs(n[:, 2]) > 1e-6
        assert (n[top, 2] > 0).all() and np.allclose(v[f[top]][:, :, 2], 20 + S.HIGH_M)
        area += n[top, 2].sum() / 2
        mid = v[f[~top]].mean(1)
        out = mid + n[~top] / np.linalg.norm(n[~top], axis=1)[:, None] * 0.05
        assert not shapely.contains_xy(shape.buffer(-0.01), out[:, 0], out[:, 1]).any()
    assert abs(area - shape.area) < 0.05


def test_the_hut_on_it_is_its_shelter_and_what_grew_there_goes():
    st, s = [(*S.outline(SOUTH, RAILS), "Test Halt")], scene()
    changed, gone = S.put(s, st, 98.0, 0.0, 0.0, flat)
    assert changed and gone == 4 and len(s["b"]) == 1 and len(s["trees"]) == 5 and not s["blk"] and len(s["bush"]) == 3
    kinds = [q[0] for q in s["sta"]]
    assert kinds.count(S.SHELTER) == 1 and kinds.count(S.LAMP) >= 3 and kinds.count(S.BOARD) == 2 and kinds.count(S.STOP) == 1
    hut = next(q for q in s["sta"] if q[0] == S.SHELTER)
    assert abs(hut[1] + 800) < 150 and 150 < hut[2] < 600 and hut[3] == 2103
    assert abs(hut[4] + 1571) < 5 or abs(hut[4] - 1571) < 5
    assert [q[5] for q in s["sta"] if q[0] == S.BOARD] == ["Test Halt"] * 2
    before = [s["br"], s["sta"]]
    assert S.put(s, st, 98.0, 0.0, 0.0, flat) == (False, 0) and [s["br"], s["sta"]] == before
    assert S.put(s, [], 98.0, 0.0, 0.0, flat)[0] and "sta" not in s and len(s["br"]) == 1


def test_everything_stands_on_the_platform():
    shape, track, side = S.outline(SOUTH, RAILS)
    for what, x, y, *_ in S.furniture(shape, track, side, S.level(track, flat), "A"):
        assert what == S.STOP or shape.contains(shapely.Point(x, y))


def test_nothing_is_put_into_a_building():
    shape, track, side = S.outline(SOUTH, RAILS)
    built = shapely.box(80, -7, 96, -1)          # right across the middle
    got = S.furniture(shape, track, side, S.level(track, flat), "A", (), built)
    assert [q[0] for q in got].count(S.SHELTER) == 1
    assert all(q[0] == S.STOP or built.distance(shapely.Point(q[1], q[2])) > (2.2 if q[0] == S.SHELTER else 0.3) for q in got)
