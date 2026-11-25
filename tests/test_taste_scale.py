"""Taste on a fixed scale, its share growing with ratings, the listing threshold and the frozen score scale."""

import json
from types import SimpleNamespace

import numpy as np
import pytest

from spotfinder import pipeline, scoring


def _random_comps(p, n=60, seed=0, spots=((10, 10), (30, 30), (50, 10), (5, 50), (40, 45))):
    """Like a real region: most cells have a little of everything, a few spots a lot of several things."""
    rng = np.random.default_rng(seed)
    comps = {k: 0.25 * rng.random((n, n)) for k in p.style_features}
    for i, (r, c) in enumerate(spots):
        for j, k in enumerate(p.style_features):
            if (i + j) % 2 == 0:
                comps[k][r, c] = 0.8 + 0.2 * rng.random()
    return comps


def test_similarity_is_one_on_the_seed_and_low_for_a_typical_cell():
    p = scoring.PROFILES["freestyle5"]
    comps = _random_comps(p)
    sim = scoring.similarity(comps, p, [(10, 10)])
    assert sim[10, 10] == pytest.approx(1.0)
    # with the old region-relative scale the median cell got 0.5; now a typical cell gets next to nothing
    assert np.median(sim) < 0.1


def test_similarity_does_not_depend_on_the_region_around_it():
    p = scoring.PROFILES["cine5"]
    comps = _random_comps(p, seed=1)
    vec = scoring.style_vector(comps, p, [(5, 5)])
    a = scoring.similarity(comps, p, [vec])
    # the same cells inside a much duller region still get the same taste
    dull = {k: np.zeros((120, 120)) for k in p.style_features}
    for k in p.style_features:
        dull[k][:60, :60] = comps[k]
    b = scoring.similarity(dull, p, [vec])
    assert np.allclose(a, b[:60, :60])


def test_more_seeds_do_not_lift_the_typical_cell():
    p = scoring.PROFILES["freestyle5"]
    comps = _random_comps(p, seed=2)
    one = scoring.similarity(comps, p, [[(10, 10)]])
    many = scoring.similarity(comps, p, [[(r, c)] for r, c in [(10, 10), (30, 30), (50, 10), (5, 50), (40, 45)]])
    assert np.median(many) < 0.15 and np.median(many) - np.median(one) < 0.1


def test_thumbs_down_still_pulls_alike_places_down():
    p = scoring.PROFILES["cine85"]
    comps = {k: np.zeros((20, 20)) for k in p.style_features}
    comps["water"][5, 5] = comps["water"][15, 15] = 1.0
    up = scoring.similarity(comps, p, [[(5, 5)]])
    down = scoring.similarity(comps, p, [[(15, 15)]])
    sim = np.clip(up - 0.6 * down, 0, 1)
    assert sim[15, 15] < up[15, 15]


def test_taste_share_grows_with_ratings():
    assert scoring.taste_share(0) == pytest.approx(scoring.TASTE_MIN)
    assert scoring.taste_share(5) == pytest.approx((scoring.TASTE_MIN + scoring.TASTE) / 2)
    assert scoring.taste_share(scoring.TASTE_FULL_AT) == pytest.approx(scoring.TASTE)
    assert scoring.taste_share(100) == pytest.approx(scoring.TASTE)
    rule, sim = np.array([0.5]), np.array([1.0])
    assert scoring.blend(rule, sim, scoring.taste_share(0))[0] < scoring.blend(rule, sim, scoring.taste_share(10))[0]


def test_listing_stops_at_the_minimum_score():
    score = np.zeros((60, 60))
    score[10, 10], score[40, 40], score[10, 50] = 0.9, 0.7, 0.3
    everywhere = np.ones_like(score, bool)
    assert scoring.pick_spots(score, everywhere, spacing_m=400, n=10, min_score=0.5) == [(10, 10), (40, 40)]
    assert len(scoring.pick_spots(score, everywhere, spacing_m=400, n=1, min_score=0.5)) == 1


@pytest.fixture
def scale_file(tmp_path, monkeypatch):
    path = tmp_path / "score_scale.json"
    monkeypatch.setattr(pipeline, "SCALE_PATH", path)
    monkeypatch.setattr(pipeline, "load_regions", lambda: {k: SimpleNamespace(key=k) for k in ("newcastle", "durham")})
    return path


def test_scale_is_only_written_with_set_scale(scale_file):
    ref, other = SimpleNamespace(key="newcastle"), SimpleNamespace(key="durham")
    # nothing frozen yet: a region falls back to its own best cell and writes nothing
    assert pipeline.score_scale(other, "cine5", "label", 0.4) == 0.4
    assert pipeline.score_scale(ref, "cine5", "label", 0.6) == 0.6
    assert not scale_file.exists()
    assert pipeline.score_scale(ref, "cine5", "label", 0.6, set_scale=True) == 0.6
    saved = json.loads(scale_file.read_text())
    assert saved["label"]["cine5"] == 0.6 and saved["scoring_version"] == scoring.SCORING_VERSION
    # from then on every region, the reference one too, reads the frozen value whatever its own top
    assert pipeline.score_scale(other, "cine5", "label", 0.3) == 0.6
    assert pipeline.score_scale(ref, "cine5", "label", 0.9) == 0.6
    assert json.loads(scale_file.read_text())["label"]["cine5"] == 0.6
    with pytest.raises(ValueError):
        pipeline.score_scale(other, "cine5", "label", 0.3, set_scale=True)


def test_stale_scale_is_refused(scale_file):
    with pytest.raises(pipeline.StaleScale):
        pipeline.check_scale()  # no scale at all
    scale_file.write_text(json.dumps({"label": {"cine5": 0.6}, "scoring_version": scoring.SCORING_VERSION - 1}))
    with pytest.raises(pipeline.StaleScale):
        pipeline.check_scale()
    pipeline.check_scale(strict_version=False)  # only warns
    pipeline.score_scale(SimpleNamespace(key="newcastle"), "cine5", "label", 0.6, set_scale=True)
    pipeline.check_scale()
