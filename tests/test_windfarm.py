import numpy as np
from types import SimpleNamespace

from spotfinder.windfarm import clear, measure, settle


def made(hub=70.0, blade=40.0, seed=1, at=(3.0, -2.0), tower=True):
    """A field at 100 m with a turbine: a thin tower, a head, blades caught in one upright plane at 40 degrees"""
    g = np.random.default_rng(seed)
    f = np.c_[g.uniform(-75, 75, (4000, 2)), 100 + g.normal(0, 0.05, 4000), np.full(4000, 2)]
    up = [f]
    if tower:
        h = g.uniform(0, hub, 90)
        up.append(np.c_[at[0] + g.normal(0, 0.8, 90), at[1] + g.normal(0, 0.8, 90), 100 + h, np.full(90, 7)])
    up.append(np.c_[at[0] + g.normal(0, 1.5, 60), at[1] + g.normal(0, 1.5, 60), 100 + hub + g.uniform(0, 2.4, 60), np.full(60, 1)])
    if tower:
        q, r, a = np.radians(40), g.uniform(3, blade, 160), g.uniform(0, 2 * np.pi, 160)
        up.append(np.c_[at[0] + np.cos(q) * r * np.sin(a), at[1] + np.sin(q) * r * np.sin(a), 100 + hub + r * np.cos(a), np.ones(160)])
    return np.vstack(up)


def test_measures_tower_head_and_blades():
    m = measure(made())
    assert abs(m["dx"] - 3) < 0.6 and abs(m["dy"] + 2) < 0.6 and abs(m["ground"] - 100) < 0.2
    assert abs(m["hub"] - 70) < 1.6 and 36 < m["reach"] < 43 and m["sure"] > 6


def test_only_the_head_was_hit_or_nothing_at_all():
    m = measure(made(45, tower=False))
    assert m["head"] and abs(m["hub"] - 45) < 2.1
    assert "hub" not in measure(made()[:4000])


def test_a_farm_has_one_size_and_later_ones_get_it_far_ones_dont():
    at = {"a": (0, 0), "b": (300, 0), "c": (600, 0), "late": (900, 0), "farmer": (5000, 0)}
    got = {k: measure(made(70 + d, 40, seed=n)) for n, (k, d) in enumerate((("a", 0), ("b", 1), ("c", -1)))}
    got |= {"late": {"ground": 90.0, "seen": False}, "farmer": {"ground": 80.0, "seen": False}}
    w = {round(r[0], -2): r for r in settle(at, got)}
    assert len({tuple(w[k][3:]) for k in (0, 300, 600, 900)}) == 1 and w[900][2] == 90.0
    assert w[5000][3] < 20


def test_takes_out_what_stood_in_for_it():
    frame = SimpleNamespace(bounds=(0, 0, 320, 320))
    s = {"trees": [100, 0, 1500, 200, 300, 9000, 9000, 1500, 200, 300, 2500, 0, 4000, 100, 3000, 2000, 0, 800, 200, 300], "tk": [0, 1, 0, 0],
         "blk": [0, 200, 1200, 5000, 0, 1200], "poles": [{"k": "mast", "x": 300, "z": 0, "h": 7000}, {"k": "lamp", "x": 300, "z": 0, "h": 700}],
         "b": [{"w": [[0, 0, 5000, 300, 0, 5000, 300, 300, 5000]], "base": 0, "ridge": 5000}, {"w": [[0, 0, 250, 300, 0, 250, 300, 300, 250]], "base": 0, "ridge": 250}]}
    assert clear(s, frame, np.array([[160.0, 160.0, 0, 70, 40]])) == 5
    assert s["trees"] == [9000, 9000, 1500, 200, 300, 2000, 0, 800, 200, 300] and s["tk"] == [1, 0] and s["blk"] == [5000, 0, 1200]
    assert [p["k"] for p in s["poles"]] == ["lamp"] and len(s["b"]) == 1, "a transformer hut stays"


def test_one_the_map_has_twice_stands_once_and_the_bigger_stays():
    at = {"x1": (0.0, 0.0), "x2": (2.0, 1.0), "n8872078633": (0.5, 3.0), "x3": (14.0, 0.0)}
    got = {k: {"ground": 80.0, "seen": False} for k in at}
    w = settle(at, got)
    assert sorted((r[0], r[3]) for r in w) == [(0.5, 35.0), (14.0, 17.0)]


def test_one_that_went_does_not_take_a_third_with_it():
    at = {"x1": (0.0, 0.0), "x2": (5.0, 0.0), "x3": (10.0, 0.0)}
    assert len(settle(at, {k: {"ground": 80.0, "seen": False} for k in at})) == 2


def test_two_records_of_the_same_machine_are_one():
    at = {"x1": (0.0, 0.0), "x2": (0.0, 0.0)}
    assert len(settle(at, {k: {"ground": 80.0, "seen": False} for k in at})) == 1
