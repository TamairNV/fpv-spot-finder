"""EA National LIDAR Programme Vegetation Object Model (VOM): which tall things are vegetation, and how tall.

The VOM is an EA product built from the NLP point clouds plus OS mapping and Sentinel-2: a 1 m raster of
vegetation height above ground (m) with buildings and other man-made objects removed, 0 where there is no
vegetation, and only vegetation 2.5 m or taller kept. Open Government Licence v3, all of England, same
public tile service as the point clouds (no key):

    POST https://environment.data.gov.uk/tiles/collections/survey/search          (discovery)
    GET  https://environment.data.gov.uk/tiles/collections/survey/national_lidar_programme_vom/{year}/1/{tile}

Each 5 km OS tile is a zip with `VOM_<tile>_P_<survey>_<start>_<end>.tif` (float32, EPSG:27700) and a
hillshade `VOM_HS_...tif` we skip. ~12 MB of raster per tile against ~220 MB of LAZ.

A survey block can stop part-way through a tile, so a tile is filled newest year first and older years
fill only what is still empty. Tiles are cached encoded like the WCS nDSM (uint8, height x 4, 255 = no
data) in `tile_dir/<tile>.tif` with a `<tile>.json` sidecar, then stitched into the region raster
`<cache_dir>/lidar_vom_1m.tif` on the region's 1 m grid, which `heights.py` reads.
"""

from __future__ import annotations

import io
import json
import logging
import os
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin
from rasterio.windows import Window

from ..config import BNG, DATA_DIR, Region
from .lidar_laz import (TILE_M, _make_session, _request_with_backoff, discover_tile_candidates,
                        os_tile_bounds, region_squares, squares_to_tiles)

log = logging.getLogger(__name__)

VOM_PRODUCT = "national_lidar_programme_vom"
NODATA_U8 = 255
MAX_YEARS = 4  # survey years tried per tile before giving up on its remaining holes
REGION_FILE = "lidar_vom_1m.tif"


def default_tile_dir() -> Path:
    return Path(os.environ.get("SPOTFINDER_VOM_DIR") or DATA_DIR / "vom_tiles")


def encode(h: np.ndarray) -> np.ndarray:
    """float32 m (NaN = no data) -> uint8 quarter metres, 255 = no data (heights capped at 63.5 m)."""
    out = np.full(h.shape, NODATA_U8, np.uint8)
    ok = np.isfinite(h)
    out[ok] = np.clip(np.rint(h[ok] * 4.0), 0, 254).astype(np.uint8)
    return out


def decode(a: np.ndarray) -> np.ndarray:
    return np.where(a == NODATA_U8, np.nan, a.astype("float32") / 4.0).astype("float32")


def read_zip(content: bytes, tile_id: str) -> np.ndarray | None:
    """The VOM raster of one downloaded zip as a 5000 x 5000 float32 array on the tile's own grid
    (NaN = no data), or None if the zip holds no VOM raster for this tile."""
    x0, y0, _, y1 = os_tile_bounds(tile_id)
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        names = [n for n in z.namelist() if Path(n).name.upper().startswith(f"VOM_{tile_id}_")
                 and n.lower().endswith((".tif", ".tiff"))]
        if not names:
            return None
        data = z.read(names[0])
    out = np.full((TILE_M, TILE_M), np.nan, np.float32)
    with rasterio.MemoryFile(data) as mf, mf.open() as src:
        a = src.read(1).astype("float32")
        nd = src.nodata
        if nd is not None:
            a[a == nd] = np.nan
        a[(a < 0) | (a > 200)] = np.nan  # float32-min no-data and any junk
        if abs(src.res[0] - 1) > 1e-6 or abs(src.res[1] - 1) > 1e-6:
            raise ValueError(f"{tile_id}: VOM resolution {src.res}, expected 1 m")
        # Place by the raster's own origin (EA origins carry float noise like 425000.00000000093).
        col = int(round(src.bounds.left - x0))
        row = int(round(y1 - src.bounds.top))
    r0, c0 = max(row, 0), max(col, 0)
    r1, c1 = min(row + a.shape[0], TILE_M), min(col + a.shape[1], TILE_M)
    if r1 > r0 and c1 > c0:
        out[r0:r1, c0:c1] = a[r0 - row:r1 - row, c0 - col:c1 - col]
    return out


def tile_path(tile_dir: Path, tile_id: str) -> Path:
    return tile_dir / f"{tile_id}.tif"


