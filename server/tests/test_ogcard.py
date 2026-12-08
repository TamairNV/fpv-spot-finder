import io

from PIL import Image

from spotter_api import ogcard


def _props(**kw):
    p = {"id": "1-2", "title": "A very long spot name that will certainly need wrapping onto two lines or more",
         "locality": "Somewhere", "gridref": "NZ000000", "score": 71, "rank": 3,
         "legal": {"a3_clear_pct": 40}, "stats": {"gaps": 12, "lone_trees": 2},
         "preview": {"center": [-1.6, 54.8]}, "takeoff": {"lon": -1.6005, "lat": 54.8001}}
    p.update(kw)
    return p


def test_render_is_1200x630_png():
    det = {"gaps_list": [[-1.6003, 54.8002, 5.0]], "lone_list": [[-1.5998, 54.7999, 12.0]]}
    png = ogcard.render(_props(), "freestyle5", '5" freestyle', 300, det, 125.0)
    im = Image.open(io.BytesIO(png))
    assert im.format == "PNG" and im.size == (1200, 630)


def test_render_survives_missing_data():
    png = ogcard.render({"title": "x"}, "cine85", "85 mm", None, None, None)
    assert Image.open(io.BytesIO(png)).size == (1200, 630)


def test_verdicts():
    assert ogcard._verdict({"legal": {"a3_clear_pct": 95}}, "freestyle5")[0] == "A3 CLEAR"
    assert ogcard._verdict({"legal": {"a3_clear_pct": 40}}, "freestyle5")[0].startswith("PART A3")
    assert ogcard._verdict({}, "freestyle5")[0] == "SUB-250 ONLY"
