"""End-to-end run for one region: data -> features -> scores -> spots -> web files."""

from __future__ import annotations

import datetime as dt
import functools
import json
import logging
import time

import numpy as np
import pandas as pd
from scipy import ndimage

from . import basemap, context, derived, export, features, legal, parks, rasterize, scoring, seams
from .config import CONFIG_DIR, COUNTRY, Region, load_regions, load_seeds
from .heights import lidar_paths
from .sources import canopy, osm, overture, terrain

log = logging.getLogger(__name__)


def prepare(region: Region) -> None:
    """Fetch and grid everything the scorer needs (cached; safe to re-run)."""
    overture.fetch_all(region)
    osm.extract(region)
    canopy.build_chm(region)
    terrain.build_dtm(region)
    rasterize.build_vector_rasters(region)
    rasterize.build_land_raster(region)
    basemap.write_basemap(region)


def compute_cells(region: Region, use_lidar: bool = True, workers: int = 4) -> dict[str, np.ndarray]:
    """All per-cell features for the region, cached in data/out/<region>/cells.npz."""
    g = legal.build_legal(region)  # first: it's quick, and fails fast on a missing NATS file
    rasterize.build_land_raster(region)  # a cached one from before the current land codes is rebuilt
    t0 = time.time()
    height_cells, gaps, lone = features.run(region, workers=workers, use_lidar=use_lidar)
    log.info("height features in %.0fs", time.time() - t0)
    cells = dict(height_cells)
    cells.update(context.legal_features(g))
    cells.update(context.context_features(region))
    dtm, dtm_src = context.load_dtm(region)
    cells.update(context.terrain_features(dtm))
    out = region.out_dir
    np.savez_compressed(out / "cells.npz", **cells)
    gaps.to_parquet(out / "gaps.parquet")
    lone.to_parquet(out / "lone.parquet")
    lp = lidar_paths(region) if use_lidar else None
    meta = {
        "computed_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "heights": f"{'EA LiDAR' if COUNTRY == 'gb' else 'USGS 3DEP laser points'} 1 m (first-return DSM minus DTM), Meta canopy model where LiDAR is missing"
        if lp else "Meta 1 m canopy height model + Overture building heights",
        "lidar_coverage": float(cells["lidar_frac"].mean()) if lp else 0.0,
        "terrain": dtm_src,
        "airspace": g.airspace_label,
        "overture_release": overture.RELEASE or "newest",
        "osm": [p.name for p in osm.pbf_paths(region)],
    }
    (out / "cells_meta.json").write_text(json.dumps(meta, indent=2))
    export.save_legal_grids(region, g)
    return cells


def update_height_tiles(region: Region, tiles: list[tuple[int, int]], use_lidar: bool = True,
                        workers: int = 4) -> dict[str, np.ndarray]:
    """Recompute the height features of just these 1 km squares (south-west corners, e.g. ones that have
    just got LiDAR from lidar_wcs.top_up) and patch them into cells.npz, gaps and lone trees; then the
    map-context and terrain features, which read the LiDAR too (bridge decks, the DTM). Much quicker than
    `features` for the few hundred squares under the best spots."""
    if not tiles:
        return load_cells(region)
    cells = load_cells(region)
    out = region.out_dir
    t0 = time.time()
    new, gaps, lone = features.run(region, workers=workers, use_lidar=use_lidar, only=set(tiles))
    log.info("height features for %d squares in %.0fs", len(tiles), time.time() - t0)
    xmin, _, _, ymax = region.bbox
    per = features.TILE // features.CELL
    for x0, y0 in tiles:
        r0, c0 = (ymax - (y0 + features.TILE)) // features.CELL, (x0 - xmin) // features.CELL
        sl = (slice(r0, r0 + per), slice(c0, c0 + per))
        for k in features.CELL_FEATURES:
            cells[k][sl] = new[k][sl]

    def patch(path, fresh):
        old = pd.read_parquet(path) if path.exists() else fresh.iloc[:0]
        if len(old) and "x" in old:
            gone = np.zeros(len(old), bool)
            for x0, y0 in tiles:
                gone |= ((old["x"] >= x0) & (old["x"] < x0 + features.TILE) & (old["y"] >= y0)
                         & (old["y"] < y0 + features.TILE)).to_numpy()
            old = old[~gone]
        both = [d for d in (old, fresh) if len(d)]
        (pd.concat(both, ignore_index=True) if both else fresh).to_parquet(path)

    patch(out / "gaps.parquet", gaps)
    patch(out / "lone.parquet", lone)
    cells.update(context.context_features(region))
    dtm, dtm_src = context.load_dtm(region)
    cells.update(context.terrain_features(dtm))
    np.savez_compressed(out / "cells.npz", **cells)
    meta_path = out / "cells_meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    meta["lidar_coverage"] = float(cells["lidar_frac"].mean())
    meta["terrain"] = dtm_src
    meta["lidar_top_up"] = len(tiles)
    meta_path.write_text(json.dumps(meta, indent=2))
    return cells


