import json
from types import SimpleNamespace

import numpy as np
import shapely
from PIL import Image

from spotfinder import tide as T

BOX = (0, 0, 640, 640)


def frame(cx, cy, n=160, ground_min=-2.0):
    f = SimpleNamespace(cx=cx, cy=cy, size_m=320.0, half=160.0, ground_min=ground_min, ground=np.zeros((n, n), "float32"), cls=np.zeros((n, n), "uint8"))
    f.to_bng = lambda x, z: (np.asarray(x) + cx, cy - np.asarray(z))
    return f


def coast():                                # sea east of x = 300 by the map; the sand falls from 5 m at x = 250 to -2 m, then the seabed
    x = (np.arange(128) + 0.5) * 5
    z = np.repeat(np.interp(x, [250, 390, 450, 640], [5, -2, -2, -40])[None], 128, 0).astype("float32")
    z[20:30, 90:96] = 1.1                    # a patch flown at a higher tide
    z[60:64, 100:104] = 12                   # a sea stack
    z[102:110, :60] = -1                     # a river, low when it was flown
    return T.Tide(shapely.box(300, -100, 900, 900), shapely.box(0, 100, 300, 120), z, BOX), z


def runs(m):
    return [int(m.sum())]


def test_the_sea_is_flat_and_the_beach_is_dry():
    t, z = coast()
    f = frame(480, 480)                      # x 320..640, y 320..640
    gx = np.linspace(320, 640, 65)
    s = {"g": np.round(np.repeat(np.interp(gx, [250, 390, 450, 640], [5, -2, -2, -40])[None], 65, 0) * 100).astype(int).ravel().tolist()}
    wet = T.square(s, f, t, np.ones((160, 160), bool))
    g = np.reshape(s["g"], (65, 65)) / 100
    edge = 250 + 140 * (5 - T.LEVEL_M) / 7   # where the sand meets the level: x = 336
    assert not wet[80, 0] and abs(np.argmax(wet[80]) * 2 + 320 - edge) < 5
    assert np.allclose(g[:, 8:][:, 5:], 0.58, atol=0.011) or np.allclose(g[40, 13:], 0.58, atol=0.011)
    assert wet[80, 60:].all() and wet[(640 - 515) // 2, (465 - 320) // 2]          # the high patch is sea ...
    assert not wet[(640 - 330) // 2, (510 - 320) // 2]                             # ... the stack isn't
    again = T.square(s, f, t, wet.copy())
    assert (again == wet).all() and np.allclose(np.reshape(s["g"], (65, 65)) / 100, g)


def test_neighbours_agree_on_their_border():
    t, _ = coast()
    a, b = ({"g": [0] * 65 * 65} for _ in range(2))
    T.square(a, frame(480, 160), t, np.ones((160, 160), bool)); T.square(b, frame(480, 480), t, np.ones((160, 160), bool))
    assert (np.reshape(a["g"], (65, 65))[0] == np.reshape(b["g"], (65, 65))[-1]).all()


def test_a_spot_gets_its_level_and_what_is_dry():
    t, _ = coast()
    f = frame(480, 480); f.cls[:] = 1
    s = {}
    out = T.spot(s, f, t, np.ones((160, 160), bool), runs)
    assert s["tide"] == [[270, int(out.sum())]] and s["dry"] == [int((~out).sum())]
    assert np.allclose(f.ground[out], T.LEVEL_M - T.UNDER_M + 2)


def test_rivers_rise_near_the_sea_only():
    t, _ = coast()
    f = frame(160, 160); s = {"g": [-100] * 65 * 65}
    T.square(s, f, t, np.zeros((160, 160), bool)); g = np.reshape(s["g"], (65, 65)) / 100
    assert abs(g[int((320 - 110) / 5), 50] - (T.LEVEL_M - T.UNDER_M)) < 0.05 and g[5, 20] == -1
    t.off[:] = 1900; assert abs(float(t.raised([0], [110], np.array([-1.0]))[0]) + 0.21) < 0.01          # half the way up
    t.off[:] = 3100; assert float(t.raised([0], [110], np.array([-1.0]))[0]) == -1


def test_a_square_without_water_agrees_with_its_neighbour():
    t, _ = coast()
    t.sea[:] = False; t.sea[:, 65:] = True; t.by[:] = False; t.by[:, 64] = True          # the sea begins 5 m east of x = 320
    a, b = ({"g": [-100] * 65 * 65} for _ in range(2))
    T.square(a, frame(160, 480), t, np.zeros((160, 160), bool)); T.square(b, frame(480, 480), t, np.ones((160, 160), bool))
    assert (np.reshape(a["g"], (65, 65))[:, -1] == np.reshape(b["g"], (65, 65))[:, 0]).all()


def test_far_hills(tmp_path):
    t, _ = coast()
    Image.fromarray(np.zeros((9, 9, 3), "uint8")).save(tmp_path / "far.png")
    (tmp_path / "index.json").write_text(json.dumps({"far": {"file": "far.png", "x0": 0, "y1": 640, "step": 80, "min": -45.0, "w": 9, "h": 9}}))
    assert T.far(tmp_path, t) > 20 and T.far(tmp_path, t) == 0
    a = np.asarray(Image.open(tmp_path / "far.png")).astype(int); z = (a[..., 0] * 256 + a[..., 1]) / 10 - 45
    assert abs(z[4, 7] + 0.3) < 0.06 and z[4, 1] == -45


def test_a_high_tide_is_still_the_sea():
    from spotfinder.tide import surface
    x = np.arange(200)[None, :].repeat(200, 0)          # 1 km: land, 100 m of beach at 1:40, then water flown at 0.95 m with waves
    z = np.where(x < 20, 6.0, np.where(x < 60, 0.95 + (60 - x) * 5 / 40, 0.95)) + np.random.default_rng(1).normal(0, 0.05, x.shape)
    wet = surface(z, x >= 20)
    assert wet[:, 62:].all() and not wet[:, :48].any()
    assert not surface(np.where(x < 20, 6.0, 0.8 + (200 - x) * 5 / 60), x >= 20).any()          # nothing but beach


def test_a_bay_the_map_has_as_land_is_sea_but_not_low_land_behind_a_bank():
    import shapely

    from spotfinder.tide import LEVEL_M, Tide
    z = np.full((100, 100), 5.0, "float32")          # 500 m square, row 0 north; the mapped sea is its eastern 200 m
    z[:, 60:] = -1.2
    z[20:40, 45:60] = -1.2                            # a bay, 75 m further in
    z[60:80, 40:58] = -1.0                            # low fields behind a bank of 10 m
    t = Tide(shapely.box(300, 0, 500, 500), None, z, (0, 0, 500, 500))
    at = lambda col, row: (col * 5 + 2.5, 500 - row * 5 - 2.5)  # noqa: E731
    sea, dry, _, h = t.at(*map(np.array, zip(at(50, 30), at(50, 70), at(80, 50), at(30, 30))))
    assert sea.tolist() == [True, False, True, False] and not dry[0] and h[0] < LEVEL_M
    assert t._is(t.more, *map(np.array, zip(at(50, 30), at(50, 70), at(80, 50)))).tolist() == [True, False, False]


def test_a_rough_sea_at_high_tide_is_still_the_sea():
    from spotfinder.tide import swell
    y, x = np.mgrid[0:400, 0:400].astype("float32")          # cells of 5 m; land up to x = 20, then a beach of 150 m, then waves on a tide of 2 m
    waves = 2.0 + 0.7 * np.sin(x * 5 * 2 * np.pi / 90 + y * 0.03)
    beach = 5.0 - (x - 20) * 5 / 50
    z, sea = np.where(x < 20, 6.0, np.maximum(beach, waves)), x >= 20
    wet = swell(z, sea)
    assert wet[:, 70:].all() and not wet[:, :35].any()
    assert not swell(np.where(x < 20, 6.0, 0.9 + 0.02 * np.sin(x)), sea).any(), "flat sands have no waves"
    assert not swell(np.where(x < 20, 6.0, beach + 20 + 0.7 * np.sin(x * 0.3)), sea).any(), "a beach with bars on it"
    z[200:210, 200:210] = 3.4          # a scrap far out is a wave, a rock of 8 m isn't
    z[100:110, 200:210] = 8
    wet = swell(z, sea)
    assert wet[205, 205] and not wet[105, 205]
    z[300, 60:150] = 6          # a breakwater one cell wide, and sand banks in rows
    assert not swell(z, sea)[300, 60:150].any()
    assert not swell(np.where(x < 20, 6.0, 1.8 + 0.25 * np.sin(x * 0.35)), sea).any()


def test_a_pier_is_no_hill_in_the_distance():
    from spotfinder.tide import lone
    m = np.ones((9, 9), bool)
    m[:, :2] = False          # the land
    m[4, 4:7] = False          # a pier, three points long
    z = np.where(m, -0.3, 4.0)
    got = lone(m, z)
    assert got[4, 4:7].all() and not got[:, :2].any()
    assert not lone(m, np.where(m, -0.3, 30.0))[4, 5], "an island with a cliff stays"
