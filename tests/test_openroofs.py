import numpy as np
import shapely

from spotfinder import openroofs as O

GROUND = lambda x, y: np.full(len(np.atleast_1d(x)), 10.0)  # noqa: E731


def box_building(k, x0, y0, x1, y1, top, base=1000):
    v = [x0, top, -y1, x1, top, -y1, x1, top, -y0, x0, top, -y0]          # z = -y: the scene's middle is at 0, 0
    return {"t": "flat", "k": k, "m": "brick", "base": base, "eave": top, "ridge": top, "v": [q * 100 if i % 3 != 1 else q for i, q in enumerate(v)], "f": [0, 2, 1, 0, 3, 2],
            "w": [[x0 * 100, -y0 * 100, top, x1 * 100, -y0 * 100, top, x1 * 100, -y1 * 100, top, x0 * 100, -y1 * 100, top]]}


def scene(*b):
    return {"size": 32000, "b": list(b)}


def closed(part):
    v, f = np.array(part["v"]).reshape(-1, 3), np.array(part["f"]).reshape(-1, 3)
    e = {}
    for t in f:
        for i in range(3):
            k = (t[i], t[(i + 1) % 3])
            e[k] = e.get(k, 0) + 1
    return v, f, e


def test_a_forecourt_is_a_roof_on_posts():
    s, r = scene(box_building("roof", 10, 10, 34, 22, 1550), box_building("house", -40, -40, -30, -30, 1600)), None
    r = O.Region([shapely.box(10, 10, 34, 22)], [], [], GROUND)
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 1 and [b["k"] for b in s["b"]] == ["house"]
    v, f, _ = closed(s["br"][0])
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    y = v[f][:, :, 1]
    top, low = (y == 1550).all(1) & (n[:, 1] != 0), (y == 1550 - 35).all(1) & (n[:, 1] != 0)
    assert abs(n[top, 1].sum() / 2e4 - 288) < 0.1 and abs(n[low, 1].sum() / 2e4 + 288) < 0.1          # up on top, down below
    feet = v[v[:, 1] < 1000]
    assert 4 <= len(np.unique(np.round(feet[:, [0, 2]] / 100), axis=0)) and (v[:, 1] >= 970).all()
    # nothing else between the ground and the roof
    assert set(np.unique(v[:, 1])) <= {970, 1515, 1532, 1533, 1550}
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 0


def test_a_low_one_stays():
    s = scene(box_building("roof", 10, 10, 14, 14, 1150))
    assert O.opened(s, O.Region([shapely.box(10, 10, 14, 14)], [], [], GROUND), 0.0, 0.0, 0.0) == 0


def test_a_track_under_a_building_gets_a_way_through_and_the_rest_its_walls():
    s = scene(box_building("office", -20, -10, 20, 10, 2200))
    r = O.Region([], [shapely.LineString([(0, -100), (0, 100)])], [], GROUND)
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 1 and len(s["b"]) == 2
    v = np.array(s["br"][0]["v"]).reshape(-1, 3)
    assert abs(v[:, 0]).max() <= 331 and v[:, 1].min() == 1000 + 520 and v[:, 1].max() == 2200          # nothing lower than a train is high
    area = 0
    for b in s["b"]:
        assert len(b["w"]) == 1 and b["t"] == "complex" and b["base"] == 1000
        p = np.array(b["w"][0]).reshape(-1, 3)
        assert (p[:, 2] == 2200).all() and shapely.Polygon(np.column_stack([p[:, 0], -p[:, 1]])).exterior.is_ccw
        assert abs(p[:, 0]).min() >= 320
        t = np.array(b["v"]).reshape(-1, 3)[np.array(b["f"]).reshape(-1, 3)]
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        assert (n[:, 1] > 0).all()
        area += n[:, 1].sum() / 2e4
    assert abs(area - (800 - 6.6 * 20)) < 3
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 0


def test_a_track_on_top_of_a_building_leaves_it_alone():
    s = scene(box_building("office", -20, -10, 20, 10, 1250))
    assert O.opened(s, O.Region([], [shapely.LineString([(0, -100), (0, 100)])], [], GROUND), 0.0, 0.0, 0.0) == 0


def test_a_train_shed_is_open_across_its_platforms():
    s = scene(box_building("train_station", -30, -50, 30, 50, 2000))
    track = shapely.LineString([(0, -100), (0, 100)])
    flat = (shapely.box(1.5, -60, 12, 60), shapely.LineString([(0, -60), (0, 60)]), -1)
    r = O.Region([], [track], [flat], GROUND)
    assert len(r.stand) and O.opened(s, r, 0.0, 0.0, 0.0) == 1
    v = np.array(s["br"][0]["v"]).reshape(-1, 3)
    assert abs(v[:, 0].min() + 900) < 4 and abs(v[:, 0].max() - 1400) < 4
    posts = v[v[:, 1] < 1000]
    assert len(posts) and posts[:, 0].min() > 150 and (abs(posts[:, 2]) < 5000).all()


