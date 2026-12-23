"""The scoring funnel: other countries' grids, square features, and who goes on to the next level."""

import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
from shapely.geometry import LineString, Point, box

from spotfinder.config import Region, load_region
from spotfinder.funnel import areas, features, model, publicland, select

CRS = "EPSG:32613"
AREA = Region(key="t", name="t", bbox=(500000, 4400000, 504000, 4403000), crs=CRS)  # 4 x 3 km


def frame(rows, cols):
    geoms = [r[0] for r in rows]
    return gpd.GeoDataFrame({c: [r[i + 1] for r in rows] for i, c in enumerate(cols)}, geometry=geoms, crs=CRS)


def world(areas_=(), lines=(), nodes=(), water=(), segments=(), places=(), buildings=()):
    o = {k: frame(v, ["tags"]) for k, v in (("areas", areas_), ("lines", lines), ("nodes", nodes))}
    layers = {
        "water": frame(water, ["class"]), "land": frame([(box(490000, 4390000, 520000, 4420000), "land")], ["class"]),
        "segments": frame(segments, ["subtype", "class", "is_bridge"]),
        "places": frame(places, ["basic_category", "confidence", "operating_status"]),
        "buildings": frame([(b,) for b in buildings], []),
    }
    return features.map_features(AREA, o, layers)


def test_us_area_loads_on_its_own_grid():
    d = areas.load("denver")
    west, south, east, north = d.lonlat_bbox()
    assert west < -104.99 < east and south < 39.74 < north    # Denver
    assert west < -105.27 < east and south < 40.015 < north   # Boulder
    assert areas.block_shape(d) == (60, 100)


def test_england_still_on_the_british_grid():
    w, s, e, n = load_region("newcastle").lonlat_bbox()
    assert w < -1.61 < e and s < 54.97 < n


def test_empty_world_is_far_from_everything():
    f = world()
    assert all(v.shape == (3, 4) and np.isfinite(v).all() for v in f.values())
    assert np.allclose(f["dist_water"], np.log1p(features.FAR)) and np.allclose(f["dist_sea"], np.log1p(features.FAR))
    assert f["farm_frac"].max() == 0


def test_features_land_in_the_right_square():
    f = world(
        areas_=[(box(500000, 4402000, 501000, 4403000), {"landuse": "farmland"}),                    # north-west
                (box(503200, 4400200, 503300, 4400300), {"building": "ruins"}),                      # south-east
                (box(502000, 4401000, 503000, 4401500), {"leisure": "park"})],
        water=[(box(500000, 4400000, 500500, 4400500), "lake")],                                     # south-west
        places=[(Point(503500, 4402500), "restaurant", 1.0, None), (Point(503500, 4402500), "bar", 1.0, "permanently_closed")],
        buildings=[box(503500, 4402500, 503510, 4402510)])
    assert f["farm_frac"][0, 0] == pytest.approx(1) and f["farm_frac"].sum() == pytest.approx(1, abs=0.05)
    assert f["dist_ruin"][2, 3] == 0 and f["dist_ruin"][0, 0] > np.log1p(2000)
    assert f["public_frac"][1, 2] == pytest.approx(0.5, abs=0.03)
    assert f["dist_water"][2, 0] == 0 and f["water_frac"][2, 0] == pytest.approx(0.25, abs=0.02)
    assert f["places"][0, 3] == pytest.approx(np.log1p(1)) and f["buildings"][0, 3] == pytest.approx(np.log1p(1))


def test_only_bridges_over_water_or_viaducts_count():
    river = (box(501400, 4400000, 501460, 4403000), "river")
    over = (LineString([(501380, 4401500), (501480, 4401500)]), "road", "primary", True)
    flyover = (LineString([(503300, 4401500), (503400, 4401500)]), "road", "primary", True)
    assert world(water=[river], segments=[over, flyover])["dist_bridge"][1, 1] == 0
    assert world(water=[river], segments=[flyover])["dist_bridge"].min() == pytest.approx(np.log1p(features.FAR))
    via = (LineString([(503300, 4401500), (503400, 4401500)]), {"bridge": "viaduct"})
    assert world(lines=[via])["dist_bridge"][1, 3] == 0


def test_ruins_and_viaducts_are_never_dropped_but_plain_bridges_can_be():
    o = {"areas": frame([(box(503200, 4400200, 503300, 4400300), {"building": "ruins"})], ["tags"]),
         "lines": frame([(LineString([(500300, 4402500), (500400, 4402500)]), {"bridge": "viaduct"}),
                         (LineString([(501300, 4401500), (501400, 4401500)]), {"bridge": "yes"})], ["tags"]),
         "nodes": frame([], ["tags"])}
    assert np.argwhere(features.always_keep(AREA, o)).tolist() == [[0, 0], [2, 3]]


def test_terrain_ignores_height_above_sea_level():
    n = features.N
    hill = np.zeros((2 * n, 2 * n), dtype="float32")
    hill[:n, :n] = 80 * np.outer(np.hanning(n), np.hanning(n))
    low, high = features.terrain_features(hill), features.terrain_features(hill + 1600)
    assert low["relief_max"][0, 0] > 40 and low["relief_max"][1, 1] < 1
    for k in low:
        assert np.allclose(low[k], high[k], atol=1e-2), k


