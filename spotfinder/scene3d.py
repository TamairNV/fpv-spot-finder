"""Build per-spot 3D scene JSON files (docs/scene3d-contract.md) from LiDAR point clouds and Overture footprints.

    python -m spotfinder.scene3d newcastle --web web/public/data/newcastle --out /tmp/scene [--spots id,id] [--report report.json]
"""

from __future__ import annotations

import argparse
import json
import logging
import time
from dataclasses import dataclass
from pathlib import Path

import geopandas as gpd
import numpy as np
import shapely

from . import borders, hazards3d, nottrees, stands, treekind
from .config import WEB_DATA_DIR, Region, load_region, lonlat_to_bng
from . import bridges
from .laserfill import LaserFill
from .laz_points import PointCloud, iter_spot_points, laz_dir, tiles_for_bounds
from .roofs import fit_scene_buildings
from .scene_frame import Frame
from .sources import overture

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class PreviewSpec:
    spot_id: str
    png: Path
    preview: dict
    cx: float
    cy: float
    kind: str  # "spot" | "bando" | "seed"


def load_bando_points(web_dir: Path) -> list[tuple[float, float, dict]]:
    """Load `(bng_x, bng_y, properties)` for every bando in `bandos.geojson`."""
    path = web_dir / "bandos.geojson"
    if not path.exists():
        return []
    feats = json.loads(path.read_text()).get("features", [])
    out: list[tuple[float, float, dict]] = []
    for f in feats:
        coords = f.get("geometry", {}).get("coordinates")
        if not coords or len(coords) < 2:
            continue
        bx, by = lonlat_to_bng(float(coords[0]), float(coords[1]))
        out.append((float(bx), float(by), f.get("properties", {})))
    return out


def discover_previews(web_dir: Path) -> dict[str, PreviewSpec]:
    """Discover every deduplicated preview across `spots_*.geojson`, `bandos.geojson`, and `meta.json` seeds."""
    specs: dict[str, PreviewSpec] = {}

    # 1. All drone spot lists
    for fn in sorted(web_dir.glob("spots_*.geojson")):
        data = json.loads(fn.read_text())
        for feat in data.get("features", []):
            props = feat.get("properties", {})
            prev = props.get("preview")
            if not prev or not prev.get("file"):
                continue
            stem = Path(prev["file"]).stem
            if stem in specs:
                continue
            png = web_dir / prev["file"]
            if not png.exists():
                continue
            if "bng" in prev and prev["bng"] is not None:
                cx, cy = float(prev["bng"][0]), float(prev["bng"][1])
            elif "center" in prev and prev["center"] is not None:
                cx, cy = lonlat_to_bng(float(prev["center"][0]), float(prev["center"][1]))
            else:
                lon, lat = feat["geometry"]["coordinates"][:2]
                cx, cy = lonlat_to_bng(float(lon), float(lat))
            specs[stem] = PreviewSpec(stem, png, prev, float(cx), float(cy), "spot")

    # 2. Bandos
    bandos_path = web_dir / "bandos.geojson"
    if bandos_path.exists():
        for feat in json.loads(bandos_path.read_text()).get("features", []):
            props = feat.get("properties", {})
            prev = props.get("p")
            if not prev or not prev.get("file"):
                continue
            stem = Path(prev["file"]).stem
            if stem in specs:
                continue
            png = web_dir / prev["file"]
            if not png.exists():
                continue
            lon, lat = feat["geometry"]["coordinates"][:2]
            cx, cy = lonlat_to_bng(float(lon), float(lat))
            specs[stem] = PreviewSpec(stem, png, prev, float(cx), float(cy), "bando")

    # 3. Seeds in meta.json (if any have previews not already listed)
    meta_path = web_dir / "meta.json"
    if meta_path.exists():
        for seed in json.loads(meta_path.read_text()).get("seeds", []):
            prev = seed.get("preview")
            if not prev or not prev.get("file"):
                continue
            stem = Path(prev["file"]).stem
            if stem in specs:
                continue
            png = web_dir / prev["file"]
            if not png.exists():
                continue
            if "bng" in prev and prev["bng"] is not None:
                cx, cy = float(prev["bng"][0]), float(prev["bng"][1])
            elif "center" in prev and prev["center"] is not None:
                cx, cy = lonlat_to_bng(float(prev["center"][0]), float(prev["center"][1]))
            else:
                cx, cy = lonlat_to_bng(float(seed["lon"]), float(seed["lat"]))
            specs[stem] = PreviewSpec(stem, png, prev, float(cx), float(cy), "seed")

    return specs