def test_no_edge_along_the_border_of_a_square():
    r = O.Region([shapely.box(150, 0, 170, 10)], [], [], GROUND)
    s = scene(box_building("roof", 150, 0, 160, 10, 1500))
    O.opened(s, r, 0.0, 0.0, 0.0)
    v, f, _ = closed(s["br"][0])
    on = (v[f][:, :, 0] == 16000).all(1)
    assert not on.any()


def test_a_train_shed_in_pieces_is_opened_as_one():
    pieces = [box_building("train_station", -30, y, 30, y + 10, 2000 + y) for y in range(-50, 50, 10)]
    s = scene(*pieces, box_building("house", 100, 0, 110, 10, 1600))
    r = O.Region([], [shapely.LineString([(0, -100), (0, 100)])], [], GROUND, [shapely.box(-30, -50, 30, 50)])
    r.gather = True
    assert r.through[0][2] and O.opened(s, r, 0.0, 0.0, 0.0) == 10 and "br" not in s and len(s["b"]) == 11
    r.build()
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 11 and len(s["br"]) == 1 and s["fl"]
    v = np.array(s["br"][0]["v"]).reshape(-1, 3)
    top = v[v[:, 1] > 1900]
    assert len(top) and abs(v[:, 0].min() + 900) < 4 and abs(v[:, 0].max() - 900) < 4 and len(s["b"]) == 21


def shed_region():
    return O.Region([], [shapely.LineString([(0, -100), (0, 100)])], [], GROUND, [shapely.box(-30, -50, 30, 50)])


def test_a_shed_nobody_made_a_roof_for_keeps_its_own():
    s = scene(box_building("train_station", -30, -50, 30, 50, 2000))
    assert O.opened(s, shed_region(), 0.0, 0.0, 0.0) == 1
    assert max(s["br"][0]["v"][1::3]) == 2000


def test_a_shed_reaches_over_a_gap_and_only_once():
    r = shed_region()
    r.gather = True
    O.opened(scene(box_building("train_station", -30, -50, 30, 0, 2000)), r, 0.0, 0.0, 0.0)
    r.build()
    s = scene()
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 1 and s["fl"]
    was = str(s)
    assert O.opened(s, r, 0.0, 0.0, 0.0) == 0 and str(s) == was


def test_odd_buildings_do_not_stop_a_region():
    bow = shapely.Polygon([(-30, -50), (30, 50), (30, -50), (-30, 50)])
    r = O.Region([], [shapely.LineString([(0, -100), (0, 100)])], [], GROUND, [bow])
    empty = {**box_building("roof", 0, 0, 5, 5, 1500), "v": [], "f": []}
    assert O.opened(scene(empty), r, 0.0, 0.0, 0.0) == 0


def test_a_gables_end_follows_the_ridge():
    t = np.array([[[-5, 0, 15], [0, 0, 18], [0, 20, 18]], [[-5, 0, 15], [0, 20, 18], [-5, 20, 15]], [[0, 0, 18], [5, 0, 15], [5, 20, 15]], [[0, 0, 18], [5, 20, 15], [0, 20, 18]]], float)
    v, f = O.cover(t, (1e9,) * 4)
    end = v[f][(np.abs(v[f][:, :, 1]) < 0.01).all(1)]
    assert np.isclose(end[:, :, 2].max(), 18) and len(end) == 4
    ring = O.walls(t)[0]
    assert len(ring) == 6 and max(q[2] for q in ring) == 18


def test_a_footbridge_as_high_as_the_shed_is_the_shed():
    roof = O.Roof(np.array([[[-20, -20, 20], [20, -20, 20], [20, 20, 20]], [[-20, -20, 20], [20, 20, 20], [-20, 20, 20]]], float))
    flat = lambda k, y: {"k": k, "v": [0, y, 0, 500, y, 0, 0, y, 500, 9000, y, 0, 9500, y, 0, 9000, y, 500], "f": [0, 1, 2, 3, 4, 5]}  # noqa: E731
    area = shapely.box(-20, -20, 20, 20)
    got = O.no_roof_deck(flat("deck", 1900), area, roof, 0.0, 0.0, 0.0)
    assert got["f"] == [0, 1, 2] and got["v"][0] == 9000
    both = {"k": "deck", "v": flat("deck", 1900)["v"][:9] + flat("deck", 1200)["v"][:9], "f": [0, 1, 2, 3, 4, 5]}
    assert O.no_roof_deck(both, area, roof, 0.0, 0.0, 0.0)["v"] == flat("deck", 1200)["v"][:9]
    for k, y in (("deck", 1200), ("platform", 1900)):
        assert O.no_roof_deck(flat(k, y), area, roof, 0.0, 0.0, 0.0) == flat(k, y)
