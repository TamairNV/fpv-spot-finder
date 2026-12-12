from spotfinder import evaluate, scoring
from spotfinder.config import load_region


def test_known_spots_are_sane():
    spots = evaluate.load_known()
    assert len(spots) >= 20
    xmin, ymin, xmax, ymax = load_region("newcastle").bbox
    inside = 0
    for s in spots:
        assert s.profiles and set(s.profiles) <= set(scoring.PROFILES), s.name
        assert s.why and s.kinds and s.source, s.name
        x, y = s.bng
        assert 0 <= x <= 700_000 and 0 <= y <= 1_300_000, f"{s.name} isn't in Great Britain"
        inside += xmin <= x <= xmax and ymin <= y <= ymax
        if not (xmin <= x <= xmax and ymin <= y <= ymax):  # the ones further afield say where they're from
            assert s.source.startswith("https://"), s.name
    assert inside >= 20  # Newcastle stays the main test bed
    assert len(spots) - inside >= 15
    assert len({s.name for s in spots}) == len(spots)


def test_grading_skips_spots_outside_the_region(monkeypatch):
    import numpy as np
    from spotfinder.config import Region

    region = Region(key="t", name="t", bbox=(400000, 500000, 402000, 502000))  # 40 x 40 cells
    H = W = 40
    z = np.zeros((H, W))
    res = {k: dict(final=z, heat=z, rule_rank=z, sim=None, eligible=z > 1, spots=[(20, 20)], park_spots=set(),
                   comps={c: z for c in p.weights}) for k, p in scoring.PROFILES.items()}
    lon, lat = __import__("spotfinder.config", fromlist=["x"]).bng_to_lonlat(401025, 501025)
    here = evaluate.KnownSpot(name="here", lat=lat, lon=lon, profiles=("cine5",), kinds=("x",))
    far = [s for s in evaluate.load_known()]  # all hundreds of km away
    rows = evaluate.grade(region, far + [here], scored=(res, {}))
    assert [r["spot"] for r in rows] == ["here"] and rows[0]["status"] == "found"
    m = evaluate.profile_metrics(rows)
    assert m["cine5"]["recall"] == 1.0 and m["cine5"]["mrr"] == 1.0


def test_report_counts_statuses():
    rows = [dict(spot="a", profile="cine5", kinds=["beach"], status="found", rank=3, pct=99.0, score=80,
                 eligible=True, sinks=[]),
            dict(spot="b", profile="cine5", kinds=["beach"], status="missed", rank=None, pct=50.0, score=20,
                 eligible=False, sinks=[("hazard", -0.25)])]
    text = evaluate.report(rows)
    assert "1 found" in text and "1 missed" in text and "beach 1/2" in text and "hazard -0.25" in text


def test_bando_checks_are_sane():
    yes, no = evaluate.load_bando_checks()
    assert yes and no
    for b in yes + no:
        assert {"name", "lat", "lon", "why"} <= set(b), b
