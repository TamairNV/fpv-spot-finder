"""Read 1 m height tiles: EA LiDAR where we have it, tree-height model + building guesses elsewhere."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window
from scipy import ndimage

from .config import Region

LIDAR_DIRS = [Path("/mnt/project-files/fpv-data")]  # shared folder the fetch job writes to
VOM_FILE = "lidar_vom_1m.tif"  # EA Vegetation Object Model on the region grid (sources/lidar_vom.py)
VOM_MIN = 2.5  # the VOM only keeps vegetation this tall, so below it, it can't tell a hedge from a fence
VOM_GROW = 1   # px: the VOM's crowns sit a little inside the nDSM's, so their fringe stays tree


@dataclass
class Tile:
    x0: int          # BNG of the top-left corner of the array (incl. margin)
    y1: int
    ohm: np.ndarray  # object height above ground, m (trees, buildings, anything)
    trees: np.ndarray
    bldh: np.ndarray
    bld: np.ndarray  # building footprint mask
    water: np.ndarray
    ways: np.ndarray  # 1 road, 2 path, 3 rail
    porosity: np.ndarray | None  # first - last return, m (LiDAR only)
    lidar: np.ndarray  # mask of pixels that came from LiDAR
    land: np.ndarray | None = None  # homes and gardens, car parks, viaduct decks (rasterize.*_CODE)
    over_water: np.ndarray | None = None  # what LiDAR sees over water (trees hanging over a river), m; 0 elsewhere
    # Off-footprint things >= VOM_MIN tall that the VOM says aren't vegetation (walls, vans, sheds, poles,
    # unmapped buildings), m; 0 elsewhere. Still obstacles (in ohm), just not trees. None without a VOM.
    other: np.ndarray | None = None
    vom: np.ndarray | None = None  # mask of pixels the VOM covers


def vom_path(region: Region) -> Path | None:
    for base in [region.cache_dir, *[d / region.key for d in LIDAR_DIRS]]:
        if (base / VOM_FILE).exists():
            return base / VOM_FILE
    return None


def lidar_paths(region: Region) -> dict[str, Path] | None:
    names = {"ndsm": "lidar_ndsm_1m.tif", "porosity": "lidar_porosity_1m.tif"}
    for base in [region.cache_dir, *[d / region.key for d in LIDAR_DIRS]]:
        found = {k: base / v for k, v in names.items()}
        if found["ndsm"].exists():
            return {k: p for k, p in found.items() if p.exists()}
    return None


class HeightReader:
    """Opens the region rasters once per process and cuts tiles out of them."""

    def __init__(self, region: Region, use_lidar: bool = True):
        self.region = region
        c = region.cache_dir
        self.ds = {
            "chm": rasterio.open(c / "chm_1m.tif"),
            "bld": rasterio.open(c / "bld_dm_1m.tif"),
            "water": rasterio.open(c / "water_1m.tif"),
            "ways": rasterio.open(c / "ways_1m.tif"),
        }
        if (c / "land_1m.tif").exists():
            self.ds["land"] = rasterio.open(c / "land_1m.tif")
        lp = lidar_paths(region) if use_lidar else None
        self.has_lidar = lp is not None
        if lp:
            self.ds["ndsm"] = rasterio.open(lp["ndsm"])
            if "porosity" in lp:
                self.ds["porosity"] = rasterio.open(lp["porosity"])
        vp = vom_path(region) if use_lidar else None
        if vp:
            self.ds["vom"] = rasterio.open(vp)

        # Neighbouring regions' rasters, for the margin of a tile on the region's edge (seams.py): opened
        # on first use, (region, {key: dataset or None}).
        self._nbs = None
        self._use_lidar = use_lidar

    _FILES = {"chm": "chm_1m.tif", "bld": "bld_dm_1m.tif", "water": "water_1m.tif", "ways": "ways_1m.tif",
              "land": "land_1m.tif", "vom": VOM_FILE}

    def _neighbour_ds(self, nb: Region, cache: dict, key: str):
        if key not in cache:
            from . import config

            path = None
            if not (config.DATA_DIR / "cache" / nb.key).is_dir():  # never prepared here (and don't create it)
                pass
            elif key in ("ndsm", "porosity"):
                lp = lidar_paths(nb) if self._use_lidar else None
                path = lp.get(key) if lp else None
            else:
                path = nb.cache_dir / self._FILES[key]
            cache[key] = rasterio.open(path) if path is not None and path.exists() else None
        return cache[key]

    def _read(self, key: str, win: Window, fill) -> np.ndarray:
        a = self.ds[key].read(1, window=win, boundless=True, fill_value=fill)
        xmin, ymin, xmax, ymax = self.region.bbox
        c0, r0 = int(win.col_off), int(win.row_off)
        c1, r1 = c0 + int(win.width), r0 + int(win.height)
        if c0 >= 0 and r0 >= 0 and c1 <= xmax - xmin and r1 <= ymax - ymin:
            return a
        # A tile on the region's edge: its margin reaches over the seam, so read that from whichever
        # neighbouring regions have their rasters here, instead of leaving it empty.
        if self._nbs is None:
            from .config import load_regions

            pad = 200
            self._nbs = [(r, {}) for r in load_regions().values()
                         if r.key != self.region.key and r.bbox[0] < xmax + pad and r.bbox[2] > xmin - pad
                         and r.bbox[1] < ymax + pad and r.bbox[3] > ymin - pad]
        cols = np.arange(c0, c1)
        rows = np.arange(r0, r1)
        outside = ~(((rows >= 0) & (rows < ymax - ymin))[:, None] & ((cols >= 0) & (cols < xmax - xmin))[None, :])
        for nb, cache in self._nbs:
            if not outside.any():
                break
            ds = self._neighbour_ds(nb, cache, key)
            if ds is None:
                continue
            dc, dr = nb.bbox[0] - xmin, ymax - nb.bbox[3]  # the neighbour's top-left in our pixels
            inside_nb = (((rows >= dr) & (rows < dr + nb.height))[:, None]
                         & ((cols >= dc) & (cols < dc + nb.width))[None, :])
            take = outside & inside_nb
            if take.any():
                b = ds.read(1, window=Window(c0 - dc, r0 - dr, win.width, win.height), boundless=True, fill_value=fill)
                a = np.where(take, b, a)
                outside &= ~take
        return a

    def tile(self, x0: int, y0: int, size: int, margin: int) -> Tile:
        """Tile whose core is [x0, x0+size) x [y0, y0+size) in BNG, padded by `margin` metres."""
        xmin, _, _, ymax = self.region.bbox
        col = x0 - margin - xmin
        row = ymax - (y0 + size + margin)
        n = size + 2 * margin
        win = Window(col, row, n, n)
        chm = self._read("chm", win, 0).astype("float32")
        bldh = self._read("bld", win, 0).astype("float32") / 10.0
        water = self._read("water", win, 0) > 0
        ways = self._read("ways", win, 0)
        bld = bldh > 0
        trees = np.where(bld | water, 0.0, chm).astype("float32")
        porosity = None
        over_water = None
        other = None
        vom_ok = None
        lidar = np.zeros_like(bld)
        if "vom" in self.ds:
            v = self._read("vom", win, 255)
            vom_ok = v != 255
            vomh = v.astype("float32") / 4.0
            # Where the 1 m nDSM doesn't reach, trees came from the smooth canopy model: use the VOM's real
            # LiDAR vegetation instead, keeping only the model's low stuff (the VOM drops anything < VOM_MIN).
            vt = np.where(vomh > 0, vomh, np.minimum(chm, VOM_MIN - 0.01))
            trees = np.where(vom_ok & ~(bld | water), vt, trees).astype("float32")
        if self.has_lidar:
            nd = self._read("ndsm", win, 255)
            lidar = nd != 255
            h = nd.astype("float32") / 4.0
            # LiDAR knows the real heights: trees/walls/anything off-footprint, and roofs on footprints.
            trees = np.where(lidar, np.where(bld | water, 0.0, h), trees)
            if vom_ok is not None:
                # The nDSM can't tell a tree from a wall, a van or a shed outside the building outlines; the
                # VOM can. Those keep their height as obstacles but stop counting as trees.
                veg = vomh > 0
                if VOM_GROW:
                    veg = ndimage.binary_dilation(veg, structure=np.ones((3, 3), bool), iterations=VOM_GROW)
                hard = lidar & vom_ok & ~bld & ~water & (h >= VOM_MIN) & ~veg
                other = np.where(hard, h, 0.0).astype("float32")
                trees = np.where(hard, 0.0, trees).astype("float32")
            over_water = np.where(lidar & water, h, 0.0).astype("float32")
            roof = np.where(lidar & bld, h, bldh)
            # A footprint LiDAR sees as flat ground is probably demolished (or not built when flown).
            bldh = np.where(lidar & bld & (h < 1.5), 0.0, roof)
            bld = bldh > 0
            if "porosity" in self.ds:
                p = self._read("porosity", win, 255)
                porosity = np.where(p == 255, np.nan, p.astype("float32") / 4.0)
        ohm = np.maximum(trees, bldh) if other is None else np.maximum(np.maximum(trees, bldh), other)
        land = self._read("land", win, 0) if "land" in self.ds else None
        return Tile(x0=x0 - margin, y1=y0 + size + margin, ohm=ohm, trees=trees, bldh=bldh, bld=bld,
                    water=water, ways=ways, porosity=porosity, lidar=lidar, land=land, over_water=over_water,
                    other=other, vom=vom_ok)