def refresh_legal(region: Region) -> dict[str, np.ndarray]:
    """Rebuild only the legal grids (airspace, A1/A3 distances, warning flags) and keep the rest."""
    cells = load_cells(region)
    g = legal.build_legal(region)
    cells.update(context.legal_features(g))
    np.savez_compressed(region.out_dir / "cells.npz", **cells)
    meta_path = region.out_dir / "cells_meta.json"
    meta = json.loads(meta_path.read_text())
    meta["airspace"] = g.airspace_label
    meta_path.write_text(json.dumps(meta, indent=2))
    export.save_legal_grids(region, g)
    return cells


def refresh_context(region: Region) -> dict[str, np.ndarray]:
    """Recompute only the map-context features (bandos, water, bridges...) and keep the rest. Fast."""
    cells = load_cells(region)
    cells.update(context.context_features(region))
    np.savez_compressed(region.out_dir / "cells.npz", **cells)
    return cells


def load_cells(region: Region) -> dict[str, np.ndarray]:
    with np.load(region.out_dir / "cells.npz") as z:
        return {k: z[k] for k in z.files}


def load_ratings(region: Region) -> dict[str, tuple[list, list]]:
    """Thumbs up/down exported from the app (config/ratings/<region>.json): {profile: (up cells, down cells)}."""
    path = CONFIG_DIR / "ratings" / f"{region.key}.json"
    if not path.exists():
        return {}
    data = json.loads(path.read_text()).get("ratings", {})
    out: dict[str, tuple[list, list]] = {}
    for k, r in data.items():
        profile, _, spot = k.partition("/")
        try:
            rc = tuple(int(v) for v in spot.split("-"))
        except ValueError:
            continue  # seeds and other non-cell ids
        if profile in scoring.PROFILES and len(rc) == 2 and r.get("v"):
            out.setdefault(profile, ([], []))[0 if r["v"] > 0 else 1].append(rc)
    log.info("ratings: %s", {k: (len(u), len(d)) for k, (u, d) in out.items()})
    return out


def _inside(region: Region, seed, shape) -> list | None:
    cells = export.cells_within(region, seed.bng, seed.radius_m)
    return cells if all(0 <= r < shape[0] and 0 <= c < shape[1] for r, c in cells) else None


def scoring_cells(region: Region) -> tuple[dict[str, np.ndarray], tuple[slice, slice]]:
    """The region's cells plus derived features, over its box and a halo of the neighbouring regions'
    cells (seams.with_halo), so window scores near the edge see what's over the seam. Returns (cells with
    halo, the slices of the region's own box)."""
    base = load_cells(region)
    base.update(derived.gap_quality(region, base["gaps"].shape))
    cells, core = seams.with_halo(region, base, extra=derived.gap_quality)
    return derived.add_derived(cells, region), core


def land_cells(cells: dict[str, np.ndarray]) -> np.ndarray:
    return ((cells["water_frac"] - cells["beach_frac"]) < 0.6) & (cells["elev"] > -2)  # a beach is land


def region_components(cells_h: dict, core, cells: dict, profile, legal_only: bool, valid) -> dict[str, np.ndarray]:
    """Component scores for the region's own box, worked out with the halo round it, then the obstacle
    detail shrunk where there's little LiDAR (scoring.lidar_confidence)."""
    c = seams.crop(scoring.components(cells_h, profile, legal_only=legal_only), core)
    return scoring.lidar_confidence(c, cells, profile, valid)


