"""Tune the profiles' rule weights against real spots: `python -m spotfinder fit --region newcastle`.

It never changes `scoring.PROFILES`. It prints the proposed weights next to the current ones with the
held-out metric before and after, and writes them to `config/weights_proposed.json` for a human to copy
over (or not).

How: the rule score is linear in the components (`scoring.rule_score`: sum of weight x component), so
tuning the weights is a ranking problem. Each known spot (config/known_spots.toml) and each place the app's
users rated well (config/ratings, config/feedback via `feedback-export`) is a positive; cells people rated
down or flagged "no drones" / "fenced" are hard negatives; a few thousand random eligible cells away from
any known spot are the background. A known spot covers several cells and only one has to rank (the pin),
so each spot is represented by its best cell under the current weights, re-chosen as the weights move
(multiple-instance ranking). The loss is pairwise logistic (each positive should outscore each
negative), plus an L2 pull towards the current weights so a handful of spots can't send them anywhere
wild, and every weight keeps its sign (a hazard stays a cost). It is generic over `p.weights` and
whatever `scoring.components` returns, so it keeps working as components change.

Metric (one number per profile, higher is better): the held-out spots' mean percentile among eligible
cells (an AUC: 0.5 = random, 1 = every held-out spot beats every background cell), and the share in the
top 0.5% of cells, roughly what reaches the top 50 listed spots. Held-out = k-fold over known spots: fit
on the rest, score the ones left out. `--verify` also re-runs `eval` (rank of the nearest listed spot,
recall@50 and MRR) with the proposed weights; that one is in-sample.

Taste (seeds, ratings similarity) isn't refitted: it is a separate blend on top of the rules.
"""

from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass
from unittest import mock

import numpy as np
from scipy import ndimage, optimize

from . import derived, export, feedback, legal, pipeline, scoring
from .config import CONFIG_DIR, Region

log = logging.getLogger(__name__)

TEMP = 12.0        # logistic sharpness on the 0..1 rule scale: a 0.1 lead is a confident win
LAMBDA = 1.0       # pull towards the current weights (per weight, relative to the positive weights' sum)
N_BACKGROUND = 6000
TOP_SHARE = 0.005  # "would be listed near the top": the best 0.5% of eligible cells
AWAY_M = 600       # background cells keep this far from any known spot or up-rated place


@dataclass
class Data:
    keys: list[str]
    w0: np.ndarray
    groups: list[np.ndarray]        # per positive: (cells, K) component values
    names: list[str]                # ...and what it is
    known: list[bool]               # ...a known spot (folds) or app evidence (always in training)
    background: np.ndarray          # (N, K)
    hard_neg: np.ndarray            # (M, K)


# ---------------------------------------------------------------- the maths (pure numpy, unit-tested)

def _scores(X: np.ndarray, w: np.ndarray, pos_sum: float) -> np.ndarray:
    return X @ w / pos_sum


def best_instances(groups: list[np.ndarray], w: np.ndarray, pos_sum: float) -> np.ndarray:
    return np.stack([g[np.argmax(_scores(g, w, pos_sum))] for g in groups]) if groups else np.zeros((0, len(w)))


def fit_weights(groups: list[np.ndarray], background: np.ndarray, w0: np.ndarray, hard_neg: np.ndarray | None = None,
                lam: float = LAMBDA, temp: float = TEMP, rounds: int = 4, hard_weight: float = 1.0) -> np.ndarray:
    """Weights that rank the groups' best cells above the negatives, near w0 and with w0's signs.

    Returned on w0's scale (same sum of positive weights), so they drop straight into a Profile."""
    w0 = np.asarray(w0, dtype="float64")
    pos_sum = float(w0[w0 > 0].sum()) or 1.0
    lo = np.where(w0 > 0, 0.0, -np.inf)
    hi = np.where(w0 < 0, 0.0, np.inf)
    bounds = list(zip(np.where(np.isinf(lo), None, lo), np.where(np.isinf(hi), None, hi)))
    neg = background if hard_neg is None or not len(hard_neg) else np.vstack([background, hard_neg])
    # each negative's share of the loss: background cells share it evenly; a cell people rated down counts
    # as much as `hard_weight` percent of the whole background, capped at a third of the total
    nw = np.full(len(neg), 1.0 / max(len(background), 1))
    if len(neg) > len(background):
        n_hard = len(neg) - len(background)
        nw[len(background):] = min(hard_weight / 100, 0.5 / n_hard)
    nw /= nw.sum()
    w = w0.copy()
    for _ in range(rounds):
        P = best_instances(groups, w, pos_sum)
        if not len(P):
            return w0.copy()

        def loss(v):
            sp = _scores(P, v, pos_sum)[:, None]
            sn = _scores(neg, v, pos_sum)[None, :]
            m = temp * (sp - sn)                       # (P, N)
            L = np.logaddexp(0, -m)                    # softplus(-m)
            g_m = -1 / (1 + np.exp(np.clip(m, -50, 50)))  # d softplus(-m) / dm
            per = (L * nw).sum(1).mean()
            G = g_m * nw / len(P) * temp / pos_sum     # weight of each pair in the gradient
            grad = P.T @ G.sum(1) - neg.T @ G.sum(0)
            d = (v - w0) / pos_sum
            return per + lam * (d ** 2).sum(), grad + 2 * lam * d / pos_sum

        new = optimize.minimize(loss, w, jac=True, method="L-BFGS-B", bounds=bounds).x
        if np.allclose(new, w, atol=1e-6):
            w = new
            break
        w = new
    s = w[w > 0].sum()
    return w * (pos_sum / s) if s > 0 else w0.copy()


