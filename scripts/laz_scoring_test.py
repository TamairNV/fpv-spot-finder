"""Measure held-out LAZ ranking changes. Run as python -m scripts.laz_scoring_test."""

from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path

import numpy as np
from scipy.spatial.distance import cdist

from spotfinder import evaluate, export, laz_scoring, pipeline, scoring
from spotfinder.config import load_region, load_seeds

STRENGTHS = (0.0, 0.025, 0.05)
VARIANTS = {"open": (1, 0, 0), "density": (0, 1, 0), "hard": (0, 0, 1), "all": (1, 1, 1)}
FOLDS = 5
SHUFFLES = 8
BOOTSTRAPS = 10_000
MAP_N = 300
MATCH_M = 100


def place_groups(xy, reach):
    """Join spots whose eval search areas overlap, including all drone labels for each spot."""
    remaining = set(range(len(xy)))
    overlap = cdist(xy, xy) <= reach[:, None] + reach
    groups = []
    while remaining:
        group = {min(remaining)}
        frontier = group.copy()
        while frontier:
            remaining.difference_update(frontier)
            frontier = remaining.intersection(np.flatnonzero(overlap[list(frontier)].any(axis=0)))
            group.update(frontier)
        groups.append(sorted(group))
    return groups


def study_rows(region, base_rows):
    known_names = {row["spot"] for row in base_rows}
    known = [spot for spot in evaluate.load_known() if spot.name in known_names]
    xy = np.array([s.bng for s in known])
    reach = np.array([s.radius_m + evaluate.CLOSE_M
                      + max(scoring.PROFILES[key].radius_cells for key in s.profiles) * scoring.CELL
                      for s in known])
    seeds = load_seeds()
    rated = [export.cell_center(region, *rc) for up_down in pipeline.load_ratings(region).values()
             for group in up_down for rc in group]
    taste_xy = [s.bng for s in seeds] + rated
    taste_radius = [s.radius_m for s in seeds] + [2 * scoring.CELL] * len(rated)
    contaminated = (cdist(xy, taste_xy) <= reach[:, None] + taste_radius).any(axis=1) if taste_xy else np.zeros(
        len(xy), dtype=bool)
    groups = place_groups(xy, reach)
    excluded = [[known[i].name for i in group] for group in groups if contaminated[group].any()]
    kept = [group for group in groups if not contaminated[group].any()]
    group_by_name = {known[i].name: j for j, group in enumerate(kept) for i in group}
    rows = [dict(row, place=group_by_name[row["spot"]]) for row in base_rows if row["spot"] in group_by_name]
    by_name = {s.name: s for s in known}
    return rows, by_name, kept, excluded


def spot_ranks(region, pins, xy, reach):
    if not pins:
        return np.zeros(len(xy), dtype=int)
    pin_xy = [export.cell_center(region, *rc) for rc in pins]
    hit = cdist(xy, pin_xy) <= reach[:, None]
    return np.where(hit.any(axis=1), hit.argmax(axis=1) + 1, 0)


def shuffle_order(cells, land, rng):
    """Permute 50 m locations among observed cells with similar coverage and land status."""
    coverage = cells["coverage"].ravel()
    strata = np.minimum((coverage * 4).astype(int), 3) + 4 * land.ravel()
    order = np.arange(len(coverage))
    for stratum in range(8):
        ids = np.flatnonzero((coverage > 0) & (strata == stratum))
        order[ids] = rng.permutation(ids)
    return order


def rescore(base, terms, weights):
    delta = laz_scoring.adjustment(terms, weights)
    return scoring.blend(laz_scoring.scaled_rule(base["rule"], base["top"], delta), base["sim"], base["taste"])


