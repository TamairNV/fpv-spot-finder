import numpy as np
import pytest
import shapely

from spotfinder.tanks import GONE, OPEN, POOL, ROOFED, TOWER, circles, fit, names, put

RNG = np.random.default_rng(7)


def cloud(r, height, n=1500, at=(0.0, 0.0), ground=5.0):
    """Points over a round thing whose roof stands height(t) over the ground, t = 0 in the middle, 1 at the wall"""
    x, y = RNG.uniform(-r - 6, r + 6, (2, n))
    d = np.hypot(x - at[0], y - at[1])
    on = d < r
    z = np.where(on, ground + height(np.minimum(d / r, 1)), ground) + RNG.normal(0, 0.03, n)
    return x, y, z, np.where(on, 6, 2)


def test_a_cone_is_measured_where_it_really_stands():
    f = fit(*cloud(8, lambda t: 14 + 1.6 * (1 - t), at=(2.0, -1.5)), 8.0)
    assert f["kind"] == ROOFED and f["round"] == pytest.approx(0.5)
    assert (f["x"], f["y"]) == (pytest.approx(2.0, abs=0.3), pytest.approx(-1.5, abs=0.3))
    assert f["eave"] == pytest.approx(19, abs=0.15) and f["top"] == pytest.approx(20.6, abs=0.15) and f["base"] == pytest.approx(5, abs=0.1)


def test_a_dome_bends():
    f = fit(*cloud(16, lambda t: 14 + 6 * (1 - t**2)), 16.0)
    assert f["round"] >= 0.74 and f["top"] - f["eave"] == pytest.approx(6, abs=0.3)


def test_a_floating_roof_lies_deep_in_its_wall():
    x, y, z, c = cloud(20, lambda t: 6 + 0 * t, n=4000)
    a = RNG.uniform(0, 2 * np.pi, 200)
    f = fit(np.r_[x, 20 * np.cos(a)], np.r_[y, 20 * np.sin(a)], np.r_[z, np.full(200, 20.0)], np.r_[c, np.full(200, 6)], 20.0)
    assert f["kind"] == OPEN and f["eave"] == pytest.approx(20, abs=0.3) and f["top"] == pytest.approx(11, abs=0.3)


def test_a_pad_is_no_tank_and_a_filter_bed_is():
    flat = cloud(12, lambda t: 1.9 + 0 * t)
    assert fit(*flat, 12.0, made=True, wet=False)["kind"] == GONE
    assert fit(*flat, 12.0, made=False, wet=True)["kind"] == POOL
    assert fit(*cloud(12, lambda t: 0.1 + 0 * t), 12.0, made=False, wet=False) is None


def test_a_sunk_basin_shows_its_water_over_the_lawn():
    f = fit(*cloud(12, lambda t: -1.2 + 0 * t), 12.0, made=False, wet=True)
    assert f["kind"] == POOL and 5.1 < f["top"] < 5.4 and f["eave"] == pytest.approx(f["top"] + 0.4, abs=0.01)


def test_silos_that_share_an_outline_are_taken_apart():
    four = shapely.union_all([shapely.Point(x, y).buffer(11) for x in (0, 22) for y in (0, 22)])
    assert sorted((round(c.centroid.x), round(c.centroid.y)) for c in circles(four)) == [(0, 0), (0, 22), (22, 0), (22, 22)]
    assert circles(shapely.box(0, 0, 40, 40)) == circles(shapely.box(0, 0, 100, 20)) == []
    assert len(circles(shapely.union(shapely.Point(0, 0).buffer(12), shapely.box(10, -2, 16, 2)))) == 1


def test_a_cooling_tower_ring_by_ring():
    h = RNG.uniform(8, 95, 6000)
    a = RNG.uniform(0, 2 * np.pi, 6000)
    r = 18 + 12 * ((80 - h) / 80) ** 2
    g = RNG.uniform(-36, 36, (2, 1500))
    out = np.hypot(*g) > 31
    deep = RNG.uniform(-8, 8, (2, 200))
    x, y = np.r_[r * np.cos(a) + 1, g[0][out], deep[0]], np.r_[r * np.sin(a), g[1][out], deep[1]]
    z = np.r_[h, np.zeros(out.sum()), np.full(200, 14.0)]
    f = fit(x, y, z, np.r_[np.full(6000, 5), np.full(out.sum(), 2), np.full(200, 5)], 30.0, made=False)
    assert f["kind"] == TOWER and f["x"] == pytest.approx(1, abs=0.2) and f["eave"] == pytest.approx(14, abs=0.2) and f["top"] == pytest.approx(95, abs=1)
    for q, up in f["rings"]:
        assert q == pytest.approx(18 + 12 * ((80 - up) / 80) ** 2, abs=0.4)


def tank(kind=ROOFED, x=1000.0, y=2000.0, r=8.0, name=""):
    f = {"kind": kind, "x": x, "y": y, "r": r, "base": 5.0, "eave": 19.0, "top": 20.6, "round": 0.5}
    return {"g": shapely.Point(x, y).buffer(r), "cls": "storage_tank", "name": name, "fit": f}


