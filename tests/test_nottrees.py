"""Wall edges, cranes and masts the survey calls vegetation."""
import numpy as np

from spotfinder import nottrees


def block(x0, z0, x1, z1, up, base=5000, **kw):
    v = [c for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1)) for c in (x * 100, base + up * 100, z * 100)]
    return {"t": "flat", "m": "brick", "base": base, "v": v, "f": [0, 1, 2, 0, 2, 3], **kw}


def tree(x, z, h, r):
    return [x * 100, z * 100, int(h * 100), int(r * 100), 200]


def left(scene):
    return np.asarray(scene["trees"]).reshape(-1, 5)[:, 0].tolist()


def test_a_green_pole_up_a_tower_goes_and_real_trees_stay():
    s = {"size": 32000, "b": [block(0, 0, 20, 20, 40)], "tk": [0, 1, 0, 1],
         "trees": tree(-1, 5, 39, 2) + tree(-2, 9, 14, 4) + tree(-6, 5, 30, 2) + tree(21, 5, 30, 9)}
    # touching and as tall: gone. A low broad tree, one that stands clear of the wall and a broad crown: kept
    assert nottrees.clear(s)["walls"] == 1
    assert -100 not in left(s) and {-200, -600, 2100} <= set(left(s))
    assert len(s.get("tk")) == len(left(s)) and s["tk"][0] == 1


def test_hedges_at_houses_and_trees_in_ruins_stay():
    s = {"size": 32000, "b": [block(0, 0, 10, 10, 7), block(50, 0, 80, 30, 15, m="ruin")],
         "trees": tree(-1, 5, 4, 0.6) + tree(60, 5, 14, 1.4)}
    assert nottrees.clear(s)["walls"] == 0 and len(left(s)) == 2


def test_the_eaves_of_a_house_go_and_garden_trees_stay():
    s = {"size": 32000, "b": [block(0, 0, 10, 10, 7)],
         "trees": tree(-1, 5, 7, 1.2) + tree(11, 11, 6, 1.5) + tree(-2, 8, 12, 1.3)          # eaves, a corner, a mast
         + tree(5, -1, 7, 3) + tree(12, 2, 7, 1.2) + tree(5, 11, 11, 3) + tree(-4, 0, 12, 1.3)}          # broad, clear of the wall, higher than the house, 4 m off
    assert nottrees.clear(s)["walls"] == 3
    assert left(s) == [500, 1200, 500, -400]
    s = {"size": 32000, "b": [block(0, 0, 20, 20, 16)], "trees": tree(-1, 5, 16, 4) + tree(24, 5, 16, 1)}
    assert nottrees.clear(s)["walls"] == 1 and left(s) == [-100]          # a broad tree at a block of flats; a pole exactly 4 m off


def test_what_the_tree_map_does_not_know_goes_only_near_buildings():
    s = {"size": 32000, "b": [block(0, 0, 10, 10, 7)], "tk": [0, 1, 2, 3, 4],
         "trees": tree(13, 5, 9, 4) + tree(18, 5, 9, 4) + tree(20, 5, 9, 1.5) + tree(13, 8, 4, 2) + tree(-3, 5, 9, 4)}
    # broad and 3 m off, thin and 10 m off: gone. Broad further off, low, and the one the map has: kept
    assert nottrees.clear(s, mapped=lambda x, z: x < 0)["unseen"] == 2
    assert left(s) == [1800, 1300, -300] and s["tk"] == [1, 3, 4]


def test_a_crane_becomes_one_mast_and_a_tall_wood_stays():
    wood = [t for x in range(-60, 61, 8) for z in range(-60, 61, 8) for t in tree(x, z, 36, 3)]
    s = {"size": 32000, "b": [], "trees": wood + tree(105, 105, 44, 3) + tree(109, 107, 41, 3)}
    got = nottrees.clear(s)
    assert (got["masts"], got["lone"]) == (1, 2)
    assert s["poles"] == [{"k": "mast", "x": 10500, "z": 10500, "h": 4400}]
    assert len(left(s)) == len(wood) // 5


def test_a_wood_cut_by_the_edge_of_the_square_stays():
    wood = [t for x in range(130, 160, 8) for z in range(-60, 61, 8) for t in tree(x, z, 36, 3)]
    s = {"size": 32000, "b": [], "trees": wood}
    assert nottrees.clear(s)["lone"] == 0


def test_no_second_mast_where_one_is_mapped():
    s = {"size": 32000, "b": [], "trees": tree(0, 0, 44, 3), "poles": [{"k": "mast", "x": 300, "z": 0, "h": 4500}]}
    assert nottrees.clear(s)["masts"] == 0 and s["trees"] == [] and len(s["poles"]) == 1


def test_a_courtyard_keeps_its_trees():
    b = block(0, 0, 40, 40, 20)
    ring = [(0, 0, 40, 8), (0, 32, 40, 40), (0, 8, 8, 32), (32, 8, 40, 32)]
    b["v"], b["f"] = [], []
    for q, r in enumerate(ring):
        b["v"] += block(*r, 20)["v"]
        b["f"] += [4 * q + i for i in (0, 1, 2, 0, 2, 3)]
    s = {"size": 32000, "b": [b], "trees": tree(20, 20, 15, 1.5) + tree(9, 20, 19, 1.5)}
    assert nottrees.clear(s)["walls"] == 1 and left(s) == [2000]


def test_a_broad_giant_in_a_park_stays():
    s = {"size": 32000, "b": [], "trees": tree(0, 0, 33, 9)}
    assert nottrees.clear(s)["lone"] == 0


