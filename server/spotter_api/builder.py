"""Build a spot: one place, anywhere inside a processed region, made into a full spot for all three drones.

A built spot is scored by the same code, weights and frozen scale as the published ones: the whole region
is scored once (spotfinder.pipeline.score_region, no ratings beyond the repo's own) and kept on disk as
plain arrays (data/builds/_regions/<region>/), and a build reads its cell from them. The card (title,
stats, reasons, rules, take-off, line, cine shot) comes from spotfinder.export.spot_feature, the very
function that writes the published cards, and the 3D preview from export.write_preview. So a listed spot
built again gives the same score and the same card.

What it can't share with the ranking: the spot isn't moved onto a nearby landmark, isn't picked against
its neighbours and gets no rank. A place that wouldn't be listed says why in properties.built_notes.

Council drone rules (spotfinder/council_rules.geojson) are added to the rules flags as the published data
has them (scripts/patch_council_flags.py): they label the spot, they don't change its score.

Region data: data/pipeline/{cache,out}/<region> must hold what's in NEEDS (scripts/copy_builder_data.sh
copies it from the run that made the published data). Without it the region isn't offered.
"""
import hashlib
import json
import logging
import math
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np

log = logging.getLogger("spotter.builder")

STEPS = ["Reading the laser scan", "Finding trees, walls and gaps", "Checking the rules", "Scoring it",
         "Planning a line"]

# what a region needs on this machine before builds are offered there
NEEDS = {
    "cache": ("chm_1m.tif", "bld_dm_1m.tif", "water_1m.tif", "ways_1m.tif", "land_1m.tif", "dtm_5m.tif",
              "osm_areas.parquet", "osm_lines.parquet", "osm_nodes.parquet"),
    "out": ("cells.npz", "cells_meta.json", "gaps.parquet", "lone.parquet"),
}
LISTED_WITHIN_M = 150

class Outside(ValueError):
    """The place isn't inside a region this machine can build in."""


_lock = threading.RLock()  # one build at a time per process: rasterio handles and caches aren't shared
_scores: dict[str, "Scores"] = {}
_contexts: dict[str, object] = {}
_listed: dict[tuple[str, str], tuple[float, list]] = {}


def _pipeline_dir() -> Path:
    from spotfinder import config
    return config.DATA_DIR


def _web_dir() -> Path:
    return Path(os.environ.get("SPOTTER_WEB_DATA", "/data/web_data"))


def _cache_root() -> Path:
    return Path(os.environ.get("SPOTTER_DATA", "/data")) / "builds" / "_regions"


def _has_data(key: str) -> bool:
    # (not region.cache_dir / out_dir: those make the folder)
    base = _pipeline_dir()
    return all((base / part / key / f).exists() for part, files in NEEDS.items() for f in files)


def ready_regions() -> list[dict]:
    """Regions this machine can build in: [{key, name, bbox_lonlat: [w, s, e, n]}]."""
    from spotfinder.config import load_regions

    out = []
    for key, reg in load_regions().items():
        if _has_data(key):
            w, s, e, n = reg.lonlat_bbox()
            out.append({"key": key, "name": reg.name, "bbox_lonlat": [round(w, 5), round(s, 5), round(e, 5), round(n, 5)]})
    return out


def cell_for(key: str, lat: float, lon: float) -> tuple[int, int] | None:
    """The region grid cell under a point, or None outside the region's box."""
    from spotfinder import export
    from spotfinder.config import load_regions, lonlat_to_bng

    reg = load_regions()[key]
    x, y = lonlat_to_bng(lon, lat)
    xmin, ymin, xmax, ymax = reg.bbox
    if not (xmin <= x < xmax and ymin <= y < ymax):
        return None
    return export.cell_of(reg, (x, y))


def region_for(lat: float, lon: float) -> str | None:
    """The processed region that owns a point (seams.owner: hand-made before grid, then nearest centre), or None."""
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    from spotfinder import seams
    from spotfinder.config import load_regions, lonlat_to_bng

    all_regions = load_regions()
    hand = set(load_regions(grid=False))
    ready = [all_regions[r["key"]] for r in ready_regions() if r["key"] in all_regions]
    if not ready:
        return None
    x, y = lonlat_to_bng(lon, lat)
    got = seams.owner(x, y, ready, all_regions, hand)
    return got.key if got is not None else None