def _ground_offset_stats(points: PointCloud, frame: Frame) -> tuple[float | None, float | None, int]:
    """Median and std of `(z_class2 - (frame.ground_at + frame.ground_min))` inside `frame.bounds`."""
    if len(points) == 0:
        return None, None, 0
    x0, y0, x1, y1 = frame.bounds
    m = (
        (points.cls == 2)
        & (points.x >= x0) & (points.x < x1)
        & (points.y >= y0) & (points.y < y1)
    )
    n = int(m.sum())
    if n == 0:
        return None, None, 0
    lx, lz = frame.to_local(points.x[m], points.y[m])
    g_frame = frame.ground_at(lx, lz).astype(np.float64) + float(frame.ground_min)
    diff = points.z[m].astype(np.float64) - g_frame
    return round(float(np.median(diff)), 3), round(float(np.std(diff)), 3), n


def build_scene_with_stats(
    region: Region | None,
    frame: Frame,
    points: PointCloud,
    footprints: gpd.GeoDataFrame,
    *,
    bando_points: list[tuple[float, float, dict]] | None = None,
    include_hazards: bool = True,
    seed: int = 0,
    holdout_frac: float = 0.0,
    use_registration: bool = True,
    own: tuple[PointCloud, gpd.GeoDataFrame, Frame] | None = None,
) -> tuple[dict, dict]:
    """Build one spot's scene dict per `docs/scene3d-contract.md` alongside diagnostics.

    `own` (points, footprints, frame): draw only these buildings, from this wider cloud and inside this wider
    frame with the same middle (world.py, where a building belongs to one tile and is drawn whole); `footprints` still says what stands around them."""
    t0 = time.perf_counter()
    roof_points, roof_prints, roof_frame = own or (points, footprints, frame)
    b_stadium, br_stadium, bowls = [], [], []
    near = shapely.intersects(footprints.geometry.values, shapely.box(*frame.bounds)) if "class" in footprints else []
    grounds = [g for g in footprints.geometry.values[near] if stands.is_stadium(g, "stadium")] if len(near) and (near := near & (footprints["class"] == "stadium").to_numpy()).any() else []
    if points.src == "laz" and "class" in roof_prints:
        near = shapely.intersects(roof_prints.geometry.values, shapely.box(*roof_frame.bounds)) & (roof_prints["class"] == "stadium").to_numpy()
        for i in np.flatnonzero(near):
            bowl, rest = stands.bowls_in(roof_prints.geometry.values[i])
            got = [stands.build(g, roof_points, roof_frame) for g in bowl]
            if bowl and all(got):
                bowls.append((i, rest))
                b_stadium += [p for b, _ in got for p in b]
                br_stadium += [p for _, br in got for p in br]
        if bowls:                                 # what else is in the outline is fitted like any building
            left = roof_prints.geometry.copy()
            left.iloc[[i for i, _ in bowls]] = gpd.GeoSeries([r for _, r in bowls], crs=left.crs).values
            roof_prints = roof_prints.set_geometry(left)
            roof_prints = roof_prints[roof_prints.geometry.notna()].reset_index(drop=True)
        if bowls and not own:                      # a spot's view ends at its square
            h = round(frame.half * 100)
            b_stadium = [q for p in b_stadium for q in borders.piece(p, (-h, -h, h, h))]
            br_stadium = [q for p in br_stadium if (q := borders.faces_in(p, (-h, -h, h, h)))]
    buildings, b_stats = fit_scene_buildings(
        roof_prints, roof_points, roof_frame,
        bando_points=bando_points,
        seed=seed,
        holdout_frac=holdout_frac,
        use_registration=use_registration,
    )

    buildings.extend(b_stadium)

    scene: dict = {
        "v": 1,
        "size": int(round(frame.size_m * 100.0)),
        "src": points.src,
        "year": points.year,
        "b": buildings,
    }

    if include_hazards and region is not None:
        # real returns only: the 1 m grid's pseudo-points can't show a wire
        pts = {"x": points.x, "y": points.y, "z": points.z, "cls": points.cls} if points.src == "laz" and len(points) else None
        fill = None
        if pts:
            near = footprints.iloc[footprints.sindex.query(shapely.box(*frame.bounds).buffer(5), predicate="intersects")]
            spans = bridges.build(region, frame, pts)
            if spans:
                scene["br"] = [p for b in spans for p in b.parts]
                b_stats["bridges"] = len(spans)
            fill = LaserFill(pts, frame, near.geometry.values, spans)
        if fill and fill.ok:
            more = [p for p in fill.buildings() if not any(stands.within(p, g, frame, roof_points) for g in grounds)]
            b_stats["unmapped"] = len(fill.found)
            buildings.extend(more)
            scene["blk"] = fill.lumps()
        scene.update(hazards3d.build(region, frame, pts, fill.canopy() if fill and fill.ok else None))
        if pts and spans:
            bridges.clear(scene, spans, frame)
        nottrees.clear(scene)
        for g in grounds:
            stands.sweep(scene, g, frame)
        if "class" in footprints and points.src == "laz":
            box = shapely.box(*frame.bounds)
            around = footprints.iloc[footprints.sindex.query(box.buffer(stands.BEYOND_M + 10))]
            ours = np.array([c == "stadium" and stands.is_stadium(g, "stadium") and stands.round_about(g, box) for g, c in zip(around.geometry, around["class"])], bool)
            if ours.any():
                stands.dress(scene, list(around.geometry[ours]), frame.to_bng, around.geometry[~ours].values)
        t = np.asarray(scene.get("trees") or [], dtype="float64").reshape(-1, 5) / 100
        if len(t):
            x, y = frame.to_bng(t[:, 0], t[:, 1])
            tk = treekind.kinds(region, x, y, (t[:, 2] - t[:, 4]) / np.maximum(0.5, 2 * t[:, 3]))
            if any(tk):
                scene["tk"] = tk

    if br_stadium:
        scene["br"] = scene.get("br", []) + br_stadium
    g_med, g_std, g_n = _ground_offset_stats(points, frame)
    elapsed = time.perf_counter() - t0
    stats = {
        **b_stats,
        "src": points.src,
        "year": points.year,
        "points_total": len(points),
        "ground_offset_median_m": g_med,
        "ground_offset_std_m": g_std,
        "ground_pts": g_n,
        "seconds": round(elapsed, 3),
    }
    return scene, stats


