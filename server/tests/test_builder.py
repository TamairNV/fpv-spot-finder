"""Build a spot from the region's real data (needs data/pipeline/{cache,out}/newcastle and the published
Newcastle spots; skipped without them). Run in the api image with the pipeline and web data mounted:
SPOTFINDER_DATA=<pipeline dir> SPOTTER_WEB_DATA=<web data dir>."""
import json
import os
import tempfile
from pathlib import Path

import pytest

from spotter_api import builder

WEB = Path(os.environ.get("SPOTTER_WEB_DATA", "/data/web_data"))
pytestmark = pytest.mark.skipif(not (builder._has_data("newcastle") and (WEB / "newcastle" / "spots_freestyle5.geojson").exists()),
                                reason="no Newcastle pipeline data or published spots here")

TYNE = (54.96840, -1.60440)  # mid-river at the Quayside
LEAZES_PARK = (54.9790, -1.6245)


@pytest.fixture(scope="module", autouse=True)
def builds_dir():
    old = os.environ.get("SPOTTER_DATA")
    os.environ["SPOTTER_DATA"] = tempfile.mkdtemp()
    yield Path(os.environ["SPOTTER_DATA"])
    if old is None:
        os.environ.pop("SPOTTER_DATA")
    else:
        os.environ["SPOTTER_DATA"] = old


def published(drone):
    feats = json.loads((WEB / "newcastle" / f"spots_{drone}.geojson").read_text())["features"]
    details = json.loads((WEB / "newcastle" / f"spot_details_{drone}.json").read_text())
    return feats, details


def test_region_for():
    assert builder.region_for(*LEAZES_PARK) == "newcastle"
    assert builder.region_for(51.5074, -0.1278) is None  # London
    assert builder.region_for(91, 0) is None
    keys = [r["key"] for r in builder.ready_regions()]
    assert keys == ["newcastle"]
    w, s, e, n = builder.ready_regions()[0]["bbox_lonlat"]
    assert w < LEAZES_PARK[1] < e and s < LEAZES_PARK[0] < n


def test_near_listed():
    feats, _ = published("freestyle5")
    lon, lat = feats[0]["geometry"]["coordinates"]
    got = builder.near_listed("newcastle", "freestyle5", lat + 0.0005, lon)  # about 55 m north
    assert got == {"region": "newcastle", "id": feats[0]["properties"]["id"], "drone": "freestyle5"}
    assert builder.near_listed("newcastle", "freestyle5", 51.5, -0.12) is None
    assert builder.near_listed("nowhere", "freestyle5", lat, lon) is None


def test_listed_spots_built_again_score_the_same(builds_dir):
    """10 listed spots, from the top of the list to the bottom: the built score is the published one (±5)."""
    feats, details = published("freestyle5")
    picks = [feats[i] for i in (0, 1, 2, 5, 10, 20, 40, 80, 160, len(feats) - 1)]
    rows = []
    for n, f in enumerate(picks):
        lon, lat = f["geometry"]["coordinates"]
        steps = []
        out = builder.build("newcastle", lat, lon, builds_dir / f"b{900 + n}", steps.append)
        assert steps == [0, 1, 2, 3, 4]
        assert set(out["spots"]) == {"freestyle5", "cine5", "cine85"}
        got = out["spots"]["freestyle5"]
        p, q = f["properties"], got["feature"]["properties"]
        assert set(p) <= set(q), set(p) - set(q)
        assert q["built"] is True and q["id"] == f"b{900 + n}" and q["rank"] is None
        assert set(details[p["id"]]) <= set(got["detail"]), set(details[p["id"]]) - set(got["detail"])
        assert set(q["preview"]) == set(p["preview"])
        assert got["feature"]["geometry"] == f["geometry"]
        assert q["legal"] == p["legal"]  # council drone rules included, as published
        assert out["name"] and (builds_dir / f"b{900 + n}" / "preview.png").exists()
        rows.append((p["id"], p["title"], p["score"], q["score"], q["listed"]))
    print("\npublished vs built freestyle5 score:")
    for sid, title, a, b, listed in rows:
        print(f"  {sid:>8} {title[:34]:34} {a:3d} {b:3d} {'listed' if listed else 'not listed'}")
    assert all(abs(a - b) <= 5 for _, _, a, b, _ in rows), rows


def test_a_cell_on_the_tyne_scores_low_and_says_why(builds_dir):
    out = builder.build("newcastle", *TYNE, builds_dir / "b950")
    for drone, spot in out["spots"].items():
        q = spot["feature"]["properties"]
        assert q["score"] < 40, (drone, q["score"])
        assert q["listed"] is False
        assert any("water" in n.lower() for n in q["built_notes"]), q["built_notes"]


def test_model_has_the_shape_of_models_on_request(builds_dir):
    out = builder.build("newcastle", *LEAZES_PARK, builds_dir / "b951")
    m = out["spots"]["freestyle5"]["model"]
    assert set(m) in ({"preview", "line"}, {"preview", "line", "lines"})
    assert m["preview"]["file"] == "api/builds/b951/preview.png"
    assert {"center", "bng", "file"} <= set(m["preview"])
    assert set(out["spots"]["cine5"]["model"]) == {"preview", "line"}  # no line for 5" cine: it has a shot
    assert out["spots"]["cine5"]["model"]["line"] is None
    json.dumps(out)  # all plain JSON


def test_outside_the_region_is_refused(builds_dir):
    with pytest.raises(ValueError):
        builder.build("newcastle", 51.5074, -0.1278, builds_dir / "b952")