def _metres(lat1, lon1, lat2, lon2) -> float:
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return 6371000 * math.radians(math.hypot((lon2 - lon1) * k, lat2 - lat1))


def near_listed(region: str, drone: str, lat: float, lon: float, within_m: float = LISTED_WITHIN_M) -> dict | None:
    """The nearest published spot for this drone within `within_m`, as {region, id, drone}, or None."""
    path = _web_dir() / region / f"spots_{drone}.geojson"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    got = _listed.get((region, drone))
    if got is None or got[0] != mtime:
        feats = json.loads(path.read_text()).get("features", [])
        pts = [(f["geometry"]["coordinates"][1], f["geometry"]["coordinates"][0], f["properties"]["id"]) for f in feats
               if f.get("geometry") and f.get("properties", {}).get("id")]
        got = _listed[(region, drone)] = (mtime, pts)
    best = min(((_metres(lat, lon, a, b), sid) for a, b, sid in got[1]), default=None)
    if best is None or best[0] > within_m:
        return None
    return {"region": region, "id": best[1], "drone": drone}


# ---- the region's scores, kept on disk


def _fingerprint(key: str) -> str:
    """Changes when anything that moves a score changes: the cells, the frozen scale, seeds, ratings, code."""
    from spotfinder import config, derived, pipeline, scoring

    h = hashlib.sha256()
    out = _pipeline_dir() / "out" / key
    for f in ("cells.npz", "gaps.parquet"):
        st = (out / f).stat()
        h.update(f"{f}:{st.st_size}:{st.st_mtime_ns};".encode())
    for p in (config.CONFIG_DIR / "score_scale.json", config.CONFIG_DIR / "seeds.toml",
              config.CONFIG_DIR / "ratings" / f"{key}.json", Path(scoring.__file__), Path(pipeline.__file__),
              Path(derived.__file__)):
        h.update(p.read_bytes() if p.exists() else b"-")
    return h.hexdigest()[:16]


class Scores:
    """A region's scored cells, read from plain .npy files (memory-mapped, so a build reads only its window)."""

    def __init__(self, key: str, folder: Path):
        self.key, self.dir = key, folder
        info = json.loads((folder / "info.json").read_text())
        self.info = info
        load = lambda name: np.load(folder / f"{name}.npy", mmap_mode="r")
        self.cells = {k: load(f"cells.{k}") for k in info["cells"]}
        self.council = load("council")
        # the rules flags as the published cards show them: council drone rules added (a label, not a score)
        self.flags = np.asarray(self.cells["flags"], dtype="int64") | np.asarray(self.council, dtype="int64")
        self.park_grid = load("park_grid")
        self.park_names = [(n, None) for n in info["park_names"]]
        self.results = {}
        for drone, d in info["drones"].items():
            res = {k: load(f"{drone}.{k}") for k in ("final", "rule_rank", "eligible")}
            res["comps"] = {k: load(f"{drone}.comp.{k}") for k in d["comps"]}
            res["sim"] = load(f"{drone}.sim") if d["has_sim"] else None
            res["top"], res["taste"] = d["top"], d["taste"]
            res["park_spots"] = set()
            self.results[drone] = res


