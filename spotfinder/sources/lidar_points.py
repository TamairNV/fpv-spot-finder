"""Height grids from the EA's raw laser points, for ground the WCS squares were never fetched for.

`lidar_wcs` asks the EA for finished 1 m grids, one 1 km square at a time; for England that was only done for
towns in the north and the Midlands. The raw points (`laz-england`, 5 km LAZ tiles) cover nearly everything, so
the same three layers are made from them here, in the same encodings (see lidar_wcs.encode):

- first: mean of the first returns in the 1 m cell; last: of the last returns; ground: of the ground returns.
  Mean, not highest: against the EA's own grids (Leeds, Durham) the highest hit reads 0.2-0.5 m too tall, the mean
  has no bias (r 0.98-0.99), and the scoring's thresholds were set on the EA's grids
- cells no pulse landed in are filled from their neighbours (GAP_M); the ground is carried under roofs and
  trees from around them (GROUND_GAP_M), and what is still empty but near ground (water) counts as bare ground;
  further out (the sea) stays no-data.

    python -m spotfinder.sources.lidar_points tile SX4555 --laz <dir> --out <dir>
    python -m spotfinder.sources.lidar_points region gsw84 --tiles <dir>     # writes the three region rasters
"""

from __future__ import annotations

import argparse
import logging
import os
from pathlib import Path

import laspy
import numpy as np
import rasterio
from rasterio.fill import fillnodata
from rasterio.transform import from_origin
from rasterio.windows import Window

from ..config import BNG, load_region
from .lidar_laz import TILE_M, bng_to_os_tile, os_tile_bounds
from .lidar_wcs import NODATA_U8

log = logging.getLogger(__name__)

GAP_M = 2          # empty 1 m cells this close to a hit take its value
GROUND_GAP_M = 80  # how far the ground is carried under a building or a dense wood
LAYERS = ("ndsm", "porosity", "dtm2")
DROP = (7, 12, 18)  # noise and overlap


def grids(path: Path, bounds: tuple[float, float, float, float], chunk: int = 4_000_000):
    """(first, last, ground) for one tile: float32 (n, n) at 1 m, row 0 = north, NaN = nothing hit."""
    x0, y0, x1, y1 = bounds
    n = int(round(x1 - x0))
    s = [np.zeros(n * n, "float64") for _ in range(3)]
    k = [np.zeros(n * n, "uint32") for _ in range(3)]
    ok_cls = np.ones(256, bool)
    ok_cls[list(DROP)] = False
    with laspy.open(path) as r:
        dims = set(r.header.point_format.dimension_names)
        for p in r.chunk_iterator(chunk):
            cls = np.asarray(p.classification)
            keep = ok_cls[cls]
            for flag in ("withheld", "overlap"):
                if flag in dims:
                    keep &= np.asarray(p[flag]) == 0
            i = np.floor(np.asarray(p.x) - x0).astype("int32")
            j = np.ceil(y1 - np.asarray(p.y)).astype("int32") - 1
            keep &= (i >= 0) & (i < n) & (j >= 0) & (j < n)
            c = (j[keep].astype("int64") * n + i[keep])
            z = np.asarray(p.z)[keep].astype("float32")
            rn, nr, cls = np.asarray(p.return_number)[keep], np.asarray(p.number_of_returns)[keep], cls[keep]
            for q, m in enumerate((rn <= 1, rn >= nr, cls == 2)):
                s[q] += np.bincount(c[m], weights=z[m], minlength=n * n)
                k[q] += np.bincount(c[m], minlength=n * n).astype("uint32")
    with np.errstate(invalid="ignore", divide="ignore"):
        return tuple(np.where(b > 0, a / b, np.nan).astype("float32").reshape(n, n) for a, b in zip(s, k))


def _fill(a: np.ndarray, dist: int) -> np.ndarray:
    ok = np.isfinite(a)
    if ok.all() or not ok.any():
        return a
    out = fillnodata(np.where(ok, a, -9999).astype("float32"), mask=ok.astype("uint8"),
                     max_search_distance=dist, smoothing_iterations=0)
    return np.where(out <= -9998, np.nan, out).astype("float32")


