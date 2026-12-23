"""US public land: who runs it, whether the public may walk on it, and whether drones may take off there.

Source: USGS PAD-US 4.1 (public domain), the official inventory of protected and public land, read through its map
service a box at a time. OSM won't do: it tags one national forest as a nature reserve and leaves its neighbours out.
What each land manager says about drones is in config/us/us_land_rules.toml, each with the page it was read on."""

from __future__ import annotations

import logging
import re
import tomllib

import geopandas as gpd
import requests
import shapely
from shapely.geometry import shape

from ..config import ROOT, Region

log = logging.getLogger(__name__)

SERVICE = ("https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Manager_Name_PADUS/FeatureServer/0/query")
FIELDS = ["Category", "Mang_Type", "Mang_Name", "Loc_Mang", "Loc_Own", "Des_Tp", "Unit_Nm", "Pub_Access"]
PAGE = 500
PAD = 1000

OPEN, BANNED, UNKNOWN = "open", "banned", "unknown"


def fetch(region: Region, refresh: bool = False) -> gpd.GeoDataFrame:
    """Every PAD-US area touching the region, on its grid, cached."""
    cache = region.cache_dir / "padus.parquet"
    if cache.exists() and not refresh:
        return gpd.read_parquet(cache)
    west, south, east, north = region.lonlat_bbox(pad_m=PAD)
    q = {"where": "1=1", "geometry": f"{west},{south},{east},{north}", "geometryType": "esriGeometryEnvelope",
         "inSR": 4326, "outSR": 4326, "spatialRel": "esriSpatialRelIntersects", "outFields": ",".join(["OBJECTID", *FIELDS]),
         "orderByFields": "OBJECTID", "geometryPrecision": 6, "f": "geojson"}
    want = _get({**q, "returnCountOnly": "true", "f": "json"})["count"]
    rows, geoms = [], []
    while len(rows) < want:
        page = _get({**q, "resultOffset": len(rows), "resultRecordCount": PAGE})["features"]
        if not page:
            break
        for f in page:
            rows.append(f["properties"])
            geoms.append(shape(f["geometry"]) if f["geometry"] else None)
    if len(rows) != want:  # a half-fetched ban list would show closed land as open
        raise RuntimeError(f"PAD-US: got {len(rows)} of {want} areas")
    g = gpd.GeoDataFrame(rows, geometry=geoms, crs="EPSG:4326")
    g = g[g.geometry.notna()].to_crs(region.crs)
    g["geometry"] = shapely.make_valid(g.geometry.values)
    g.to_parquet(cache)
    log.info("PAD-US: %d areas", len(g))
    return g


def _get(params: dict) -> dict:
    for attempt in range(4):
        try:
            r = requests.post(SERVICE, data=params, timeout=120)
            r.raise_for_status()
            d = r.json()
            if "error" not in d:
                return d
            err = d["error"]
        except (requests.RequestException, ValueError) as e:
            err = e
        log.warning("PAD-US try %d: %s", attempt + 1, err)
    raise RuntimeError(f"PAD-US: {err}")


def load_rules() -> list[dict]:
    with open(ROOT / "config" / "us" / "us_land_rules.toml", "rb") as f:
        rules = tomllib.load(f)["rule"]
    for r in rules:
        r["pattern"] = re.compile(r.get("name", ""), re.I)
    return rules


def _matches(rule: dict, a) -> bool:
    if "manager" in rule and a["Mang_Name"] not in rule["manager"]:
        return False
    if "designation" in rule and a["Des_Tp"] not in rule["designation"]:
        return False
    return "name" not in rule or any(rule["pattern"].search(str(a[k] or "")) for k in ("Loc_Mang", "Loc_Own", "Unit_Nm"))


def classify(g: gpd.GeoDataFrame, rules: list[dict] | None = None) -> gpd.GeoDataFrame:
    """Adds `verdict` (open, banned, unknown), `why`, and `walk` (the public may go there). The first rule that
    matches decides, so wilderness comes before the forest it's in. Easements are private land with a building
    restriction: the land manager's rule doesn't cover them and nobody may walk in."""
    rules = load_rules() if rules is None else rules
    g = g[~g["Category"].isin(["Easement", "Proclamation"])].copy()
    hits = [next((r for r in rules if _matches(r, a)), None) for a in g[FIELDS].to_dict("records")]
    g["verdict"] = [h["verdict"] if h else UNKNOWN for h in hits]
    g["why"] = [h["why"] if h else "" for h in hits]
    g["walk"] = g["Pub_Access"].isin(["OA", "RA"]).to_numpy()
    # "Open" needs both: a manager that allows drones and land you may stand on.
    g.loc[(g["verdict"] == OPEN) & ~g["walk"], "verdict"] = UNKNOWN
    return g


def layers(g: gpd.GeoDataFrame) -> dict[str, list]:
    """Shapes for the grid. A place is banned if any area over it is, open only if it isn't."""
    geoms = lambda m: [x for x in g.geometry[m] if not x.is_empty]
    return {"banned": geoms(g["verdict"] == BANNED), "open": geoms(g["verdict"] == OPEN),
            "unknown": geoms((g["verdict"] == UNKNOWN) & (g["Pub_Access"] == "OA"))}