def fetch_tile(session, tile_id: str, tile_dir: Path, overwrite: bool = False) -> str:
    """Download (or reuse) one 5 km VOM tile. Returns ok / cached / missing / error."""
    path = tile_path(tile_dir, tile_id)
    side = tile_dir / f"{tile_id}.json"
    if not overwrite and side.exists():
        meta = json.loads(side.read_text())
        if meta.get("status") == "missing" or path.exists():
            return "cached"
    x0, y0, _, _ = os_tile_bounds(tile_id)
    t0 = time.time()
    try:
        cands = discover_tile_candidates(session, x0, y0, product=VOM_PRODUCT)
    except (RuntimeError, ValueError) as e:
        log.warning("VOM %s: discovery failed: %s", tile_id, e)
        return "error"
    years: dict[str, str] = {}
    h = None
    failed = False  # a download that never got through (429s, timeouts): don't cache the tile as missing
    for rec in cands[:MAX_YEARS]:
        try:
            r = _request_with_backoff(session, "GET", rec.uri, tries=7, timeout=300)
        except RuntimeError as e:
            log.warning("VOM %s %s: %s", tile_id, rec.year, e)
            failed = True
            continue
        if r.status_code != 200 or not r.content[:2] == b"PK":
            failed = failed or r.status_code != 404
            continue
        try:
            a = read_zip(r.content, tile_id)
        except (zipfile.BadZipFile, ValueError, rasterio.errors.RasterioError) as e:
            log.warning("VOM %s %s: unreadable zip: %s", tile_id, rec.year, e)
            continue
        if a is None:
            continue
        if h is None:
            h = a
        else:
            hole = np.isnan(h)
            h[hole] = a[hole]
        years[rec.year] = rec.uri
        if not np.isnan(h).any():
            break
    meta = {"tile_id": tile_id, "product": VOM_PRODUCT, "years": sorted(years, reverse=True),
            "fetched": time.strftime("%Y-%m-%dT%H:%M:%S"), "elapsed_s": round(time.time() - t0, 1)}
    tile_dir.mkdir(parents=True, exist_ok=True)
    if h is None and failed:
        return "error"  # try again next run
    if h is None:
        meta["status"] = "missing"
        side.write_text(json.dumps(meta, indent=1))
        return "missing"
    meta["status"] = "ok"
    meta["valid_frac"] = round(float(np.isfinite(h).mean()), 4)
    meta["veg_frac"] = round(float((np.nan_to_num(h) > 0).mean()), 4)
    tmp = path.with_suffix(".tif.part")
    with rasterio.open(tmp, "w", driver="GTiff", width=TILE_M, height=TILE_M, count=1, dtype="uint8",
                       nodata=NODATA_U8, crs=BNG, transform=from_origin(x0, y0 + TILE_M, 1, 1),
                       tiled=True, blockxsize=512, blockysize=512, compress="deflate") as dst:
        dst.write(encode(h), 1)
    os.replace(tmp, path)
    side.write_text(json.dumps(meta, indent=1))
    return "ok"


def region_tile_ids(region: Region) -> list[str]:
    return [t for t, _ in squares_to_tiles(region_squares(region))]


def assemble(region: Region, tile_dir: Path) -> Path:
    """Stitch the cached 5 km tiles into the region's 1 m VOM raster (missing tiles stay no-data)."""
    xmin, ymin, xmax, ymax = region.bbox
    w, h = xmax - xmin, ymax - ymin
    out = region.cache_dir / REGION_FILE
    tmp = out.with_suffix(".tif.part")
    n = 0
    with rasterio.open(tmp, "w", driver="GTiff", width=w, height=h, count=1, dtype="uint8", nodata=NODATA_U8,
                       crs=BNG, transform=from_origin(xmin, ymax, 1, 1), tiled=True, blockxsize=512,
                       blockysize=512, compress="deflate", sparse_ok=True, bigtiff="if_safer") as dst:
        for tid in region_tile_ids(region):
            p = tile_path(tile_dir, tid)
            if not p.exists():
                continue
            tx0, ty0, tx1, ty1 = os_tile_bounds(tid)
            ix0, iy0, ix1, iy1 = max(tx0, xmin), max(ty0, ymin), min(tx1, xmax), min(ty1, ymax)
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            with rasterio.open(p) as src:
                a = src.read(1, window=Window(ix0 - tx0, ty1 - iy1, ix1 - ix0, iy1 - iy0))
            dst.write(a, 1, window=Window(ix0 - xmin, ymax - iy1, ix1 - ix0, iy1 - iy0))
            n += 1
    os.replace(tmp, out)
    log.info("VOM: stitched %d tiles into %s", n, out)
    return out


def fetch_region(region: Region, tile_dir: Path | None = None, workers: int = 4,
                 overwrite: bool = False) -> Path:
    tile_dir = tile_dir or default_tile_dir()
    ids = region_tile_ids(region)
    log.info("VOM %s: %d tiles of 5 km -> %s", region.key, len(ids), tile_dir)
    counts: dict[str, int] = {}
    session = _make_session()
    with ThreadPoolExecutor(max_workers=max(1, min(workers, 2))) as pool:  # the EA answers 429 above ~2
        futs = {pool.submit(fetch_tile, session, t, tile_dir, overwrite): t for t in ids}
        for f in as_completed(futs):
            s = f.result()
            counts[s] = counts.get(s, 0) + 1
            if s in ("missing", "error"):
                log.info("VOM %s: %s", futs[f], s)
    log.info("VOM %s: %s", region.key, ", ".join(f"{v} {k}" for k, v in sorted(counts.items())))
    return assemble(region, tile_dir)