def test_the_house_that_stood_in_for_it_goes_and_again_changes_nothing():
    ring = [v for a in np.arange(0, 2 * np.pi, 0.5) for v in (round(800 * np.cos(a)), round(800 * np.sin(a)), 1500)]
    house = {"t": "flat", "k": "", "m": "brick", "base": 0, "eave": 1500, "ridge": 1500, "v": [c for q in range(0, len(ring), 3) for c in (ring[q], 1500, ring[q + 1])], "f": [], "w": [ring]}
    far = {**house, "v": [c + (4000 if i % 3 == 0 else 0) for i, c in enumerate(house["v"])], "w": [[c + (4000 if i % 3 == 0 else 0) for i, c in enumerate(ring)]]}
    s = {"size": 32000, "b": [house, far], "trees": [100, 100, 900, 200, 300, 5000, 5000, 900, 200, 300], "poles": [{"k": "mast", "x": 0, "z": 0, "h": 900}]}
    assert put(s, [tank()], 1000.0, 2000.0, 0.0)
    assert s["b"] == [far] and s["trees"] == [5000, 5000, 900, 200, 300] and s["poles"] == []
    assert s["tn"][0][:8] == [ROOFED, 0, 0, 800, 500, 1900, 2060, 50]
    assert not put(s, [tank()], 1000.0, 2000.0, 0.0)


def test_the_house_over_four_silos_goes_as_one():
    whole = shapely.union_all([shapely.Point(1000 + x, 2000 + y).buffer(11.3) for x in (0, 22) for y in (0, 22)])
    ring = [v for x, y in shapely.get_coordinates(shapely.convex_hull(whole)) for v in (round((x - 1000) * 100), round((2000 - y) * 100), 1500)]
    house = {"t": "flat", "k": "", "m": "brick", "base": 0, "eave": 1500, "ridge": 1500, "v": [c for q in range(0, len(ring), 3) for c in (ring[q], 1500, ring[q + 1])], "f": [], "w": [ring]}
    s = {"size": 32000, "b": [house]}
    put(s, [{**tank(POOL, 1000 + x, 2000 + y, 11.0), "g": whole} for x in (0, 22) for y in (0, 22)], 1000.0, 2000.0, 0.0)
    assert s["b"] == [] and len(s["tn"]) == 4


def test_one_that_is_gone_leaves_nothing():
    s = {"size": 32000, "b": []}
    put(s, [tank(GONE)], 1000.0, 2000.0, 0.0)
    assert "tn" not in s


def test_towers_that_stand_together_have_one_name():
    t = [tank(TOWER, 100, 100, name="Jerry"), tank(TOWER, 50, 0, name="Tom"), tank(TOWER, 5000, 0)]
    assert sorted(n for n, _, _ in names(t)) == ["Cooling tower", "Cooling towers Tom and Jerry"]


def test_what_the_laser_did_not_show_is_left_alone():
    g = np.mgrid[-7:8, -7:8].reshape(2, -1)
    g = g[:, np.hypot(*g) < 8]
    assert fit(*g, np.full(g.shape[1], 20.0), np.full(g.shape[1], 6), 8.0) is None          # a flat roof and no ground: no empty pad
    x, y, z, c = cloud(12, lambda t: np.where(t < 0.4, 0.3, 6.0), n=3000)          # something tall next door is no cooling tower
    far = RNG.normal(0, 0.4, (2, 200)) + [[13.0], [0.0]]
    fit(np.r_[x, far[0]], np.r_[y, far[1]], np.r_[z, RNG.uniform(5, 65, 200)], np.r_[c, np.full(200, 1)], 12.0, made=False)


def test_a_tank_from_an_earlier_run_stays_when_it_is_not_measured_again():
    s = {"size": 32000, "b": []}
    put(s, [tank(), tank(x=1050.0)], 1000.0, 2000.0, 0.0)
    was = [list(q) for q in s["tn"]]
    assert len(was) == 2 and not put(s, [tank()], 1000.0, 2000.0, 0.0) and s["tn"] == was
    put(s, [tank(GONE)], 1000.0, 2000.0, 0.0)
    assert [q[1] for q in s["tn"]] == [5000]


def test_a_tree_where_only_the_map_has_the_tank_stays():
    t = tank()
    t["g"] = shapely.Point(997.0, 2000.0).buffer(8)          # the map has it 3 m further west
    s = {"size": 32000, "b": [], "trees": [-1050, 0, 900, 200, 300, 0, 0, 900, 200, 300]}
    put(s, [t], 1000.0, 2000.0, 0.0)
    assert s["trees"] == [-1050, 0, 900, 200, 300]


def test_the_square_next_door_knows_it_and_both_turn_it_alike():
    a, b = {"size": 32000, "b": []}, {"size": 32000, "b": []}
    t = tank(x=1000.0 + 160 - 13)          # wall 5 m inside the border
    put(a, [t], 1000.0, 2000.0, 0.0)
    put(b, [t], 1320.0, 2000.0, 0.0)
    assert a["tn"][0][3:] == b["tn"][0][3:] and a["tn"][0][1] - b["tn"][0][1] == 32000
