"""The country around the spots, for the simulator: `web/public/data/<region>/world/` (docs/world-contract.md).

320 m squares on a fixed national grid (tile tx, ty covers BNG tx*320 .. tx*320+320), so neighbours meet and a square
is built once however many spots look at it. What stands in one comes from the spots' own scene builder; ground heights
are metres above sea level on a 5 m grid that includes both edges, so tiles share their edge heights and there are no cracks.

    python -m spotfinder.world newcastle --web <region web dir> --out <dir> [--procs 2] [--reach 1300] [--only tx_ty,...]
"""

from __future__ import annotations

import argparse
import json
import logging
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import shapely
from PIL import Image

from . import roads, scene3d
from . import stands
from .config import Region, bng_to_lonlat, load_region, lonlat_to_bng
from .laz_points import PointCloud, iter_spot_points
from .scene_frame import Frame

log = logging.getLogger(__name__)

TILE = 320
RES = 2                # the land grid scenes are built on
STEP = 5               # ground heights
GN = TILE // STEP + 1
REACH_M = 1300         # how far from a spot's middle the squares go
PAD_M = 45.0           # laser points this far outside: a building is drawn whole by the square its middle is in
FAR_STEP = 80          # hills on the horizon
BUSH_FROM, BUSH_TO = 0.75, 5.0


def key_of(tx: int, ty: int) -> str:
    return f"{tx}_{ty}"