def test_canopy_separates_wood_from_field():
    c = np.zeros((100, 200), dtype="float32")
    c[:, 100:] = 12
    f = features.canopy_features(c)
    assert f["tree_frac"].tolist() == [[0, 1]] and f["tree_max"][0, 1] == 12 and f["tree_edge"][0, 0] == 0


def test_every_area_keeps_its_best():
    score = np.zeros((20, 40))
    score[:, :20] = 1 + np.random.default_rng(1).random((20, 20))   # all the good squares are in the west
    score[3, 33] = 0.5
    r = select.choose(score, keep=0.25, area_keep=8, audit=0)
    assert (r == select.BEST).sum() == 200 and (r[:, 20:] == select.BEST).sum() == 0
    assert (r[:, 20:] == select.LOCAL).sum() == 8 and r[3, 33] == select.LOCAL
    assert (r[:, :20] == select.LOCAL).sum() == 0                   # the west already has plenty


def test_second_level_only_takes_survivors_and_share_is_of_everything():
    score = np.random.default_rng(0).random((40, 40))
    alive = np.zeros((40, 40), bool)
    alive[:20] = True
    always = np.zeros((40, 40), bool)
    always[0, 0] = always[30, 0] = True
    score[0, 0] = -1
    r = select.choose(score, 0.2, alive=alive, always=always, area_keep=5, audit=0)
    assert (r == select.BEST).sum() == 320 and not r[20:].any() and r[0, 0] == select.ALWAYS


def test_audit_is_a_small_repeatable_sample_of_the_dropped():
    score = np.random.default_rng(0).random((100, 100))
    a, b = (select.choose(score, 0.5, area_keep=0, audit=0.02) for _ in range(2))
    assert (a == select.AUDIT).sum() == 100 and (a == b).all()


def test_target_takes_the_best_spot_in_the_square():
    eng = Region(key="e", name="e", bbox=(400000, 500000, 402000, 502000))
    y = model.target(eng, np.array([[400500, 501500, 0.5], [400600, 501600, 1.0], [401500, 500500, 0.0], [399999, 500500, 1]]))
    assert np.allclose(y, [[1.0, 0], [0, 0.2]])


def test_levels_use_only_their_own_sources():
    f = {"map:a": np.zeros((2, 2)), "rough:b": np.ones((2, 2))}
    assert model.matrix(f, 1)[1] == ["map:a"] and model.matrix(f, 2)[0].shape == (4, 2)


def land(*rows):
    cols = {"Category": "Fee", "Mang_Type": "", "Mang_Name": "", "Loc_Mang": "", "Loc_Own": "", "Des_Tp": "", "Unit_Nm": "",
            "Pub_Access": "OA"}
    return gpd.GeoDataFrame([cols | r for _, r in rows], geometry=[g for g, _ in rows], crs=CRS)


@pytest.mark.parametrize("row,verdict", [
    ({"Mang_Name": "USFS", "Des_Tp": "NF"}, "open"),
    ({"Mang_Name": "USFS", "Des_Tp": "WA", "Pub_Access": "RA"}, "banned"),
    ({"Mang_Name": "NPS", "Des_Tp": "NP"}, "banned"),
    ({"Mang_Name": "CNTY", "Loc_Mang": "Jefferson County Open Space"}, "banned"),
    ({"Mang_Name": "SFW", "Loc_Mang": "Colorado Parks & Wildlife"}, "banned"),
    ({"Mang_Name": "CITY", "Loc_Mang": "City of Aurora"}, "unknown"),          # nobody has read Aurora's rule
    ({"Mang_Name": "USFS", "Des_Tp": "NF", "Pub_Access": "XA"}, "unknown"),    # allowed, but you can't get in
    ({"Mang_Name": "CITY", "Loc_Mang": None}, "unknown"),
])
def test_land_rules(row, verdict):
    assert publicland.classify(land((box(0, 0, 1, 1), row)))["verdict"].tolist() == [verdict]


def test_easements_are_not_public_land():
    assert len(publicland.classify(land((box(0, 0, 1, 1), {"Category": "Easement", "Mang_Name": "USFS"})))) == 0


def test_every_rule_says_where_it_was_read():
    for r in publicland.load_rules():
        assert r["verdict"] in {"open", "banned"} and r["why"] and r["source"] and r["read"] in {"official", "guide"}


def test_a_ban_wins_where_land_overlaps():
    sq = box(500000, 4402000, 501000, 4403000)
    g = publicland.classify(land((sq, {"Mang_Name": "USFS", "Des_Tp": "NF"}),
                                 (box(500000, 4402000, 500500, 4403000), {"Mang_Name": "USFS", "Des_Tp": "WA"}),
                                 (sq, {"Mang_Name": "CITY", "Loc_Mang": "City of Aurora"})))
    f = features.land_features(AREA, publicland.layers(g))
    assert f["banned"][0, 0] == pytest.approx(0.5) and f["open"][0, 0] == pytest.approx(0.5) and f["unknown"].sum() == 0


def test_a_half_fetched_land_map_is_an_error(monkeypatch, tmp_path):
    monkeypatch.setattr(type(AREA), "cache_dir", property(lambda self: tmp_path))
    pages = iter([{"count": 3}, {"features": [{"properties": {}, "geometry": None}]}, {"features": []}])
    monkeypatch.setattr(publicland, "_get", lambda params: next(pages))
    with pytest.raises(RuntimeError, match="1 of 3"):
        publicland.fetch(AREA)
    assert not (tmp_path / "padus.parquet").exists()
