"""The scorer's laser rasters for a US region, streamed from the USGS 3DEP public point clouds (EPT on AWS, no key).

Only what's needed is fetched: the octree nodes over the region, down to `depth` levels (each level halves the
spacing between points). Nodes are kept as they come (LAZ) in SPOTFINDER_EPT_DIR, so a second pass or the 3D
scenes of single spots don't download them again. Heights go through the same encode() as England's.

    python -m spotfinder.sources.us_laser <region> --survey CO_DRCOG_1_2020 CO_DRCOG_2_2020 [--depth 9] [--workers 2]
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
import threading
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from pathlib import Path

import laspy
import numpy as np
import rasterio
import requests
from pyproj import Transformer
from rasterio.transform import from_origin
from rasterio.windows import Window

from ..config import DATA_DIR, Region, load_region
from .lidar_points import DROP, encode
from .lidar_wcs import NODATA_U8

log = logging.getLogger(__name__)

BUCKET = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public"
EPT_DIR = Path(os.environ.get("SPOTFINDER_EPT_DIR") or DATA_DIR / "ept")
TILE = 2500     # m, one job
PAD = 90        # m read round a tile, so the ground carried under a wood or a roof is the same on both sides of a seam
FETCHERS = 32   # parallel downloads per job: many small files from the other side of the ocean
NAMES = {"ndsm": "lidar_ndsm_1m.tif", "porosity": "lidar_porosity_1m.tif", "dtm2": "lidar_dtm_2m.tif"}


_local = threading.local()


def _get(url: str, tries: int = 5) -> bytes:
    if not hasattr(_local, "http"):
        _local.http = requests.Session()     # keeps the connection open: most of a small file's time is setting one up
    for i in range(tries):
        try:
            r = _local.http.get(url, timeout=60)
            if r.status_code == 200 and len(r.content) == int(r.headers.get("content-length", len(r.content))):
                return r.content
            err = f"HTTP {r.status_code}"
        except requests.RequestException as e:
            err = repr(e)
        time.sleep(2 ** i)
    raise RuntimeError(f"{url}: {err}")


def _cached(rel: str) -> Path:
    p = EPT_DIR / rel
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f"{p.name}.{os.getpid()}.part")
        tmp.write_bytes(_get(f"{BUCKET}/{rel}"))
        tmp.replace(p)
    return p


class Survey:
    def __init__(self, name: str):
        self.name = name
        self.ept = json.loads(_cached(f"{name}/ept.json").read_text())
        if self.ept["dataType"] != "laszip" or str(self.ept["srs"].get("horizontal")) != "3857":
            raise ValueError(f"{name}: only LAZ in web mercator is read here")

    def node_box(self, d: int, x: int, y: int) -> tuple[float, float, float, float]:
        b = self.ept["bounds"]
        s = (b[3] - b[0]) / 2 ** d
        return b[0] + x * s, b[1] + y * s, b[0] + (x + 1) * s, b[1] + (y + 1) * s

    def nodes(self, box, depth: int) -> list[str]:
        """Keys (D-X-Y-Z) of the filled nodes over a web mercator box, down to `depth`."""
        out: list[str] = []

        def walk(root: str) -> None:
            for key, n in json.loads(_cached(f"{self.name}/ept-hierarchy/{root}.json").read_text()).items():
                d, x, y, _ = map(int, key.split("-"))
                if d > depth:
                    continue
                w, s, e, nn = self.node_box(d, x, y)
                if w >= box[2] or e <= box[0] or s >= box[3] or nn <= box[1]:
                    continue
                if n == -1 and key != root:
                    walk(key)
                elif n > 0:
                    out.append(key)
        walk("0-0-0-0")
        return sorted(set(out))


def mercator_box(bounds, crs: str) -> tuple[float, float, float, float]:
    t = Transformer.from_crs(crs, "EPSG:3857", always_xy=True)
    x0, y0, x1, y1 = bounds
    k = np.linspace(0, 1, 9)
    ex = np.concatenate([x0 + k * (x1 - x0)] * 2 + [np.full(9, x0), np.full(9, x1)])
    ey = np.concatenate([np.full(9, y0), np.full(9, y1)] + [y0 + k * (y1 - y0)] * 2)
    mx, my = t.transform(ex, ey)
    return mx.min(), my.min(), mx.max(), my.max()


_pools: dict[int, ThreadPoolExecutor] = {}


def _pool() -> ThreadPoolExecutor:
    """One per process, so the open connections are used again for the next tile."""
    return _pools.setdefault(os.getpid(), ThreadPoolExecutor(FETCHERS))


def points(survey: Survey, bounds, crs: str, depth: int):
    """Chunks (x, y, z, return number, number of returns, class) inside `bounds`, in the region's metres."""
    keys = survey.nodes(mercator_box(bounds, crs), depth)
    back = Transformer.from_crs("EPSG:3857", crs, always_xy=True)
    x0, y0, x1, y1 = bounds
    ok_cls = np.ones(256, bool)
    ok_cls[list(DROP)] = False
    for f in [_pool().submit(_cached, f"{survey.name}/ept-data/{k}.laz") for k in keys]:
        p = laspy.read(f.result())
        cls = np.asarray(p.classification)
        keep = ok_cls[cls]
        for flag in ("withheld", "overlap"):
            if flag in p.point_format.dimension_names:
                keep &= np.asarray(p[flag]) == 0
        if not keep.any():
            continue
        x, y = back.transform(np.asarray(p.x)[keep], np.asarray(p.y)[keep])
        inside = (x >= x0) & (x < x1) & (y > y0) & (y <= y1)
        if inside.any():
            yield (x[inside], y[inside], np.asarray(p.z)[keep][inside], np.asarray(p.return_number)[keep][inside],
                   np.asarray(p.number_of_returns)[keep][inside], cls[keep][inside])