@functools.cache
def _region_style(key: str, profile_key: str) -> tuple[dict, tuple[int, int]] | None:
    """Another region's style features for a profile, if it has been through `features`. (No halo: a seed
    sits well inside a region; this keeps loading every region cheap.)"""
    other = load_regions()[key]
    if not (other.out_dir / "cells.npz").exists():
        return None
    cells = derived.add_derived(load_cells(other), other)
    full = (slice(None), slice(None))
    style = region_components(cells, full, cells, scoring.PROFILES[profile_key], False, land_cells(cells))
    return style, next(iter(style.values())).shape


SEED_STYLES = CONFIG_DIR / "seed_styles.json"  # seeds' style vectors, so other machines can use them


def _home_style(seed, profile_key: str) -> np.ndarray | None:
    """Style of a seed that lies outside the region being scored, measured in a region that has it."""
    for other in load_regions().values():
        got = _region_style(other.key, profile_key)
        cells = got and _inside(other, seed, got[1])
        if cells:
            log.info("seed %s (%s): style taken from %s", seed.name, profile_key, other.key)
            vec = scoring.style_vector(got[0], scoring.PROFILES[profile_key], cells)
            saved = json.loads(SEED_STYLES.read_text()) if SEED_STYLES.exists() else {}
            saved[f"{profile_key}/{seed.name}"] = {"features": list(scoring.PROFILES[profile_key].style_features),
                                                   "values": [round(float(v), 5) for v in vec]}
            try:
                SEED_STYLES.write_text(json.dumps(saved, indent=1))
            except OSError:  # read-only config (the API's builder): the vector is still right, just not kept
                pass
            return vec
    # Not scored here (e.g. a fresh clone working through other regions): use the copy kept in config.
    saved = json.loads(SEED_STYLES.read_text()).get(f"{profile_key}/{seed.name}") if SEED_STYLES.exists() else None
    if saved and saved["features"] == list(scoring.PROFILES[profile_key].style_features):
        return np.array(saved["values"], dtype="float64")
    log.warning("seed %s isn't inside any scored region; skipping it", seed.name)
    return None


def foreign_ratings(region: Region) -> dict[str, tuple[list, list]]:
    """Thumbs up/down given in other regions, as style vectors: your taste travels with you."""
    out: dict[str, tuple[list, list]] = {}
    for other in load_regions().values():
        if other.key == region.key:
            continue
        for key, (up, down) in load_ratings(other).items():
            got = _region_style(other.key, key)
            if got is None:
                continue
            style, (H, W) = got
            for i, rcs in enumerate((up, down)):
                for r, c in rcs:
                    near = [(a, b) for a in range(max(r - 1, 0), min(r + 2, H)) for b in range(max(c - 1, 0), min(c + 2, W))]
                    out.setdefault(key, ([], []))[i].append(scoring.style_vector(style, scoring.PROFILES[key], near))
    return out


SCALE_PATH = CONFIG_DIR / "score_scale.json"


class StaleScale(RuntimeError):
    """config/score_scale.json was set by different scoring code than this."""


def _scoring_hash() -> str:
    import hashlib
    from pathlib import Path

    return hashlib.sha256(Path(scoring.__file__).read_bytes()).hexdigest()[:12]


def read_scale() -> dict:
    return json.loads(SCALE_PATH.read_text()) if SCALE_PATH.exists() else {}


def scale_problem(scale: dict | None = None) -> str | None:
    """Why the frozen scale doesn't fit the current scoring code, or None if it does."""
    scale = read_scale() if scale is None else scale
    ref = next(iter(load_regions()))
    if not scale:
        return f"there is no {SCALE_PATH.name}: run `python -m spotfinder score --region {ref} --set-scale` first"
    if scale.get("scoring_version") != scoring.SCORING_VERSION:
        return (f"{SCALE_PATH.name} was set with scoring version {scale.get('scoring_version')}, the code is at "
                f"{scoring.SCORING_VERSION}: re-run `python -m spotfinder score --region {ref} --set-scale`, then "
                f"re-score the other regions")
    return None


