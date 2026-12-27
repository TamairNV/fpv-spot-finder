import numpy as np

from spotfinder import waterside as W


def box(x0, z0, x1, z1, y0, y1, k="", **more):
    v = [int(c * 100) for y in (y0, y1) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1)) for c in (x, y, z)]
    return {"k": k, "m": "brick", "v": v, "eave": int(y1 * 100), "ridge": int(y1 * 100), "base": int(y0 * 100), **more}


def deck(x0, z0, x1, z1, y):
    return {"k": "deck", "v": [int(c * 100) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1)) for c in (x, y, z)], "f": [0, 1, 2, 0, 2, 3]}


def river(x, z):
    return np.abs(np.asarray(x)) < 20


def test_piers_and_shops_under_a_deck():
    s = {"br": [deck(-100, -5, 100, 5, 30)], "b": [
        box(30, -4, 40, 4, 5, 29, "commercial", o=[1]), box(50, -4, 60, 4, 5, 29), box(20, 5, 25, 7.5, 5, 31), box(20, -8, 25, -5.5, 5, 12),       # towers, mapped or not, and one beside it; a shed beside it
        box(60, -4, 70, 4, 5, 9, "retail"), box(85, -4, 95, 4, 5, 10), box(82, -1, 84, 1, 5, 7),                                              # a shop, a workshop nobody mapped, a lump
        box(70, -4, 80, 4, 5, 60, "apartments"),                                         # a block the deck runs into
        box(30, 20, 40, 30, 5, 29), box(-5, 30, 5, 40, 1, 6), box(-5, 50, 5, 60, 1, 6, "commercial")]}
    got = W.clear(s, river, lambda x, z: np.full(np.shape(x), 5.0))
    assert [b["k"] for b in s["b"]] == ["pier", "pier", "pier", "", "retail", "", "pier", "apartments", "", "commercial"] and s["br"][-1]["k"] == "jetty"
    assert got["piers"] == 4 and got["in water"] == 1 and "o" not in s["b"][0]


def test_trees_in_water_and_at_decks():
    trees = [0, 40, 12, 4, 3,  18.5, 40, 12, 5, 3,  18.5, 60, 20, 1, 3,  50, 0, 25, 1, 3,  50, 2, 10, 4, 3,  50, 40, 25, 1, 3,  60, 7, 15, 3, 3,  60, 7, 9, 1, 3]
    s = {"br": [deck(-100, -5, 100, 5, 30)], "trees": [int(v * 100) for v in trees], "tk": [0, 1, 0, 0, 1, 0, 1, 0]}
    assert W.clear(s, river, lambda x, z: np.full(np.shape(x), 5.0))["trees"] == 3                    # mid-river; a mast at the bank; a cable at the deck
    assert np.array(s["trees"]).reshape(-1, 5)[:, 2].tolist() == [1200, 1000, 2500, 1500, 900] and s["tk"] == [1, 1, 0, 1, 0]


def test_nothing_to_do():
    s = {"b": [box(50, 0, 60, 9, 0, 6)]}
    assert not any(W.clear(s, river, lambda x, z: np.full(np.shape(x), 5.0)).values()) and s["b"][0]["k"] == ""


def test_a_mapped_building_without_a_kind_stays():
    s = {"br": [deck(-100, -5, 100, 5, 30)], "b": [box(-5, 30, 5, 40, 1, 6), box(82, -1, 84, 1, 5, 7), box(30, -4, 40, 4, 5, 29)]}
    got = W.clear(s, river, lambda x, z: np.zeros(np.shape(x)), lambda g: np.ones(len(g), bool))
    assert [b["k"] for b in s["b"]] == ["", "", "pier"] and got["piers"] == 1


def test_a_harbour_wall_is_no_row_of_houses():
    s = {"b": [box(100, q * 12, 112, q * 12 + 12, 0, 6) for q in range(3)] + [box(112, 5, 114, 7, 0, 8), box(130, 0, 138, 8, 0, 5), box(100, 60, 130, 90, 0, 20), box(140, 40, 143, 43, 0, 4)]}
    got = W.clear(s, river, lambda x, z: np.zeros(np.shape(x)), harbour=lambda g: np.array([2 if q.centroid.x > 139 else 1 for q in g]))
    assert [b["k"] for b in s["b"]] == ["pier"] * 4 + ["", "", "pier"] and got["sea walls"] == 5           # a kiosk and a tower block stay
