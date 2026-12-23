"""What the funnel knows about each 1 km square. Level 1 is maps only, level 2 adds rough heights.

The ranking is learned in England and used elsewhere, so every number here must come from a source that covers both
(OSM, Overture, AWS terrain tiles, Meta/WRI canopy heights) through this one piece of code. No EA LiDAR, no VOM.
Arrays are (rows, cols) of 1 km squares, row 0 in the north."""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import numpy as np
import rasterio
import shapely
from rasterio import features as rfeatures
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from scipy import ndimage
from shapely.geometry import box

from .. import bandos, context
from ..config import Region
from ..sources import canopy, osm, overture, terrain
from . import publicland
from .areas import BLOCK, block_shape, in_us, load

RES = 20            # m, working grid for map features and terrain
N = BLOCK // RES    # pixels per square
FAR = 5000.0        # distances stop counting here
CHM_RES = 10        # m, canopy heights averaged to this
TREE_M = 3.0        # a 10 m pixel this tall on average is trees

ROAD_MINOR = ["residential", "service", "unclassified", "living_street", "tertiary", "secondary", "primary", "trunk"]
ROAD_BUSY = ["motorway", "trunk", "primary"]
PATHS = ["footway", "path", "cycleway", "bridleway", "track", "pedestrian", "steps"]
BIG_WATER = ["river", "canal", "lake", "reservoir", "ocean", "lagoon", "bay"]