def tiles_near(xy: np.ndarray, reach: float, bbox) -> list[tuple[int, int]]:
    """Squares with any part within `reach` of a point, whole ones inside `bbox` only."""
    x0, y0, x1, y1 = bbox
    out: set[tuple[int, int]] = set()
    k = int(np.ceil(reach / TILE)) + 1
    for x, y in np.asarray(xy, dtype="float64").reshape(-1, 2):
        cx, cy = int(x // TILE), int(y // TILE)
        for tx in range(cx - k, cx + k + 1):
            for ty in range(cy - k, cy + k + 1):
                a, b = tx * TILE, ty * TILE
                if a < x0 or b < y0 or a + TILE > x1 or b + TILE > y1:
                    continue
                dx, dy = max(a - x, 0, x - a - TILE), max(b - y, 0, y - b - TILE)
                if dx * dx + dy * dy <= reach * reach:
                    out.add((tx, ty))
    return sorted(out)


def ground_grid(g, n, size):
    """Match the two triangles per cell in atlas.heightOn."""
    def at(x, z):
        c, r = np.clip((np.array([x, z]) / size + .5) * (n - 1), 0, n - 1.0001)
        j, i = int(c), int(r)
        u, v, k = c - j, r - i, i * n + j
        if u + v > 1:
            k, u, v, step = k + n + 1, 1 - u, 1 - v, -1
        else:
            step = 1
        return (g[k] * (1 - u - v) + g[k + step] * u + g[k + n * step] * v) / 100
    return at


class Heights:
    """Bilinear ground heights from the 5 m model, smoothed as the spots' own ground is."""

    def __init__(self, dtm: np.ndarray, bbox, res: float = 5.0):
        from scipy import ndimage

        bad = ~np.isfinite(dtm)
        self.z = ndimage.uniform_filter(np.where(bad, 0, dtm).astype("float32"), size=(3, 3), mode="nearest")
        self.x0, self.y1, self.res = bbox[0], bbox[3], res

    def at(self, x, y) -> np.ndarray:
        from scipy import ndimage

        c = (np.asarray(x, dtype="float64") - self.x0) / self.res - 0.5
        r = (self.y1 - np.asarray(y, dtype="float64")) / self.res - 0.5
        return ndimage.map_coordinates(self.z, [r, c], order=1, mode="nearest")


def fit_grid(region: Region) -> dict:
    """lon/lat <-> BNG as cubics about the region's middle: centimetres over a region, and the browser needs no grid file."""
    x0, y0, x1, y1 = region.bbox
    gx, gy = np.meshgrid(np.linspace(x0, x1, 25), np.linspace(y0, y1, 25))
    lon, lat = bng_to_lonlat(gx.ravel(), gy.ravel())
    o = [(x0 + x1) / 2, (y0 + y1) / 2, float(np.mean(lon)), float(np.mean(lat))]

    def terms(u, v):
        return np.stack([u ** i * v ** j for i in range(4) for j in range(4 - i)], axis=-1)

    e, n = (gx.ravel() - o[0]) / 1e4, (gy.ravel() - o[1]) / 1e4
    a, b = (np.asarray(lon) - o[2]) * 10, (np.asarray(lat) - o[3]) * 10
    T, L = terms(a, b), terms(e, n)
    fit = lambda A, y: np.linalg.lstsq(A, y, rcond=None)[0].tolist()
    return {"o": o, "e": fit(T, e), "n": fit(T, n), "lon": fit(L, a), "lat": fit(L, b)}


class Builder:
    def __init__(self, region_key: str, web_dir: Path):
        from .context import load_dtm
        from .export import Decks
        from .heights import HeightReader
        from .sources import overture

        self.region = load_region(region_key)
        self.reader = HeightReader(self.region)
        dtm, _ = load_dtm(self.region)
        self.heights = Heights(dtm, self.region.bbox)
        self.decks = Decks(self.region)
        b = stands.gather(overture.load_layer(self.region, "buildings"))
        self.prints = b[b.geometry.geom_type.isin(["Polygon", "MultiPolygon"])].reset_index(drop=True)
        _ = self.prints.sindex
        c = shapely.centroid(self.prints.geometry.values)
        self.owner = np.stack([shapely.get_x(c) // TILE, shapely.get_y(c) // TILE], axis=1).astype("int64")
        self.bowls = [g for g in b.geometry[b["class"] == "stadium"] if stands.is_stadium(g, "stadium")]
        self.bandos = scene3d.load_bando_points(web_dir)
        self.roads = roads.load(self.region)
        self.road_tree = shapely.STRtree(self.roads.geometry.values)

    def frame(self, tx: int, ty: int) -> Frame:
        from .export import land_grids

        x0, y0 = tx * TILE, ty * TILE
        t, h, cls = land_grids(self.reader, x0, y0, TILE, RES, self.decks)
        n = TILE // RES
        xs, ys = x0 + (np.arange(n) + 0.5) * RES, y0 + TILE - (np.arange(n) + 0.5) * RES
        g = self.heights.at(*np.meshgrid(xs, ys))
        return Frame(x0 + TILE / 2, y0 + TILE / 2, float(TILE), float(RES), 0.0, g.astype("float32"), h.astype("float32"), cls)

    def own(self, tx: int, ty: int):
        """The buildings drawn by this square: whole, however far they reach out of it."""
        return self.prints[(self.owner[:, 0] == tx) & (self.owner[:, 1] == ty)].reset_index(drop=True)

    def roof_frame(self, frame: Frame, own) -> Frame:
        """The square's frame, made wide enough for its buildings. Ground only."""
        out = overhang(frame, own)
        if out <= 0:
            return frame
        n = (TILE + 2 * int(np.ceil(out / 10) * 10)) // RES
        at = (np.arange(n) + 0.5 - n / 2) * RES
        g = self.heights.at(*np.meshgrid(frame.cx + at, frame.cy - at)).astype("float32")
        return Frame(frame.cx, frame.cy, float(n * RES), float(RES), 0.0, g, np.zeros_like(g), np.zeros(g.shape, "uint8"))

    def tile(self, tx: int, ty: int, frame: Frame, wide: PointCloud) -> dict:
        x0, y0, x1, y1 = frame.bounds
        own = self.own(tx, ty)
        m = (wide.x >= x0 - 5) & (wide.x < x1 + 5) & (wide.y >= y0 - 5) & (wide.y < y1 + 5)
        near = PointCloud(x=wide.x[m], y=wide.y[m], z=wide.z[m], cls=wide.cls[m], src=wide.src, year=wide.year)
        scene, _ = scene3d.build_scene_with_stats(self.region, frame, near, self.prints, bando_points=self.bandos,
                                                  own=(wide, own, self.roof_frame(frame, own)))
        xs = x0 + np.arange(GN) * STEP
        ys = y1 - np.arange(GN) * STEP
        out = {**scene, "v": 1, "t": [tx, ty],
               "g": np.round(self.heights.at(*np.meshgrid(xs, ys)) * 100).astype("int64").ravel().tolist()}
        # The published triangles replace the preview grid under the feet.
        ground = ground_grid(out["g"], GN, TILE)
        for t in (out.get("power") or {}).get("towers", []):
            y = round(100 * ground(t["x"] / 100, t["z"] / 100))
            shift = t["y"] - y
            t["y"] = y
            t["h"] += shift
            for arm in t.get("arms", []):
                arm[0] += shift
        out["rd"] = roads.square(self.roads, self.road_tree, tx, ty, float(TILE))
        if up := roads.square(self.roads, self.road_tree, tx, ty, float(TILE), deck=True):
            out["bd"] = up
        out.pop("ground", None)
        lumps = {(int(np.floor((a / 100 + TILE / 2) / RES)), int(np.floor((b / 100 + TILE / 2) / RES)))
                 for a, b in np.asarray(scene.get("blk") or [], dtype="float64").reshape(-1, 3)[:, :2]}
        i, j = np.nonzero(np.isin(frame.cls, (0, 3)) & (frame.height >= BUSH_FROM) & (frame.height < BUSH_TO))
        out["bush"] = [int(v) for a, b in zip(i, j) if (int(b), int(a)) not in lumps
                       for v in (b, a, round(float(frame.height[a, b]) * 10))]
        for g in self.bowls:                     # nothing grows in a stadium
            if g.intersects(shapely.box(*frame.bounds)):
                stands.sweep(out, g, frame)
        out["water"] = runs(frame.cls == 1)          # waterside.py puts in what decks and crowns hide
        return out


def overhang(frame: Frame, own) -> float:
    """Metres the buildings reach out of the square."""
    if not len(own):
        return 0.0
    x0, y0, x1, y1 = own.total_bounds
    b = frame.bounds
    return float(max(b[0] - x0, b[1] - y0, x1 - b[2], y1 - b[3]))


def runs(mask: np.ndarray) -> list[int]:
    """[row, first column, columns, ...] of a mask."""
    out: list[int] = []
    for r in np.nonzero(mask.any(axis=1))[0]:
        d = np.diff(np.concatenate([[0], mask[r].astype("int8"), [0]]))
        for a, b in zip(np.nonzero(d == 1)[0], np.nonzero(d == -1)[0]):
            out += [int(r), int(a), int(b - a)]
    return out


def write_far(b: Builder, out: Path) -> dict:
    """Hills to the horizon: heights every 80 m over the region, 16 bits in red and green, 0.1 m steps from `min`."""
    x0, y0, x1, y1 = b.region.bbox
    xs, ys = np.arange(x0, x1 + 1, FAR_STEP), np.arange(y1, y0 - 1, -FAR_STEP)
    z = b.heights.at(*np.meshgrid(xs, ys))
    lo = float(np.floor(z.min()))
    v = np.clip(np.round((z - lo) * 10), 0, 65535).astype("uint16")
    Image.fromarray(np.stack([v >> 8, v & 255, np.zeros_like(v)], -1).astype("uint8"), "RGB").save(out / "far.png", optimize=True)
    return {"file": "far.png", "x0": x0, "y1": y1, "step": FAR_STEP, "min": lo, "w": len(xs), "h": len(ys)}


_B: Builder | None = None


def _start(region_key, web):
    global _B
    logging.basicConfig(level=logging.WARNING)
    _B = Builder(region_key, Path(web))


def _job(tiles, out):
    frames = {key_of(*t): _B.frame(*t) for t in tiles}
    done, failed = [], {}
    also = {key_of(*t): tuple(o.buffer(stands.BEYOND_M + 6).total_bounds) for t in tiles if len(o := _B.own(*t))}
    for k, pts in iter_spot_points(_B.region, frames, pad_m=PAD_M, also=also):
        try:
            raw = json.dumps(_B.tile(*map(int, k.split("_")), frames[k], pts), separators=(",", ":"), allow_nan=False)
            tmp = Path(out) / f".{k}.tmp"
            tmp.write_text(raw)
            tmp.replace(Path(out) / f"{k}.json")
            done.append(k)
        except Exception as e:  # one bad square is a hole in the view, not a lost night
            log.exception("%s", k)
            failed[k] = repr(e)
    return done, failed


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("region")
    ap.add_argument("--web", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--procs", type=int, default=2)  # 2-3 GB each
    ap.add_argument("--reach", type=float, default=REACH_M)
    ap.add_argument("--only", default="")
    a = ap.parse_args(argv)
    a.out.mkdir(parents=True, exist_ok=True)
    region = load_region(a.region)
    spots = np.array([(s.cx, s.cy) for s in scene3d.discover_previews(a.web).values()])
    want = [tuple(map(int, k.split("_"))) for k in a.only.split(",") if k] or tiles_near(spots, a.reach, region.bbox)
    todo = [t for t in want if not (a.out / f"{key_of(*t)}.json").exists()]
    groups = defaultdict(list)
    for t in todo:  # one laser tile (5 km) at a time, in blocks small enough to share out
        groups[t[0] * TILE // 5000, t[1] * TILE // 5000, t[0] // 8].append(t)
    print(f"{len(want)} squares, {len(todo)} to build, {len(groups)} jobs", flush=True)
    failed = {}
    with ProcessPoolExecutor(a.procs, initializer=_start, initargs=(a.region, str(a.web))) as ex:
        jobs = [ex.submit(_job, g, str(a.out)) for g in sorted(groups.values(), key=len, reverse=True)]
        n = 0
        for f in as_completed(jobs):
            d, bad = f.result()
            n += len(d)
            failed.update(bad)
            print(f"{n}/{len(todo)} failed {len(failed)}", flush=True)
    b = Builder(a.region, a.web)
    have = sorted(k.stem for k in a.out.glob("[0-9]*_*.json"))
    index = {"v": 1, "size": TILE, "gn": GN, "bng": fit_grid(region), "far": write_far(b, a.out), "tiles": have}
    (a.out / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    print("DONE", len(have), "squares; failed:", failed, flush=True)


if __name__ == "__main__":
    main()
