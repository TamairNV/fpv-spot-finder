"""The weight fitter recovers known weights on synthetic data, stays near the current ones and keeps signs."""

import numpy as np

from spotfinder import fit


def _world(rng, w_true, n_bg=4000, n_spots=40, cells=5):
    K = len(w_true)
    bg = rng.random((n_bg, K))
    # each spot: a few cells, one of them is the real thing (a top cell under the true weights), the
    # rest are ordinary cells around it
    pool = rng.random((200_000, K))
    s = pool @ w_true
    top = pool[np.argsort(-s)[:n_spots * 20]]
    groups = []
    for i in range(n_spots):
        g = rng.random((cells, K))
        g[rng.integers(cells)] = top[rng.integers(len(top))]
        groups.append(g)
    return groups, bg


def _cos(a, b):
    return float(a @ b / np.linalg.norm(a) / np.linalg.norm(b))


def test_fit_recovers_known_weights():
    rng = np.random.default_rng(1)
    w_true = np.array([0.30, 0.05, 0.20, 0.02, -0.25, -0.05])
    w0 = np.array([0.10, 0.20, 0.10, 0.15, -0.10, -0.15])  # same signs, wrong mix
    groups, bg = _world(rng, w_true)
    w = fit.fit_weights(groups[:30], bg, w0, lam=0.05)
    assert _cos(w, w_true) > _cos(w0, w_true) + 0.15
    assert _cos(w, w_true) > 0.9
    assert np.all(np.sign(w[w0 != 0]) * np.sign(w0[w0 != 0]) >= 0)     # signs kept (or zeroed)
    assert np.isclose(w[w > 0].sum(), w0[w0 > 0].sum())               # same scale as before
    held = groups[30:]
    before, after = fit.metric(held, bg, w0), fit.metric(held, bg, w)
    assert after["auc"] > before["auc"] and after["top"] >= before["top"]


def test_strong_pull_keeps_the_current_weights():
    rng = np.random.default_rng(2)
    w_true = np.array([0.30, 0.05, -0.25])
    w0 = np.array([0.10, 0.25, -0.10])
    groups, bg = _world(rng, w_true, n_bg=1000, n_spots=10)
    w = fit.fit_weights(groups, bg, w0, lam=1e4)
    assert np.abs(w - w0).max() < 0.01


def test_cross_validation_reports_held_out_numbers():
    rng = np.random.default_rng(3)
    w_true = np.array([0.30, 0.05, 0.20, -0.25])
    w0 = np.array([0.10, 0.20, 0.10, -0.10])
    groups, bg = _world(rng, w_true, n_bg=1500, n_spots=20)
    d = fit.Data(keys=list("abcd"), w0=w0, groups=groups, names=[str(i) for i in range(20)], known=[True] * 20,
                 background=bg, hard_neg=np.zeros((0, 4)))
    cv = fit.cross_validate(d, k=4, lam=0.05)
    assert cv["folds"] == 4 and cv["before"]["n"] == cv["after"]["n"] == 20
    assert cv["after"]["auc"] > cv["before"]["auc"]


def test_down_rated_cells_push_their_component_down():
    rng = np.random.default_rng(4)
    w0 = np.array([0.2, 0.2, -0.1])
    bg = rng.random((2000, 3))
    groups = [rng.random((3, 3)) for _ in range(10)]
    hard = np.tile([0.1, 1.0, 0.0], (30, 1))  # people binned places high in "b"
    w_plain = fit.fit_weights(groups, bg, w0, lam=0.5)
    w_hard = fit.fit_weights(groups, bg, w0, hard_neg=hard, lam=0.5, hard_weight=20)
    assert w_hard[1] / w_hard[0] < w_plain[1] / w_plain[0]
