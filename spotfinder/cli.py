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
        ("laz-fetch", "fetch EA National LiDAR Programme point-cloud LAZ tiles for top spots"),
        ("laz-derive", "derive 1 m canopy/hard/open-under GeoTIFFs from downloaded LAZ tiles"),
        ("regions", "rewrite web/public/data/regions.json, the app's list of regions"),
        ("grid", "tile a whole country into 40 km regions (config/regions_grid.toml)"),
        ("queue", "work through many regions unattended; skips ones already done, so safe to rerun"),
        ("eval", "grade the scoring against real spots in config/known_spots.toml (writes nothing to the app)"),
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
        if name == "grid":
            p.add_argument("--country", default="england", choices=["england", "wales", "scotland"])
            p.add_argument("--index", help="a saved copy of Geofabrik's index-v1.json (default: download it)")
        if name == "queue":
            p.add_argument("--lidar", default="all", choices=["all", "built", "none"],
                           help="LiDAR for every 1 km square, only built-up ones (much faster), or none")
            p.add_argument("--save-to", type=Path, help="copy each finished region's data here and free local disk")
            p.add_argument("--redo", action="store_true", help="redo regions that are already done")
            p.add_argument("--skip", default="", help="comma-separated regions to leave out (e.g. done elsewhere)")
            p.add_argument("--fetch-ahead", type=int, default=2, help="regions downloading at once")
            p.add_argument("--lidar-workers", type=int, default=6, help="parallel LiDAR requests per region")
            p.add_argument("--jobs", type=int, default=1,
                           help="regions processed side by side, each in its own process; the map-data and "
                                "scoring steps are mostly single-threaded, so this is what fills all the cores")
            p.add_argument("--shard", help=argparse.SUPPRESS)  # i/n: set by --jobs for each child
        if name == "eval":
            p.add_argument("--json", type=Path, help="also write every row (rank, components, raw distances) here")
        if name == "lidar":
            p.add_argument("--top", type=int, default=0,
                           help="only fetch the 1 km squares under the best N spots per profile (0 = whole region)")
        if name == "laz-fetch":
            p.add_argument("--top", type=int, default=10,
                           help="only fetch the 1 km squares under the best N spots per profile (0 = whole region)")
            p.add_argument("--raw-dir", type=Path, default=Path("/mnt/fpv2tb/lidar-laz/raw"),
                           help="directory for downloaded <tile>.laz files")
            p.add_argument("--web-data", type=Path, default=None,
                           help="directory containing <region>/spots_*.geojson (default: SPOTFINDER_WEB_DATA)")
            p.add_argument("--max-gb", type=float, default=10.0,
                           help="total size cap in GiB across all .laz files in --raw-dir (0 = no cap)")
            p.add_argument("--max-tiles", type=int, default=30,
                           help="maximum number of 5 km LAZ tiles (0 = no cap)")
            p.add_argument("--pad", type=float, default=250.0,
                           help="metres to pad around each spot when picking 1 km squares")
            p.add_argument("--year", default=None,
                           help="preferred survey year (e.g. 2022); re-fetches cached tiles from other years")
        if name == "laz-derive":
            p.add_argument("--raw-dir", type=Path, default=Path("/mnt/fpv2tb/lidar-laz/raw"),
                           help="input directory containing <tile>.laz files")
            p.add_argument("--derived-dir", type=Path, default=Path("/mnt/fpv2tb/lidar-laz/derived"),
                           help="output directory for <tile>/*.tif rasters")
            p.add_argument("--tile", default="",
                           help="comma-separated tile IDs to derive (default: all .laz files in --raw-dir)")
            p.add_argument("--chunk-size", type=int, default=2_000_000,
                           help="points per laspy chunk")
            p.add_argument("--overwrite", action="store_true",
                           help="re-derive tiles whose output GeoTIFFs already exist")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if args.cmd == "grid":
        from . import grid

        regions = grid.plan(grid.load_index(args.index), args.country)
        grid.write(regions)
        return
    if args.cmd == "laz-derive":
        from .sources import laz_derive

        tiles = [t.strip() for t in args.tile.split(",") if t.strip()] or None
        t0 = time.time()
        res = laz_derive.derive_directory(
            args.raw_dir,
            derived_dir=args.derived_dir,
            tiles=tiles,
            chunk_size=args.chunk_size,
            overwrite=args.overwrite,
        )
        logging.info("laz-derive: %d tiles processed in %.0fs", len(res), time.time() - t0)
        return
    keys = list(load_regions()) if args.region == "all" else [k.strip() for k in args.region.split(",") if k.strip()]
    regions = [load_region(k) for k in keys]  # fail on a typo before doing any work

    if args.cmd == "laz-fetch":
        from .sources import lidar_laz

        t0 = time.time()
        squares: list[tuple[int, int]] = []
        seen: set[tuple[int, int]] = set()
        for region in regions:
            reg_sq = (
                lidar_laz.spot_squares(region, top=args.top, pad_m=args.pad, web_data_dir=args.web_data)
                if args.top > 0 else lidar_laz.region_squares(region)
            )
            for sq in reg_sq:
                if sq not in seen:
                    seen.add(sq)
                    squares.append(sq)
        max_bytes = int(args.max_gb * lidar_laz.GIB) if args.max_gb > 0 else None
        max_tiles = args.max_tiles if args.max_tiles > 0 else None
        res = lidar_laz.fetch_squares(
            squares,
            raw_dir=args.raw_dir,
            max_bytes=max_bytes,
            max_tiles=max_tiles,
            prefer_year=args.year,
        )
        counts: dict[str, int] = {}
        for r in res:
            counts[r.status] = counts.get(r.status, 0) + 1
        logging.info("laz-fetch done in %.0fs: %s", time.time() - t0, counts)
        return

    if args.cmd == "regions":
        from . import export

        logging.info("regions.json: %s", [r["key"] for r in export.write_regions_index()])
        return
    if args.cmd == "queue":
        from . import queue

        skip = set(args.skip.split(","))
        regions = [r for r in regions if r.key not in skip]
        if args.jobs > 1 and args.shard is None:
            queue.run_jobs(argv if argv is not None else sys.argv[1:], args.jobs)
            return
        if args.shard is not None:
            i, n = (int(v) for v in args.shard.split("/"))
            regions = regions[i::n]
        queue.run(regions, lidar=args.lidar, save_to=args.save_to, redo=args.redo,
                  workers=args.workers, fetch_ahead=args.fetch_ahead, lidar_workers=args.lidar_workers)
        return
    for region in regions:
        t0 = time.time()
        logging.info("=== %s (%s)", region.key, region.name)
        _run(args, region)
        logging.info("%s done in %.0fs", region.key, time.time() - t0)


def _run(args, region) -> None:
    if args.cmd == "lidar":
        from .sources import lidar_wcs

        lidar_wcs.fetch_region(region, workers=min(args.workers, 6), top=args.top)
        return
    if args.cmd == "eval":
        from . import evaluate

        evaluate.run(region, json_out=args.json)
        return
    from . import pipeline

    if args.cmd in ("prepare", "run"):
        pipeline.prepare(region)
    if args.cmd in ("features", "run"):
        pipeline.compute_cells(region, use_lidar=not args.no_lidar, workers=args.workers)
    if args.cmd == "context":
        pipeline.refresh_context(region)
    if args.cmd == "legal":
        pipeline.refresh_legal(region)
    if args.cmd in ("score", "run"):
        pipeline.score_and_export(region, n_spots=args.spots, previews=args.previews, strict=args.strict)


if __name__ == "__main__":
    main()
