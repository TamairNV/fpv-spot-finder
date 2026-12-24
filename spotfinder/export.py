"""Write everything the web app reads: spots, heatmaps, legal layers, 3D previews."""

from __future__ import annotations

import datetime as dt
import functools
import json
import logging
import math
import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from PIL import Image
from shapely import STRtree
from shapely.geometry import LineString, Point, mapping

from . import legal, legal_us, scoring
from . import bandos as bando_mod
from .rasterize import VIADUCT_CODE
from . import parks as park_mod
from .config import COUNTRY, WEB_DATA_DIR, Region, Seed, bng_to_lonlat
from .heights import HeightReader
from .sources import osm

log = logging.getLogger(__name__)

CELL = 50
LEGAL_RES = 20  # metres per pixel in the legal lookup/overlay images
PREVIEW_M = 320
PREVIEW_RES = 2
BANDO_PREVIEW_M = 160  # a ruin is small: half the square at twice the detail
BANDO_PREVIEW_RES = 1

# Spot fields only the spot card uses (gap and tree positions, the why breakdown, outside links):
# written to spot_details_<profile>.json so the list's file stays small.
DETAIL_KEYS = ("gaps_list", "lone_list", "why", "links", "line", "lines", "shot")
FOOT_HIGHWAYS = {"footway", "path", "cycleway", "bridleway", "steps", "track", "pedestrian"}

# Codes in the legal lookup image (blue channel).
CODE_CLEAR, CODE_FRZ, CODE_RESTRICTED = 0, 1, 2
CODE_A3_RES, CODE_A3_COM, CODE_A3_REC, CODE_A3_BLD, CODE_A3_ROAD = 10, 11, 12, 13, 14


def web_dir(region: Region) -> Path:
    d = WEB_DATA_DIR / region.key
    (d / "previews").mkdir(parents=True, exist_ok=True)
    return d