def blocks(a: np.ndarray, fn, n: int = N) -> np.ndarray:
    h, w = a.shape
    return fn(a.reshape(h // n, n, w // n, n), axis=(1, 3))


def _polys(g: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    return g[g.geom_type.isin(["Polygon", "MultiPolygon"])]


def _tagged(g: gpd.GeoDataFrame, test) -> gpd.GeoDataFrame:
    return g[np.array([bool(test(t)) for t in g["tags"]], dtype=bool)]


def _geoms(*parts) -> list:
    return [x for p in parts for x in (p.geometry if hasattr(p, "geometry") else p) if x is not None and not x.is_empty]


class _Grid:
    """Burns shapes onto the area's 20 m grid, padded so a river just over the edge still counts."""

    PAD = 1000

    def __init__(self, region: Region):
        xmin, ymin, xmax, ymax = region.bbox
        p = self.PAD
        self.shape = ((ymax - ymin + 2 * p) // RES, (xmax - xmin + 2 * p) // RES)
        self.transform = from_origin(xmin - p, ymax + p, RES, RES)
        self.box = box(xmin - p, ymin - p, xmax + p, ymax + p)

    def _crop(self, a: np.ndarray) -> np.ndarray:
        k = self.PAD // RES
        return a[k:-k, k:-k]

    def burn(self, geoms: list, touched: bool) -> np.ndarray:
        if not geoms:
            return np.zeros(self.shape, dtype="uint8")
        return rfeatures.rasterize(geoms, out_shape=self.shape, transform=self.transform, all_touched=touched, dtype="uint8")

    def dist(self, geoms: list) -> np.ndarray:
        """log(1 + metres) to the nearest one from the closest part of each square."""
        m = self.burn(geoms, True).astype(bool)
        d = ndimage.distance_transform_edt(~m) * RES if m.any() else np.full(self.shape, FAR)
        return np.log1p(np.minimum(blocks(self._crop(d), np.min), FAR)).astype("float32")

    def frac(self, geoms: list) -> np.ndarray:
        return blocks(self._crop(self.burn(geoms, False)).astype("float32"), np.mean)

    def cover(self, geoms: list) -> np.ndarray:
        """Share of 20 m pixels a line runs through: how much path or road there is."""
        return blocks(self._crop(self.burn(geoms, True)).astype("float32"), np.mean)


def land_features(region: Region, shapes: dict[str, list]) -> dict[str, np.ndarray]:
    """US land by what its manager says about drones, as shares of each square (publicland.layers). A ban wins,
    then "open", so the three never add up to more than the square."""
    g = _Grid(region)
    banned = g.burn(shapes["banned"], False).astype(bool)
    open_ = g.burn(shapes["open"], False).astype(bool) & ~banned
    unknown = g.burn(shapes["unknown"], False).astype(bool) & ~banned & ~open_
    return {k: blocks(g._crop(v).astype("float32"), np.mean) for k, v in (("banned", banned), ("open", open_), ("unknown", unknown))}


def _count(points: gpd.GeoSeries, region: Region, weights=None) -> np.ndarray:
    xmin, ymin, xmax, ymax = region.bbox
    h, w = block_shape(region)
    c, r = (points.x.to_numpy() - xmin) // BLOCK, (ymax - points.y.to_numpy()) // BLOCK
    ok = (c >= 0) & (c < w) & (r >= 0) & (r < h)
    out = np.zeros((h, w), dtype="float32")
    np.add.at(out, (r[ok].astype(int), c[ok].astype(int)), 1.0 if weights is None else np.asarray(weights, "float32")[ok])
    return out


def always_keep(region: Region, o: dict) -> np.ndarray:
    """Squares no ranking may drop: a known ruin, a viaduct or a famous bridge. Not every bridge over water:
    around Denver that alone was 18% of all squares."""
    g = _Grid(region)
    ruins = _ruins(_polys(o["areas"]))
    famous = _tagged(o["lines"], osm.famous_bridge)
    return g.dist(_geoms(ruins, _tagged(o["lines"], osm.is_viaduct), famous[famous.length >= context.FAMOUS_BRIDGE_M])) == 0


def _ruins(areas: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    r = _tagged(areas, lambda t: bandos.is_bando(t) and not bandos.heritage(t))
    return r[r.geometry.area >= bandos.MIN_AREA]


def big_bridges(segments: gpd.GeoDataFrame, lines: gpd.GeoDataFrame, water: list) -> list:
    """Bridges worth flying as far as the map can tell: a viaduct, a famous one, or a long one over water."""
    seg = segments[segments["is_bridge"].fillna(False).astype(bool)]
    seg = seg[seg.length >= context.BRIDGE_SPAN_M]
    over = shapely.STRtree(water).query(seg.geometry.values, predicate="dwithin", distance=30)[0] if water else []
    seg = seg[np.isin(np.arange(len(seg)), over)]
    famous = _tagged(lines, osm.famous_bridge)
    return _geoms(seg, _tagged(lines, osm.is_viaduct), famous[famous.length >= context.FAMOUS_BRIDGE_M])


def map_features(region: Region, o: dict, layers: dict) -> dict[str, np.ndarray]:
    """Level 1. `o` = osm.extract(region); `layers` = Overture water, land, segments, places, buildings."""
    g = _Grid(region)
    areas, lines, nodes = _polys(o["areas"]), o["lines"], o["nodes"]
    w, land, seg = layers["water"], layers["land"], layers["segments"]
    big = _polys(w)
    big = big[big["class"].isin(BIG_WATER) | (big.geometry.area >= 3000)]
    rivers = _tagged(lines, lambda t: t.get("waterway") in {"river", "canal"})
    water = _geoms(big, rivers)
    road = seg[seg["subtype"] == "road"]
    paths = _geoms(road[road["class"].isin(PATHS)])
    minor = _geoms(road[road["class"].isin(ROAD_MINOR)])
    busy = _geoms(road[road["class"].isin(ROAD_BUSY)])
    landmark = lambda t: (t.get("man_made") in context.LANDMARK_MAN_MADE or t.get("historic") in context.LANDMARK_HISTORIC
                          or t.get("tourism") in {"viewpoint", "attraction"})
    beaches = _geoms(_tagged(areas, lambda t: t.get("natural") in context.BEACH_NATURAL))
    landmass = land[land["class"].isin(["land", "island"])].geometry.intersection(g.box).union_all()
    sea = [] if landmass.is_empty else _geoms([g.box.difference(landmass)])
    institution = _geoms(_tagged(areas, osm.is_institution))
    public = _geoms(_tagged(areas, lambda t: context.is_public(t) and not osm.is_institution(t)))
    places = layers["places"]
    places = places[places["operating_status"].fillna("open") != "permanently_closed"]
    weight = [context.place_weight(k, c) for k, c in zip(places["basic_category"], places["confidence"])]
    b = layers["buildings"]
    return {
        "dist_water": g.dist(water),
        "dist_bridge": g.dist(big_bridges(seg, lines, water)),
        "dist_footbridge": g.dist(_geoms(_tagged(lines, lambda t: t.get("bridge") not in (None, "no")))),
        "dist_ruin": g.dist(_geoms(_ruins(areas))),
        "dist_beach": g.dist([x for x in beaches if x.area >= context.BEACH_MIN_M2]),
        "dist_sea": g.dist(sea),
        "dist_cliff": g.dist(_geoms(_tagged(lines, lambda t: t.get("natural") == "cliff"),
                                    _tagged(areas, lambda t: t.get("natural") in {"cliff", "bare_rock", "scree"}))),
        "dist_quarry": g.dist(_geoms(_tagged(areas, lambda t: t.get("landuse") == "quarry"))),
        "dist_landmark": g.dist(_geoms(_tagged(nodes, landmark), _tagged(areas, landmark))),
        "dist_hazard": g.dist(_geoms(_tagged(lines, osm.is_power_line),
                                     _tagged(nodes, lambda t: t.get("man_made") in context.HAZARD_MAN_MADE))),
        "dist_parking": g.dist(_geoms(_tagged(areas, lambda t: t.get("amenity") == "parking"),
                                      _tagged(nodes, lambda t: t.get("amenity") == "parking"))),
        "dist_path": g.dist(paths),
        "dist_road": g.dist(minor),
        "dist_road_busy": g.dist(busy),
        "water_frac": g.frac(_geoms(big)),
        "public_frac": g.frac(public),
        "farm_frac": g.frac(_geoms(_tagged(areas, context.is_farm))),
        "inst_frac": g.frac(institution),
        "wood_frac": g.frac(_geoms(_tagged(areas, lambda t: t.get("natural") == "wood" or t.get("landuse") == "forest"))),
        "home_frac": g.frac(_geoms(_tagged(areas, lambda t: t.get("landuse") == "residential"))),
        "work_frac": g.frac(_geoms(_tagged(areas, lambda t: t.get("landuse") in {"industrial", "commercial", "retail"}))),
        "path_cover": g.cover(paths),
        "road_cover": g.cover(minor),
        "places": np.log1p(_count(places.geometry, region, weight)),
        "buildings": np.log1p(_count(b.geometry.centroid, region)),
    }


def terrain_features(dtm: np.ndarray) -> dict[str, np.ndarray]:
    """`dtm`: bare ground on the 20 m grid. Height above sea level is left out: Denver is 1,600 m up."""
    gy, gx = np.gradient(dtm, RES)
    slope = np.degrees(np.arctan(np.hypot(gx, gy)))
    k = int(250 / RES) | 1
    relief = ndimage.maximum_filter(dtm, size=k) - ndimage.minimum_filter(dtm, size=k)
    return {
        "relief_max": blocks(relief, np.max), "relief_mean": blocks(relief, np.mean),
        "slope_mean": blocks(slope, np.mean), "slope_max": blocks(slope, np.max),
        "steep_frac": blocks((slope >= 25).astype("float32"), np.mean), "ground_sd": blocks(dtm, np.std),
    }


def canopy_features(chm: np.ndarray) -> dict[str, np.ndarray]:
    """`chm`: average tree height on the 10 m grid."""
    n = BLOCK // CHM_RES
    tree = chm >= TREE_M
    edge = tree & ~ndimage.binary_erosion(tree, border_value=1)
    return {
        "tree_frac": blocks(tree.astype("float32"), np.mean, n), "tree_max": blocks(chm, np.max, n),
        "tree_mean": blocks(chm, np.mean, n), "tree_edge": blocks(edge.astype("float32"), np.mean, n),
    }


def _read(path, region: Region, res: int) -> np.ndarray:
    with rasterio.open(path) as src:
        return src.read(1, out_shape=(region.height // res, region.width // res), out_dtype="float32",
                        resampling=Resampling.average)


def load_dtm(region: Region) -> np.ndarray:
    have = region.cache_dir / "dtm_5m.tif"
    return _read(have if have.exists() else terrain.build_dtm(region, res=RES), region, RES)


def load_chm(region: Region) -> np.ndarray:
    """England has Meta's map on a 1 m grid already; elsewhere average the source tiles straight to 10 m."""
    have = region.cache_dir / "chm_1m.tif"
    if have.exists():
        return _read(have, region, CHM_RES)
    small = region.cache_dir / f"chm_{CHM_RES}m.tif"
    if not small.exists():
        shrink_chm(region, small)
    return _read(small, region, CHM_RES)


def shrink_chm(region: Region, dest) -> None:
    """The source tiles are up to 1 GB each, with no small version inside, so this is the big download of level 2.
    Run it where the internet is fast (`funnel trees <area>` on the server) and copy the small file over."""
    xmin, _, _, ymax = region.bbox
    out = np.zeros((region.height // CHM_RES, region.width // CHM_RES), dtype="float32")
    grid = dict(crs=region.crs, transform=from_origin(xmin, ymax, CHM_RES, CHM_RES), width=out.shape[1], height=out.shape[0])
    with ThreadPoolExecutor(4) as ex:
        for part in ex.map(lambda p: _average(p, grid), canopy.source_tiles(region)):
            np.maximum(out, part, out=out)
    tmp = dest.with_suffix(".part.tif")
    with rasterio.open(tmp, "w", driver="GTiff", count=1, dtype="float32", compress="deflate", predictor=3, tiled=True, **grid) as d:
        d.write(out, 1)
    tmp.replace(dest)


def _average(path, grid: dict) -> np.ndarray:
    with rasterio.open(path) as src, WarpedVRT(src, resampling=Resampling.average, dtype="float32", **grid) as v:
        return v.read(1)


def compute(region: Region) -> dict[str, np.ndarray]:
    """All features, level 1 named "map:..." and level 2 "rough:...", saved in the area's out folder."""
    path = region.out_dir / "funnel_features.npz"
    if path.exists():
        with np.load(path) as d:
            return {k: d[k] for k in d.files}
    layers = {k: overture.load_layer(region, k) for k in ("water", "land", "segments", "places", "buildings")}
    o = osm.extract(region)
    out = {f"map:{k}": v for k, v in map_features(region, o, layers).items()} | {"keep:always": always_keep(region, o)}
    out |= {f"rough:{k}": v for k, v in (terrain_features(load_dtm(region)) | canopy_features(load_chm(region))).items()}
    if in_us(region):  # OSM's idea of public land doesn't hold there, see publicland.py
        land = land_features(region, publicland.layers(publicland.classify(publicland.fetch(region))))
        out |= {f"land:{k}": v for k, v in land.items()}
        out["map:public_frac"] = land["open"] + land["unknown"]
    out = {k: np.nan_to_num(v).astype("float32") for k, v in out.items()}
    tmp = path.with_suffix(".part.npz")
    np.savez_compressed(tmp, **out)
    tmp.replace(path)
    return out


def timed(key: str) -> tuple[str, float]:
    """For worker processes, which can't import what's defined in __main__."""
    t = time.time()
    compute(load(key))
    return key, time.time() - t