def _make_scores(key: str, folder: Path, fp: str) -> None:
    """Score the whole region once (about 10 s, 1 GB) and save the arrays a build reads."""
    from spotfinder import legal, scoring
    from spotfinder.config import load_regions
    from spotfinder.context import K
    from spotfinder.pipeline import score_region
    from spotfinder.sources import osm

    t = time.time()
    reg = load_regions()[key]
    cells, results, _meta, park_grid, park_list = score_region(reg, pick=False)
    tmp = folder.with_name(f".{folder.name}-{os.getpid()}")
    for left in folder.parent.glob(f".{folder.name}-*"):  # half-written by a process that was killed
        shutil.rmtree(left, ignore_errors=True)
    for left in folder.parent.glob(f".old-{folder.name}-*"):
        shutil.rmtree(left, ignore_errors=True)
    tmp.mkdir(parents=True)
    try:
        save = lambda name, a: np.save(tmp / f"{name}.npy", np.ascontiguousarray(a))
        for k, a in cells.items():
            save(f"cells.{k}", a)
        info = {"fingerprint": fp, "made": time.time(), "cells": sorted(cells), "park_names": [p[0] for p in park_list],
                "drones": {}}
        for drone, res in results.items():
            for k in ("final", "rule_rank", "eligible"):
                save(f"{drone}.{k}", res[k])
            for k, a in res["comps"].items():
                save(f"{drone}.comp.{k}", a)
            if res["sim"] is not None:
                save(f"{drone}.sim", res["sim"])
            info["drones"][drone] = {"comps": sorted(res["comps"]), "has_sim": res["sim"] is not None,
                                     "top": float(res["top"]), "taste": float(res["taste"])}
        save("park_grid", park_grid)
        # Council drone rules on the cell grid, as scripts/patch_council_flags.py adds them to the published data.
        shape_, transform = legal.grid(reg)
        areas = osm.extract(reg)["areas"]
        areas = areas[areas.geom_type.isin(["Polygon", "MultiPolygon"])]
        fine = legal.council_flags(areas, shape_, transform)
        H, W = shape_[0] // K, shape_[1] // K
        council = np.bitwise_or.reduce(np.bitwise_or.reduce(fine[:H * K, :W * K].reshape(H, K, W, K), axis=3), axis=1)
        save("council", council.astype("int64"))
        (tmp / "info.json").write_text(json.dumps(info))
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    old = folder.with_name(f".old-{folder.name}-{os.getpid()}")
    if folder.exists():
        folder.rename(old)
    tmp.rename(folder)
    shutil.rmtree(old, ignore_errors=True)
    del cells, results
    log.info("scored %s for builds in %.1f s (%s)", key, time.time() - t, scoring.SCORING_VERSION)


def scores(key: str) -> Scores:
    with _lock:
        fp = _fingerprint(key)
        got = _scores.get(key)
        if got is not None and got.info["fingerprint"] == fp:
            return got
        folder = _cache_root() / key
        info = folder / "info.json"
        if not (info.exists() and json.loads(info.read_text()).get("fingerprint") == fp):
            _make_scores(key, folder, fp)
        got = _scores[key] = Scores(key, folder)
        return got


def _context(key: str):
    """Names, ground, gaps, heights for the region (about 10 s to open, then kept)."""
    from spotfinder import export
    from spotfinder.config import load_regions

    with _lock:
        if key not in _contexts:
            while _contexts:  # one region open at a time: they're big
                _contexts.pop(next(iter(_contexts)))
            _contexts[key] = export.SpotContext(load_regions()[key])
        return _contexts[key]


# ---- one build


def _notes(s: Scores, drone: str, r: int, c: int) -> list[str]:
    """Why this place wouldn't be listed, in plain words (empty when it would be)."""
    from spotfinder import legal, scoring

    cells, res = s.cells, s.results[drone]
    notes = []
    if (float(cells["water_frac"][r, c]) - float(cells["beach_frac"][r, c])) >= 0.6 or float(cells["elev"][r, c]) <= -2:
        notes.append("Mostly water: nowhere to take off or land here")
    if float(cells["a1_frac"][r, c]) < 0.9:
        notes.append("Inside a flight restriction zone (airport, prison or similar): you need permission to fly here")
    R = scoring.PROFILES[drone].radius_cells + 2
    win = cells["flags"][max(r - R, 0): r + R + 1, max(c - R, 0): c + R + 1].astype("int64")
    if (win & (legal.FLAG_MILITARY | legal.FLAG_DANGER_AREA)).any():
        notes.append("MOD land or a danger area reaches this spot: no flying")
    if "inst_frac" in cells and float(cells["inst_frac"][r, c]) >= scoring.INSTITUTION_MAX:
        notes.append("School, hospital or prison grounds: never a place to fly")
    final = float(res["final"][r, c])
    if final < scoring.MIN_LIST:
        notes.append(f"Scores {round(100 * final)}, below the {round(100 * scoring.MIN_LIST)} we list: little here "
                     "for this drone")
    if not notes and not bool(res["eligible"][r, c]):
        notes.append("Not a place we would list")
    return notes