def check_scale(strict_version: bool = True) -> None:
    """Raise StaleScale (or just warn) when the scale doesn't match the code; warn when scoring.py has
    changed since the scale was set but the version wasn't bumped."""
    scale = read_scale()
    problem = scale_problem(scale)
    if problem:
        if strict_version:
            raise StaleScale(problem)
        log.warning("SCORE SCALE IS STALE: %s. Scores won't be comparable across regions.", problem)
    elif scale.get("scoring_hash") != _scoring_hash():
        log.warning("scoring.py has changed since %s was set (hash %s, now %s): if the change moves rule "
                    "scores, bump scoring.SCORING_VERSION and --set-scale", SCALE_PATH.name,
                    scale.get("scoring_hash"), _scoring_hash())


def score_scale(region: Region, key: str, mode: str, own_top: float, set_scale: bool = False) -> float:
    """The rule score that reads as 100. Every region, the reference one (first in regions.toml) included,
    reads it from config/score_scale.json, so a 90 in Durham means the same as a 90 in Newcastle whatever
    order they're scored in, and a re-rank with ratings doesn't move it. Only `score --region <ref>
    --set-scale` writes it (the reference region's best cell), stamped with scoring.SCORING_VERSION."""
    ref = next(iter(load_regions().values()))
    scale = read_scale()
    if set_scale:
        if region.key != ref.key:
            raise ValueError(f"--set-scale only applies to the reference region ({ref.key}), not {region.key}")
        scale.setdefault(mode, {})[key] = own_top
        scale["scoring_version"] = scoring.SCORING_VERSION
        scale["scoring_hash"] = _scoring_hash()
        SCALE_PATH.write_text(json.dumps(scale, indent=1))
        return own_top
    got = scale.get(mode, {}).get(key)
    if got is None:
        log.warning("no frozen score scale for %s/%s: using %s's own best cell (run `score --region %s "
                    "--set-scale`)", mode, key, region.key, ref.key)
        return own_top
    return got


def seed_group(region: Region, seed, profile, shape):
    """The seed's cells if it's in this region, else its style carried over from its own region."""
    return _inside(region, seed, shape) or _home_style(seed, profile.key)


def score_and_export(region: Region, n_spots: int = 250, previews: int = 100_000, strict: bool = False,
                     set_scale: bool = False) -> dict:
    """Score every cell and export the spots. By default legality is a label on each spot, not a filter:
    the app lists potential places and says which rules they meet. No-fly zones, MOD land and danger areas
    stay out either way. strict=True only lists spots each drone may fly under its Open subcategory.
    set_scale=True (reference region only) freezes this run's best rule scores as the scale for every region."""
    if not set_scale:
        check_scale(strict_version=False)
    rasterize.build_land_raster(region)  # the lines keep off its homes, car parks and school grounds
    cells, results, meta, park_grid, park_list = score_region(region, n_spots, strict, set_scale)
    seeds = load_seeds()
    export.write_all(region, cells, results, meta, seeds, previews=previews, parks=(park_grid, park_list))
    export.write_regions_index()
    return results


