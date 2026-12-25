import json

import shapely

from spotfinder.plant import clad, silos

LAND = shapely.box(0, 0, 1000, 1000)


def test_a_tall_slim_block_on_industrial_land_is_a_silo():
    tower = [(shapely.box(100, 100, 106, 110), 40.0, True), (shapely.box(106.2, 100, 112, 110), 38.0, True)]
    wide = [(shapely.box(300, 300, 340, 340), 40.0, True)]
    named = [(shapely.box(500, 500, 510, 510), 40.0, True), (shapely.box(510.3, 500, 515, 510), 30.0, False)]
    town = [(shapely.box(1500, 500, 1510, 510), 40.0, True)]
    low = [(shapely.box(700, 700, 705, 705), 15.0, True)]
    got = silos(tower + wide + named + town + low, LAND)
    assert len(got) == 1 and got[0].contains(shapely.Point(105, 105))
    assert silos([], LAND) == []


def test_its_parts_are_clad_in_metal_and_only_its():
    def part(x, k="", m="concrete"):
        return {"k": k, "m": m, "base": 0, "o": [1], "v": [x, 0, 0, x + 400, 3000, 0, x + 400, 3000, 400, x, 0, 400]}
    s = {"b": [part(0), part(2000), part(0, "church", "stone")]}
    tree = shapely.STRtree([shapely.box(-1, -5, 5, 5)])
    assert clad(s, lambda x, z: (x, -z), tree) == 1
    assert [(p["k"], p["m"]) for p in s["b"]] == [("silo", "metal"), ("", "concrete"), ("church", "stone")] and "o" not in s["b"][0]
    before = json.dumps(s)
    assert clad(s, lambda x, z: (x, -z), tree) == 0 and json.dumps(s) == before
