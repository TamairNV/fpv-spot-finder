"""python -m spotfinder.funnel features <area...> [--workers N] | trees <area> | train --web DIR | run <area>

features: work out the square features (England's regions for training, or a US area; downloads what's missing).
trees:    only fetch and shrink the tree heights (big download: do it on the machine with the fast line).
train:    learn the ranking from every English region with features, and check it on the half it didn't see.
run:      levels 1 and 2 on an area: out/<area>/funnel.parquet (every square: features, scores, level, reason)
          and funnel.geojson for a look on a map."""

from __future__ import annotations

import argparse
import json
import logging
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import pandas as pd
from pyproj import Transformer

from ..config import DATA_DIR, load_regions
from . import areas, features, model, select

log = logging.getLogger("funnel")
KEEP = {1: 0.5, 2: 0.3}  # of all land. England, unseen half: 99% of the top-10% spots after level 1, 97.6% after 2 (93% at 0.2)
BANNED_SHARE = 0.5  # a square with drones banned on this much of it is out; the spot itself is checked at level 3
MODEL = DATA_DIR / "funnel" / "model.joblib"


def cmd_features(keys: list[str], workers: int) -> int:
    bad = 0
    with ProcessPoolExecutor(workers) as ex:
        jobs = {ex.submit(features.timed, k): k for k in keys}
        for i, j in enumerate(as_completed(jobs), 1):
            try:
                log.info("%d/%d %s %.0f s", i, len(keys), *j.result())
            except Exception as e:  # one bad region shouldn't stop the rest; it's counted and reported
                bad += 1
                log.error("%s FAILED: %r", jobs[j], e)
    return bad


def training_set(web: Path) -> tuple[dict, np.ndarray, np.ndarray, np.ndarray]:
    """Features, target, and each square's km east and north. Squares two regions share are used once."""
    keys = [k for k, r in load_regions().items() if (DATA_DIR / "out" / k / "funnel_features.npz").exists()]
    spots = model.load_spots(web, keys)
    F, Y, E, N = [], [], [], []
    for k in keys:
        r = areas.load(k)
        f = features.compute(r)
        h, w = areas.block_shape(r)
        F.append({n: v.ravel() for n, v in f.items()})
        Y.append(model.target(r, spots).ravel())
        E.append(np.tile(r.bbox[0] // 1000 + np.arange(w), h))
        N.append(np.repeat(r.bbox[3] // 1000 - 1 - np.arange(h), w))
    f = {n: np.concatenate([x[n] for x in F]) for n in F[0]}
    y, e, n = np.concatenate(Y), np.concatenate(E), np.concatenate(N)
    _, once = np.unique(e * 10000 + n, return_index=True)
    # Open sea, and ground outside England that no map extract covers, teach it nothing.
    empty = (f["map:road_cover"] == 0) & (f["map:path_cover"] == 0) & (f["map:buildings"] == 0) & (f["map:farm_frac"] == 0)
    once = once[((f["map:water_frac"] < 0.95) & ~empty | (y > 0))[once]]
    log.info("training: %d regions, %d squares, %.1f%% with a spot", len(keys), len(once), 100 * (y[once] > 0).mean())
    return {k: v[once] for k, v in f.items()}, y[once], e[once], n[once]


def cmd_train(web: Path) -> None:
    import joblib

    f, y, e, _ = training_set(web)
    west = e < np.median(e)
    out, held = {"features": {}, "models": {}, "england": {}}, {}
    for level in (1, 2):
        X, names = model.matrix(f, level)
        p = np.zeros(len(y))
        for tr in (west, ~west):
            q = model.fit(X[tr], y[tr]).predict(X[~tr])
            p[~tr] = q.argsort().argsort() / len(q)
        held[level] = p
        out["models"][level], out["features"][level] = model.fit(X, y), names
        out["england"][level] = np.quantile(X, np.linspace(0, 1, 101), axis=0)
    one, two = held[1] >= 1 - KEEP[1], held[2]
    final = one & (two >= np.quantile(two[one], 1 - KEEP[2] / one.mean()))
    for name, lo in (("any spot", 0.2), ("top 25%", 0.8), ("top 10%", 0.92), ("top 1%", 0.992)):
        good = y >= lo
        log.info("squares with %-8s kept: level 1 %.1f%%, level 2 %.1f%%", name, 100 * one[good].mean(), 100 * final[good].mean())
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(out, MODEL)


def shift(q: np.ndarray, X: np.ndarray, names: list[str]) -> pd.Series:
    """Share of the area's squares outside England's 1st to 99th percentile: where the ranking is guessing."""
    return pd.Series(((X < q[1]) | (X > q[99])).mean(axis=0), index=names).sort_values(ascending=False)


def cmd_run(key: str) -> None:
    import joblib

    r = areas.load(key)
    f, m = features.compute(r), joblib.load(MODEL)
    shape = areas.block_shape(r)
    always = f["keep:always"] > 0
    wet = f["map:water_frac"] > 0.95
    banned = f.get("land:banned", np.zeros(shape)) >= BANNED_SHARE
    log.info("out before ranking: %d km2 where drones are banned, %d km2 of open water", banned.sum(), (wet & ~banned).sum())
    score, reason, alive = {}, {}, ~wet & ~banned
    for level in (1, 2):
        X, names = model.matrix(f, level)
        assert names == m["features"][level]
        score[level] = m["models"][level].predict(X).reshape(shape)
        reason[level] = select.choose(score[level], KEEP[level], alive=alive, always=always)
        alive = reason[level] > 0
        log.info("level %d keeps %d of %d km2 (%.0f%%): %s", level, alive.sum(), alive.size, 100 * alive.mean(),
                 {n: int((reason[level] == c).sum()) for c, n in select.REASONS.items()})
    log.info("most unlike England:\n%s", shift(m["england"][2], X, names).head(8).round(2).to_string())
    h, w = shape
    df = pd.DataFrame({"x": np.tile(r.bbox[0] + 1000 * np.arange(w), h), "y": np.repeat(r.bbox[3] - 1000 * (1 + np.arange(h)), w),
                       **{f"score{k}": v.ravel() for k, v in score.items()}, **{f"reason{k}": v.ravel() for k, v in reason.items()},
                       **{k: v.ravel() for k, v in f.items()}})
    df.to_parquet(r.out_dir / "funnel.parquet")
    ll = Transformer.from_crs(r.crs, "EPSG:4326", always_xy=True)
    feats = []
    for t in df[df.reason1 > 0].itertuples():
        ring = [ll.transform(t.x + a, t.y + b) for a, b in ((0, 0), (1000, 0), (1000, 1000), (0, 1000), (0, 0))]
        feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[round(v, 5) for v in p] for p in ring]]},
                      "properties": {"level": 2 if t.reason2 else 1, "score": round(float(t.score2), 3),
                                     "why": select.REASONS[t.reason2 or t.reason1]}})
    (r.out_dir / "funnel.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}))


def main() -> None:
    ap = argparse.ArgumentParser(prog="spotfinder.funnel", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("features")
    p.add_argument("areas", nargs="+")
    p.add_argument("--workers", type=int, default=1)
    p = sub.add_parser("train")
    p.add_argument("--web", type=Path, required=True)
    p = sub.add_parser("trees")
    p.add_argument("area")
    p = sub.add_parser("run")
    p.add_argument("area")
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    if a.cmd == "features":
        raise SystemExit(1 if cmd_features(a.areas, a.workers) else 0)
    if a.cmd == "trees":
        features.load_chm(areas.load(a.area))
        return
    cmd_train(a.web) if a.cmd == "train" else cmd_run(a.area)


if __name__ == "__main__":
    main()
