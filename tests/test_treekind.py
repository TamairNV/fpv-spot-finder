from types import SimpleNamespace

import geopandas as gpd
from shapely.geometry import Point, box

from spotfinder import treekind


def test_only_what_the_map_says(tmp_path):
    t = lambda v: str([("leaf_type", v), ("natural", "wood")])
    gpd.GeoDataFrame({"tags": [t("needleleaved"), t("mixed"), t("broadleaved"), "[('natural', 'wood')]"]},
                     geometry=[box(0, 0, 100, 100), box(200, 0, 300, 100), box(20, 20, 40, 40), box(400, 0, 500, 100)],
                     crs=27700).to_parquet(tmp_path / "osm_areas.parquet")
    gpd.GeoDataFrame({"tags": [t("needleleaved")]}, geometry=[Point(450, 50)], crs=27700).to_parquet(tmp_path / "osm_nodes.parquet")
    region = SimpleNamespace(cache_dir=tmp_path)
    x = [10, 30, 210, 220, 230, 452, 480, 900]
    y = [10, 30, 50, 50, 50, 50, 50, 50]
    # conifer wood; the broadleaf stand inside it; mixed: only the narrowest; a mapped fir; no label; open ground
    assert treekind.kinds(region, x, y, [1, 1, 1, 3, 1, 1, 9, 9]) == [1, 0, 0, 1, 0, 1, 0, 0]
    assert treekind.kinds(region, [], [], []) == []


def test_parquet_without_tags_is_unlabelled(tmp_path):
    gpd.GeoDataFrame(geometry=[box(0, 0, 20, 20)], crs=27700).to_parquet(tmp_path / "osm_areas.parquet")
    region = SimpleNamespace(cache_dir=tmp_path)
    assert treekind.kinds(region, [10], [10], [1]) == [treekind.BROAD]