def metric(groups: list[np.ndarray], background: np.ndarray, w: np.ndarray) -> dict:
    """Held-out quality: each spot's best cell's percentile among background cells."""
    if not groups:
        return {"n": 0, "auc": None, "top": None}
    pos_sum = float(w[w > 0].sum()) or 1.0
    bg = np.sort(_scores(background, w, pos_sum))
    best = _scores(best_instances(groups, w, pos_sum), w, pos_sum)
    pct = np.searchsorted(bg, best, side="right") / len(bg)
    return {"n": len(groups), "auc": round(float(pct.mean()), 4), "top": round(float((pct >= 1 - TOP_SHARE).mean()), 3)}


def folds(n: int, k: int, seed: int = 0) -> list[np.ndarray]:
    idx = np.random.default_rng(seed).permutation(n)
    return [idx[i::k] for i in range(min(k, n))]


def cross_validate(d: Data, k: int = 5, **kw) -> dict:
    """Fit on all but one fold of known spots (app evidence always trains), score the fold left out."""
    known = [i for i, kn in enumerate(d.known) if kn]
    extra = [i for i, kn in enumerate(d.known) if not kn]
    before, after, held = [], [], []
    for f in folds(len(known), k):
        test = [known[i] for i in f]
        train = [i for i in known if i not in test] + extra
        w = fit_weights([d.groups[i] for i in train], d.background, d.w0, d.hard_neg, **kw)
        tg = [d.groups[i] for i in test]
        before.append(metric(tg, d.background, d.w0))
        after.append(metric(tg, d.background, w))
        held += test

    def pool(ms):
        n = sum(m["n"] for m in ms)
        return {"n": n, "auc": round(sum(m["auc"] * m["n"] for m in ms if m["n"]) / max(n, 1), 4),
                "top": round(sum(m["top"] * m["n"] for m in ms if m["n"]) / max(n, 1), 3)}

    return {"before": pool(before), "after": pool(after), "folds": len(before)}


# ---------------------------------------------------------------- the region's data

def eligible_mask(cells: dict[str, np.ndarray], profile: scoring.Profile) -> np.ndarray:
    """Where a spot may be listed (label mode, as `pipeline.score_and_export`)."""
    land = ((cells["water_frac"] - cells["beach_frac"]) < 0.6) & (cells["elev"] > -2)
    keep_out = (cells["flags"].astype("int64") & (legal.FLAG_MILITARY | legal.FLAG_DANGER_AREA)) > 0
    keep_out = ndimage.binary_dilation(keep_out, structure=np.ones((3, 3)), iterations=profile.radius_cells + 1)
    ok = land & (cells["a1_frac"] >= 0.9) & ~keep_out
    if "inst_frac" in cells:
        ok &= cells["inst_frac"] < scoring.INSTITUTION_MAX
    return ok


def build_data(region: Region, key: str, cells: dict[str, np.ndarray], known=None, rng_seed: int = 0) -> Data | None:
    from . import evaluate

    p = scoring.PROFILES[key]
    keys = list(p.weights)
    comps = scoring.components(cells, p, legal_only=False)
    missing = [k for k in keys if k not in comps]
    if missing:
        raise KeyError(f"{key}: weights with no component: {missing}")
    X = np.stack([np.asarray(comps[k], dtype="float32") for k in keys], axis=-1)  # (H, W, K)
    H, W = X.shape[:2]
    elig = eligible_mask(cells, p)
    known = evaluate.load_known() if known is None else known

    groups, names, is_known, away = [], [], [], np.zeros((H, W), bool)
    for s in known:
        if key not in s.profiles:
            continue
        inside = [(r, c) for r, c in export.cells_within(region, s.bng, s.radius_m) if 0 <= r < H and 0 <= c < W]
        if not inside:
            continue  # not in this region
        inside = [rc for rc in inside if elig[rc]] or inside  # the pin can only go where a spot may be listed
        groups.append(np.stack([X[rc] for rc in inside]))
        names.append(s.name)
        is_known.append(True)
        r, c = export.cell_of(region, s.bng)
        away[max(r, 0):r + 1, max(c, 0):c + 1] = True

    up, down = pipeline.load_ratings(region).get(key, ([], []))
    ev_up, ev_down = feedback.load_evidence(region).get(key, ([], []))
    for r, c in dict.fromkeys(list(up) + list(ev_up)):
        if 0 <= r < H and 0 <= c < W:
            near = [(i, j) for i in range(max(r - 1, 0), min(r + 2, H)) for j in range(max(c - 1, 0), min(c + 2, W))]
            groups.append(np.stack([X[rc] for rc in near]))
            names.append(f"rated {r}-{c}")
            is_known.append(False)
            away[r, c] = True
    hard = np.array([X[rc] for rc in dict.fromkeys(list(down) + list(ev_down))
                     if 0 <= rc[0] < H and 0 <= rc[1] < W], dtype="float32").reshape(-1, len(keys))
    if not any(is_known):
        return None
    reach = int(math.ceil(AWAY_M / scoring.CELL))
    far = ~ndimage.binary_dilation(away, structure=np.ones((3, 3)), iterations=reach)
    pool = np.argwhere(elig & far)
    rng = np.random.default_rng(rng_seed)
    pick = pool[rng.choice(len(pool), size=min(N_BACKGROUND, len(pool)), replace=False)]
    background = X[pick[:, 0], pick[:, 1]].astype("float64")
    return Data(keys=keys, w0=np.array([p.weights[k] for k in keys], dtype="float64"), groups=groups, names=names,
                known=is_known, background=background, hard_neg=hard.astype("float64"))


