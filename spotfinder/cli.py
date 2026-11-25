"""Command line: `python -m spotfinder run --region newcastle` (or `--region durham,leeds`, or `--region all`)."""

from __future__ import annotations

import argparse
import logging
import os
import sys
import time
from pathlib import Path

from .config import load_region, load_regions

ALL_PREVIEWS = 100_000  # a 3D model for every spot: ~20 KB each


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="spotfinder", description="Find FPV spots from height and map data.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, help_ in [
        ("prepare", "download and grid the source data"),
        ("features", "compute per-cell features (slow part)"),
        ("context", "recompute only the map-context features, e.g. after editing bando rules (fast)"),
        ("legal", "rebuild only the legal grids, e.g. after a new NATS AIRAC file (a few minutes)"),
        ("score", "score cells, pick spots and write the web data (fast)"),
        ("run", "prepare + features + score"),
        ("lidar", "fetch EA LiDAR for the region straight from the WCS (needs environment.data.gov.uk)"),
        ("regions", "rewrite web/public/data/regions.json, the app's list of regions"),
        ("grid", "tile a whole country into 40 km regions (config/regions_grid.toml)"),
        ("queue", "work through many regions unattended; skips ones already done, so safe to rerun"),
        ("eval", "grade the scoring against real spots in config/known_spots.toml (writes nothing to the app)"),
        ("fit", "propose rule weights from known spots + app feedback (writes config/weights_proposed.json only)"),
        ("feedback-export", "app DB -> anonymous crowd ratings (config/ratings) + ground-truth flags (config/feedback)"),
    ]:
        p = sub.add_parser(name, help=help_)
        p.add_argument("--region", default="newcastle", help="region key, comma-separated keys, or 'all'")
        p.add_argument("--workers", type=int, default=os.cpu_count() or 4, help="CPU processes (default: all cores)")
        p.add_argument("--no-lidar", action="store_true", help="ignore LiDAR even if it's there")
        p.add_argument("--spots", type=int, default=250, help="spots per profile")
        p.add_argument("--previews", type=int, default=ALL_PREVIEWS,
                       help="3D previews for the top N spots per profile (default: every spot)")
        p.add_argument("--strict", action="store_true",
                       help="only list spots each drone may fly under its Open subcategory (default: label them)")
        if name == "score":
            p.add_argument("--set-scale", action="store_true",
                           help="reference region only: freeze its best cells as the scale every region's "
                                "scores are read against (config/score_scale.json); do this after changing "
                                "the rules, then re-score the other regions")
        if name == "grid":
            p.add_argument("--country", default="england", choices=["england", "wales", "scotland"])
            p.add_argument("--index", help="a saved copy of Geofabrik's index-v1.json (default: download it)")
        if name == "queue":
            p.add_argument("--lidar", default="all", choices=["all", "built", "built+top", "none"],
                           help="LiDAR for every 1 km square, only built-up ones (much faster), built-up ones "
                                "plus the squares under the best spots of a first pass (built+top), or none")
            p.add_argument("--lidar-top", type=int, default=50,
                           help="built+top: spots per profile whose 1 km squares get LiDAR in the second pass")
            p.add_argument("--save-to", type=Path, help="copy each finished region's data here and free local disk")
            p.add_argument("--redo", action="store_true", help="redo regions that are already done")
            p.add_argument("--skip", default="", help="comma-separated regions to leave out (e.g. done elsewhere)")
            p.add_argument("--fetch-ahead", type=int, default=2, help="regions downloading at once")
            p.add_argument("--lidar-workers", type=int, default=6, help="parallel LiDAR requests per region")
            p.add_argument("--jobs", type=int, default=1,
                           help="regions processed side by side, each in its own process; the map-data and "
                                "scoring steps are mostly single-threaded, so this is what fills all the cores")
            p.add_argument("--shard", help=argparse.SUPPRESS)  # i/n: set by --jobs for each child
            p.add_argument("--ignore-stale-scale", action="store_true",
                           help="score even if config/score_scale.json was set by other scoring code")
        if name == "eval":
            p.add_argument("--json", type=Path, help="also write every row (rank, components, raw distances) here")
        if name == "fit":
            p.add_argument("--profile", default="", help="comma-separated profiles (default: all)")
            p.add_argument("--folds", type=int, default=5, help="held-out folds over the known spots")
            p.add_argument("--lam", type=float, default=None, help="L2 pull towards the current weights")
            p.add_argument("--verify", action="store_true", help="also re-run eval with the proposed weights")
            p.add_argument("--out", type=Path, help="where to write the proposal (default config/weights_proposed.json)")
        if name == "feedback-export":
            p.add_argument("--db", type=Path, required=True, help="the API's SQLite (opened read-only)")
            p.add_argument("--out", type=Path, help="ratings dir (default config/ratings)")
            p.add_argument("--evidence-out", type=Path, help="flags/evidence dir (default config/feedback)")
            p.add_argument("--min-people", type=int, default=2, help="people needed before a spot is exported")
            p.add_argument("--min-margin", type=int, default=1, help="net thumbs (up - down) needed for a rating")
            p.add_argument("--max-flag-age-days", type=float, default=365)
            p.set_defaults(region="all")
        if name == "lidar":
            p.add_argument("--top", type=int, default=0,
                           help="only fetch the 1 km squares under the best N spots per profile (0 = whole region)")
            p.add_argument("--built", action="store_true",
                           help="fetch the built-up 1 km squares (with --top N, those plus the squares under the spots)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if args.cmd == "grid":
        from . import grid

        regions = grid.plan(grid.load_index(args.index), args.country)
        grid.write(regions)
        return
    if args.cmd == "feedback-export":
        from . import feedback

        regions = load_regions() if args.region == "all" else {k: load_region(k) for k in args.region.split(",")}
        feedback.run(args.db, args.out, args.evidence_out, min_people=args.min_people, min_margin=args.min_margin,
                     max_flag_age_days=args.max_flag_age_days, regions=regions)
        return
    keys = list(load_regions()) if args.region == "all" else [k.strip() for k in args.region.split(",") if k.strip()]
    regions = [load_region(k) for k in keys]  # fail on a typo before doing any work

    from . import export

    if args.cmd == "regions":
        logging.info("regions.json: %s", [r["key"] for r in export.write_regions_index()])
        return
    if args.cmd == "queue":
        from . import pipeline, queue

        # Every region is scored against the reference region's frozen scale: one set by older scoring
        # code would put the whole queue on the wrong scale, so stop before hours of work.
        try:
            pipeline.check_scale(strict_version=not args.ignore_stale_scale)
        except pipeline.StaleScale as e:
            sys.exit(f"queue: {e} (or pass --ignore-stale-scale)")

        skip = set(args.skip.split(","))
        regions = [r for r in regions if r.key not in skip]
        if args.jobs > 1 and args.shard is None:
            queue.run_jobs(argv if argv is not None else sys.argv[1:], args.jobs)
            return
        if args.shard is not None:
            i, n = (int(v) for v in args.shard.split("/"))
            regions = regions[i::n]
        queue.run(regions, lidar=args.lidar, save_to=args.save_to, redo=args.redo,
                  workers=args.workers, fetch_ahead=args.fetch_ahead, lidar_workers=args.lidar_workers,
                  lidar_top=args.lidar_top)
        return
    if getattr(args, "set_scale", False):
        ref = next(iter(load_regions()))
        if ref not in keys:
            sys.exit(f"--set-scale freezes the reference region's scale: include --region {ref}")
        regions.sort(key=lambda r: r.key != ref)  # set it first, then score the rest against it
    for region in regions:
        t0 = time.time()
        logging.info("=== %s (%s)", region.key, region.name)
        _run(args, region)
        logging.info("%s done in %.0fs", region.key, time.time() - t0)


def _run(args, region) -> None:
    from . import pipeline

    if args.cmd == "lidar":
        from .sources import lidar_wcs

        lidar_wcs.fetch_region(region, workers=min(args.workers, 6), top=args.top, built=args.built)
    if args.cmd in ("prepare", "run"):
        pipeline.prepare(region)
    if args.cmd in ("features", "run"):
        pipeline.compute_cells(region, use_lidar=not args.no_lidar, workers=args.workers)
    if args.cmd == "context":
        pipeline.refresh_context(region)
    if args.cmd == "legal":
        pipeline.refresh_legal(region)
    if args.cmd == "eval":
        from . import evaluate

        evaluate.run(region, json_out=args.json)
    if args.cmd == "fit":
        from . import fit

        kw = {} if args.lam is None else {"lam": args.lam}
        fit.fit_region(region, profiles=[k for k in args.profile.split(",") if k] or None, k=args.folds,
                       verify=args.verify, out=args.out, **kw)
    if args.cmd in ("score", "run"):
        pipeline.score_and_export(region, n_spots=args.spots, previews=args.previews, strict=args.strict,
                                  set_scale=getattr(args, "set_scale", False) and region.key == next(iter(load_regions())))


if __name__ == "__main__":
    main()