def score_region(region: Region, n_spots: int = 250, strict: bool = False, set_scale: bool = False,
                 pick: bool = True) -> tuple[dict, dict, dict, np.ndarray, list]:
    """The scoring half of score_and_export: every cell of the region scored for each drone, and (with
    pick) the spots picked. Writes nothing but the frozen scale (set_scale only). The server's "Build a
    spot" reads one cell's score from this, so a built spot scores exactly as a listed one would.
    Returns (cells, results per drone, meta, park grid, parks)."""
    # Window scores are worked out with the neighbouring regions' cells round the box, then cropped to it.
    cells_h, core = scoring_cells(region)
    cells = seams.crop(cells_h, core)
    meta = json.loads((region.out_dir / "cells_meta.json").read_text())
    seeds = load_seeds()
    results = {}
    land = land_cells(cells)
    rated = load_ratings(region)
    H, W = land.shape
    # Each place is one region's: no spots where an overlapping region that's been computed owns the ground.
    mine = seams.owned(region, (H, W))

    def _near(rc):  # a rated spot's own cell and its neighbours
        r, c = rc
        return [(i, j) for i in range(max(r - 1, 0), min(r + 2, H)) for j in range(max(c - 1, 0), min(c + 2, W))]

    foreign = foreign_ratings(region)
    park_list = parks.load(region)
    park_grid = parks.grid(region, park_list, land.shape)
    meta["ratings"] = {k: {"up": len(u), "down": len(d)} for k, (u, d) in rated.items()}
    meta["ratings_other_regions"] = {k: {"up": len(u), "down": len(d)} for k, (u, d) in foreign.items()}
    meta["legal_mode"] = "strict" if strict else "label"
    for key, profile in scoring.PROFILES.items():
        style = region_components(cells_h, core, cells, profile, False, land)
        comps = region_components(cells_h, core, cells, profile, True, land) if strict else style
        rule = scoring.rule_score(comps, profile)
        # MOD land and live danger areas are out whatever the score.
        keep_out = (cells_h["flags"].astype("int64") & (legal.FLAG_MILITARY | legal.FLAG_DANGER_AREA)) > 0
        # ...and so is anywhere the spot itself would reach onto them (over the seam too).
        keep_out = ndimage.binary_dilation(keep_out, structure=np.ones((3, 3)), iterations=profile.radius_cells + 1)[core]
        if strict:
            eligible = land & (cells[profile.legal_key] >= profile.legal_min) & ~keep_out
            if profile.legal_window_min:
                eligible &= (scoring.win_mean(cells_h[profile.legal_key], profile.radius_cells)[core]
                             >= profile.legal_window_min)
        else:  # anywhere outside flight restriction zones
            eligible = land & (cells["a1_frac"] >= 0.9) & ~keep_out
        if COUNTRY == "us":
            eligible &= scoring.ban_free(cells_h["a1_frac"], profile.radius_cells)[core]
        eligible &= mine
        if "inst_frac" in cells:  # never a spot on a school, hospital or prison's grounds
            eligible &= cells["inst_frac"] < scoring.INSTITUTION_MAX
        groups = [seed_group(region, s, profile, (H, W)) for s in seeds if s.profile == key]
        groups = [g for g in groups if g is not None]
        up, down = rated.get(key, ([], []))
        f_up, f_down = foreign.get(key, ([], []))
        sim = scoring.similarity(style, profile, groups + [_near(rc) for rc in up] + f_up)
        if sim is not None and (down or f_down):
            # places like the ones you binned get pulled down
            sim = np.clip(sim - 0.6 * scoring.similarity(style, profile, [_near(rc) for rc in down] + f_down), 0, 1)
        taste = scoring.taste_share(len(up) + len(down) + len(f_up) + len(f_down))
        seed_cells = [rc for g in groups if not isinstance(g, np.ndarray) for rc in g]
        # Rules scaled so the best cell of the reference region reads 100 (see score_scale); taste is
        # already 0..1 (1 = just like the seeds).
        top = float(rule[eligible].max()) if eligible.any() else 1.0
        top = score_scale(region, key, meta["legal_mode"], top, set_scale=set_scale)
        rule_n = scoring.soft_cap(rule / max(top, 1e-6))
        final = scoring.blend(rule_n, sim, taste)
        # Same blend on the place's style alone, ignoring any A3 mask: how your seed spots score.
        style_n = scoring.soft_cap(scoring.rule_score(style, profile) / max(top, 1e-6))
        style_final = scoring.blend(style_n, sim, taste)
        # best first, down to MIN_LIST: a dull region lists a few spots, not always n_spots
        spots, park_spots = [], []
        if pick:
            spots = scoring.pick_spots(final, eligible, profile.spacing_m, n_spots, anchor=profile.anchor(cells),
                                       min_score=scoring.MIN_LIST)
            # every park without a spot gets one at its best place, listed after the ranking
            park_spots = parks.picks(park_grid, park_list, final, eligible, spots, profile.spacing_m)
            spots += park_spots
        # The heat layer shows the same absolute score as the cards (not each region's own percentile),
        # so a dull region looks dull next to a great one.
        results[key] = dict(top=top, comps=comps, style=style, rule=rule, rule_rank=rule_n, sim=sim, final=final,
                            taste=taste if sim is not None else 0.0, style_final=style_final, heat=final,
                            pct=scoring.pct_rank(final, land), eligible=eligible, spots=spots,
                            park_spots=set(park_spots), seed_cells=seed_cells)
        log.info("%s: %d eligible cells, %d spots + %d park spots", key, int(eligible.sum()), len(spots) - len(park_spots),
                 len(park_spots))
    return cells, results, meta, park_grid, park_list
