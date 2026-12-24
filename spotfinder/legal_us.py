"""The United States version of the legal layers: whose land it is, and the FAA's airspace.

There is no A3 there. Flying for fun (49 USC 44809) means: under 400 ft, in sight, and near an airport only with
the FAA's approval first (LAANC: free, usually at once, up to the height the FAA's grid gives; where the grid says 0 ft
there's no automatic approval). Over 250 g the drone must be registered and carry Remote ID. What decides whether you
can use a spot is the land: take-off is banned in national parks, refuges, wilderness and by many cities, and
private land needs its owner. So the map's grey ("not A3-clear" in Britain) means "not confirmed open land" here.

Sources: FAA open data (class airspace, UAS facility maps, special use airspace, security restrictions), USGS PAD-US
with config/us/us_land_rules.toml. Neither knows temporary restrictions (TFRs) or a city's newest rule."""

from __future__ import annotations

import datetime as dt
import functools
import json
import logging
import time

import geopandas as gpd
import requests
import shapely
from shapely.geometry import shape

from .config import Region

log = logging.getLogger(__name__)

FAA = "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services"
LAYERS = {
    "class": ("Class_Airspace", ["NAME", "CLASS", "LOCAL_TYPE", "LOWER_VAL", "LOWER_CODE", "UPPER_VAL", "UPPER_CODE"]),
    "grid": ("FAA_UAS_FacilityMap_Data", ["CEILING", "APT1_NAME", "MAP_EFF"]),
    "special": ("Special_Use_Airspace", ["NAME", "TYPE_CODE", "LOWER_VAL", "LOWER_CODE", "UPPER_VAL", "TIMESOFUSE"]),
    "security": ("Part_Time_National_Security_UAS_Flight_Restrictions", []),
    "defense": ("National_Defense_Airspace_TFR_Areas", []),
}
PAGE = 1000
PAD = 5000

LAND_OPEN, LAND_ASK, LAND_UNREAD = 0, 10, 11     # codes in legal20.npz (10+ = the page's grey)
LAND_TEXT = {
    LAND_ASK: "Not mapped as public land: you need the owner's OK",
    LAND_UNREAD: "Public land, but its drone rules haven't been checked yet: ask whoever runs it",
}


def _get(url: str, params: dict) -> dict:
    err = None
    for i in range(4):
        try:
            r = requests.post(url, data=params, timeout=90)
            r.raise_for_status()
            d = r.json()
            if "error" not in d:
                return d
            err = d["error"]
            if d["error"].get("code") == 429:      # their quota is per minute
                time.sleep(62)
        except (requests.RequestException, ValueError) as e:
            err = e
        time.sleep(2 ** i)
    raise RuntimeError(f"{url}: {err}")


def fetch_airspace(region: Region, refresh: bool = False) -> dict:
    """The FAA layers over the region as GeoJSON features, cached with the day they were read."""
    cache = region.cache_dir / "faa.json"
    if cache.exists() and not refresh:
        return json.loads(cache.read_text())
    w, s, e, n = region.lonlat_bbox(pad_m=PAD)
    out = {"read": dt.date.today().isoformat()}
    for key, (layer, fields) in LAYERS.items():
        url = f"{FAA}/{layer}/FeatureServer/0/query"
        # Not the airspace high above: the whole country's Class A alone eats the FAA's per-minute quota.
        where = "LOWER_CODE='SFC' AND LOWER_VAL=0" if key == "class" else "1=1"
        q = {"where": where, "geometryPrecision": 6, "geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": 4326,
             "outSR": 4326, "spatialRel": "esriSpatialRelIntersects", "outFields": ",".join(fields) or "*"}
        want = _get(url, {**q, "returnCountOnly": "true", "f": "json"})["count"]
        feats: list = []
        while len(feats) < want:
            page = _get(url, {**q, "resultOffset": len(feats), "resultRecordCount": PAGE, "f": "geojson"})["features"]
            if not page:
                break
            feats += page
        if len(feats) != want:     # half an airspace map would show closed sky as open
            raise RuntimeError(f"FAA {layer}: got {len(feats)} of {want}")
        out[key] = feats
        log.info("FAA %s: %d", layer, want)
    cache.write_text(json.dumps(out))
    return out


def surface_class(p: dict) -> bool:
    """Controlled airspace that starts at the ground: B, C, D, and E round an airport (E2-E4). Class E from 700 ft up
    doesn't matter to a drone, and the Mode C ring is about transponders."""
    from_ground = p.get("LOWER_CODE") == "SFC" and (p.get("LOWER_VAL") or 0) == 0
    return from_ground and (p.get("CLASS") in ("B", "C", "D") or str(p.get("LOCAL_TYPE")) in ("CLASS_E2", "CLASS_E3", "CLASS_E4"))


