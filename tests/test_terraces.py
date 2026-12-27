import json

import numpy as np
import shapely

from spotfinder import terraces as T
from spotfinder.laz_points import PointCloud
from spotfinder.rooftops import square_frame

FRAME = square_frame(1200, 1245)
X0, Y0 = FRAME.cx - 40, FRAME.cy - 30


def cloud(high, seed=3):
    """An 80 x 60 m hall at 50 m with whatever `high` puts on it, a little noise, two points to the square metre"""
    g = np.random.default_rng(seed)
    x, y = g.uniform(0, 80, 9600), g.uniform(0, 60, 9600)
    z = high(x, y) + g.normal(0, 0.05, 9600)
    return PointCloud(x=X0 + x, y=Y0 + y, z=z.astype("float32"), cls=np.full(9600, 6, "uint8"), src="laz", year=2022)


def sheet(high):
    """The old kind of roof: corners 8 m apart on the points, whatever lies between"""
    q = np.array([(x, y) for x in np.linspace(0, 80, 11) for y in np.linspace(0, 60, 8)])
    t = shapely.get_parts(shapely.delaunay_triangles(shapely.multipoints(q)))
    f = [[int(np.argmin(np.hypot(*(q - c).T))) for c in np.asarray(s.exterior.coords)[:3]] for s in t]
    h = high(q[:, 0], q[:, 1])
    v = np.c_[X0 + q[:, 0] - FRAME.cx, h, FRAME.cy - Y0 - q[:, 1]]
    ring = [(0, 0), (80, 0), (80, 60), (0, 60)]
    return {"t": "complex", "k": "retail", "m": "concrete", "base": 4000, "eave": 5000, "ridge": 9000, "err": 100, "s": [1, 2, 3],
            "v": np.round(v * 100).astype(int).ravel().tolist(), "f": np.ravel(f).tolist(),
            "w": [[int(c) for x, y in ring for c in ((X0 + x - FRAME.cx) * 100, (FRAME.cy - Y0 - y) * 100, 5000)]],
            "o": [[0, -3500, 2500, 0, 60, 60, 5000, 5150], [0, -100, 100, 0, 60, 60, 9000, 9150]]}


def tower(x, y):
    return np.where((abs(x - 40) < 9) & (abs(y - 30) < 9), 90.0, np.where(x > 62, 56.0, 50.0))


def test_a_tower_on_a_hall_gets_a_roof_of_its_own():
    b = sheet(tower)
    assert T.spikes(b) > 500
    new = T.cut(b, FRAME, cloud(tower))
    assert len(new) >= 3 and sum(map(T.spikes, new)) == 0
    at = lambda x, y: max(np.nan_to_num(T.evaluate_building_roof_y(p, np.array([X0 + x - FRAME.cx]), np.array([FRAME.cy - Y0 - y]))[0]) for p in new)
    assert abs(at(40, 30) - 90) < 0.3 and abs(at(10, 10) - 50) < 0.3 and abs(at(75, 40) - 56) < 0.3
    assert all(p["k"] == "retail" and p["m"] == "concrete" and p["s"] == [1, 2, 3] and p["base"] <= 4000 for p in new)
    assert sum(len(p.get("o", [])) for p in new) == 2          # each chimney with the roof it stands on
    whole = sum(shapely.Polygon(np.reshape(p["w"][0], (-1, 3))[:, :2] / 100, [np.reshape(r, (-1, 3))[:, :2] / 100 for r in p["w"][1:]]).area for p in new)
    assert abs(whole - 4800) < 60          # no gaps, nothing twice


def test_ordinary_roofs_and_grounds_stay_as_they_are():
    b = sheet(lambda x, y: 50 + 0.05 * x)
    s = {"b": [b, {**sheet(tower), "k": "stadium"}]}
    assert T.add(s, FRAME, cloud(tower)) == (0, 0) and s["b"][0] is b and len(s["b"]) == 2


def test_the_old_roof_stays_when_the_points_say_nothing_better():
    few = cloud(tower)
    few = PointCloud(x=few.x[:30], y=few.y[:30], z=few.z[:30], cls=few.cls[:30], src="laz", year=2022)
    assert T.cut(sheet(tower), FRAME, few) is None


def ring(x0, y0, x1, y1):
    return [int(c) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)) for c in ((X0 + x - FRAME.cx) * 100, (FRAME.cy - Y0 - y) * 100, 5000)]


def area(parts):
    return shapely.union_all([T.outline(p, FRAME) for p in parts]).area


def test_no_level_goes_missing_when_the_laser_only_saw_its_rim():
    strip = lambda x, y: np.where(abs(x - 40) < 2.5, 90.0, 50.0)
    p = cloud(strip)
    keep = (abs(p.x - X0 - 40) > 2.5) | (abs(p.x - X0 - 40) > 2.1)
    p = PointCloud(x=p.x[keep], y=p.y[keep], z=p.z[keep], cls=p.cls[keep], src="laz", year=2022)
    new = T.cut(sheet(strip), FRAME, p)
    assert new is None or area(new) > 4780


def test_an_outline_of_two_buildings_and_one_with_a_courtyard():
    b = sheet(tower)
    b["w"].append(ring(90, 0, 100, 10))
    assert abs(T.outline(b, FRAME).area - 4900) < 1
    b["w"][1] = ring(10, 10, 20, 20)
    assert abs(T.outline(b, FRAME).area - 4700) < 1
    new = T.cut(b, FRAME, cloud(tower))
    assert abs(area(new) - 4700) < 60


def test_a_chimney_on_the_very_edge_stays():
    b = sheet(tower)
    b["o"] = [[0, round((X0 + 80.1 - FRAME.cx) * 100), round((FRAME.cy - Y0 - 30) * 100), 0, 60, 60, 5510, 5750]]
    assert sum(len(p.get("o", [])) for p in T.cut(b, FRAME, cloud(tower))) == 1


def test_halves_of_a_cut_building_get_their_walls_back():
    s = {"b": [{"x": 1, "s": [1, 2, 3]}, {"x": 1, "s": [4, 5, 6]}, {"s": [1, 2, 3]}]}
    assert T.walled(s, {(1, 2, 3)}) == 1 and [b.get("x") for b in s["b"]] == [2, 1, None]


def test_a_small_building_beside_the_hall_is_not_lost():
    b = sheet(tower)
    b["w"].append(ring(90, 0, 94, 4))
    assert T.cut(b, FRAME, cloud(tower)) is None          # no points on it: the old roof stays


def test_a_chimney_off_the_very_corner_stays():
    b = sheet(tower)
    b["o"] = [[0, round((X0 + 80.1 - FRAME.cx) * 100), round((FRAME.cy - Y0 - 60.1) * 100), 0, 60, 60, 5510, 5750]]
    assert sum(len(p.get("o", [])) for p in T.cut(b, FRAME, cloud(tower))) == 1


def test_walls_come_back_in_every_square_a_building_reaches(tmp_path):
    for i, s in enumerate(([1, 2, 3], [1, 2, 3], [1, 2, 3], [4, 5, 6])):
        (tmp_path / f"{i}_7.json").write_text(json.dumps({"b": [{"x": 1, "s": s}]}))
    assert T.tell(tmp_path, (0, 7), {(1, 2, 3)}) == 2
    assert [json.loads((tmp_path / f"{i}_7.json").read_text())["b"][0]["x"] for i in range(4)] == [1, 2, 2, 1]