def cell_of(region: Region, xy) -> tuple[int, int]:
    xmin, _, _, ymax = region.bbox
    return int((ymax - xy[1]) // CELL), int((xy[0] - xmin) // CELL)


def cells_within(region: Region, xy, radius_m: float) -> list[tuple[int, int]]:
    r0, c0 = cell_of(region, xy)
    k = int(math.ceil(radius_m / CELL))
    out = []
    for dr in range(-k, k + 1):
        for dc in range(-k, k + 1):
            x, y = cell_center(region, r0 + dr, c0 + dc)
            if math.hypot(x - xy[0], y - xy[1]) <= radius_m + CELL / 2:
                out.append((r0 + dr, c0 + dc))
    return out


def cell_center(region: Region, r: int, c: int) -> tuple[float, float]:
    xmin, _, _, ymax = region.bbox
    return xmin + (c + 0.5) * CELL, ymax - (r + 0.5) * CELL


def corners_lonlat(region: Region) -> list[list[float]]:
    """MapLibre image-source corners: top-left, top-right, bottom-right, bottom-left."""
    xmin, ymin, xmax, ymax = region.bbox
    return [list(bng_to_lonlat(x, y)) for x, y in ((xmin, ymax), (xmax, ymax), (xmax, ymin), (xmin, ymin))]


def mercator_frame(region: Region, ground_res: float) -> tuple[object, int, int, list[list[float]]]:
    """A Web Mercator grid covering the region; MapLibre stretches images linearly in Mercator,
    so overlays have to be on this grid to line up (BNG differs by tens of metres mid-image)."""
    from rasterio.transform import from_origin
    from rasterio.warp import transform_bounds

    from .config import BNG

    left, bottom, right, top = transform_bounds(BNG, "EPSG:3857", *region.bbox, densify_pts=50)
    lat_mid = math.radians(bng_to_lonlat(*((region.bbox[0] + region.bbox[2]) / 2,
                                           (region.bbox[1] + region.bbox[3]) / 2))[1])
    res = ground_res / math.cos(lat_mid)
    w, h = int(math.ceil((right - left) / res)), int(math.ceil((top - bottom) / res))
    transform = from_origin(left, top, res, res)
    import pyproj

    to_ll = pyproj.Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
    r_, b_ = left + w * res, top - h * res
    corners = [list(to_ll.transform(x, y)) for x, y in ((left, top), (r_, top), (r_, b_), (left, b_))]
    return transform, w, h, corners


def to_mercator(region: Region, arr: np.ndarray, src_res: float, ground_res: float, resampling) -> tuple[np.ndarray, list]:
    from rasterio.transform import from_origin
    from rasterio.warp import reproject

    from .config import BNG

    dst_transform, w, h, corners = mercator_frame(region, ground_res)
    xmin, _, _, ymax = region.bbox
    bands = arr[None] if arr.ndim == 2 else np.moveaxis(arr, -1, 0)
    out = np.zeros((bands.shape[0], h, w), dtype=arr.dtype)
    for i in range(bands.shape[0]):
        reproject(source=np.ascontiguousarray(bands[i]), destination=out[i],
                  src_transform=from_origin(xmin, ymax, src_res, src_res), src_crs=BNG,
                  dst_transform=dst_transform, dst_crs="EPSG:3857", resampling=resampling)
    return (out[0] if arr.ndim == 2 else np.moveaxis(out, 0, -1)), corners


def os_grid_ref(x: float, y: float, digits: int = 6) -> str:
    if COUNTRY != "gb":     # no OS grid there: the page shows the coordinates instead
        return ""
    """British National Grid reference, e.g. NZ 233 656."""
    e100k, n100k = int(x // 100000), int(y // 100000)
    l1 = (19 - n100k) - (19 - n100k) % 5 + (e100k + 10) // 5
    l2 = (19 - n100k) * 5 % 25 + e100k % 5
    letters = "ABCDEFGHJKLMNOPQRSTUVWXYZ"
    half = digits // 2
    e = int((x % 100000) // (10 ** (5 - half)))
    n = int((y % 100000) // (10 ** (5 - half)))
    return f"{letters[l1]}{letters[l2]}{e:0{half}d}{n:0{half}d}"


# ---------------------------------------------------------------- legal layers

def save_legal_grids(region: Region, g: legal.LegalGrids) -> None:
    """Summarise the 5 m legal grids to 20 m (BNG) and keep them, plus the zone outlines."""
    k = int(LEGAL_RES / legal.RES)
    h, w = g.nofly.shape
    blk = lambda a: a.reshape(h // k, k, w // k, k)
    code = np.full((h, w), CODE_CLEAR, dtype="uint8")
    if g.land is not None:      # the US: whose land it is (codes 10 and 11), no distances
        code[:] = g.land
    else:
        code[g.dist_road < legal.A3_ROAD_M] = CODE_A3_ROAD
        code[g.dist_bld < legal.A3_BUILDING_M] = CODE_A3_BLD
        code[g.dist_rec < legal.A3_AREA_M] = CODE_A3_REC
        code[g.dist_com < legal.A3_AREA_M] = CODE_A3_COM
        code[g.dist_res < legal.A3_AREA_M] = CODE_A3_RES
    code[g.nofly >= legal.NOFLY_PROHIBITED] = CODE_RESTRICTED
    code[g.nofly == legal.NOFLY_FRZ] = CODE_FRZ
    # Most restrictive code in each 20 m pixel: no-fly beats A3 reasons beats clear.
    order = np.array([CODE_CLEAR, CODE_A3_ROAD, CODE_A3_BLD, CODE_A3_REC, CODE_A3_COM, CODE_A3_RES,
                      CODE_RESTRICTED, CODE_FRZ], dtype="uint8")
    rank = np.zeros(256, dtype="uint8")
    rank[order] = np.arange(len(order), dtype="uint8")
    code20 = order[blk(rank[code]).max(axis=(1, 3))]
    flags20 = np.bitwise_or.reduce(np.bitwise_or.reduce(blk(g.flags), axis=3), axis=1)
    np.savez_compressed(region.out_dir / "legal20.npz", code=code20, flags=flags20)

    zones = g.zones.to_crs("EPSG:4326")
    feats = []
    for _, z in zones.iterrows():
        kind = "Danger area" if z["danger"] else "Near an airport: LAANC first" if z.get("laanc") else legal.NOFLY_TEXT.get(int(z["code"]), "Restricted area")
        feats.append({"type": "Feature", "geometry": mapping(z.geometry.simplify(0.0001)),
                      "properties": {"name": z["name"], "kind": kind, "upper": z["upper"], "text": z["text"]}})
    (region.out_dir / "zones.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats}))


def save_lookup(lookup: np.ndarray, path: Path) -> None:
    # Exact palette when the codes fit in 256 colours (they nearly always do): ~30% smaller, same pixels.
    packed = lookup.astype("uint32") @ np.array([1 << 16, 1 << 8, 1], dtype="uint32")
    colours, inv = np.unique(packed, return_inverse=True)
    if len(colours) <= 256:
        im = Image.fromarray(inv.reshape(lookup.shape[:2]).astype("uint8"), "P")
        im.putpalette(np.stack([colours >> 16, (colours >> 8) & 0xFF, colours & 0xFF], axis=-1).ravel().tolist())
    else:
        im = Image.fromarray(lookup, "RGB")
    im.save(path, optimize=True)


def write_legal_layers(region: Region) -> list:
    """Legal lookup image (R,G = flag bits, B = code) and display overlays, on the Mercator grid."""
    from rasterio.enums import Resampling

    out = web_dir(region)
    with np.load(region.out_dir / "legal20.npz") as z:
        code20, flags20 = z["code"], z["flags"]
    lookup = np.stack([flags20 & 0xFF, flags20 >> 8, code20], axis=-1).astype("uint8")
    lookup, corners = to_mercator(region, lookup, LEGAL_RES, LEGAL_RES, Resampling.nearest)
    save_lookup(lookup, out / "legal_lookup.png")
    code = lookup[..., 2]

    def overlay(nogo_a3: bool) -> np.ndarray:
        idx = np.zeros(code.shape, dtype="uint8")
        if nogo_a3:  # greyed out: not A3-clear, so sub-250 g only
            idx[code >= 10] = 1
        idx[np.isin(code, [CODE_FRZ, CODE_RESTRICTED])] = 2
        return idx

    colours = [(0, 0, 0, 0), (71, 85, 105, 90), (220, 38, 38, 110)]
    for key, p in scoring.PROFILES.items():
        _palette_png(overlay("A3" in p.category or COUNTRY != "gb"), colours, out / f"legal_{key}.png")
    (out / "zones.geojson").write_text((region.out_dir / "zones.geojson").read_text())
    return corners


# ---------------------------------------------------------------- naming

# Named places a pilot would recognise a spot by. Hotels, gyms and bowling alleys are named too, but
# "By Premier Inn" says little about the place.
NOT_A_PLACE = {"hotel", "hostel", "guest_house", "motel", "apartment", "chalet", "fitness_centre", "sports_hall",
               "bowling_alley", "amusement_arcade", "dance", "escape_game", "adult_gaming_centre", "sauna",
               "tanning_salon", "trampoline_park", "indoor_play", "information", "artwork", "gallery", "schoolyard",
               "caravan_site", "camp_site"}
# Names that only say what a thing is ("Bandstand", "The Green", "Over 8 Play Area", a mine called "colliery"):
# a spot on one is named after the park round it instead.
GENERIC_WORDS = {
    "the", "a", "and", "&", "of", "over", "under", "side", "small", "big", "little", "main", "old", "new", "upper",
    "lower", "play", "area", "picnic", "recreation", "recreational", "ground", "grounds", "playing", "field",
    "fields", "green", "paddock", "bandstand", "bmx", "track", "skate", "park", "boating", "lake", "pond", "ponds",
    "pitch", "pitches", "memorial", "garden", "gardens", "courtyard", "amphitheatre", "ampitheatre", "shingle",
    "shingles", "car", "allotment", "allotments", "wood", "woods", "woodland", "plantation", "grass", "lawn",
    "open", "space", "multi-use", "games", "muga", "court", "courts", "tennis", "football", "nature", "wildlife",
    "dog", "trail", "community", "village", "public", "colliery", "mine", "shaft", "quarry", "ruin", "ruins",
    "monument", "cross", "well", "spring", "tumulus", "cairn", "metro", "railway", "line", "disused"}
# a river mapped as just "Wear" or "Don" is the River Wear to anyone standing by it
# (or the Ouseburn: a burn's name often ends in one)
WATER_WORD = re.compile(r"\b(river|canal|stream|drain|watercourse)\b|(burn|beck|brook|water|gill|dene|cut|gut|sike|syke|"
                        r"letch|race|leat)\b", re.I)


def proper(t: dict) -> bool:
    """A name that names the place, not just what it is."""
    words = re.findall(r"[\w'-]+|&", (t.get("name") or "").lower())
    return bool(words) and not all(w in GENERIC_WORDS or w.isdigit() for w in words)


def display_name(t: dict) -> str:
    """What to call a feature on a spot's card: "River Wear" for a stretch mapped as "Wear", with a capital."""
    name = t.get("name") or ""
    if (t.get("waterway") == "river" or t.get("water") == "river") and not WATER_WORD.search(name):
        name = f"River {name}"
    return name[:1].upper() + name[1:]


SIGHT_M = 90  # a spot this close to a named viaduct, bridge or landmark is named after it
BY_M = 250  # ...else after a named place it's in, or one this close
CLIFF_M = 100  # a 5" cine spot this close to cliffs gets a pass along them if it has nothing else to film
CLIFF_JOIN_M = 300  # (the cliffs round it, joined up where OSM has them in pieces)
FAMOUS_PULL_M = 20
FAMOUS_HISTORIC = {"abbey", "monastery", "ruins", "fort", "tower", "city_gate", "manor"}  # ...if it's listed
# Where a spot is: a village a bit further off says it better than a farm or a headland (place=locality is
# both), so Penshaw Monument is in Penshaw, not Cox Green. Business parks don't say it at all.
PLACE_WEIGHT = {"hamlet": 1.3, "locality": 1.5}
PLACE_M = 6000
BUSINESS = re.compile(r"\b(business|industrial|technology|energy|enterprise|trading|retail|estate|offshore|yard|docks?)\b"
                      r"|\(disused\)", re.I)
WIDE_RIVER_M = 50  # the two banks of the Tyne or the Wear down here are different towns


def is_place(t: dict) -> bool:
    return bool(t.get("name")) and t.get("place") in {  # (Spring Gardens is a place)
        "city", "town", "village", "hamlet", "suburb", "neighbourhood", "quarter", "locality"} and not (
        t["place"] == "locality" and BUSINESS.search(t["name"]))


def place_cost(t: dict, d: float) -> float:
    return d * PLACE_WEIGHT.get(t["place"], 1.0)


class Namer:
    def __init__(self, region: Region):
        o = osm.extract(region)
        a, n, ln = o["areas"], o["nodes"], o["lines"]
        named = lambda g: g[g["tags"].map(proper).astype(bool)]
        good_area = named(a)[named(a)["tags"].map(lambda t: (any(k in t for k in (
            "leisure", "natural", "historic", "water", "place", "military", "tourism"))
            or t.get("landuse") in {"forest", "meadow", "recreation_ground", "quarry", "brownfield", "reservoir"})
            and t.get("tourism") not in NOT_A_PLACE and t.get("leisure") not in NOT_A_PLACE
            and t.get("location") != "indoor").astype(bool)]  # (a club's hot tub was naming a whoop spot)
        good_area = good_area[good_area.geometry.area < 5e6]
        self.areas = good_area.reset_index(drop=True)
        self.area_tree = STRtree(self.areas.geometry.values)
        pts = named(n)
        self.places = n[n["tags"].map(is_place).astype(bool)].reset_index(drop=True)
        self.place_tree = STRtree(self.places.geometry.values)
        river = a[a["tags"].map(lambda t: t.get("water") == "river" or t.get("waterway") == "riverbank").astype(bool)]
        wide = shapely.get_parts(river.geometry.buffer(-WIDE_RIVER_M / 2).values)
        self.river_tree = STRtree(wide[~shapely.is_empty(wide)])
        # (memorial points are mostly plaques)
        feats = pts[pts["tags"].map(lambda t: any(k in t for k in ("natural", "historic", "tourism", "man_made"))
                                    and t.get("tourism") not in NOT_A_PLACE and t.get("historic") != "memorial").astype(bool)]
        # (a railway or road over a bridge carries the line's or road's name: "Near Metro" says nothing)
        rivers = named(ln)[named(ln)["tags"].map(lambda t: t.get("waterway") in {"river", "canal"} or (
            "bridge" in t and bool(osm.BRIDGE_NAME.search(osm.bridge_name(t))))).astype(bool)]
        self.feats = pd.concat([feats, rivers]).reset_index(drop=True)
        self.feat_tree = STRtree(self.feats.geometry.values)
        # A named viaduct, bridge, lighthouse or monument right at the spot is what you'd call it: the Nine
        # Arches Viaduct, not the country park it stands in.
        # (a railway or road on a viaduct carries the line's or road's name: the viaduct's is bridge:name)
        sight = lambda t: bool(((osm.is_viaduct(t) or t.get("man_made") == "bridge" or osm.famous_bridge(t))
                                and (t.get("bridge:name") or not (t.get("railway") or t.get("highway"))
                                     or osm.BRIDGE_NAME.search(t.get("name") or "")))
                               or t.get("man_made") in {"lighthouse", "windmill"} or t.get("historic") in {"monument", "castle"})
        self.sights = pd.concat([g[g["tags"].map(sight).astype(bool)] for g in (named(ln), named(a), pts)]).reset_index(drop=True)
        bridge_lines = ln[ln["tags"].map(lambda t: bool(t.get("bridge:name")) and sight(t)).astype(bool)]
        self.sights = pd.concat([self.sights, bridge_lines]).reset_index(drop=True)
        self.sight_tree = STRtree(self.sights.geometry.values)
        # A listed ruin or priory, or a famous artwork, names a spot that isn't in a named place already: Finchale
        # Priory and the Angel of the North, but Gibside rather than its Orangery.
        famous = lambda t: bool(t.get("wikidata") or t.get("heritage") or t.get("listed_status"))
        minor = lambda t: (t.get("historic") in FAMOUS_HISTORIC and famous(t)) or (
            t.get("tourism") == "artwork" and bool(t.get("wikidata")))
        self.minor_sights = pd.concat([g[g["tags"].map(minor).astype(bool)] for g in (named(a), pts)]).reset_index(drop=True)
        self.minor_tree = STRtree(self.minor_sights.geometry.values)
        # More to film on the coast that doesn't name a spot: a sea stack to orbit (Marsden Rock), cliffs to fly along
        rock = lambda t: t.get("natural") in {"stack", "arch", "bare_rock"}
        self.rocks = pd.concat([named(a)[named(a)["tags"].map(rock).astype(bool)],
                                pts[pts["tags"].map(lambda t: t.get("natural") in {"stack", "arch"}).astype(bool)]]).reset_index(drop=True)
        self.rock_tree = STRtree(self.rocks.geometry.values)
        self.cliffs = ln[ln["tags"].map(lambda t: t.get("natural") == "cliff").astype(bool)].reset_index(drop=True)
        self.cliff_tree = STRtree(self.cliffs.geometry.values)

    def rock(self, x: float, y: float):
        """A named sea stack or rock within BY_M of a spot, to orbit: its OSM row, or None."""
        return self._nearest(self.rock_tree, self.rocks, Point(x, y), BY_M)[0]

    def cliff(self, x: float, y: float):
        """The cliffs within CLIFF_M of a spot (the coast's, or a quarry's face), joined up with the pieces round
        them: (the line, its name or None), or None."""
        p = Point(x, y)
        row, _ = self._nearest(self.cliff_tree, self.cliffs, p, CLIFF_M)
        if row is None:
            return None
        near = self.cliffs.geometry.iloc[self.cliff_tree.query(p, predicate="dwithin", distance=CLIFF_JOIN_M)]
        parts = shapely.get_parts(shapely.line_merge(shapely.union_all(near.values)))
        return min(parts, key=lambda g: g.distance(p)), row["tags"].get("name")

    def _nearest(self, tree, frame, p, max_d):
        if len(frame) == 0:
            return None, None
        i = tree.nearest(p)
        if i is None:
            return None, None
        d = frame.geometry.iloc[i].distance(p)
        return (frame.iloc[i], d) if d <= max_d else (None, None)

    def _locality(self, p: Point):
        """The nearest place by PLACE_WEIGHT, on this side of a wide river (Albert Edward Dock isn't in South Shields)."""
        idx = self.place_tree.query(p, predicate="dwithin", distance=PLACE_M)
        if not len(idx):
            return None
        order = sorted(idx, key=lambda i: place_cost(self.places["tags"].iloc[i], self.places.geometry.iloc[i].distance(p)))
        for i in order[:5]:
            if not len(self.river_tree.query(LineString([p, self.places.geometry.iloc[i]]), predicate="intersects")):
                return self.places.iloc[i]
        return self.places.iloc[order[0]]

    def _by(self, p: Point):
        """The named place a spot is by: the nearest within BY_M, though a famous one wins over one up to
        FAMOUS_PULL_M nearer (by the BALTIC, not by the building firm's yard next door)."""
        idx = self.area_tree.query(p, predicate="dwithin", distance=BY_M)
        if not len(idx):
            return None
        famous = lambda t: bool(t.get("wikidata") or t.get("heritage") or t.get("listed_status"))
        return self.areas.iloc[min(idx, key=lambda i: self.areas.geometry.iloc[i].distance(p)
                                   - FAMOUS_PULL_M * famous(self.areas["tags"].iloc[i]))]

    def subject(self, x: float, y: float):
        """The thing a spot is named after when it's something to film (a viaduct, a bridge, a lighthouse, a
        listed ruin...): its OSM row, or None."""
        p = Point(x, y)
        sight, _ = self._nearest(self.sight_tree, self.sights, p, SIGHT_M)
        if sight is not None:
            return sight
        if len(self.area_tree.query(p, predicate="intersects")):
            return None  # in a named place, which names it
        return self._nearest(self.minor_tree, self.minor_sights, p, SIGHT_M)[0]

    def name(self, x: float, y: float) -> tuple[str, str]:
        p = Point(x, y)
        title = None
        subject = self.subject(x, y)
        cont = [i for i in self.area_tree.query(p, predicate="intersects")]
        if subject is not None:
            title = subject["tags"].get("bridge:name") or display_name(subject["tags"])
        elif cont:
            best = min(cont, key=lambda i: self.areas.geometry.iloc[i].area)
            title = display_name(self.areas["tags"].iloc[best])
        else:
            row = self._by(p)
            if row is not None:
                title = f"By {display_name(row['tags'])}"
            else:
                row, d = self._nearest(self.feat_tree, self.feats, p, 300)
                if row is not None:
                    title = f"Near {osm.bridge_name(row['tags']) if 'bridge' in row['tags'] else display_name(row['tags'])}"
        loc_row = self._locality(p)
        locality = loc_row["tags"]["name"] if loc_row is not None else ""
        if not title:
            title = f"Spot near {locality}" if locality else "Unnamed spot"
        return title, locality


class Ground:
    """What a take-off stands on: a beach, public open space (and its name) or farmland, from OpenStreetMap. The
    smallest area round it says: a grazed field inside a country park is farmland."""

    def __init__(self, region: Region):
        from . import context

        a = osm.extract(region)["areas"]
        a = a[a.geom_type.isin(["Polygon", "MultiPolygon"])]
        t = a["tags"]
        a = a.assign(kind=np.select(
            [t.map(lambda d: d.get("natural") in context.BEACH_NATURAL).astype(bool) & (a.geometry.area >= context.BEACH_MIN_M2),
             t.map(lambda d: context.is_public(d) and not osm.is_institution(d)).astype(bool), t.map(context.is_farm).astype(bool)],
            ["beach", "public", "farm"], ""))
        self.areas = a[a["kind"] != ""].reset_index(drop=True)
        self.tree = STRtree(self.areas.geometry.values)

    def at(self, x: float, y: float) -> tuple[str | None, str | None]:
        """("beach" | "public" | "farm" | None, the place's name if it has a proper one)."""
        idx = self.tree.query(Point(x, y), predicate="within")
        if not len(idx):
            return None, None
        rows = self.areas.iloc[idx]
        beach = rows[rows["kind"] == "beach"]
        row = (beach if len(beach) else rows).geometry.area.idxmin()
        kind, tags = self.areas.at[row, "kind"], self.areas.at[row, "tags"]
        return kind, display_name(tags) if proper(tags) else None

    def public(self, x0: float, y1: float, shape: tuple[int, int]) -> np.ndarray:
        """Where it's public ground or a beach on a 1 m grid with (x0, y1) at its top left corner, by the same
        rule as `at`: the smallest area round a pixel says, and a beach wins."""
        from rasterio import features as rfeatures
        from rasterio.transform import from_origin

        h, w = shape
        rows = self.areas.iloc[self.tree.query(shapely.box(x0, y1 - h, x0 + w, y1))]
        # biggest first, so the smallest area round a pixel is burnt last, and beaches after the rest
        rows = rows.iloc[np.lexsort((-rows.geometry.area.values, (rows["kind"] == "beach").values))]
        if not len(rows):
            return np.zeros(shape, bool)
        burnt = rfeatures.rasterize(zip(rows.geometry.values, np.where(rows["kind"] == "farm", 1, 2)), out_shape=shape,
                                    transform=from_origin(x0, y1, 1, 1), fill=0, dtype="uint8")
        return burnt == 2


# ---------------------------------------------------------------- previews

# zlib releases the GIL, so the ~250 preview PNGs encode on a few threads while the next spot is built.
_png_pool: ThreadPoolExecutor | None = None
_png_jobs: list = []


def _save_png(im: Image.Image, path: Path) -> None:
    global _png_pool
    if _png_pool is None:
        _png_pool = ThreadPoolExecutor(max_workers=os.cpu_count() or 4)
    _png_jobs.append(_png_pool.submit(im.save, path, optimize=True))


def _flush_pngs() -> None:
    while _png_jobs:
        _png_jobs.pop().result()


def _unit_bng(v: np.ndarray) -> list[float]:
    n = float(np.hypot(v[0], v[1]))
    if n <= 1e-9:
        return [1.0, 0.0]
    return [round(float(v[0] / n), 4) + 0.0, round(float(v[1] / n), 4) + 0.0]


def _move_extra(t, tall: np.ndarray, nodes: np.ndarray, path: list[int], k: int, via: dict, tk: tuple[int, int],
                x: float, y: float, px: np.ndarray, py: np.ndarray, run_style,
                prev_arch_axis: np.ndarray | None, blocked: np.ndarray | None = None,
                prev_skim_to: np.ndarray | None = None, gap_spin: bool = True,
                signs: list[int] | None = None, bends: list | None = None) -> tuple[dict | None, np.ndarray | None]:
    """The v2 `x` object for move `k` of `path` (contract.md) — or None for a plain move when a node doesn't
    qualify for a trick (e.g. lone tree < ORBIT_H, or a skim with no clear >= 20 m edge) — plus the oriented
    BNG axis if this move is an arch so the next arch in a weave alternates through-direction."""
    from . import lines

    j = path[k]
    node = nodes[j]
    kind = int(node[2])
    weave = kind == lines.ARCH and ((k > 0 and nodes[path[k - 1], 2] == lines.ARCH)
                                    or (k + 1 < len(path) and nodes[path[k + 1], 2] == lines.ARCH))
    trick, diff = lines.trick_of(node, run_style, weave=weave, gap_spin=gap_spin)
    if trick is None:
        return None, None
    extra: dict = {"trick": trick, "name": lines.TRICK_NAME[trick], "diff": int(diff)}
    if k > 0:
        prev = path[k - 1]
        b_in = bends[k - 1] if bends is not None else via.get((min(prev, j), max(prev, j)))
        if b_in is not None:
            src = np.asarray(b_in, float)
            approach_rc = src
        else:
            sp = signs[k - 1] if (signs is not None and k - 1 < len(signs)) else 0
            if sp:
                ax_p, l_p = lines._node_axis_one(nodes[prev])
                src = nodes[prev, :2] + sp * l_p * ax_p
            else:
                src = nodes[prev, :2]
            approach_rc = prev_skim_to if prev_skim_to is not None else src
        in_rc = nodes[j, :2] - src
    else:
        approach_rc = np.asarray(tk, float)
        in_rc = nodes[j, :2] - approach_rc
    out_rc = None
    if k + 1 < len(path):
        nxt = path[k + 1]
        b_out = bends[k] if bends is not None else via.get((min(j, nxt), max(j, nxt)))
        if b_out is not None:
            dst = np.asarray(b_out, float)
        else:
            sn = signs[k + 1] if (signs is not None and k + 1 < len(signs)) else 0
            if sn:
                ax_n, l_n = lines._node_axis_one(nodes[nxt])
                dst = nodes[nxt, :2] - sn * l_n * ax_n
            else:
                dst = nodes[nxt, :2]
        out_rc = dst - nodes[j, :2]
    if trick in ("gap", "gap_spin", "arch", "weave"):
        ax = np.array([float(node[lines.AXC]), -float(node[lines.AXR])], dtype=float) if len(node) > lines.AXC else np.zeros(2)
        sk_sign = signs[k] if (signs is not None and k < len(signs)) else 0
        if sk_sign and float(np.hypot(ax[0], ax[1])) > 1e-6:
            ax = sk_sign * ax
        else:
            if trick == "weave" and k > 0 and nodes[path[k - 1], 2] == lines.ARCH and prev_arch_axis is not None:
                ref = -prev_arch_axis
            elif kind == lines.GAP:
                ref_rc = out_rc if (k == 0 and out_rc is not None) else in_rc
                ref = np.array([ref_rc[1], -ref_rc[0]], dtype=float)
            else:
                if k > 0 and nodes[path[k - 1], 2] != lines.ARCH:
                    ref_rc = in_rc
                elif out_rc is not None and nodes[path[k + 1], 2] != lines.ARCH:
                    ref_rc = out_rc
                else:
                    ref_rc = in_rc
                ref = np.array([ref_rc[1], -ref_rc[0]], dtype=float)
            if float(np.hypot(ax[0], ax[1])) > 1e-6:
                if float(ax @ ref) < 0:
                    ax = -ax
            else:
                ax = ref
        ux, uy = _unit_bng(ax)
        w = float(node[lines.NW]) if len(node) > lines.NW and node[lines.NW] > 0 else (
            lines.ARCH_W if kind == lines.ARCH else 6.0)
        h = float(node[lines.NH]) if len(node) > lines.NH and node[lines.NH] > 0 else 8.0
        gt_i = int(node[lines.NGT]) if len(node) > lines.NGT else -1
        gtype = "arch" if kind == lines.ARCH else (lines.GTYPES[gt_i] if 0 <= gt_i < len(lines.GTYPES) else "mixed")
        extra.update(axis=[ux, uy], w=round(w, 1), h=round(h, 1), gtype=gtype)
        return extra, np.array([ux, uy], dtype=float) if kind == lines.ARCH else None
    if trick in ("orbit", "power_loop", "split_s", "dive"):
        h = float(node[lines.NH]) if len(node) > lines.NH and node[lines.NH] > 0 else (
            lines.DIVE_H if kind == lines.DIVE else 8.0)
        extra["tree"] = [round(float(px[j] - x), 1), round(float(py[j] - y), 1), round(h, 1)]
        return extra, None
    # skim
    if k > 0 and out_rc is not None:
        u_in = in_rc / max(float(np.hypot(*in_rc)), 1e-9)
        u_out = out_rc / max(float(np.hypot(*out_rc)), 1e-9)
        flight_rc = u_in + u_out
        if float(np.hypot(*flight_rc)) < 1e-3:
            flight_rc = u_out
    elif out_rc is not None:
        flight_rc = out_rc
    else:
        flight_rc = in_rc
    off = lines.SKIM_OFF_EASY if run_style.name == "beginner" else lines.SKIM_OFF
    sk = lines.skim_run(tall, node, flight_rc, off=off, length=lines.SKIM_RUN, approach=approach_rc, blocked=blocked)
    if sk is None:
        return None, None
    a_rc, b_rc, side = sk
    fx, fy = (t.x0 + a_rc[1] + 0.5) - x, (t.y1 - a_rc[0] - 0.5) - y
    tx_, ty_ = (t.x0 + b_rc[1] + 0.5) - x, (t.y1 - b_rc[0] - 0.5) - y
    extra.update({"from": [round(float(fx), 1), round(float(fy), 1)],
                  "to": [round(float(tx_), 1), round(float(ty_), 1)], "side": int(side)})
    return extra, None


def _pick_line(t, runs: dict, line_key: str, x: float, y: float, radius: float, style, run_style,
               hint_rc: tuple[float, float] | None, prefer: np.ndarray | None, tries: int = 30,
               single: bool = False) -> dict | None:
    """Build one v2 line dict in `run_style` from a tile already analysed with want_lines=True. With `single`,
    a one-move line (one clean gap, skim or tree trick) is accepted when nothing chains."""
    from . import features, lines

    nodes, tech_scores, tech_paths, blocked, via, nb = runs[line_key]
    if not len(nodes):
        return None
    px = t.x0 + nodes[:, 1] + 0.5
    py = t.y1 - nodes[:, 0] - 0.5
    in_r = np.flatnonzero(np.hypot(px - x, py - y) <= radius)
    if not len(in_r):
        return None
    if run_style is lines.TECHNICAL:
        scores, paths = tech_scores, tech_paths
    else:
        scores, paths = lines.all_runs(nodes, nb, via, style=run_style, starts=in_r, gap_spin=style.gap_spin)
    inside = [int(i) for i in in_r if len(paths[i]) >= 2]
    if not inside and single:  # nothing chains here: one clean gap, skim or tree trick still is a line
        inside = [int(i) for i in in_r if len(paths[i]) == 1 and scores[i] > 0]
    if not inside:
        return None
    if run_style is lines.TECHNICAL:
        inside.sort(key=lambda i: (not lines.has_tech_trick(nodes, paths[i], gap_spin=style.gap_spin), -float(scores[i]), i))
    else:
        inside.sort(key=lambda i: (-float(scores[i]), i))
    best = None
    tk_cache: dict[tuple, tuple[int, int] | None] = {}
    tried = 0
    for i in inside:
        cand_paths = (paths[i],) if len(paths[i]) == 1 else (paths[i], paths[i][::-1])
        for path in cand_paths:
            signs, bends, _ = lines.path_detail(nodes, path, nb, via, run_style, gap_spin=style.gap_spin)
            n0 = nodes[path[0]]
            is_ax_gap = int(n0[2]) == lines.GAP and len(n0) > lines.AXC and (n0[lines.AXR] or n0[lines.AXC])
            sign_opts = (1, -1) if (len(path) == 1 and is_ax_gap) else (signs[0] if is_ax_gap else 0,)
            for s0 in sign_opts:
                entry_axis = None
                ax_key = None
                if is_ax_gap:
                    s_use = s0 or 1
                    ax = np.array([float(s_use * n0[lines.AXR]), float(s_use * n0[lines.AXC])], dtype=float)
                    entry_axis = (float(ax[0]), float(ax[1]))
                    ax_key = (round(entry_axis[0], 3), round(entry_axis[1], 3))
                ck = (path[0], ax_key)
                if ck in tk_cache:
                    tk = tk_cache[ck]
                else:
                    if tried >= tries:
                        continue
                    tried += 1
                    tk = lines.takeoff(n0[:2], float(n0[4]), runs["solid"], runs["open"], style,
                                       blocked, hint_rc, prefer, entry_axis=entry_axis)
                    tk_cache[ck] = tk
                if tk is not None:
                    use_signs = [s0] if len(path) == 1 else signs
                    best = (i, path, tk, use_signs, bends)
                    break
            if best:
                break
        if best or tried >= tries:
            break
    if best is None:  # every way in crosses gardens, a car park or a road: no line beats a bad one
        return None
    i, path, tk, signs, bends = best
    tall = runs.get("tall")
    if tall is None:
        tall = t.ohm >= features.TALL_M
    moves = []
    prev_arch_axis = None
    prev_skim_to = None
    for k, j in enumerate(path):
        lon, lat = bng_to_lonlat(px[j], py[j])
        bend = bends[k - 1] if k else None
        if bend is not None:  # the way in bends round something: [lon, lat, dx, dy] of the bend
            bx, by = t.x0 + bend[1] + 0.5, t.y1 - bend[0] - 0.5
            blon, blat = bng_to_lonlat(bx, by)
            bend_out = [round(blon, 6), round(blat, 6), round(bx - x, 1), round(by - y, 1)]
        else:
            bend_out = None
        extra, prev_arch_axis = _move_extra(
            t, tall, nodes, path, k, via, tk, x, y, px, py, run_style, prev_arch_axis, blocked, prev_skim_to,
            gap_spin=style.gap_spin, signs=signs, bends=bends,
        )
        if extra is not None and extra["trick"] == "skim":
            prev_skim_to = np.array([t.y1 - (y + extra["to"][1]) - 0.5, (x + extra["to"][0]) - t.x0 - 0.5], float)
        else:
            prev_skim_to = None
        moves.append([move_kind(t, nodes[j], style), round(lon, 6), round(lat, 6), round(px[j] - x, 1),
                      round(py[j] - y, 1), bend_out, extra])
    return {
        "v": 2,
        "style": run_style.name,
        "score": round(float(scores[i]), 1),
        "length_m": round(lines.path_length(nodes, path, via, nb=nb, style=run_style)),
        "takeoff_xy": [round(float(t.x0 + tk[1] + 0.5), 1), round(float(t.y1 - tk[0] - 0.5), 1)],
        "moves": moves,
    }


def _fallback_runs(t, runs: dict, line_key: str, style):
    """Rebuild links/runs with wider reach (lines.FALLBACK_LINK) when normal links yield no line in a spot,
    so sparse orbits, dives, skims and tree_pair gaps still connect."""
    from dataclasses import replace

    from . import features, lines

    nodes, _, _, blocked, _, _ = runs[line_key]
    if len(nodes) < 2:
        return None, style
    fb_style = replace(style, max_link=lines.FALLBACK_LINK[line_key])
    ohm, _ = features.leaf_on(t)
    air = np.maximum(ohm, t.over_water) if t.over_water is not None else ohm
    deck = t.land == VIADUCT_CODE if t.land is not None else None
    via_fb: dict = {}
    nb_fb = lines.links(nodes, air, fb_style, blocked, deck, via_fb)
    scores_fb, paths_fb = lines.all_runs(nodes, nb_fb, via_fb, gap_spin=style.gap_spin)
    return {**runs, line_key: (nodes, scores_fb, paths_fb, blocked, via_fb, nb_fb)}, fb_style


def _pick_styles(t, runs: dict, line_key: str, x: float, y: float, radius: float, style,
                 hint_rc: tuple[float, float] | None, prefer: np.ndarray | None, tries: int,
                 single: bool = False) -> list[dict]:
    """Run all 3 styles, sort best first, and dedupe styles producing the same move kinds in the same order."""
    from . import lines

    found = [ln for rs in lines.RUN_STYLES
             if (ln := _pick_line(t, runs, line_key, x, y, radius, style, rs, hint_rc, prefer, tries, single))
             is not None]
    found.sort(key=lambda ln: -ln["score"])
    out, seen = [], set()
    for ln in found:
        sig = tuple(m[0] for m in ln["moves"])
        if sig not in seen:
            seen.add(sig)
            out.append(ln)
    return out


def _format_gaps(sub: pd.DataFrame, x: float, y: float) -> list[list]:
    """Format nearby gaps for a spot's `gaps_list` (v2 appends ux, uy, gtype when present)."""
    has_v2 = {"ux", "uy", "gtype"}.issubset(sub.columns)
    out = []
    for _, gq in sub.iterrows():
        glon, glat = bng_to_lonlat(gq.x, gq.y)
        entry = [round(glon, 6), round(glat, 6), round(float(gq.width_m), 1), round(float(gq.flank_h_m), 1),
                 round(float(gq.x - x), 1), round(float(gq.y - y), 1)]
        if has_v2 and pd.notna(gq.gtype) and pd.notna(gq.ux) and pd.notna(gq.uy):
            entry.extend([round(float(gq.ux), 4) + 0.0, round(float(gq.uy), 4) + 0.0, str(gq.gtype)])
        out.append(entry)
    return out


def spot_line(reader: HeightReader, x: float, y: float, line_key: str, radius: float,
              hint: tuple[float, float] | None = None, tries: int = 30, ground: Ground | None = None,
              run_style=None) -> dict | None:
    """The best flyable run starting within `radius` of the spot in `run_style` (default technical), as v2
    moves [kind, lon, lat, dx, dy, bendOrNull, x]. "takeoff_xy" is where to stand for it (BNG), near `hint`
    and on public `ground` if it can be."""
    from . import features, lines

    size = 300
    x0, y0 = int(round(x - size / 2)), int(round(y - size / 2))
    t = reader.tile(x0, y0, size, features.MARGIN)
    _, _, _, runs = features.analyse(t, size=size, want_lines=True)
    style = lines.FREESTYLE if line_key == "line5" else lines.WHOOP
    hint_rc = None if hint is None else (t.y1 - hint[1] - 0.5, hint[0] - t.x0 - 0.5)
    prefer = ground.public(t.x0, t.y1, t.ohm.shape) if ground is not None else None
    rs = run_style or lines.TECHNICAL
    ln = _pick_line(t, runs, line_key, x, y, radius, style, rs, hint_rc, prefer, tries)
    if ln is None:
        runs_fb, fb_style = _fallback_runs(t, runs, line_key, style)
        if runs_fb is not None:
            fb_r = min(size / 2 - 5.0, max(radius, radius + 40.0))
            ln = _pick_line(t, runs_fb, line_key, x, y, fb_r, fb_style, rs, hint_rc, prefer, tries)
    return ln


def spot_lines(reader: HeightReader, x: float, y: float, line_key: str, radius: float,
               hint: tuple[float, float] | None = None, tries: int = 30, ground: Ground | None = None) -> list[dict]:
    """Up to 3 v2 lines for a spot (technical, flowy, beginner), sorted best first with identical move-kind
    sequences deduplicated, reading and analysing the tile once."""
    from . import features, lines

    size = 300
    x0, y0 = int(round(x - size / 2)), int(round(y - size / 2))
    t = reader.tile(x0, y0, size, features.MARGIN)
    _, _, _, runs = features.analyse(t, size=size, want_lines=True)
    style = lines.FREESTYLE if line_key == "line5" else lines.WHOOP
    hint_rc = None if hint is None else (t.y1 - hint[1] - 0.5, hint[0] - t.x0 - 0.5)
    prefer = ground.public(t.x0, t.y1, t.ohm.shape) if ground is not None else None
    out = _pick_styles(t, runs, line_key, x, y, radius, style, hint_rc, prefer, tries)
    if not out:
        runs_fb, fb_style = _fallback_runs(t, runs, line_key, style)
        if runs_fb is not None:
            fb_r = min(size / 2 - 5.0, max(radius, radius + 40.0))
            out = _pick_styles(t, runs_fb, line_key, x, y, fb_r, fb_style, hint_rc, prefer, tries)
    if not out:  # last resort: a one-move line beats none
        out = _pick_styles(t, runs, line_key, x, y, radius, style, hint_rc, prefer, tries, single=True)
    return out


def ground_1m(dtm: np.ndarray, region: Region, t) -> np.ndarray:
    """The ground's height (m above sea level) at each pixel of a 1 m tile, from the 5 m DTM smoothed over
    about 5 m, as the 3D view's ground is."""
    from scipy import ndimage

    xmin, _, _, ymax = region.bbox
    nr, nc = t.ohm.shape
    cols = np.clip(((t.x0 + np.arange(nc) + 0.5 - xmin) / legal.RES).astype(int), 0, dtm.shape[1] - 1)
    rows = np.clip(((ymax - (t.y1 - np.arange(nr) - 0.5)) / legal.RES).astype(int), 0, dtm.shape[0] - 1)
    g = dtm[np.ix_(rows, cols)].astype("float32")
    if not np.isfinite(g).any():
        return np.zeros_like(g)
    g = np.where(np.isfinite(g), g, np.nanmin(g))
    return ndimage.uniform_filter(g, size=5)


def spot_shot(reader: HeightReader, namer: Namer, x: float, y: float, hint: tuple[float, float],
              ground: Ground | None = None, dtm: np.ndarray | None = None) -> dict | None:
    """The 5" cine shot (shots.py) for a spot with something to film, as the card and the 3D view draw it: an
    orbit {"kind", "subject", "c" (its centre: dx, dy m from the spot), "ll" (lon, lat), "r", "h", "alt",
    "from", "deg", "subject_h", "top" (its highest point, which the camera's on: dx, dy)} or a pass {"kind",
    "along" ("deck" of a bridge or "top" of cliffs), "subject", "path" (dx, dy every 10 m or so), "path_ll",
    "look" (the point of the subject to film from each), "a", "b" (its ends), "a_ll", "b_ll", "h", "alt",
    "off", "side", "len"}, with "takeoff_xy" (BNG) where to stand for it, near `hint`, if there's a clean way
    in. It's flown level at "alt" (m above sea level, from `dtm`, the 5 m DTM; without it the ground's taken
    as flat). The subject is what the spot's named after, else a sea stack near it, else cliffs at it; None
    when there's none or no clear way to film one."""
    subjects = []
    row = namer.subject(x, y)
    if row is not None:
        tags = row["tags"]
        bridge = osm.is_viaduct(tags) or tags.get("man_made") == "bridge" or osm.famous_bridge(tags) or "bridge" in tags
        subjects.append(("deck" if bridge else "orbit", tags.get("bridge:name") or display_name(tags), row.geometry))
    rock = namer.rock(x, y)
    if rock is not None:
        subjects.append(("orbit", display_name(rock["tags"]), rock.geometry))
    cliff = namer.cliff(x, y)
    if cliff is not None:
        subjects.append(("top", cliff[1] or "the cliffs", cliff[0]))
    for kind, title, geom in subjects:
        shot = _shot(reader, x, y, hint, ground, dtm, kind, title, geom)
        if shot is not None:
            return shot
    return None


def _shot(reader: HeightReader, x: float, y: float, hint: tuple[float, float], ground: Ground | None,
          dtm: np.ndarray | None, kind: str, title: str, geom) -> dict | None:
    """spot_shot's shot of one subject: an "orbit", or a pass along a bridge's "deck" or the "top" of cliffs."""
    from rasterio import features as rfeatures
    from rasterio.transform import from_origin
    from scipy import ndimage
    from shapely.ops import substring

    from . import features, lines, shots

    orbit = kind == "orbit"
    half = 200 if orbit else 250
    cx, cy = (geom.centroid.x, geom.centroid.y) if orbit else (x, y)
    t = reader.tile(int(round(cx - half)), int(round(cy - half)), 2 * half, 20)
    rc = lambda px, py: (t.y1 - py - 0.5, px - t.x0 - 0.5)  # BNG -> tile row, col
    xy = lambda r, c: (t.x0 + c + 0.5, t.y1 - r - 0.5)
    ll = lambda px, py: [round(v, 6) for v in bng_to_lonlat(px, py)]
    ohm, trees = features.leaf_on(t)
    air = np.maximum(ohm, t.over_water) if t.over_water is not None else ohm
    road = t.ways == 1
    d_bld = ndimage.distance_transform_edt(~t.bld) if t.bld.any() else None
    d_road = ndimage.distance_transform_edt(~road) if road.any() else None
    blocked = lines.keep_out(t.land, d_bld, d_road, lines.FREESTYLE)
    elev = ground_1m(dtm, reader.region, t) if dtm is not None else None
    under_at = lambda r, c: shots.sample(elev, r, c) if elev is not None else np.zeros(len(r), "float32")
    if not orbit:
        if kind == "deck":
            # along the deck's main axis, up to PASS_MAX_M of it round the spot, level with the top of the deck
            # where it's off the ground
            pts = shapely.get_coordinates(geom)
            m = pts.mean(axis=0)
            u = np.linalg.svd(pts - m, full_matrices=False)[2][0]
            s = (pts - m) @ u
            mid = (np.array([x, y]) - m) @ u
            s0, s1 = max(s.min(), mid - shots.PASS_MAX_M / 2), min(s.max(), mid + shots.PASS_MAX_M / 2)
            if s1 - s0 < shots.PASS_MIN_M:
                return None
            ends = [m + s0 * u, m + s1 * u]
            axis = ends[0] + np.linspace(0.0, 1.0, int((s1 - s0) / 2) + 2)[:, None] * (ends[1] - ends[0])
            dr, dc = rc(axis[:, 0], axis[:, 1])
            under, up = under_at(dr, dc), shots.sample(air, dr, dc)
            tops = (under + up)[up > 2.0]
            top = float(np.median(tops)) if len(tops) else float(under.min()) + 10.0
            along = np.array([rc(*e) for e in ends])
        else:
            # along the cliffs, up to PASS_MAX_M of them round the spot, level with the top of the cliff (the
            # highest ground just by its edge: the DTM's 5 m smooths it off)
            d = geom.project(Point(x, y))
            geom = substring(geom, max(0.0, d - shots.PASS_MAX_M / 2), min(geom.length, d + shots.PASS_MAX_M / 2))
            if geom.length < shots.PASS_MIN_M or elev is None:
                return None
            pts = shapely.get_coordinates(geom.segmentize(2.0))
            along = np.array(rc(pts[:, 0], pts[:, 1])).T
            top = float(np.median(shots.sample(ndimage.maximum_filter(elev, size=9), along[:, 0], along[:, 1])))
        p = shots.pass_along(air, blocked, along, top, elev)
        if p is None:
            return None
        k = np.unique(np.r_[np.arange(0, len(p["path"]), 5), len(p["path"]) - 1])
        way, look = [xy(*q) for q in p["path"][k]], [xy(*q) for q in p["look"][k]]
        rel = lambda q: [round(float(q[0] - x), 1), round(float(q[1] - y), 1)]
        shot = {"kind": "pass", "along": kind, "subject": title, "path": [rel(q) for q in way],
                "path_ll": [ll(*q) for q in way], "look": [rel(q) for q in look],
                "a": rel(way[0]), "b": rel(way[-1]), "a_ll": ll(*way[0]), "b_ll": ll(*way[-1]),
                "h": p["h"], "alt": round(p["alt"], 1), "off": round(p["off"]), "side": round(p["side"]), "len": p["len"]}
        path = list(p["path"][k])
    else:
        # the building at a point, or the area mapped: its middle, how far its edge is from that, its top
        if geom.geom_type == "Point":
            r0, c0 = rc(geom.x, geom.y)
            near = np.zeros_like(t.bld)
            near[max(int(r0) - 10, 0):int(r0) + 11, max(int(c0) - 10, 0):int(c0) + 11] = True
            bb = np.argwhere(t.bld & near)
            if len(bb):
                lab, _ = ndimage.label(t.bld)
                k = bb[np.argmin(np.hypot(bb[:, 0] - r0, bb[:, 1] - c0))]
                mask = lab == lab[k[0], k[1]]
            else:  # a column, a statue, a light on a pier: not a building, so the tall thing nearest the point
                tall = np.argwhere((air >= features.TALL_M) & near)
                if len(tall):
                    r0, c0 = tall[np.argmin(np.hypot(tall[:, 0] - r0, tall[:, 1] - c0))]
                mask = np.hypot(*np.mgrid[:t.bld.shape[0], :t.bld.shape[1]] - np.array([r0, c0])[:, None, None]) <= 4
        else:
            mask = rfeatures.geometry_mask([geom], out_shape=t.bld.shape, transform=from_origin(t.x0, t.y1, 1, 1), invert=True)
            if not mask.any():
                return None
        pr, pc = np.nonzero(mask)
        centre = (float(pr.mean()), float(pc.mean()))
        subject_r = float(np.hypot(pr - centre[0], pc - centre[1]).max()) + 0.5
        tall = t.bldh if (t.bld & mask).any() else air
        top = np.unravel_index(np.argmax(np.where(mask, tall, -np.inf)), mask.shape)  # the tower, the spire...
        subject_h = float(tall[top])
        o = shots.orbit(air, blocked, centre, subject_r, subject_h, elev)
        if o is None:
            return None
        ox, oy = xy(*centre)
        tx, ty = xy(*top)
        # whole degrees, rounded inwards so the arc stays on the part found clear
        start = 0 if o["deg"] >= 360 else math.ceil(o["from"] - 1e-6)
        deg = 360 if o["deg"] >= 360 else math.floor(o["from"] + o["deg"] - start + 1e-6)
        shot = {"kind": "orbit", "subject": title, "c": [round(float(ox - x), 1), round(float(oy - y), 1)], "ll": ll(ox, oy),
                "r": o["r"], "h": o["h"], "alt": round(o["alt"], 1), "from": start % 360, "deg": deg,
                "subject_h": round(subject_h), "top": [round(float(tx - x), 1), round(float(ty - y), 1)]}
        bearings = np.radians(start + np.linspace(0.0, deg, 13))
        path = [np.array([centre[0] - o["r"] * np.cos(q), centre[1] + o["r"] * np.sin(q)]) for q in bearings]
    # stand near the path-side place, with a clean way in to where the shot's nearest it
    hint_rc = np.array(rc(*hint))
    first = min(path, key=lambda q: float(np.hypot(*(q - hint_rc))))
    solid = np.where(trees >= lines.CLEAR_H, np.float32(0), ohm)
    open_ = (ohm < features.OPEN_M) & ~t.water & ~road & (t.ways != 3)
    prefer = ground.public(t.x0, t.y1, ohm.shape) if ground is not None else None
    tk = lines.takeoff(first, 0.0, solid, open_, lines.FREESTYLE, blocked, tuple(hint_rc), prefer)
    shot["takeoff_xy"] = xy(*tk) if tk is not None else None
    return shot


def move_kind(t, node: np.ndarray, style) -> str:
    """A line node's move as the card and the 3D view name it. A skim says what it's along: a tree line
    ("skim"), or for a node in the open off a wall (lines.Lane) the edge of a wood ("edge") or the side of a
    building ("wall"), whichever tall thing is nearest."""
    from . import features, lines

    kind = lines.KIND_NAME[int(node[2])]
    if kind != "skim" or style.lane is None or node[4] != style.lane.r:
        return kind
    r, c, reach = int(node[0]), int(node[1]), int(style.lane.far) + 2
    r0, c0 = max(r - reach, 0), max(c - reach, 0)
    rr, cc = np.nonzero(t.ohm[r0:r + reach + 1, c0:c + reach + 1] >= features.TALL_M)
    if not len(rr):
        return "edge"
    k = int(np.argmin((rr + r0 - r) ** 2 + (cc + c0 - c) ** 2))
    return "wall" if t.bld[rr[k] + r0, cc[k] + c0] else "edge"


class Decks:
    """Where a bridge or viaduct is, from OSM: its mapped outline, else its railway, road or viaduct 8 m wide.
    The 3D view draws what LiDAR sees there as a deck in the air with open air under it, over a river too, not
    as a wall down to the ground. (Not a footbridge without an outline: in a wooded dene what LiDAR sees over
    one is the trees.)"""

    def __init__(self, region: Region):
        o = osm.extract(region)
        a, ln = o["areas"], o["lines"]
        outlines = a[a["tags"].map(lambda t: t.get("man_made") == "bridge").astype(bool)].geometry
        ways = ln[ln["tags"].map(lambda t: t.get("bridge") not in (None, "no") and (
            osm.is_viaduct(t) or t.get("highway") not in FOOT_HIGHWAYS)).astype(bool)].geometry
        self.geoms = np.array([*outlines.values, *ways.buffer(4, cap_style="flat").values], dtype=object)
        self.tree = STRtree(self.geoms)

    def mask(self, x0: float, y1: float, shape: tuple[int, int]) -> np.ndarray:
        """The decks on a 1 m grid with (x0, y1) at its top left corner."""
        from rasterio import features as rfeatures
        from rasterio.transform import from_origin

        h, w = shape
        idx = self.tree.query(shapely.box(x0, y1 - h, x0 + w, y1))
        if not len(idx):
            return np.zeros(shape, bool)
        return rfeatures.rasterize(((g, 1) for g in self.geoms[idx]), out_shape=shape,
                                   transform=from_origin(x0, y1, 1, 1), fill=0, dtype="uint8") > 0


def snap_takeoff(reader: HeightReader, x: float, y: float, whoop: bool, reach: int = 40,
                 ground: Ground | None = None) -> tuple[float, float]:
    """The nearest open ground to (x, y), within `reach` metres, that's off homes and gardens, car parks and
    roads (and for the 5", clear of buildings), and on public `ground` if there's some in reach (lines.PREFER_M):
    the take-off picked from the 50 m cells can land in a garden."""
    from scipy import ndimage

    from . import features, lines

    size = 2 * reach
    m = 20  # context, so a road just outside still counts
    t = reader.tile(int(round(x - reach)), int(round(y - reach)), size, m)
    road = t.ways == 1
    style = lines.WHOOP if whoop else lines.FREESTYLE
    d_bld = ndimage.distance_transform_edt(~t.bld) if t.bld.any() else None
    d_road = ndimage.distance_transform_edt(~road) if road.any() else None
    blocked = lines.keep_out(t.land, d_bld, d_road, style)
    ok = (t.ohm < features.OPEN_M) & ~t.water & ~road & (t.ways != 3)
    if blocked is not None:
        ok &= ~blocked
    ok[:m, :] = ok[-m:, :] = False
    ok[:, :m] = ok[:, -m:] = False
    rr, cc = np.nonzero(ok)
    if not len(rr):
        return x, y
    r0, c0 = t.y1 - y - 0.5, x - t.x0 - 0.5
    cost = np.hypot(rr - r0, cc - c0)
    if ground is not None:
        cost -= lines.PREFER_M * ground.public(t.x0, t.y1, ok.shape)[rr, cc]
    i = int(np.argmin(cost))
    return t.x0 + cc[i] + 0.5, t.y1 - rr[i] - 0.5


LINE_KEYS = {"freestyle5": "line5", "cine85": "linew"}
_model_inputs: dict[str, tuple[HeightReader, np.ndarray]] = {}


def can_model(region: Region) -> bool:
    """Whether this machine has the region's rasters to build a 3D model from."""
    return all((region.cache_dir / f).exists() for f in ("chm_1m.tif", "bld_dm_1m.tif", "water_1m.tif", "ways_1m.tif"))


def spot_model(region: Region, r: int, c: int, profile_key: str, path: Path) -> dict:
    """One spot's 3D model, made on request (the server does this for spots ranked below the
    pre-made previews): writes the preview PNG to `path` and returns what a spot's "preview" and
    "line" fields would hold. Keeps the last two regions' rasters open, so the next spot is quick."""
    from .context import load_dtm

    if region.key not in _model_inputs:
        while len(_model_inputs) >= 2:
            _model_inputs.pop(next(iter(_model_inputs)))
        _model_inputs[region.key] = (HeightReader(region), load_dtm(region)[0])
    reader, dtm = _model_inputs[region.key]
    x, y = cell_center(region, r, c)
    lon, lat = bng_to_lonlat(x, y)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{os.getpid()}-{path.name}")  # keeps .png for PIL
    pm = write_preview(reader, dtm, region, x, y, tmp)
    _flush_pngs()
    tmp.replace(path)
    line, lines_out = None, []
    if profile_key in LINE_KEYS:
        lines_out = spot_lines(reader, x, y, LINE_KEYS[profile_key], (scoring.PROFILES[profile_key].radius_cells + 0.5) * CELL)
        line = lines_out[0] if lines_out else None
    out = {"preview": {**pm, "center": [round(lon, 6), round(lat, 6)], "bng": [x, y]}, "line": line}
    if lines_out:
        out["lines"] = lines_out
    return out


HARD_CLS = 7  # preview class for hard non-building objects (heights.Tile.other)...
HARD_R = 10   # ...written as R = 10, not 7 * 40 (> 255): round(10 / 40) = 0 for web code that predates it


def land_grids(reader: HeightReader, x0: int, y0: int, size_m: int, res_m: int, decks: Decks | None = None):
    """What covers a square and how tall it is, on the preview's grid: (HeightReader tile, height in metres,
    preview class). Row 0 = north."""
    t = reader.tile(x0, y0, size_m, 0)
    n = size_m // res_m
    pool = lambda a, fn: fn(a.reshape(n, res_m, n, res_m), axis=(1, 3))
    h = pool(t.ohm, np.max)
    deck = np.zeros((n, n), bool)
    if t.land is not None:  # a viaduct you fly the arches of
        deck |= pool((t.land == VIADUCT_CODE).astype("uint8"), np.max) > 0
    on = decks.mask(t.x0, t.y1, t.ohm.shape) if decks is not None else None
    if on is not None and on.any():  # any other bridge, with its deck over the river too
        on &= ~t.bld  # (the arches under a railway that are workshops stay buildings)
        up = np.maximum(t.ohm, t.over_water) if t.over_water is not None else t.ohm
        bridge = (pool(on.astype("uint8"), np.max) > 0) & ~(pool(t.bld.astype("uint8"), np.max) > 0)
        h = np.where(bridge, np.maximum(h, pool(np.where(on, up, 0), np.max)), h)
        deck |= bridge
    bld = pool(t.bld.astype("uint8"), np.max) > 0
    tree = pool((t.trees >= 2).astype("uint8"), np.max) > 0
    hard = (pool((t.other > 0).astype("uint8"), np.max) > 0) if t.other is not None else np.zeros((n, n), bool)
    water = pool(t.water.astype("uint8"), np.mean) > 0.5
    path_ = pool((t.ways == 2).astype("uint8"), np.max) > 0
    road = pool((t.ways == 1).astype("uint8"), np.mean) > 0.4
    cls = np.zeros((n, n), dtype="uint8")  # 0 ground
    cls[path_] = 3  # paths drawn as their own class
    cls[road] = 2
    cls[water] = 1
    cls[hard] = HARD_CLS
    cls[tree] = 4  # a cell with any crown in it stays a tree
    cls[bld] = 5
    cls[deck & (h >= 4)] = 6  # the 3D view draws it as a slab with open air (the arches) below
    return t, h, cls


def write_preview(reader: HeightReader, dtm: np.ndarray, region: Region, x: float, y: float, path: Path,
                  size_m: int = PREVIEW_M, res_m: int = PREVIEW_RES, decks: Decks | None = None) -> dict:
    """160 x 160 px at 2 m: R = class*40 (0 ground, 1 water, 2 road, 3 path, 4 tree, 5 building, 6 a bridge or
    viaduct deck), or R = HARD_R for something tall the VOM says isn't vegetation (wall, van, shed, mast:
    web/src/preview3d.js draws a grey box; older web code rounds it to ground clutter, as before),
    G = height above ground (0.25 m), B = ground (0.5 m above min)."""
    half = size_m // 2
    x0, y0 = int(round(x - half)), int(round(y - half))
    n = size_m // res_m
    t, h, cls = land_grids(reader, x0, y0, size_m, res_m, decks)
    xmin, _, _, ymax = region.bbox
    # Ground: sample the 5 m DTM at each pixel centre (nearest, then smoothed over about 5 m).
    cols = ((x0 + (np.arange(n) + 0.5) * res_m - xmin) / legal.RES).astype(int)
    rows = ((ymax - (y0 + size_m - (np.arange(n) + 0.5) * res_m)) / legal.RES).astype(int)
    cols = np.clip(cols, 0, dtm.shape[1] - 1)
    rows = np.clip(rows, 0, dtm.shape[0] - 1)
    ground = dtm[np.ix_(rows, cols)]
    from scipy import ndimage

    ground = ndimage.uniform_filter(ground, size=max(3, round(6 / res_m)))
    # A deck is level across: its edges (a parapet, the side of a truss) come up to the top of the middle,
    # or the 3D view shows them as blocks hanging under it
    on = cls == 6
    if on.any():
        top = ndimage.maximum_filter(np.where(on, ground + h, -np.inf), size=3)
        h = np.where(on, np.maximum(h, top - ground), h)
    gmin = float(np.nanmin(ground))
    rgb = np.stack([
        np.where(cls == HARD_CLS, HARD_R, cls.astype("int32") * 40),
        np.clip(np.round(h * 4), 0, 255),
        np.clip(np.round((ground - gmin) * 2), 0, 255),
    ], axis=-1).astype("uint8")
    _save_png(Image.fromarray(rgb, "RGB"), path)
    return {"size": n, "res": res_m, "ground_min": round(gmin, 1),
            "lidar": bool(t.lidar.mean() > 0.5)}


# ---------------------------------------------------------------- spots

HEAT_FROM = 0.4      # the heat layer colours final scores (0..1, the same number as the cards) from here...
HEAT_FROM_LO = 0.47  # ...or here on the zoomed-out layer, which keeps each block's best so cuts higher...
HEAT_TO = 0.7        # ...and is full colour from here up (about the best 0.1% of Newcastle's land)


def _heat_png(region: Region, final: np.ndarray, eligible: np.ndarray, path: Path, block: int = 1) -> list:
    """Heat overlay of the absolute final score, so it agrees with the cards and a dull region shows
    less colour than a great one. block > 1 max-pools first (for the zoomed-out layer, where 25 m
    pixels vanish)."""
    from rasterio.enums import Resampling

    s = np.where(eligible, final, 0.0).astype("float32")
    if block > 1:
        h, w = s.shape
        s = s[: h - h % block, : w - w % block].reshape(h // block, block, w // block, block).max(axis=(1, 3))
    s, corners = to_mercator(region, s, CELL * block, CELL * block / 2, Resampling.nearest)
    cut = HEAT_FROM if block == 1 else HEAT_FROM_LO
    t = np.clip((s - cut) / (HEAT_TO - cut), 0, 1)
    # Palette PNG: index 0 is transparent, 1..255 run along the ramp. Far smaller than RGBA, and
    # no visible banding, since the ramp only has 255 steps on screen anyway.
    idx = np.where(t > 0, 1 + np.round(t * 254), 0).astype("uint8")
    lv = np.linspace(0, 1, 255)
    # Spotter 3-band lime ramp (#eef6c4 -> #dcf27f -> #c6f432), keeping monotonic alpha for client decoding
    rgb = np.where(
        lv[:, None] < 1 / 3,
        np.array([238, 246, 196]),
        np.where(lv[:, None] < 2 / 3, np.array([220, 242, 127]), np.array([198, 244, 50])),
    )
    alpha = np.round(30 + 190 * lv ** 1.2)
    _palette_png(idx, [(0, 0, 0, 0)] + [(*c, a) for c, a in zip(rgb.astype(int), alpha.astype(int))], path)
    return corners


def _palette_png(idx: np.ndarray, colours: list[tuple], path: Path) -> None:
    """Indexed PNG with per-entry alpha (tRNS): far smaller than RGBA for overlays with few colours."""
    im = Image.fromarray(idx, "P")
    im.putpalette([v for c in colours for v in c[:3]])
    im.save(path, optimize=True, transparency=bytes(int(c[3]) for c in colours))


WINDS = ("north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west")


def tell_apart(feats: list[dict], xy: list[tuple[float, float]]) -> None:
    """Spots that share a name and a place say which part of it they're in, "Riverside Park (south)", so a
    big park with three spots doesn't read like the same spot three times. Two on the same side: the one
    further out keeps the side and the other is the middle. `xy` is each spot's BNG position."""
    groups: dict[tuple, list[int]] = {}
    for i, f in enumerate(feats):
        groups.setdefault((f["properties"]["title"], f["properties"]["locality"]), []).append(i)
    for idx in groups.values():
        if len(idx) < 2:
            continue
        off = np.array([xy[i] for i in idx], dtype=float)
        off -= off.mean(axis=0)
        words = [WINDS[round(math.degrees(math.atan2(dx, dy)) / 45) % 8] for dx, dy in off]
        for w in set(words):
            same = [k for k, v in enumerate(words) if v == w]
            for k in same:
                if k != max(same, key=lambda j: np.hypot(*off[j])):
                    words[k] = "middle"
        seen: dict[str, int] = {}
        for i, w in zip(idx, words):  # best first, so a third on one side is the one numbered
            seen[w] = seen.get(w, 0) + 1
            feats[i]["properties"]["title"] += f" ({w})" if seen[w] == 1 else f" ({w} {seen[w]})"


def _gpx(feats: list[dict], title: str) -> str:
    """Waypoints for the spots, for OS Maps, Google My Maps, Gaia, a GPS..."""
    from xml.sax.saxutils import escape

    pts = []
    for f in feats:
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"]
        desc = f"Score {p['score']}. " + "; ".join(p["drivers"]) + ". " + p["legal"]["summary"]
        if p["legal"]["flags"]:
            desc += " Warnings: " + "; ".join(p["legal"]["flags"])
        pts.append(f'  <wpt lat="{lat}" lon="{lon}"><name>{escape(f"#{p["rank"]} {p["title"]}")}</name>'
                   f'<desc>{escape(desc)}</desc><sym>Flag</sym></wpt>')
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="fpv-spot-finder" '
            'xmlns="http://www.topografix.com/GPX/1/1">\n'
            f"  <metadata><name>{escape(title)}</name></metadata>\n" + "\n".join(pts) + "\n</gpx>\n")


def _drivers(comp_vals: dict[str, float], profile: scoring.Profile) -> list[str]:
    parts = scoring.rule_parts(comp_vals, profile)
    pos = [(k, float(v)) for k, v in parts.items() if profile.weights.get(k, 0) > 0 and k in scoring.COMPONENT_TEXT]
    pos.sort(key=lambda kv: -kv[1])
    return [scoring.COMPONENT_TEXT[k] for k, v in pos[:3] if v > 0.02]


def _line_mix(line: dict | None) -> str:
    """'3 gaps, 2 orbits, a dive' from a line's moves."""
    if not line:
        return ""
    from collections import Counter

    order = ["arch", "gap", "orbit", "dive", "skim"]
    n = Counter("skim" if m[0] in ("edge", "wall") else m[0] for m in line["moves"])
    words = {"gap": ("a gap", "gaps"), "orbit": ("an orbit", "orbits"), "dive": ("a dive", "dives"),
             "skim": ("a skim", "skims"), "arch": ("an arch", "arches")}
    return ", ".join(words[k][0] if n[k] == 1 else f"{n[k]} {words[k][1]}" for k in order if n[k])


def _why_text(k: str, key: str, s: dict) -> str:
    """One line per reason, with the numbers that earned it."""
    plural = lambda n, one, many: f"{n} {one if n == 1 else many}"
    away = lambda m: "right here" if m < 25 else f"{m} m away"
    texts = {
        "flow": (f"A {s['line_moves']}-move line over {s['line_m']} m" + (f": {s['line_mix']}" if s.get("line_mix") else "")
                 if s.get("line_moves", 0) >= 2 else "Obstacles you can chain into a run"),
        "gaps": (plural(s["gaps_whoop"], "whoop-sized gap", "whoop-sized gaps") + " to thread" if key == "cine85"
                 else plural(s["gaps"], "fly-through gap", "fly-through gaps") + " between trees or buildings"),
        "lone": plural(s["lone_trees"], "lone tree", "lone trees") + f" to orbit, tallest {s['lone_h_max']:.0f} m",
        "edges": f"{s['treeline_m']} m of tree line to skim" if s["treeline_m"] >= 30
        else f"{s['edge_m']} m of tree and building edges",
        "space": f"Open ground {s['open_r_m']} m out from the middle to carry speed" if s["open_r_m"] >= 50
        else f"{s['open_pct']}% open ground",
        "mix": f"Good mix: {s['tree_pct']}% trees, {s['open_pct']}% open",
        "vertical": f"Tall stuff to dive, up to {s['max_height_m']:.0f} m",
        "relief": f"{s['relief_m']:.0f} m of height change: banks and slopes to dive",
        "bando": f"Derelict building {away(s['bando_m'])}",
        "water": f"Water {s['water_m']} m away" if s["water_m"] >= 25 else "Right by the water",
        "bridge": f"Bridge or viaduct {away(s['bridge_m'])}",
        "beach": f"Beach {away(s['beach_m'])}: open sand along the water",
        "coast": f"Beach {away(s['beach_m'])}" if s["beach_m"] <= s["sea_m"] else f"The sea {away(s['sea_m'])}",
        "architecture": f"Buildings up to {s['bld_h_max']:.0f} m, {s['bld_pct']}% built up",
        "trees": f"{s['tree_pct']}% trees to weave through",
        "under": "Tall trees with see-through crowns: maybe room underneath (LiDAR can't see where branches start)",
        "landmark": f"Landmark {away(s['landmark_m'])}",
        "hero": f"Big landmark {away(s['hero_m'])} to fly round" if "hero_m" in s else "A big landmark to fly round",
        "plaza": "Open plaza between buildings",
        "sunset": f"{s['west_edge_m']} m of trees and walls facing the sunset, open ground in front"
        if min(s["sunset_deg"], s["sunrise_deg"]) > -1
        else f"Looks down on the sunset: the skyline west is {-s['sunset_deg']:.0f}° below you"
        if s["sunset_deg"] <= s["sunrise_deg"]
        else f"Looks down on the sunrise: the skyline east is {-s['sunrise_deg']:.0f}° below you",
        "public": "Public open space to fly from",
        "busy": f"Busy: {s['places']} shops, cafés and the like nearby" if s["places"]
        else "Pedestrian streets or squares nearby: expect people",
        "hazard": f"Power line, mast or crane {away(s['hazard_m'])}",
        "permission": "Land that needs the owner's permission",
        "wet": "Mostly water",
        "remote": f"{s['access_m']} m from the nearest path or road",
        "farm": "Farmland: crops or livestock, ask the farmer first",
        "road": f"Fast main road {away(s['road_busy_m'])}",
        "crowds": "Crowded place: never fly over people",
    }
    return texts.get(k, scoring.COMPONENT_TEXT.get(k, k))


def why(comp_vals: dict[str, float], profile: scoring.Profile, stats: dict, res: dict, r: int, c: int) -> list[dict]:
    """The score taken apart: points (out of 100) per reason, biggest first, penalties last.
    The rule part is 1 - taste of the score when there are seed spots (all of it without), shared out as
    scoring.rule_parts does: subjects share one budget, and a cap at the middle shows as one big minus.
    Taste's share grows with ratings (scoring.taste_share)."""
    has_taste = res["sim"] is not None
    taste = res.get("taste", scoring.TASTE) if has_taste else 0.0
    scale = 100 * (1 - taste) / (scoring.rule_total(profile) * max(res["top"], 1e-6))
    out = []
    for k, part in scoring.rule_parts(comp_vals, profile).items():
        pts = scale * float(part)
        if abs(pts) >= 0.5:
            out.append({"key": k, "text": _why_text(k, profile.key, stats), "pts": round(pts, 1)})
    if has_taste:
        out.append({"key": "taste", "text": "Like your favourite spots and 👍 ratings",
                    "pts": round(100 * taste * float(res["sim"][r, c]), 1)})
    out.sort(key=lambda d: -d["pts"])
    return out


def _flags_text(flag_bits: int) -> list[str]:
    return [txt for bit, txt in legal.FLAG_TEXT.items() if flag_bits & bit and bit != legal.FLAG_COMMON]


def _us_text(open_share: float, flags: int, key: str, ban: tuple[str, int] | None = None) -> str:
    """The one-line verdict for a US spot: land first, then the airport, then registration."""
    if open_share >= 0.9:
        t = "On public land where hobby flying is allowed as far as we know."
    elif open_share >= 0.3:
        t = f"Partly on open public land ({round(100 * open_share)}%): take off from that part. The rest needs its owner's OK."
    elif flags & legal.US_UNREAD:
        t = "On public land whose drone rules we haven't checked: ask whoever runs it first."
    else:
        t = "Not on land we know is open: ask the owner first."
    if flags & legal.US_LAANC:
        t += " Near an airport, so get LAANC approval before you fly (free, usually at once)."
    if ban:
        t += f" Drones are banned on the land next to it ({ban[0]}, {ban[1]} m from the middle): keep clear."
    return t + ("" if key == "cine85" else " Over 250 g it must be registered and have Remote ID.")


def _grid_name(r: Region, cx: float, cy: float) -> str:
    """A generated grid box is named after the two towns nearest its middle, e.g. 'Hexham and Prudhoe'."""
    path = WEB_DATA_DIR / r.key / "places.json"
    towns = [p for p in json.loads(path.read_text()) if p[3] == 1] if path.exists() else []
    if not towns:
        return r.name
    towns.sort(key=lambda p: math.hypot((p[1] - cx) * math.cos(math.radians(cy)), p[2] - cy))
    return " and ".join(t[0] for t in towns[:2])


def write_regions_index() -> list[dict]:
    """web/public/data/regions.json: every region that has web data, for the app's region picker, or only
    the ones config/app.toml lists."""
    import tomllib

    from .config import CONFIG_DIR, load_regions

    app = CONFIG_DIR / "app.toml"
    shown = tomllib.loads(app.read_text()).get("regions") if app.exists() else None
    hand = set(load_regions(grid=False))
    out = []
    for key, r in load_regions().items():
        if not (WEB_DATA_DIR / key / "meta.json").exists() or (shown and key not in shown):
            continue
        w, s, e, n = r.lonlat_bbox()
        cx, cy = bng_to_lonlat((r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2)
        out.append({
            "key": key,
            "name": _grid_name(r, cx, cy) if key not in hand else r.name,
            "center": [round(cx, 5), round(cy, 5)],
            "bbox": [round(v, 5) for v in (w, s, e, n)],
            **({"bbox_bng": list(r.bbox)} if COUNTRY == "gb" else {"country": COUNTRY}),
            "hand": key in hand,
        })
    WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = WEB_DATA_DIR / f"regions.json.{os.getpid()}"  # parallel queue jobs each rewrite it
    tmp.write_text(json.dumps(out))
    tmp.replace(WEB_DATA_DIR / "regions.json")
    write_national(out)
    return out


NATIONAL_TOP = 60  # spots per region and drone in the zoomed-out, whole-country layer
_GRID_KEY = re.compile(r"^g[a-z]{2}\d\d$")


@functools.lru_cache(maxsize=4)
def _owner_index(keys: tuple[str, ...]):
    from .config import load_regions

    regions = load_regions()
    return regions, set(load_regions(grid=False)), [regions.get(k) for k in keys]


def _is_hand_entry(r: dict) -> bool:
    if isinstance(r.get("hand"), bool):
        return r["hand"]
    return not _GRID_KEY.match(r.get("key", ""))


def owner_of(regions: list[dict], lon: float, lat: float) -> int | None:
    """Index of the region a point belongs to on the one big map. Uses seams.owner on BNG boxes
    (hand-made before grid, then nearest centre, then listing order) — from each entry's `bbox_bng`
    or configured regions — matching score_and_export and web/src/national.js ownerOf. Falls back
    to lon/lat boxes when no BNG boxes are available."""
    from . import seams
    from .config import lonlat_to_bng

    if not regions:
        return None
    if all(r.get("bbox_bng") for r in regions):
        x, y = lonlat_to_bng(lon, lat)
        best, best_key = None, None
        for i, r in enumerate(regions):
            b = r["bbox_bng"]
            if not seams.contains(b, x, y):
                continue
            cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
            key = (0 if _is_hand_entry(r) else 1, (x - cx) ** 2 + (y - cy) ** 2, i)
            if best_key is None or key < best_key:
                best, best_key = i, key
        return best
    all_regions, hand, boxes = _owner_index(tuple(r.get("key", "") for r in regions))
    known = [b for b in boxes if b is not None]
    if known:
        x, y = lonlat_to_bng(lon, lat)
        got = seams.owner(x, y, known, all_regions, hand)
        if len(known) == len(regions):
            return boxes.index(got) if got is not None else None
        if got is not None:
            return boxes.index(got)
    best, best_key = None, None
    k = math.cos(math.radians(lat))
    for i, r in enumerate(regions):
        w, s, e, n = r["bbox"]
        if not (w <= lon <= e and s <= lat <= n):
            continue
        key = (0 if _is_hand_entry(r) else 1, ((lon - r["center"][0]) * k) ** 2 + (lat - r["center"][1]) ** 2, i)
        if best_key is None or key < best_key:
            best, best_key = i, key
    return best


def write_national(regions: list[dict]) -> None:
    """web/public/data/national_<drone>.json: the best NATIONAL_TOP spots of every region, each in the
    region that owns its ground, for the map when it's zoomed out across the country:
    {"regions": [keys], "spots": [[lon, lat, score, region index, id, title], ...]}. Also each region's
    dots_<drone>.json: all the spots it owns, [[lon, lat, score, id, title], ...] best first."""
    by_profile: dict[str, list] = {}
    for i, r in enumerate(regions):
        meta_path = WEB_DATA_DIR / r["key"] / "meta.json"
        try:
            profiles = list(json.loads(meta_path.read_text()).get("profiles", {}))
        except (OSError, ValueError):
            continue
        for prof in profiles:
            path = WEB_DATA_DIR / r["key"] / f"spots_{prof}.geojson"
            try:
                feats = json.loads(path.read_text())["features"]
            except (OSError, ValueError, KeyError):
                continue
            feats.sort(key=lambda f: f["properties"].get("rank", 1e9))
            rows = by_profile.setdefault(prof, [])
            dots = []
            for f in feats:
                lon, lat = f["geometry"]["coordinates"][:2]
                if owner_of(regions, lon, lat) != i:
                    continue
                p = f["properties"]
                dots.append([round(lon, 5), round(lat, 5), p.get("score", 0), p["id"], p.get("title", "")])
            rows.extend([lon, lat, score, i, sid, title] for lon, lat, score, sid, title in dots[:NATIONAL_TOP])
            # every spot this region owns, as bare dots, for the map once it's zoomed in on a region
            # that isn't the active one (the full spots file is ~40x bigger and has to be filtered)
            out = WEB_DATA_DIR / r["key"] / f"dots_{prof}.json"
            tmp = out.with_name(f"{out.name}.{os.getpid()}")
            tmp.write_text(json.dumps(dots, separators=(",", ":")))
            tmp.replace(out)
    keys = [r["key"] for r in regions]
    write_national_bandos(regions, keys)
    for prof, rows in by_profile.items():
        tmp = WEB_DATA_DIR / f"national_{prof}.json.{os.getpid()}"
        tmp.write_text(json.dumps({"regions": keys, "spots": rows}, separators=(",", ":")))
        tmp.replace(WEB_DATA_DIR / f"national_{prof}.json")


def _bando_id(f: dict) -> str:
    """The id the app gives a bando (web/src/detail.js bandoId): w123 from its OSM link, else its place."""
    m = re.search(r"/(node|way|relation)/(\d+)", f["properties"].get("osm") or "")
    if m:
        return f"{m.group(1)[0]}{m.group(2)}"
    lon, lat = f["geometry"]["coordinates"][:2]
    return f"{lon:.5f},{lat:.5f}"


def write_national_bandos(regions: list[dict], keys: list[str]) -> None:
    """web/public/data/national_bandos.json: every region's bandos, each in the region that owns its ground,
    so the zoomed-out map can show them all, not just the active region's:
    {"regions": [keys], "bandos": [[lon, lat, region index, state, height, area, name, kind, id], ...]},
    the ones still standing first and the biggest of those first. There are only a few per region."""
    rows = []
    for i, r in enumerate(regions):
        try:
            feats = json.loads((WEB_DATA_DIR / r["key"] / "bandos.geojson").read_text())["features"]
        except (OSError, ValueError, KeyError):
            continue
        for f in feats:
            lon, lat = f["geometry"]["coordinates"][:2]
            if owner_of(regions, lon, lat) != i:
                continue
            p = f["properties"]
            rows.append([round(lon, 5), round(lat, 5), i, p.get("s", -1), p.get("h"), p.get("a", 0), p.get("n") or "",
                         p.get("k", ""), _bando_id(f)])
    rows.sort(key=lambda b: (b[3] != 1, -(b[4] or 0) * (b[5] or 0)))
    tmp = WEB_DATA_DIR / f"national_bandos.json.{os.getpid()}"
    tmp.write_text(json.dumps({"regions": keys, "bandos": rows}, separators=(",", ":")))
    tmp.replace(WEB_DATA_DIR / "national_bandos.json")


class SpotContext:
    """What every spot's card reads, opened once per region: names, ground, gaps, lone trees, heights."""

    def __init__(self, region: Region):
        from .context import load_dtm

        self.region = region
        self.namer = Namer(region)
        self.ground = Ground(region)
        self.gaps = pd.read_parquet(region.out_dir / "gaps.parquet")
        self.lone = pd.read_parquet(region.out_dir / "lone.parquet")
        self.gap_tree = STRtree(shapely.points(self.gaps.x.values, self.gaps.y.values)) if len(self.gaps) else None
        self.lone_tree = STRtree(shapely.points(self.lone.x.values, self.lone.y.values)) if len(self.lone) else None
        self.reader = HeightReader(region)
        self.dtm, _ = load_dtm(region)
        self.decks = Decks(region)


def spot_feature(ctx: SpotContext, key: str, res: dict, cells: dict, r: int, c: int, rank: int, extras: bool,
                 preview: dict | None, parks: tuple | None = None) -> dict:
    """One spot as a GeoJSON Feature, the card's extras (DETAIL_KEYS) still in its properties. extras: work
    out its line and cine shot too (write_all does that for the spots that get a 3D preview)."""
    region = ctx.region
    x, y = cell_center(region, r, c)
    lon, lat = bng_to_lonlat(x, y)
    comp_vals = {k: round(float(v[r, c]), 3) for k, v in res["comps"].items()}
    title, locality = ctx.namer.name(x, y)
    profile = scoring.PROFILES[key]
    park = park_mod.name_at(*parks, r, c) if parks else None
    park_spot = (r, c) in res.get("park_spots", ())
    if park_spot and park.lower() not in title.lower():
        title = park
    R = profile.radius_cells
    H, W = res["final"].shape
    win = (slice(max(r - R, 0), min(r + R + 1, H)), slice(max(c - R, 0), min(c + R + 1, W)))
    ws = lambda k: float(cells[k][win].sum())
    wm = lambda k: float(cells[k][win].mean())
    wmax = lambda k: float(cells[k][win].max())
    wmin = lambda k: float(cells[k][win].min())
    flag_bits = int(np.bitwise_or.reduce(cells["flags"][win].astype("int64").ravel()))
    # Take-off: an open, path-adjacent cell in the window, legal for this drone if there is one.
    best, best_cost = (r, c), 1e9
    for rr in range(win[0].start, win[0].stop):
        for cc in range(win[1].start, win[1].stop):
            if cells["open_frac"][rr, cc] < 0.5 or cells["a1_frac"][rr, cc] < 0.9 or (
                    "inst_frac" in cells and cells["inst_frac"][rr, cc] >= scoring.INSTITUTION_MAX):
                continue
            cost = cells["dist_path"][rr, cc] + 0.5 * CELL * math.hypot(rr - r, cc - c)
            if cells[profile.legal_key][rr, cc] < 0.9:
                cost += 300
            if cost < best_cost:
                best, best_cost = (rr, cc), cost
    tx, ty = cell_center(region, *best)
    tlon, tlat = bng_to_lonlat(tx, ty)
    near_gaps, near_lone = [], []
    radius = (R + 0.5) * CELL + 25
    if ctx.gap_tree is not None:
        idx = ctx.gap_tree.query(Point(x, y).buffer(radius))
        sub = ctx.gaps.iloc[idx].sort_values("flank_h_m", ascending=False).head(30)
        near_gaps = _format_gaps(sub, x, y)
    if ctx.lone_tree is not None:
        idx = ctx.lone_tree.query(Point(x, y).buffer(radius))
        sub = ctx.lone.iloc[idx].sort_values("height_m", ascending=False).head(15)
        for _, lq in sub.iterrows():
            llon, llat = bng_to_lonlat(lq.x, lq.y)
            near_lone.append([round(llon, 6), round(llat, 6), round(lq.height_m, 1),
                              round(lq.x - x, 1), round(lq.y - y, 1)])
    spot_id = f"{r}-{c}"
    line, lines_out = None, []
    line_key = LINE_KEYS.get(key)
    if line_key and extras:
        lines_out = spot_lines(ctx.reader, x, y, line_key, (R + 0.5) * CELL, (tx, ty), ground=ctx.ground)
        line = lines_out[0] if lines_out else None
    shot = spot_shot(ctx.reader, ctx.namer, x, y, (tx, ty), ctx.ground, ctx.dtm) if key == "cine5" and extras else None
    # Where to stand: with a run or a shot, where the leg in to it is clear too; without one, at least
    # out of gardens, car parks and roads.
    tk = line["takeoff_xy"] if line else shot.pop("takeoff_xy") if shot else None
    if tk is None:
        tk = snap_takeoff(ctx.reader, tx, ty, whoop=key == "cine85", ground=ctx.ground)
    tx, ty = round(tk[0]), round(tk[1])
    tlon, tlat = bng_to_lonlat(tx, ty)
    on, on_name = ctx.ground.at(tx, ty)
    br, bc = cell_of(region, (tx, ty))
    best = (min(max(br, 0), H - 1), min(max(bc, 0), W - 1))
    gr = os_grid_ref(x, y)
    a3_clear = wm("a3_frac")
    if COUNTRY == "us":
        a_txt = _us_text(a3_clear, flag_bits, profile.key, legal_us.nearest_ban(region, x, y, (R + 0.5) * CELL + 50))
    elif profile.legal_key == "a3_frac":
        if a3_clear >= 0.9:
            a_txt = ("Open A3: clear of the A3 distances (150 m from houses, businesses and parks; 50 m from "
                     "buildings and busy roads).")
        elif a3_clear >= 0.3:
            a_txt = (f"Partly A3-clear ({round(100 * a3_clear)}%). Keep the 5\" in the clear part; the grey "
                     "overlay shows where it isn't. The rest is fine for a sub-250 g drone under A1.")
        else:
            a_txt = ("Not A3-clear: houses, businesses or a park within 150 m, so an 800 g quad is outside "
                     "the Open A3 rules here. A sub-250 g drone can fly it under A1.")
    else:
        a_txt = "Open A1 (under 250 g): outside flight restriction zones. Never fly over crowds."
    props = {
        "id": spot_id, "profile": key, "rank": rank,
        "score": round(100 * float(res["final"][r, c])), "rules": round(100 * float(res["rule_rank"][r, c])),
        "taste": None if res["sim"] is None else round(100 * float(res["sim"][r, c])),
        "title": title, "locality": locality, "gridref": gr,
        "components": comp_vals, "drivers": _drivers(comp_vals, profile),
        "why": None,
        "stats": {
            "gaps": int(ws("gaps")), "gaps_whoop": int(ws("gaps_whoop")), "lone_trees": int(ws("lone")),
            "edge_m": int(ws("edge_tree_m") + ws("edge_bld_m")), "open_pct": round(100 * wm("open_frac")),
            "tree_pct": round(100 * wm("tree_frac")), "bld_pct": round(100 * wm("bld_frac")),
            "max_height_m": round(wmax("h_p90"), 1), "relief_m": round(wmax("relief_250"), 1),
            "water_m": int(wmin("dist_water")), "bando_m": int(wmin("dist_bando")),
            "bridge_m": int(wmin("dist_bridge_fly" if key == "freestyle5" and "dist_bridge_fly" in cells
                                 else "dist_bridge")), "path_m": int(wmin("dist_path")),
            "parking_m": int(wmin("dist_parking")), "hazard_m": int(wmin("dist_hazard")),
            "places": int(ws("places_n")), "buildings": int(ws("bld_n")),
            "lidar_pct": round(100 * wm("lidar_frac")),
            "gaps_all": int(ws("gaps_all")), "west_edge_m": int(ws("edge_w_m")), "treeline_m": int(ws("treeline_m")),
            "open_r_m": int(wmax("open_r_m")), "sunset_deg": round(wmin("sunset_horizon"), 1),
            "sunrise_deg": round(wmin("sunrise_horizon"), 1),
            # exposure hint, not scored: how far the middle sits above the ground within 300 m (+ on a
            # hilltop or ridge, in the wind; - in a dip or valley, sheltered)
            "exposure_m": round(float(cells["tpi_600"][r, c]), 1) if "tpi_600" in cells else None,
            "access_m": int(wmin("dist_access")), "road_busy_m": int(wmin("dist_road_busy")),
            "beach_m": int(min(wmin("dist_beach"), 99999)), "sea_m": int(min(wmin("dist_sea"), 99999)),
            "landmark_m": int(wmin("dist_landmark")),
            "hero_m": int(wmin("dist_hero" if "dist_hero" in cells else "dist_icon")),
            "lone_h_max": round(wmax("lone_h_max"), 1), "bld_h_max": round(wmax("bld_h_max"), 1),
            "gap_q": round(ws("gq5" if key != "cine85" else "gqw"), 1),
            "line_moves": len(line["moves"]) if line else int(wmax("line5_n" if key != "cine85" else "linew_n")),
            "line_m": line["length_m"] if line else int(wmax("line5_m" if key != "cine85" else "linew_m")),
            "line_mix": _line_mix(line),
        },
        "legal": {"summary": a_txt, "flags": _flags_text(flag_bits), "a3_clear_pct": round(100 * a3_clear),
                  "a3_edge_m": int(wmin("dist_a3_edge"))},
        "takeoff": {"lon": round(tlon, 6), "lat": round(tlat, 6), "dx": tx - x, "dy": ty - y,
                    "path_m": int(cells["dist_path"][best]), "parking_m": int(cells["dist_parking"][best]),
                    "on": on, "on_name": on_name},
        "gaps_list": near_gaps, "lone_list": near_lone, "preview": preview, "line": line,
        "lines": lines_out or None, "shot": shot,
        "links": {
            "satellite": f"https://www.google.com/maps/@{lat:.6f},{lon:.6f},250m/data=!3m1!1e3",
            "streetview": f"https://www.google.com/maps/@?api=1&map_action=pano&viewpoint={lat:.6f},{lon:.6f}",
            **({} if COUNTRY != "gb" else {
            "geograph": f"https://www.geograph.org.uk/gridref/{gr[:2]}{gr[2:4]}{gr[5:7]}",
            "osmaps": f"https://explore.osmaps.com/pin?lat={lat:.6f}&lon={lon:.6f}&zoom=16",
            "dronemap": "https://dronesafetymap.co.uk/"}),
            **({"dronemap": "https://faa.maps.arcgis.com/apps/webappviewer/index.html?id=9c2e4406710048e19806ebf6a06754ad"}
               if COUNTRY == "us" else {}),
        },
    }
    props["why"] = why(comp_vals, profile, props["stats"], res, r, c)
    # what the list's type chips filter on: the reasons worth 2+ points (the why list itself loads later)
    props["kinds"] = [w["key"] for w in props["why"] if w["pts"] >= 2] + (["park"] if park else [])
    if park:
        props["park"] = park
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(lon, 6), round(lat, 6)]},
            "properties": props}

def write_all(region: Region, cells: dict, results: dict, meta: dict, seeds: list[Seed], previews: int = 100_000,
              parks: tuple | None = None) -> None:
    out = web_dir(region)
    for old in (out / "previews").glob("*.png"):  # spot ids change between runs
        old.unlink()
    legal_corners = write_legal_layers(region)
    ctx = SpotContext(region)
    reader, dtm, decks = ctx.reader, ctx.dtm, ctx.decks
    done_previews: dict[tuple[int, int], dict] = {}
    # every bando, for the map, with a close-up 3D model of each one still standing
    meta["bandos"] = bando_mod.write(region, out, lambda x, y, path: write_preview(
        reader, dtm, region, x, y, path, BANDO_PREVIEW_M, BANDO_PREVIEW_RES, decks))

    # 3D buildings are built on their own (python -m spotfinder.buildings3d <region>); keep them listed
    from .buildings3d import info as buildings3d_info

    if (b3d := buildings3d_info(region)) and (out / "buildings").exists():
        meta["buildings3d"] = b3d

    for key, res in results.items():
        profile = scoring.PROFILES[key]
        heat_corners = _heat_png(region, res["heat"], res["eligible"], out / f"heat_{key}.png")
        heat_lo_corners = _heat_png(region, res["heat"], res["eligible"], out / f"heatlo_{key}.png", block=4)
        feats, feats_xy = [], []
        for rank, (r, c) in enumerate(res["spots"], start=1):
            park_spot = (r, c) in res.get("park_spots", ())
            x, y = cell_center(region, r, c)
            lon, lat = bng_to_lonlat(x, y)
            spot_id = f"{r}-{c}"
            preview = None
            if rank <= previews or park_spot:
                if (r, c) not in done_previews:
                    pm = write_preview(reader, dtm, region, x, y, out / "previews" / f"{spot_id}.png", decks=decks)
                    done_previews[(r, c)] = pm
                preview = {"file": f"previews/{spot_id}.png", **done_previews[(r, c)],
                           "center": [round(lon, 6), round(lat, 6)], "bng": [x, y]}
            feats.append(spot_feature(ctx, key, res, cells, r, c, rank, rank <= previews, preview, parks))
            feats_xy.append((x, y))
        tell_apart(feats, feats_xy)
        (out / f"spots_{key}.gpx").write_text(_gpx(feats, f"{profile.label} spots, {region.name}"))
        # The list only needs the summary; the spot card's extras load after the list is up (and the ones a
        # spot hasn't got, like a cine spot's line, are left out).
        details = {f["properties"]["id"]: {k: v for k in DETAIL_KEYS if (v := f["properties"].pop(k, None)) is not None}
                   for f in feats}
        (out / f"spots_{key}.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": feats},
                                                             separators=(",", ":")))
        (out / f"spot_details_{key}.json").write_text(json.dumps(details, separators=(",", ":")))
        log.info("wrote %d %s spots", len(feats), key)

    seed_out = []
    H, W = cells["a3_frac"].shape
    for s in seeds:
        res = results.get(s.profile)
        r, c = cell_of(region, s.bng)
        if not (0 <= r < H and 0 <= c < W):
            continue  # another region's seed: it still steers the ranking here, but isn't on this map
        entry = {"name": s.name, "profile": s.profile, "lon": s.lon, "lat": s.lat, "radius_m": s.radius_m,
                 "note": s.note, "a3_frac": round(float(cells["a3_frac"][r, c]), 2),
                 "a1_frac": round(float(cells["a1_frac"][r, c]), 2),
                 "flags": _flags_text(int(cells["flags"][r, c]))}
        if res is not None:
            # Scored like a spot: at the best cell of the area you named, not just its middle.
            br, bc = max((rc for rc in cells_within(region, s.bng, s.radius_m) if 0 <= rc[0] < H and 0 <= rc[1] < W),
                         key=lambda rc: res["style_final"][rc])
            entry["components"] = {k: round(float(v[br, bc]), 3) for k, v in res["style"].items()}
            entry["score"] = round(100 * float(res["style_final"][br, bc]))
        if (r, c) not in done_previews:
            x, y = cell_center(region, r, c)
            done_previews[(r, c)] = write_preview(reader, dtm, region, x, y, out / "previews" / f"{r}-{c}.png", decks=decks)
        x, y = cell_center(region, r, c)
        lon, lat = bng_to_lonlat(x, y)
        entry["preview"] = {"file": f"previews/{r}-{c}.png", **done_previews[(r, c)],
                            "center": [round(lon, 6), round(lat, 6)], "bng": [x, y]}
        seed_out.append(entry)
    _flush_pngs()

    xmin, ymin, xmax, ymax = region.bbox
    site_meta = {
        "region": {"key": region.key, "name": region.name, "bbox_bng": [xmin, ymin, xmax, ymax],
                   "corners": corners_lonlat(region), "center": list(bng_to_lonlat((xmin + xmax) / 2, (ymin + ymax) / 2)),
                   "heat_corners": heat_corners, "heat_lo_corners": heat_lo_corners,
                   "legal_corners": legal_corners,
                   "legal_res_m": LEGAL_RES, "cell_m": CELL},
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "sources": meta,
        "profiles": {k: {"label": p.label, "short": p.short, "drone": p.drone, "category": p.category,
                         "weights": p.weights, "radius_m": (p.radius_cells + 0.5) * CELL,
                         "components": {c: scoring.COMPONENT_TEXT.get(c, c) for c in p.weights}}
                     for k, p in scoring.PROFILES.items()},
        "country": COUNTRY,
        "legal_codes": _legal_codes(),
        "flag_bits": {str(b): t for b, t in legal.FLAG_TEXT.items()},
        "seeds": seed_out,
        "preview": {"size_m": PREVIEW_M, "res_m": PREVIEW_RES,
                    "classes": ["ground", "water", "road", "path", "tree", "building"]},
    }
    (out / "meta.json").write_text(json.dumps(site_meta, indent=2))
    write_offline_list(out, site_meta["generated_at"])


def _legal_codes() -> dict[str, str]:
    if COUNTRY == "us":
        from .legal_us import LAND_TEXT

        return {str(CODE_CLEAR): "Public land where hobby flying is allowed as far as we know",
                str(CODE_FRZ): "Airport airspace without automatic approval",
                str(CODE_RESTRICTED): "Drones not allowed here", **{str(k): v for k, v in LAND_TEXT.items()}}
    return {
        str(CODE_CLEAR): "Clear of restriction zones; OK for A3 distances",
        str(CODE_FRZ): "Flight Restriction Zone: no flying without permission from the airport/prison",
        str(CODE_RESTRICTED): "Prohibited or restricted area",
        str(CODE_A3_RES): "Within 150 m of housing (A3 no-go; fine for a sub-250 g whoop)",
        str(CODE_A3_COM): "Within 150 m of commercial/industrial land, a school or a hospital (A3 no-go)",
        str(CODE_A3_REC): "Within 150 m of a park or recreational area (A3 no-go)",
        str(CODE_A3_BLD): "Within 50 m of a building (A3 no-go)",
        str(CODE_A3_ROAD): "Within 50 m of a busy road (A3 no-go)",
    }


def write_offline_list(out: Path, generated_at: str) -> None:
    """What the service worker fetches for offline use: everything but the 3D previews and GPX."""
    files = sorted(p.relative_to(out).as_posix() for p in out.rglob("*")
                   if p.is_file() and p.suffix != ".gpx" and p.name != "offline.json"
                   and p.relative_to(out).parts[0] != "previews")
    (out / "offline.json").write_text(json.dumps({"generated_at": generated_at, "files": files}, indent=0))