def ranks_for_variants(region, results, cells, terms, rows, known, order=None):
    ranks = np.zeros((len(VARIANTS), len(STRENGTHS), len(rows)), dtype=int)
    ranks[:, 0, :] = [row["rank"] or 0 for row in rows]
    for key, profile in scoring.PROFILES.items():
        ids = [i for i, row in enumerate(rows) if row["profile"] == key]
        if not ids:
            continue
        spots = [known[rows[i]["spot"]] for i in ids]
        xy = [s.bng for s in spots]
        reach = np.array([s.radius_m + evaluate.CLOSE_M + profile.radius_cells * scoring.CELL for s in spots])
        base = results[key]
        anchor = profile.anchor(cells)
        values = terms[key]
        if order is not None:
            values = values.reshape(len(laz_scoring.TERMS), -1)[:, order].reshape(values.shape)
        for iv, enabled in enumerate(VARIANTS.values()):
            for iw, strength in enumerate(STRENGTHS[1:], 1):
                weights = tuple(flag * strength for flag in enabled)
                final = rescore(base, values, weights)
                pins = scoring.pick_spots(final, base["eligible"], profile.spacing_m, 250, anchor=anchor,
                                          min_score=scoring.MIN_LIST)
                ranks[iv, iw, ids] = spot_ranks(region, pins, xy, reach)
    return ranks


def reciprocal(ranks):
    return np.divide(1, ranks, out=np.zeros_like(ranks, dtype=float), where=ranks > 0)


def held_out(ranks, places, folds):
    rr = reciprocal(ranks)
    group_rr = np.stack([rr[..., places == group].mean(axis=-1) for group in np.unique(places)], axis=-1)
    chosen = []
    out = np.zeros_like(ranks[:, 0, :])
    for test in folds:
        train = np.setdiff1d(np.unique(places), test)
        # Prefer zero, then smaller strengths, on a tie.
        selected = group_rr[..., train].mean(axis=-1).argmax(axis=-1)
        chosen.append([STRENGTHS[i] for i in selected])
        mask = np.isin(places, test)
        out[:, mask] = ranks[np.arange(len(VARIANTS)), selected][:, mask]
    return out, np.array(chosen).T.tolist()


def metrics(ranks):
    return np.stack([reciprocal(ranks), (ranks > 0) & (ranks <= evaluate.TOP)], axis=-1)


def summarize(rows, ranks, controls, places, seed):
    base = metrics(np.array([row["rank"] or 0 for row in rows]))
    actual = metrics(ranks)
    shuffled = metrics(controls).mean(axis=0)
    profiles = np.array([row["profile"] for row in rows])
    summary = {}
    rng = np.random.default_rng(seed)
    for key in ("pooled", *scoring.PROFILES):
        mask = np.ones(len(rows), dtype=bool) if key == "pooled" else profiles == key
        groups = [np.flatnonzero(mask & (places == i)) for i in np.unique(places[mask])]
        if not groups:
            continue
        draws = rng.integers(len(groups), size=(BOOTSTRAPS, len(groups)))
        # Weight each place equally when pooling drones. Within a drone keep eval's row weighting.
        group_weight = np.ones(len(groups)) if key == "pooled" else np.array([len(g) for g in groups])

        def pooled(values):
            g = np.stack([values[..., ids, :].mean(axis=-2) for ids in groups], axis=-2)
            mean = np.average(g, axis=-2, weights=group_weight)
            samples = (g[..., draws, :] * group_weight[draws, None]).sum(axis=-2) / group_weight[
                draws].sum(axis=-1, keepdims=True)
            ci = np.moveaxis(np.quantile(samples, [0.025, 0.975], axis=-2), 0, -1)
            return mean.tolist(), ci.tolist()

        summary[key] = dict(rows=int(mask.sum()), groups=len(groups), baseline=pooled(base)[0],
                            variants={variant: dict(actual=pooled(actual[i])[0], shuffled=pooled(shuffled[i])[0],
                                                    delta=pooled(actual[i] - base),
                                                    vs_shuffle=pooled(actual[i] - shuffled[i]))
                                      for i, variant in enumerate(VARIANTS)})
    return summary