def build(region: str, lat: float, lon: float, out_dir: Path, on_step: Callable[[int], None] = lambda i: None) -> dict:
    """Build the spot at (lat, lon) for every drone. Writes out_dir/preview.png and returns
    {name, r, c, spots: {drone: {feature, detail, model}}}. The build id is out_dir's name (e.g. "b12")."""
    from spotfinder import export, scoring
    from spotfinder.config import bng_to_lonlat, load_regions

    bid = out_dir.name
    times = {}
    with _lock:
        rc = cell_for(region, lat, lon)
        if rc is None or not _has_data(region):
            raise Outside("outside")
        r, c = rc
        reg = load_regions()[region]
        x, y = export.cell_center(reg, r, c)
        clon, clat = bng_to_lonlat(x, y)

        # 0: the heights round the place, as the 3D preview
        on_step(0)
        t = time.time()
        ctx = _context(region)
        out_dir.mkdir(parents=True, exist_ok=True)
        tmp = out_dir / f".{os.getpid()}-preview.png"
        try:
            pm = export.write_preview(ctx.reader, ctx.dtm, reg, x, y, tmp, decks=ctx.decks)
            export._flush_pngs()
            tmp.replace(out_dir / "preview.png")
        finally:
            tmp.unlink(missing_ok=True)
        preview = {"file": f"api/builds/{bid}/preview.png", **pm, "center": [round(clon, 6), round(clat, 6)],
                   "bng": [x, y]}
        times["scan"] = time.time() - t

        # 1: the scored cells (made once per region), trees, walls and gaps in the window
        on_step(1)
        t = time.time()
        s = scores(region)
        H, W = s.results[next(iter(s.results))]["final"].shape
        if not (0 <= r < H and 0 <= c < W):
            raise Outside("outside")
        times["features"] = time.time() - t

        # 2: rules: what keeps a place off the list (the flags, council rules included, are in Scores)
        on_step(2)
        t = time.time()
        notes = {drone: _notes(s, drone, r, c) for drone in scoring.PROFILES}
        times["rules"] = time.time() - t

        # 3: scores, worked out for the whole region in step 1: the cell's, with the reasons behind them
        on_step(3)
        t = time.time()
        cells = {**s.cells, "flags": s.flags}
        scored = {drone: round(100 * float(s.results[drone]["final"][r, c])) for drone in scoring.PROFILES}
        times["score"] = time.time() - t

        # 4: the card, take-off, line (and cine shot) for each drone
        on_step(4)
        t = time.time()
        spots, name = {}, ""
        for drone in scoring.PROFILES:
            feat = export.spot_feature(ctx, drone, s.results[drone], cells, r, c, 0, True, preview,
                                       (s.park_grid, s.park_names))
            p = feat["properties"]
            detail = {k: v for k in export.DETAIL_KEYS if (v := p.pop(k, None)) is not None}
            model = {"preview": dict(preview), "line": detail.get("line")}
            if detail.get("lines"):
                model["lines"] = detail["lines"]
            p["id"], p["rank"], p["built"] = bid, None, True
            p["listed"] = not notes[drone]
            p["built_notes"] = notes[drone]
            name = name or p["title"]
            spots[drone] = {"feature": feat, "detail": detail, "model": model}
        times["line"] = time.time() - t
    log.info("built %s %s at %d-%d (%s): %s", bid, region, r, c, scored,
             ", ".join(f"{k} {v:.2f} s" for k, v in times.items()))
    return {"name": name, "r": r, "c": c, "spots": spots, "times": {k: round(v, 2) for k, v in times.items()}}



def serve(build_fn: Callable | None = None) -> None:
    """The builder process (see buildworker.ChildBuilder): one JSON request per line on stdin,
    {job, region, lat, lon, out_dir}; answers on its stdout with {"job", "step": i} lines, then
    {"job", "ok": result} or {"job", "error": text} (kind "outside" for a place outside the region).
    Exits when stdin closes. Answers go on a private copy of fd 1, and fd 1 itself is pointed at stderr,
    so anything else printed, by Python or by C libraries such as GDAL, can't get mixed into them."""
    import sys

    build_fn = build_fn or build
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(name)s %(message)s")
    sys.stdout.flush()
    out = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr

    for line in sys.stdin:
        job = None

        def say(msg: dict) -> None:
            out.write(json.dumps({"job": job, **msg}, separators=(",", ":")) + "\n")
            out.flush()

        try:
            req = json.loads(line)
            job = req.get("job")
            res = build_fn(req["region"], float(req["lat"]), float(req["lon"]), Path(req["out_dir"]),
                           lambda i: say({"step": i}))
            say({"ok": res})
        except Outside as e:
            say({"error": str(e), "kind": "outside"})
        except Exception as e:  # reported to the worker, which logs it and marks the build failed
            log.exception("build failed")
            say({"error": f"{type(e).__name__}: {e}"[:500]})


if __name__ == "__main__":
    import sys

    if sys.argv[1:] == ["serve"]:
        serve()
