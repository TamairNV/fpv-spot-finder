import numpy as np

from spotfinder import rooftops as rt


def house(m="brick"):
    """10 x 8 m, ridge along x at z = 0: eaves 5 m, ridge 8 m."""
    v = [-500, 500, -400, 500, 500, -400, 500, 800, 0, -500, 800, 0, -500, 500, 400, 500, 500, 400]
    return {"t": "gable", "k": "", "m": m, "base": 0, "eave": 500, "ridge": 800, "v": v,
            "f": [0, 2, 1, 0, 3, 2, 3, 5, 2, 3, 4, 5], "w": [[-500, -400, 500, -500, 400, 500, 500, 400, 500, 500, -400, 500]]}


def cloud(extra, off=(0.0, 0.0), cls=6):
    x, z = (q.ravel() for q in np.meshgrid(np.arange(-4.7, 4.8, 0.6), np.arange(-3.7, 3.8, 0.6)))
    y = 8 - 0.75 * np.abs(z)
    e = np.asarray(extra, dtype="float64").reshape(-1, 3)
    c = np.r_[np.full(len(x), 6), np.full(len(e), cls)].astype("uint8")
    return np.r_[x, e[:, 0]] + off[0], np.r_[z, e[:, 1]] + off[1], np.r_[y, e[:, 2]], c


STACK = [(2.0, -0.5, 9.3), (2.0, 0.0, 9.4), (2.4, 0.5, 9.3), (2.0, 0.5, 9.6)]


def test_a_stack_on_the_ridge_is_found_where_it_stands():
    rows = rt.find([house()], *cloud(STACK))
    (r,), = rows.values()
    assert r[0] == rt.CHIMNEY and abs(r[1] - 220) < 15 and abs(r[2]) < 10 and r[7] == 960
    assert r[4] > r[5] and r[6] < 800
    assert r[3] in (0, 90)


def test_survey_and_map_out_of_step():
    (r,), = rt.find([house()], *cloud(STACK, off=(0.0, 1.25))).values()
    assert abs(r[2]) < 30


def test_a_dormer_looks_down_the_slope():
    d = [(x, z, 7.6) for x in np.arange(-1.2, 1.3, 0.5) for z in np.arange(1.7, 3.3, 0.5)]
    (r,), = rt.find([house()], *cloud(d)).values()
    assert r[0] == rt.DORMER and len(r) == 10 and r[8] == 90 and r[9] < 640


def test_trees_ruins_and_strays_are_not_things_on_roofs():
    assert not rt.find([house()], *cloud(STACK, cls=5))
    assert not rt.find([house("ruin")], *cloud(STACK))
    assert not rt.find([house()], *cloud([(2.0, 0.0, 9.4)]))
    assert not rt.find([house()], *cloud([]))
    assert not rt.find([], *cloud(STACK))


def test_a_wing_beside_the_house_is_not_a_box_on_it():
    w = [(x, z, 6.4) for x in np.arange(-1.2, 1.3, 0.5) for z in np.arange(3.5, 6.0, 0.5)]
    assert not rt.find([house()], *cloud(w))


def test_a_narrow_dormer_below_the_ridge_is_no_stack():
    d = [(x, z, 7.6) for x in np.arange(-1.4, 1.5, 0.45) for z in (1.8, 2.3, 2.8)]
    (r,), = rt.find([house()], *cloud(d)).values()
    assert r[0] == rt.DORMER


def test_no_laser_no_change(tmp_path, monkeypatch):
    f = tmp_path / "1_1.json"
    f.write_text('{"b":[{"o":[[0]]}]}')
    monkeypatch.setattr(rt, "iter_spot_points", lambda *a, **k: [("1_1", rt.PointCloud.empty())])
    monkeypatch.setattr("spotfinder.config.load_region", lambda k: None)
    assert rt._job("x", {"1_1": str(f)}, {}) == (0, 0, {})
    assert f.read_text() == '{"b":[{"o":[[0]]}]}'
