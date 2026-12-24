"""Bridges the map has more than once."""
import numpy as np

from spotfinder import onedeck


def deck(x0, x1, z0, z1, y):
    return {"k": "deck", "v": [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1], "f": [0, 2, 1, 0, 3, 2]}


def wall(x0, z0, x1, z1, y, h=110):
    return {"k": "side", "v": [x0, y, z0, x1, y, z1, x1, y + h, z1, x0, y + h, z0], "f": [0, 1, 2, 0, 2, 3]}


def kinds(s):
    return [p["k"] for p in s["br"]]


def test_a_parapet_across_the_road_goes_and_the_ones_along_it_stay():
    big = [deck(-5000, 5000, -600, 600, 1000), wall(-5000, -600, 5000, -600, 1000)]
    s = {"br": [*big, deck(0, 3000, -500, 500, 1010), wall(0, -500, 0, 500, 1010)]}
    did = onedeck.one(s, 16000)
    assert kinds(s) == ["deck", "side"] and s["br"][1] == big[1]
    assert did == {"deck": 2, "side": 2} and not any(onedeck.one(s, 16000).values())


def test_a_bridge_over_a_bridge_and_two_side_by_side_are_left_alone():
    s = {"br": [deck(-5000, 5000, -600, 600, 1000), wall(-5000, -600, 5000, -600, 1000), deck(-600, 600, -5000, 5000, 1700), wall(-600, -5000, -600, 5000, 1700),
                deck(-5000, 5000, 600, 1800, 1000), wall(-5000, 600, 5000, 600, 1000)]}
    before = [dict(p) for p in s["br"]]
    assert not any(onedeck.one(s, 16000).values()) and s["br"] == before


def test_only_the_doubled_part_of_a_deck_goes():
    a, b = deck(-5000, 0, -600, 600, 1000), deck(-1000, 5000, -500, 500, 1000)
    s = {"br": [a, b]}
    onedeck.one(s, 16000)
    x = np.asarray([v for p in s["br"] for v in p["v"]]).reshape(-1, 3)[:, 0]
    assert x.min() == -5000 and x.max() == 5000


def test_a_pier_ends_under_its_deck_and_a_tower_goes_on_through_it():
    def block(y):
        return {"k": "pier", "base": 100, "eave": y, "ridge": y, "v": [0, y, 0, 300, y, 0, 300, y, 300, 0, y, 300], "f": [0, 2, 1, 0, 3, 2], "w": [[0, 0, y, 300, 0, y, 300, 300, y, 0, 300, y]]}
    s = {"br": [deck(-5000, 5000, -600, 600, 1000)], "b": [block(1050), block(2500), block(700), {**block(1050), "k": "house"}]}
    assert onedeck.one(s, 16000) == {"pier": 1}
    assert [b["eave"] for b in s["b"]] == [940, 2500, 700, 1050] and max(s["b"][0]["v"][1::3]) == 940 and s["b"][0]["w"][0][2::3] == [940] * 4
    assert not any(onedeck.one(s, 16000).values())


def test_a_wall_where_one_deck_ends_and_the_next_carries_on():
    s = {"br": [deck(-5000, 0, -600, 600, 1000), wall(0, -600, 0, 600, 1000), wall(-5000, -600, 0, -600, 1000), deck(-100, 5000, -600, 600, 1010), wall(-20, 600, 5000, 600, 1010)]}
    onedeck.one(s, 16000)
    assert kinds(s) == ["deck", "side", "deck", "side"]


def test_a_hole_in_the_road_is_closed_and_the_gap_between_two_carriageways_is_not():
    def ring(hole):
        parts = [deck(-5000, hole[0], -600, 600, 1000), deck(hole[1], 5000, -600, 600, 1000), deck(hole[0], hole[1], -600, hole[2], 1000), deck(hole[0], hole[1], hole[3], 600, 1000)]
        return {"k": "deck", "v": [q for p in parts for q in p["v"]], "f": [q + 4 * k for k, p in enumerate(parts) for q in p["f"]]}
    s = {"br": [ring((0, 700, -300, 300)), wall(-5000, -600, 5000, -600, 1000)]}
    assert onedeck.one(s, 16000)["hole"] == 1
    d = onedeck.Deck(s["br"][0], 16000)
    assert abs(d.foot.area - 10000 * 1200) < 1 and 0 < d.area - d.foot.area < 700 * 600 * 0.1 and d.height(np.array([[350.0, 0.0]]))[0] == 999
    v, f = np.array(s["br"][0]["v"]).reshape(-1, 3), np.array(s["br"][0]["f"]).reshape(-1, 3)
    assert (np.cross(v[f][:, 1] - v[f][:, 0], v[f][:, 2] - v[f][:, 0])[:, 1] > 0).all()
    assert not any(onedeck.one(s, 16000).values()) and not onedeck.one({"br": [ring((-3000, 3000, -50, 50))]}, 16000)["hole"]


def test_what_belongs_to_another_bridge_stays():
    under = {"k": "side", "v": [-600, 1210, -5000, -600, 1210, 5000, 600, 1210, 5000, 600, 1210, -5000], "f": [0, 2, 1, 0, 3, 2]}
    low, up = deck(-5000, 5000, -600, 600, 1000), deck(-600, 600, -5000, 5000, 1300)
    s = {"br": [low, wall(-5000, -600, 5000, -600, 1000), up, under]}          # its underside is 2.1 m over the road below
    assert not any(onedeck.one(s, 16000).values()) and kinds(s) == ["deck", "side", "deck", "side"]
    pier = {"k": "pier", "base": 100, "eave": 1100, "ridge": 1100, "v": [0, 1100, 0, 300, 1100, 0, 300, 1100, 300], "f": [0, 2, 1], "w": []}
    s = {"br": [low, {**up, "v": [q + 700 if k % 3 == 1 else q for k, q in enumerate(up["v"])]}], "b": [pier]}
    assert onedeck.one(s, 16000) == {"pier": 1} and s["b"][0]["ridge"] == 940


def test_the_border_of_a_file_keeps_the_parapets_along_the_edge():
    a, b = deck(-16000, 16000, -600, 600, 1000), deck(-16000, 16000, -570, 600, 1000)
    s = {"br": [a, wall(-16000, -570, -15950, -570, 1000), b, wall(-16000, -580, -15950, -580, 1000), wall(-16000, 0, -15950, 0, 1000)]}
    onedeck.one(s, 16000)
    assert [p["v"][2] for p in s["br"] if p["k"] == "side"] == [-570, -580]