def load_airspace(region: Region, nofly: dict[str, int]) -> tuple[gpd.GeoDataFrame, str]:
    """Same columns as legal.load_airspace, plus `laanc`: approval needed first, but given automatically."""
    d = fetch_airspace(region)
    rows = []
    here = shapely.box(*region.lonlat_bbox(pad_m=PAD))      # the height grid was only fetched for here

    def add(geom, name, code, text, upper="", laanc=False, danger=False):
        if not geom.is_empty:
            rows.append({"name": name, "code": code, "danger": danger, "laanc": laanc, "lower_ft": 0.0,
                         "upper": upper, "text": text, "geometry": shapely.make_valid(geom)})

    # One zone per airport and height, not a hundred little squares.
    cells: dict[tuple, list] = {}
    for f in d["grid"]:
        p = f["properties"]
        cells.setdefault((p.get("APT1_NAME") or "Airport", int(p["CEILING"])), []).append(shape(f["geometry"]))
    covered = shapely.union_all([g for gs in cells.values() for g in gs]) if cells else shapely.Point()
    for (apt, ceil), gs in sorted(cells.items(), key=str):
        u = shapely.union_all(gs)
        if ceil == 0:
            add(u, apt, nofly["airport"], "The FAA's height limit here is 0 ft: no automatic approval. Ask through FAADroneZone, or fly elsewhere.")
        else:
            add(u, apt, 0, f"Near {apt}: get LAANC approval first (free, usually at once), up to {ceil} ft.", f"{ceil} ft", laanc=True)
    for f in d["class"]:
        p = f["properties"]
        if surface_class(p):       # the bits the height grid doesn't cover
            add(shapely.make_valid(shape(f["geometry"])).intersection(here).difference(covered.buffer(0.0003)).buffer(-0.0003).buffer(0.0003), p["NAME"].title(), nofly["airport"],
                "Controlled airspace from the ground up without a published drone height: ask the FAA first.")
    for f in d["special"]:
        p = f["properties"]
        t, low = p.get("TYPE_CODE"), p.get("LOWER_VAL") or 0
        if low > 400 and p.get("LOWER_CODE") in ("SFC", "AGL"):
            continue
        if t in ("P", "R"):
            add(shape(f["geometry"]), p["NAME"], nofly["prohibited" if t == "P" else "restricted"],
                f"{'Prohibited' if t == 'P' else 'Restricted'} area. {p.get('TIMESOFUSE') or ''}".strip())
        elif t in ("W", "A"):
            add(shape(f["geometry"]), p["NAME"], 0, "Warning or alert area: check it isn't active.", danger=True)
    for key in ("security", "defense"):
        for f in d[key]:
            p = {k.upper(): v for k, v in f["properties"].items()}
            add(shape(f["geometry"]), str(p.get("FACILITY") or p.get("BASE") or p.get("NAME") or "Security restriction"),
                nofly["prohibited"], "National security restriction: drones may not fly here.")
    g = gpd.GeoDataFrame(rows, geometry="geometry", crs="EPSG:4326") if rows else gpd.GeoDataFrame(
        {k: [] for k in ("name", "code", "danger", "laanc", "lower_ft", "upper", "text")}, geometry=[], crs="EPSG:4326")
    g = g[~g.geometry.is_empty].to_crs(region.crs).reset_index(drop=True)
    eff = max((f["properties"].get("MAP_EFF") or "" for f in d["grid"]), default="", key=lambda s: s[6:] + s[:5])
    return g, f"FAA open data read {d['read']}" + (f", height grid of {eff}" if eff else "")


def land(region: Region) -> gpd.GeoDataFrame:
    """PAD-US areas with a verdict (funnel.publicland)."""
    from .funnel import publicland

    g = publicland.classify(publicland.fetch(region))
    # Cities and counties are listed parcel by parcel, under the names on the deeds: those go by who runs them.
    local = g["Mang_Type"].isin(["LOC", "DIST"]) | g["Mang_Name"].isin(["CITY", "CNTY", "REG"])
    g["shown"] = g["Unit_Nm"].where(~local & g["Unit_Nm"].notna(), g["Loc_Mang"]).fillna(g["Unit_Nm"]).fillna("Protected land").astype(str)
    return g


@functools.lru_cache(maxsize=2)
def _bans(region_key: str) -> gpd.GeoDataFrame:
    from .config import load_region

    g = land(load_region(region_key))
    return g[g["verdict"] == "banned"].reset_index(drop=True)


def nearest_ban(region: Region, x: float, y: float, within_m: float) -> tuple[str, int] | None:
    """Who bans drones on the nearest banned land, and how far off it is in metres (None if further than within_m)."""
    return _nearest(_bans(region.key), x, y, within_m)


def _nearest(bans: gpd.GeoDataFrame, x: float, y: float, within_m: float) -> tuple[str, int] | None:
    hit, dist = bans.sindex.nearest(shapely.Point(x, y), return_all=False, max_distance=within_m, return_distance=True)
    return (bans["shown"].iloc[hit[1][0]], max(5, 5 * round(float(dist[0]) / 5))) if len(dist) else None