def build_scene(
    region: Region | None,
    frame: Frame,
    points: PointCloud,
    footprints: gpd.GeoDataFrame,
    *,
    bando_points: list[tuple[float, float, dict]] | None = None,
    include_hazards: bool = True,
    seed: int = 0,
) -> dict:
    """Build one spot's scene dict matching `docs/scene3d-contract.md`."""
    scene, _ = build_scene_with_stats(
        region, frame, points, footprints,
        bando_points=bando_points,
        include_hazards=include_hazards,
        seed=seed,
    )
    return scene


def run_region(
    region_key: str,
    *,
    web_dir: Path | None = None,
    out_dir: Path | None = None,
    spot_ids: list[str] | None = None,
    report_path: Path | None = None,
    force: bool = False,
    laz_root: Path | None = None,
    include_hazards: bool = True,
    wait_for_tiles: bool = False,
) -> dict:
    """Build scene JSON files for a region (or subset `--spots`), reading each LAZ tile once.

    A spot that fails is reported under "failed" and doesn't stop the others. `wait_for_tiles`: leave out
    spots with a laser tile not on disk yet ("waiting"), instead of settling for the 1 m grid."""
    region = load_region(region_key)
    wdir = Path(web_dir) if web_dir is not None else (WEB_DATA_DIR / region.key)
    odir = Path(out_dir) if out_dir is not None else (wdir / "scene")
    odir.mkdir(parents=True, exist_ok=True)

    all_specs = discover_previews(wdir)
    if spot_ids:
        missing = [s for s in spot_ids if s not in all_specs]
        if missing:
            raise SystemExit(f"Unknown spot preview ID(s) in {wdir}: {', '.join(missing)}")
        selected = {s: all_specs[s] for s in spot_ids}
    else:
        selected = all_specs

    # Resumable: skip already-written scene files unless --force
    todo: dict[str, PreviewSpec] = {}
    skipped = 0
    for sid, spec in selected.items():
        dst = odir / f"{sid}.json"
        if dst.exists() and not force:
            skipped += 1
            continue
        todo[sid] = spec

    waiting: list[str] = []
    if wait_for_tiles:
        root = laz_dir(laz_root)
        for sid, spec in list(todo.items()):
            h = float(spec.preview["size"]) * float(spec.preview["res"]) / 2 + 6  # as iter_spot_points pads it, plus rounding
            box = (spec.cx - h, spec.cy - h, spec.cx + h, spec.cy + h)
            if not all((root / f"{t}.laz").exists() for t in tiles_for_bounds(box)):
                waiting.append(sid)
                del todo[sid]

    log.info("scene3d %s: %d selected, %d skipped (existing), %d waiting for tiles, %d to build",
             region.key, len(selected), skipped, len(waiting), len(todo))

    if not todo:
        rep = {"region": region.key, "selected": len(selected), "skipped": skipped, "built": 0, "waiting": waiting, "failed": {}, "spots": {}}
        if report_path is not None:
            report_path.parent.mkdir(parents=True, exist_ok=True)
            report_path.write_text(json.dumps(rep, indent=2))
        return rep

    t_start = time.perf_counter()
    # Load Overture footprints once and prime spatial index
    log.info("Loading Overture buildings for %s...", region.key)
    b_gdf = stands.gather(overture.load_layer(region, "buildings"))
    b_gdf = b_gdf[b_gdf.geometry.geom_type.isin(["Polygon", "MultiPolygon"])].reset_index(drop=True)
    _ = b_gdf.sindex
    bando_pts = load_bando_points(wdir)

    failed: dict[str, str] = {}
    frames: dict[str, Frame] = {}
    for sid, spec in todo.items():
        try:
            frames[sid] = Frame.from_preview(spec.png, spec.preview, spec.cx, spec.cy)
        except Exception as e:
            log.exception("%s/%s: unreadable preview", region.key, sid)
            failed[sid] = repr(e)

    # a stadium is made from all of it, also where only a corner shows
    grounds = [g for g in b_gdf.geometry[b_gdf["class"] == "stadium"] if stands.is_stadium(g, "stadium")] if "class" in b_gdf else []
    also = {sid: shapely.union_all(near).buffer(stands.BEYOND_M + 6).bounds for sid, f in frames.items() if (near := [g for g in grounds if g.intersects(shapely.box(*f.bounds))])}
    spot_reports: dict[str, dict] = {}
    for sid, points in iter_spot_points(region, frames, laz_root=laz_root, also=also):
        frame = frames[sid]
        try:
            scene, stats = build_scene_with_stats(
                region, frame, points, b_gdf,
                bando_points=bando_pts,
                include_hazards=include_hazards,
            )
            # NaN or infinity isn't JSON: the browser would refuse the whole file
            raw = json.dumps(scene, separators=(",", ":"), allow_nan=False)
        except Exception as e:
            log.exception("%s/%s: scene failed", region.key, sid)
            failed[sid] = repr(e)
            continue
        dst = odir / f"{sid}.json"
        tmp = odir / f".{sid}.json.tmp"
        tmp.write_text(raw)
        tmp.replace(dst)
        stats["file_bytes"] = len(raw.encode("utf-8"))
        spot_reports[sid] = stats
        log.info(
            "  %-15s blds=%3d meas=%5.1f%% err_med=%s p90=%s types=%s size=%5.1fKB %.2fs",
            sid, stats["buildings"], stats["measured_pct"],
            f"{stats['median_err_cm']}cm" if stats["median_err_cm"] is not None else "-",
            f"{stats['p90_err_cm']}cm" if stats["p90_err_cm"] is not None else "-",
            stats["types"], stats["file_bytes"] / 1024.0, stats["seconds"],
        )

    total_s = round(time.perf_counter() - t_start, 2)
    report = {
        "region": region.key,
        "selected": len(selected),
        "skipped": skipped,
        "built": len(spot_reports),
        "waiting": waiting,
        "failed": failed,
        "total_seconds": total_s,
        "spots": spot_reports,
    }
    if report_path is not None:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, indent=2))
    return report


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Generate per-spot 3D scene JSON files from LiDAR.")
    ap.add_argument("region", help="Region key (e.g. newcastle)")
    ap.add_argument("--web", type=Path, default=None, help="Region web data directory")
    ap.add_argument("--out", type=Path, default=None, help="Output directory for <id>.json files")
    ap.add_argument("--spots", type=str, default=None, help="Comma-separated spot/preview IDs")
    ap.add_argument("--report", type=Path, default=None, help="Write per-spot JSON report here")
    ap.add_argument("--laz-dir", type=Path, default=None, help="Override raw LAZ directory")
    ap.add_argument("--force", action="store_true", help="Rebuild existing scene JSON files")
    ap.add_argument("--no-hazards", action="store_true", help="Do not merge hazards3d output")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    spot_ids = [s.strip() for s in args.spots.split(",") if s.strip()] if args.spots else None
    run_region(
        args.region,
        web_dir=args.web,
        out_dir=args.out,
        spot_ids=spot_ids,
        report_path=args.report,
        force=args.force,
        laz_root=args.laz_dir,
        include_hazards=not args.no_hazards,
    )


if __name__ == "__main__":
    main()
