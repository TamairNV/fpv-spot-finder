"""The US rules and laser reader. The country is picked when spotfinder.config loads, so those parts run in a child
process with the US config folder; nothing here touches the network."""

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parent.parent


def us(code: str, tmp_path) -> str:
    env = {**os.environ, "SPOTFINDER_CONFIG": str(ROOT / "config" / "us"), "SPOTFINDER_DATA": str(tmp_path), "PYTHONPATH": str(ROOT)}
    r = subprocess.run([sys.executable, "-c", textwrap.dedent(code)], env=env, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr[-2000:]
    return r.stdout.strip()


def test_britain_is_untouched_without_a_country_file():
    from spotfinder import config, legal, scoring

    assert (config.COUNTRY, config.BNG) == ("gb", "EPSG:27700")
    assert "National Trust" in legal.FLAG_TEXT[1] and scoring.PROFILES["freestyle5"].category == "Open A3"


def test_us_config_switches_grid_wording_and_flags(tmp_path):
    out = us("""
        from spotfinder import config, legal, scoring, export
        r = config.load_region("boulder")
        assert config.COUNTRY == "us" and r.crs == config.BNG == "EPSG:32613"
        lon, lat = config.bng_to_lonlat(460000, 4425000)
        assert -106 < lon < -105 and 39.9 < lat < 40.1
        assert {p.category for p in scoring.PROFILES.values()} == {"Open land"}
        text = " ".join([*legal.FLAG_TEXT.values(), *export._legal_codes().values(), *legal.NOFLY_TEXT.values()])
        for british in ("National Trust", "A3", "MOD", "CAA", "council"):
            assert british not in text, british
        assert not legal.PERMISSION_BITS & legal.US_FOREST and legal.PERMISSION_BITS & legal.US_ASK
        assert export.os_grid_ref(460000, 4425000) == ""
        print("ok")""", tmp_path)
    assert out == "ok"


def test_only_airspace_from_the_ground_counts():
    from spotfinder.legal_us import surface_class

    d = dict(LOWER_CODE="SFC", LOWER_VAL=0)
    assert surface_class({**d, "CLASS": "D"}) and surface_class({**d, "CLASS": "E", "LOCAL_TYPE": "CLASS_E2"})
    assert not surface_class({"CLASS": "E", "LOCAL_TYPE": "CLASS_E5", "LOWER_CODE": "SFC", "LOWER_VAL": 700})
    assert not surface_class({"CLASS": "B", "LOWER_CODE": "MSL", "LOWER_VAL": 6000})
    assert not surface_class({**d, "CLASS": None, "LOCAL_TYPE": "MODE C"})


def test_airspace_and_land_verdicts(tmp_path):
    """A made-up region: 0 ft cell = no-fly, 400 ft cell = LAANC flag, a ban beats open forest, the rest asks the owner."""
    out = us("""
        import json, geopandas as gpd, numpy as np
        from shapely.geometry import box, mapping
        from spotfinder import legal, legal_us, config
        r = config.Region("t", "t", (460000, 4420000, 462000, 4422000), crs=config.BNG)
        ll = lambda *b: mapping(gpd.GeoSeries([box(*b)], crs=r.crs).to_crs(4326)[0])
        cell = lambda c, *b: {"properties": {"CEILING": c, "APT1_NAME": "Test Field", "MAP_EFF": "01/02/2026"}, "geometry": ll(*b)}
        faa = {"read": "2026-12-23", "grid": [cell(0, 460000, 4421000, 461000, 4422000), cell(400, 461000, 4421000, 462000, 4422000)],
               "class": [], "special": [], "security": [], "defense": []}
        (r.cache_dir / "faa.json").write_text(json.dumps(faa))
        air, label = legal.load_airspace(r)
        assert "01/02/2026" in label and sorted(air.code) == [0, 1] and air.laanc.sum() == 1
        padus = [("USFS", "NF", "Test Forest", box(460000, 4420000, 462000, 4421000)), ("NPS", "NP", "Test Park", box(460000, 4420000, 460500, 4421000))]
        g = gpd.GeoDataFrame([{"Category": "Fee", "Mang_Type": "FED", "Mang_Name": m, "Loc_Mang": m, "Loc_Own": "", "Des_Tp": d, "Unit_Nm": n,
                               "Pub_Access": "OA"} for m, d, n, _ in padus], geometry=[x[3] for x in padus], crs=r.crs)
        g.to_parquet(r.cache_dir / "padus.parquet")
        shape, tr = legal.grid(r)
        nofly, ids, names, flags = np.zeros(shape, "uint8"), np.full(shape, -1, "int16"), [], np.zeros(shape, "uint16")
        land, zones = legal._us_land(r, shape, tr, nofly, ids, names, flags, air)
        at = lambda a, x, y: a[int((4422000 - y) / 5), int((x - 460000) / 5)]
        assert at(nofly, 460250, 4420500) == legal.NOFLY_PROHIBITED and names == ["Test Park"]
        assert at(land, 461500, 4420500) == legal_us.LAND_OPEN and at(nofly, 461500, 4420500) == 0
        assert at(flags, 461500, 4420500) == legal.US_FOREST
        assert at(land, 461500, 4421500) == legal_us.LAND_ASK and at(flags, 461500, 4421500) & legal.US_ASK
        assert (zones.name == "Test Park").sum() == 1
        print("ok")""", tmp_path)
    assert out == "ok"


@pytest.fixture
def survey(tmp_path, monkeypatch):
    """A tiny EPT: one root node over 200 m, flat ground at 100 m with a 10 m block on the east half."""
    import laspy
    from pyproj import Transformer
    from spotfinder.sources import us_laser as U

    monkeypatch.setattr(U, "EPT_DIR", tmp_path)
    monkeypatch.setattr(U, "_get", lambda url, tries=5: pytest.fail(f"network: {url}"))
    rng = np.random.default_rng(0)
    x, y = rng.uniform(460000, 460200, 400_000), rng.uniform(4420000, 4420200, 400_000)
    up = x >= 460100
    mx, my = Transformer.from_crs(32613, 3857, always_xy=True).transform(x, y)
    las = laspy.LasData(laspy.LasHeader(point_format=6, version="1.4"))
    las.header.scales, las.header.offsets = [0.001] * 3, [round(mx.min()), round(my.min()), 0]
    las.x, las.y, las.z = mx, my, np.where(up, 110.0, 100.0)
    las.return_number, las.number_of_returns = np.ones(len(x), "uint8"), np.ones(len(x), "uint8")
    las.classification = np.where(up, 1, 2).astype("uint8")
    d = tmp_path / "S"
    (d / "ept-data").mkdir(parents=True)
    (d / "ept-hierarchy").mkdir()
    las.write(d / "ept-data" / "0-0-0-0.laz")
    b = [mx.min() - 50, my.min() - 50, 0, mx.min() + 450, my.min() + 450, 500]
    (d / "ept.json").write_text(json.dumps({"dataType": "laszip", "srs": {"horizontal": "3857"}, "bounds": b}))
    (d / "ept-hierarchy" / "0-0-0-0.json").write_text(json.dumps({"0-0-0-0": len(x), "1-1-1-0": 5}))
    return U, U.Survey("S")


def test_nodes_are_picked_by_place_and_depth(survey):
    U, s = survey
    near = U.mercator_box((460000, 4420000, 460050, 4420050), "EPSG:32613")
    assert s.nodes(near, 0) == ["0-0-0-0"] == s.nodes(near, 5)      # the deeper node is in the other corner
    far = U.mercator_box((461000, 4420000, 461050, 4420050), "EPSG:32613")
    assert s.nodes(far, 5) == []


def test_heights_come_out_north_up_and_in_metres(survey):
    from spotfinder.sources.lidar_points import encode

    U, s = survey
    first, last, ground, dens = U.grids([s], (460000, 4420000, 460200, 4420200), "EPSG:32613", 0)
    assert first.shape == (200, 200) and dens == pytest.approx(10, rel=0.02)
    h = encode(first, last, ground)["ndsm"]
    assert abs(h[100, 50]) <= 1 and h[100, 110] == 40      # quarter metres
    alone = U.grids([s, s], (460000, 4420000, 460200, 4420200), "EPSG:32613", 0)
    np.testing.assert_allclose(alone[0], first)             # a second survey never blends into the first


def test_lines_keep_off_banned_land():
    from spotfinder import lines, rasterize

    land = np.zeros((4, 4), "uint8")
    land[1, 2] = rasterize.BANNED_CODE
    assert lines.keep_out(land, None, None, lines.FREESTYLE).sum() == 1


def test_no_spot_in_a_gap_between_bans():
    from spotfinder import scoring

    free = np.ones((9, 9), "float32")
    free[:, :4], free[:, 5:] = 0, 0                      # a strip one cell wide between two bans
    assert not scoring.ban_free(free, 2)[4, 4]
    free[:] = 1
    free[:, 0] = 0                                       # a ban that only touches the edge of its area
    assert scoring.ban_free(free, 2)[4, 2]


def test_a_ban_next_door_is_named():
    import geopandas as gpd
    from shapely.geometry import box

    from spotfinder import export, legal_us

    bans = gpd.GeoDataFrame({"shown": ["Far Park", "Canyon Park"]}, geometry=[box(900, 0, 999, 99), box(130, 0, 200, 99)], crs=32613)
    assert legal_us._nearest(bans, 100, 50, 150) == ("Canyon Park", 30)
    assert legal_us._nearest(bans, 500, 50, 150) is None
    assert "banned on the land next to it (Canyon Park, 30 m" in export._us_text(0, 0, "cine85", ("Canyon Park", 30))