def encode(first: np.ndarray, last: np.ndarray, ground: np.ndarray) -> dict[str, np.ndarray]:
    """The three layers the scorer reads."""
    first, last = _fill(first, GAP_M), _fill(last, GAP_M)
    ground = _fill(ground, GROUND_GAP_M)
    first = np.where(np.isfinite(first), first, ground)
    last = np.where(np.isfinite(last), last, ground)
    h, p = first - ground, first - last
    n = first.shape[0]

    def u8(v):
        with np.errstate(invalid="ignore"):
            return np.where(np.isfinite(v), np.round(np.clip(v, 0, 63.5) * 4), NODATA_U8).astype("uint8")

    q = ground.reshape(n // 2, 2, n // 2, 2)
    k = np.isfinite(q).sum(axis=(1, 3))
    with np.errstate(invalid="ignore", divide="ignore"):
        dtm2 = np.where(k > 0, np.nansum(q, axis=(1, 3)) / k, np.nan)
    # 2 cm steps: finer than the survey, and half the file
    return {"ndsm": u8(h), "porosity": u8(p), "dtm2": (np.round(dtm2 * 50) / 50).astype("float32")}


def tile_file(out: Path, tile: str, layer: str) -> Path:
    return out / f"{tile}_{layer}.tif"


def make_tile(tile: str, laz: Path, out: Path) -> bool:
    """Write the three layers of a 5 km tile. False if there's no laser tile."""
    src = laz / f"{tile}.laz"
    if not src.exists():
        return False
    b = os_tile_bounds(tile, TILE_M)
    out.mkdir(parents=True, exist_ok=True)
    for name, a in encode(*grids(src, b)).items():
        res = 2 if name == "dtm2" else 1
        opt = dict(dtype="float32", nodata=float("nan"), predictor=3) if name == "dtm2" else dict(dtype="uint8", nodata=NODATA_U8)
        dst = tile_file(out, tile, name)
        tmp = dst.with_suffix(f".{os.getpid()}.tmp")
        with rasterio.open(tmp, "w", driver="GTiff", count=1, crs=BNG, width=a.shape[1], height=a.shape[0], tiled=True,
                           blockxsize=512, blockysize=512, compress="deflate", transform=from_origin(b[0], b[3], res, res), **opt) as d:
            d.write(a, 1)
        os.replace(tmp, dst)
    return True


def region_tile_ids(bbox) -> list[str]:
    x0, y0, x1, y1 = (int(v) for v in bbox)
    return [bng_to_os_tile(x, y, TILE_M) for y in range(y0 // TILE_M * TILE_M, y1, TILE_M) for x in range(x0 // TILE_M * TILE_M, x1, TILE_M)]


def assemble(region, tiles: Path, dst: Path, under: Path | None = None) -> dict:
    """Stitch tiles into the region's three rasters. `under`: a folder with existing rasters (from the WCS), whose
    values win where they have any, so ground that was scored on them doesn't move."""
    xmin, ymin, xmax, ymax = (int(v) for v in region.bbox)
    names = {"ndsm": "lidar_ndsm_1m.tif", "porosity": "lidar_porosity_1m.tif", "dtm2": "lidar_dtm_2m.tif"}
    dst.mkdir(parents=True, exist_ok=True)
    have = 0
    for layer, fn in names.items():
        res = 2 if layer == "dtm2" else 1
        w, h = (xmax - xmin) // res, (ymax - ymin) // res
        opt = dict(dtype="float32", nodata=float("nan"), predictor=3) if res == 2 else dict(dtype="uint8", nodata=NODATA_U8)
        old = rasterio.open(under / fn) if under and (under / fn).exists() else None
        tmp = dst / f".{fn}.tmp"
        with rasterio.open(tmp, "w", driver="GTiff", count=1, crs=BNG, width=w, height=h, tiled=True, blockxsize=512, blockysize=512,
                           compress="deflate", sparse_ok=True, bigtiff="if_safer", transform=from_origin(xmin, ymax, res, res), **opt) as d:
            for t in region_tile_ids(region.bbox):
                bx0, by0, bx1, by1 = (int(v) for v in os_tile_bounds(t, TILE_M))
                cx0, cy0, cx1, cy1 = max(bx0, xmin), max(by0, ymin), min(bx1, xmax), min(by1, ymax)
                win = Window((cx0 - xmin) // res, (ymax - cy1) // res, (cx1 - cx0) // res, (cy1 - cy0) // res)
                f = tile_file(tiles, t, layer)
                a = None
                if f.exists():
                    with rasterio.open(f) as s:
                        a = s.read(1, window=Window((cx0 - bx0) // res, (by1 - cy1) // res, win.width, win.height))
                    have += layer == "ndsm"
                if old is not None:
                    o = old.read(1, window=win)
                    no = np.isnan(o) if res == 2 else o == NODATA_U8
                    if not no.all():
                        a = o if a is None else np.where(no, a, o)
                if a is not None:
                    d.write(a, 1, window=win)
        if old is not None:
            old.close()
        os.replace(tmp, dst / fn)
    log.info("%s: %d laser tiles in", region.key, have)
    return {"tiles": have, **{k: dst / v for k, v in names.items()}}


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("tile"); t.add_argument("tile"); t.add_argument("--laz", type=Path, required=True); t.add_argument("--out", type=Path, required=True)
    r = sub.add_parser("region"); r.add_argument("region"); r.add_argument("--tiles", type=Path, required=True)
    r.add_argument("--dst", type=Path, required=True); r.add_argument("--under", type=Path)
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    if a.cmd == "tile":
        print(make_tile(a.tile, a.laz, a.out))
    else:
        print(assemble(load_region(a.region), a.tiles, a.dst, a.under))


if __name__ == "__main__":
    main()