def _batches(chunks, size: int = 6_000_000):
    """The nodes are small and many: counting onto the grid costs the same for 10,000 points as for millions."""
    held, n = [], 0
    for c in chunks:
        held.append(c)
        n += len(c[0])
        if n >= size:
            yield tuple(np.concatenate(v) for v in zip(*held))
            held, n = [], 0
    if held:
        yield tuple(np.concatenate(v) for v in zip(*held))


def grids(surveys: list[Survey], bounds, crs: str, depth: int):
    """(first, last, ground, points per m2): float32 at 1 m, row 0 = north. Same meaning as lidar_points.grids; where
    surveys overlap the first one listed wins, cell by cell, so two flights years apart are never averaged."""
    x0, y0, x1, y1 = bounds
    w, h = int(round(x1 - x0)), int(round(y1 - y0))
    out, total = None, 0
    for s in surveys:
        acc = [np.zeros(w * h) for _ in range(3)]
        cnt = [np.zeros(w * h, "uint32") for _ in range(3)]
        for x, y, z, rn, nr, cls in _batches(points(s, bounds, crs, depth)):
            c = (np.ceil(y1 - y).astype("int64") - 1).clip(0, h - 1) * w + np.floor(x - x0).astype("int64").clip(0, w - 1)
            total += len(c)
            for q, m in enumerate((rn <= 1, rn >= nr, cls == 2)):
                acc[q] += np.bincount(c[m], weights=z[m], minlength=w * h)
                cnt[q] += np.bincount(c[m], minlength=w * h).astype("uint32")
        with np.errstate(invalid="ignore", divide="ignore"):
            g = [np.where(k > 0, a / k, np.nan).astype("float32").reshape(h, w) for a, k in zip(acc, cnt)]
        if out is None:
            out, have = g, np.isfinite(g[0]) | np.isfinite(g[1])
        else:
            from scipy import ndimage

            free = ~ndimage.binary_closing(np.pad(have, 6), iterations=5)[6:-6, 6:-6]   # not in the first survey's pinholes
            out = [np.where(free, b, a) for a, b in zip(out, g)]
            have |= free & (np.isfinite(g[0]) | np.isfinite(g[1]))
    return (*out, total / (w * h))


def _job(args):
    names, bounds, crs, depth = args
    x0, y0, x1, y1 = bounds
    big = (x0 - PAD, y0 - PAD, x1 + PAD, y1 + PAD)
    first, last, ground, dens = grids([Survey(n) for n in names], big, crs, depth)
    layers = encode(first, last, ground)
    return bounds, {k: v[PAD // r:-(PAD // r), PAD // r:-(PAD // r)] for k, v in layers.items() for r in [2 if k == "dtm2" else 1]}, dens


def build(region: Region, surveys: list[str], depth: int = 9, workers: int = 2) -> dict:
    xmin, ymin, xmax, ymax = region.bbox
    done_dir = region.cache_dir / "laser-tiles"
    done_dir.mkdir(exist_ok=True)
    jobs = [(x, y, min(x + TILE, xmax), min(y + TILE, ymax)) for y in range(ymin, ymax, TILE) for x in range(xmin, xmax, TILE)]
    name = lambda b: done_dir / f"{b[0]}-{b[1]}-d{depth}.npz"
    todo = [b for b in jobs if not name(b).exists()]
    t0 = time.time()
    with ProcessPoolExecutor(workers) as ex:
        for i, f in enumerate(as_completed([ex.submit(_job, (surveys, b, region.crs, depth)) for b in todo]), 1):
            b, layers, dens = f.result()
            tmp = name(b).with_suffix(".tmp.npz")
            np.savez_compressed(tmp, density=dens, **layers)
            tmp.replace(name(b))
            log.info("%d/%d %s %.1f points/m2, %.0f s", i, len(todo), b[:2], dens, time.time() - t0)
    dens = []
    for layer, fn in NAMES.items():
        r = 2 if layer == "dtm2" else 1
        opt = dict(dtype="float32", nodata=math.nan, predictor=3) if r == 2 else dict(dtype="uint8", nodata=NODATA_U8)
        tmp = region.cache_dir / f".{fn}.tmp"
        with rasterio.open(tmp, "w", driver="GTiff", count=1, crs=region.crs, width=region.width // r, height=region.height // r,
                           tiled=True, blockxsize=512, blockysize=512, compress="deflate", bigtiff="if_safer",
                           transform=from_origin(xmin, ymax, r, r), **opt) as d:
            for b in jobs:
                with np.load(name(b)) as z:
                    a = z[layer]
                    dens.append(float(z["density"]))
                d.write(a, 1, window=Window((b[0] - xmin) // r, (ymax - b[3]) // r, a.shape[1], a.shape[0]))
        tmp.replace(region.cache_dir / fn)
    info = {"surveys": surveys, "depth": depth, "tiles": len(jobs), "points_m2": round(float(np.mean(dens)), 2)}
    (region.cache_dir / "laser.json").write_text(json.dumps(info))
    return info


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("--survey", nargs="+", required=True, help="first one wins where they overlap")
    ap.add_argument("--depth", type=int, default=9)
    ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    log.info("done: %s", build(load_region(a.region), a.survey, a.depth, a.workers))