def test_a_low_mast_takes_the_height_the_laser_saw():
    s = {"size": 32000, "b": [], "trees": tree(0, 0, 45, 3), "poles": [{"k": "mast", "x": 300, "z": 0, "h": 2000}, {"k": "lamp", "x": 0, "z": 0, "h": 800}]}
    nottrees.clear(s)
    assert [p["h"] for p in s["poles"]] == [4500, 800]


def test_the_edge_of_a_square_needs_its_neighbour(tmp_path):
    import json
    s = {"size": 32000, "b": [], "trees": tree(155, 0, 40, 3) + tree(-158, 100, 24, 2)}
    assert nottrees.clear(dict(s))["lone"] == 0                                    # can't know: left alone
    wood = [t for x in range(-155, -90, 8) for z in range(-60, 61, 8) for t in tree(x, z, 36, 3)]
    for name, scene in {"5_5": s, "6_5": {"size": 32000, "b": [], "trees": wood}, "4_5": {"size": 32000, "b": [block(140, 90, 161, 110, 25)], "trees": []}}.items():
        (tmp_path / f"{name}.json").write_text(json.dumps(scene))
    nottrees.main([str(tmp_path), "--write", str(tmp_path / "out")])
    out = json.loads((tmp_path / "out" / "5_5.json").read_text())
    assert left(out) == [15500] and [p.name for p in (tmp_path / "out").iterdir()] == ["5_5.json"]
    (tmp_path / "6_5.json").write_text(json.dumps({"size": 32000, "b": [], "trees": []}))
    for name in ("5_4", "5_6", "6_4", "6_6"):
        (tmp_path / f"{name}.json").write_text(json.dumps({"size": 32000, "b": [], "trees": []}))
    nottrees.main([str(tmp_path), "--write", str(tmp_path / "out")])
    assert left(json.loads((tmp_path / "out" / "5_5.json").read_text())) == []


def test_poles_right_beside_a_ship_hall_go_and_the_plane_trees_stay():
    s = {"size": 32000, "b": [block(0, 0, 90, 40, 30.6)],
         "trees": tree(10, 44, 40, 3.7) + tree(30, 42.3, 26.6, 2) + tree(50, 44, 26, 5) + tree(70, 44, 20, 2) + tree(80, 48, 30, 3.7)}
    # 4 m and 2 m off the wall: cranes and gantries. A broad crown, a low one and one standing clear are trees
    assert nottrees.clear(s)["walls"] == 2 and left(s) == [5000, 7000, 8000]


def test_a_slim_green_line_at_a_facade_goes_but_a_poplar_in_the_open_stays():
    s = {"size": 32000, "b": [block(-10, -10, 10, 10, 18)], "trees": tree(12.5, 0, 20.6, 1.1) + tree(40, 0, 20.6, 1.1) + tree(13, 5, 16, 3.5)}
    assert nottrees.clear(s)["walls"] == 1
    assert left(s) == [4000, 1300]


def test_a_pole_under_a_cable_is_the_cable():
    s = {"size": 32000, "b": [], "power": {"cables": [{"k": "line", "p": [-16000, 9000, 0, 16000, 9000, 0]}]},
         "trees": tree(10, 1, 25, 1.2) + tree(40, 1, 12, 3) + tree(70, 9, 20, 1.2) + tree(90, 1, 6, 0.5), "tk": [0, 1, 0, 0]}
    assert nottrees.clear(s)["wires"] == 1 and left(s) == [4000, 7000, 9000] and s["tk"] == [1, 0, 0]


def test_a_tree_measured_too_thin_gets_a_crown_but_not_into_a_wall():
    s = {"size": 32000, "b": [block(0, 0, 10, 10, 7)], "trees": tree(50, 0, 20, 1.2) + tree(12, 5, 20, 1.2) + tree(10.5, 5, 20, 1.2) + tree(80, 0, 20, 5) + tree(90, 0, 6, 0.5)}
    assert nottrees.fuller(s) == 2
    assert np.asarray(s["trees"]).reshape(-1, 5)[:, 3].tolist() == [320, 200, 120, 500, 50]
    assert nottrees.fuller(s) == 0
    s = {"size": 32000, "b": [], "trees": tree(159, 0, 20, 1.2)}          # the wall is next door
    near = nottrees.at_edge(nottrees.footprints([block(-159, -5, -150, 5, 7), block(0, 0, 5, 5, 7)]), 160)
    assert len(near) == 1 and nottrees.fuller(s, [(320, 0, near)]) == 1 and s["trees"][3] == 200


def test_under_a_small_line_trees_stay_and_a_cable_doesnt_count_as_wood():
    s = {"size": 32000, "b": [], "power": {"cables": [{"k": "minor_line", "p": [-16000, 9000, 0, 16000, 9000, 0]}]}, "trees": tree(10, 1, 14, 1.2)}
    assert nottrees.clear(s)["wires"] == 0
    wood = [t for x in (-10, 0, 10) for z in (-10, 0, 10) if x or z for t in tree(x, z, 20, 1 if x == z == 10 else 4)]
    s = {"size": 32000, "b": [], "power": {"cables": [{"k": "line", "p": [900, 9000, 1000, 1100, 9000, 1000]}]}, "trees": tree(0, 0, 34, 4) + wood}
    first = nottrees.clear(s)
    assert first["wires"] == 1 and not any(nottrees.clear(s).values())