def fit_region(region: Region, profiles=None, k: int = 5, verify: bool = False, out=None, **kw) -> dict:
    cells = derived.add_derived(pipeline.load_cells(region), region)
    report = {"region": region.key, "temp": kw.get("temp", TEMP), "lambda": kw.get("lam", LAMBDA),
              "note": "Proposals only: copy into scoring.PROFILES by hand if the held-out metric is better.",
              "profiles": {}}
    for key in profiles or scoring.PROFILES:
        d = build_data(region, key, cells)
        if d is None:
            log.warning("%s: no known spots in %s, nothing to fit", key, region.key)
            continue
        cv = cross_validate(d, k=k, **kw)
        w = fit_weights(d.groups, d.background, d.w0, d.hard_neg, **kw)
        prop = {kk: round(float(v), 3) for kk, v in zip(d.keys, w)}
        cur = {kk: float(v) for kk, v in zip(d.keys, d.w0)}
        report["profiles"][key] = {
            "n_known": sum(d.known), "n_rated_up": len(d.known) - sum(d.known), "n_hard_negative": len(d.hard_neg),
            "heldout": cv, "in_sample": {"before": metric(d.groups, d.background, d.w0),
                                         "after": metric(d.groups, d.background, w)},
            "current": cur, "proposed": prop,
            "delta": {kk: round(prop[kk] - cur[kk], 3) for kk in d.keys if abs(prop[kk] - cur[kk]) >= 0.005},
        }
    if verify:
        report["verify"] = verify_eval(region, {k: v["proposed"] for k, v in report["profiles"].items()})
    print(format_report(report))
    out = out or CONFIG_DIR / "weights_proposed.json"
    out.write_text(json.dumps(report, indent=1))
    log.info("wrote %s (PROFILES unchanged)", out)
    return report


def verify_eval(region: Region, proposed: dict[str, dict[str, float]]) -> dict:
    """Full `eval` (listed-spot ranks) with the current weights and then the proposed ones."""
    from . import evaluate

    before = evaluate.profile_metrics(evaluate.grade(region))
    with mock.patch.dict(scoring.PROFILES, {k: _with_weights(scoring.PROFILES[k], w) for k, w in proposed.items()}):
        after = evaluate.profile_metrics(evaluate.grade(region))
    return {"before": before, "after": after}


def _with_weights(p: scoring.Profile, w: dict[str, float]) -> scoring.Profile:
    import dataclasses

    return dataclasses.replace(p, weights={k: w.get(k, v) for k, v in p.weights.items()})


def format_report(rep: dict) -> str:
    out = [f"fit {rep['region']}: pairwise ranking, L2 {rep['lambda']} towards current weights, signs kept", ""]
    for key, r in rep["profiles"].items():
        h = r["heldout"]
        out.append(f"{key}: {r['n_known']} known spots, {r['n_rated_up']} rated up, {r['n_hard_negative']} rated down")
        out.append(f"  held-out ({h['folds']}-fold) AUC {h['before']['auc']} -> {h['after']['auc']}, "
                   f"top {100 * TOP_SHARE:g}% {h['before']['top']} -> {h['after']['top']}   "
                   f"(in-sample AUC {r['in_sample']['before']['auc']} -> {r['in_sample']['after']['auc']})")
        ch = sorted(r["delta"].items(), key=lambda kv: -abs(kv[1]))
        out.append("  " + (", ".join(f"{k} {r['current'][k]:+.2f}->{r['proposed'][k]:+.2f}" for k, _ in ch) or "no change"))
    if "verify" in rep:
        out += ["", "eval with proposed weights (in-sample, listed spots):"]
        for key, b in rep["verify"]["before"].items():
            a = rep["verify"]["after"].get(key, {})
            out.append(f"  {key}: recall@{b.get('top_n')} {b['recall']} -> {a.get('recall')}, MRR {b['mrr']} -> {a.get('mrr')}")
    return "\n".join(out)