def compare_maps(region, results, cells, terms):
    namer = export.Namer(region)
    counts, moves = {}, []
    weights = (STRENGTHS[-1],) * len(laz_scoring.TERMS)
    for key, profile in scoring.PROFILES.items():
        base = results[key]
        final = rescore(base, terms[key], weights)
        anchor = profile.anchor(cells)
        before, after = [scoring.pick_spots(f, base["eligible"], profile.spacing_m, MAP_N, anchor=anchor)
                         for f in (base["final"], final)]
        dist = cdist(before, after) * scoring.CELL
        i, j = np.where(dist <= MATCH_M)
        matched = []
        used_i, used_j = set(), set()
        for k in np.argsort(dist[i, j], kind="stable"):
            a, b = int(i[k]), int(j[k])
            if a not in used_i and b not in used_j:
                matched.append((a, b))
                used_i.add(a)
                used_j.add(b)
        counts[key] = dict(exact_replaced=len(set(before) - set(after)), locations_replaced=len(before) - len(matched),
                           live_counts=[len(scoring.pick_spots(f, base["eligible"], profile.spacing_m, MAP_N,
                                                              anchor=anchor, min_score=scoring.MIN_LIST))
                                        for f in (base["final"], final)])
        edges = matched + [(i, MAP_N) for i in range(len(before)) if i not in used_i]
        edges += [(MAP_N, j) for j in range(len(after)) if j not in used_j]
        for a, b in edges:
            if a == b:
                continue
            rc = after[b] if b < a else before[a]
            row = dict(profile=key, before=a + 1, after=b + 1, movement=a - b, rc=rc,
                       delta=float(final[rc] - base["final"][rc]),
                       parts=(terms[key][:, rc[0], rc[1]] * weights).tolist())
            if a == MAP_N or b == MAP_N:
                distances = dist[:, b] if a == MAP_N else dist[a]
                nearest = int(distances.argmin())
                other = before[nearest] if a == MAP_N else after[nearest]
                row["nearest"] = dict(rank=nearest + 1, distance_m=float(distances[nearest]),
                                      bng=export.cell_center(region, *other),
                                      delta=float(final[other] - base["final"][other]))
            moves.append(row)
    moves.sort(key=lambda row: row["movement"], reverse=True)
    for row in moves[:10] + moves[-10:]:
        xy = export.cell_center(region, *row.pop("rc"))
        row["bng"] = xy
        row["name"], row["locality"] = namer.name(*xy)
    return dict(counts=counts, rises=moves[:10], falls=moves[-10:][::-1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--laz-dir", type=Path)
    source.add_argument("--cells", type=Path, help="optional pre-aggregated laz_scoring.load arrays as NPZ")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    region = load_region("newcastle")
    if args.cells:
        with np.load(args.cells) as archive:
            laz = dict(archive)
    else:
        laz = laz_scoring.load(region, args.laz_dir)
    results, cells = evaluate._score(region)
    base_rows = evaluate.grade(region, scored=(results, cells))
    rows, known, groups, excluded = study_rows(region, base_rows)
    places = np.array([row["place"] for row in rows])
    folds = np.array_split(np.random.default_rng(328).permutation(len(groups)), FOLDS)
    terms = {k: laz_scoring.components(laz, p.radius_cells) for k, p in scoring.PROFILES.items()}
    ranks = ranks_for_variants(region, results, cells, terms, rows, known)
    actual, weights = held_out(ranks, places, folds)
    land = pipeline.land_cells(cells)
    shuffled = []
    for i in range(SHUFFLES):
        order = shuffle_order(laz, land, np.random.default_rng(4520 + i))
        ctrl_ranks = ranks_for_variants(region, results, cells, terms, rows, known, order)
        shuffled.append(held_out(ctrl_ranks, places, folds)[0])
    by_spot = {s.name: export.cell_of(region, s.bng) for s in known.values()}
    print(f"{len(rows)} held-out rows in {len(groups)} place groups, {len(excluded)} groups excluded")
    report = dict(weights=dict(zip(VARIANTS, weights)), excluded=excluded, folds=[f.tolist() for f in folds],
                  held_out=[dict(spot=row["spot"], profile=row["profile"], place=row["place"], baseline=row["rank"],
                                 ranks={variant: int(actual[j, i]) or None for j, variant in enumerate(VARIANTS)})
                            for i, row in enumerate(rows)],
                  coverage=dict(region=float(laz["coverage"].mean()), land=float(laz["coverage"][land].mean()),
                                known_centers=sum(bool(laz["coverage"][rc]) for rc in by_spot.values()
                                                  if all(0 <= i < n for i, n in zip(rc, land.shape)))),
                  metrics=summarize(rows, actual, np.array(shuffled), places, 604),
                  map=compare_maps(region, results, cells, terms))
    args.out.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
