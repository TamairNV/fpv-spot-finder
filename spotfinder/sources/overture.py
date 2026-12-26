"""Overture Maps layers (OSM-derived land use, water, roads and paths, buildings, places).

Overture publishes GeoParquet on a public S3 bucket, sorted spatially, so a bbox
filter only pulls the row groups we need: a 40 x 40 km region is tens of MB, not
the whole planet.
"""

from __future__ import annotations

import logging
import os

import geopandas as gpd
import pandas as pd
import pyarrow.dataset as ds
import pyarrow.fs as pafs
import shapely
import shapely.ops

from ..config import BNG, Region

log = logging.getLogger(__name__)

RELEASE = os.environ.get("OVERTURE_RELEASE", "")       # empty: the newest there is (they delete old ones after ~2 months)
BUCKET = "overturemaps-us-west-2"

# theme, type, columns to keep (besides id/geometry)
LAYERS: dict[str, tuple[str, str, list[str]]] = {
    "land_use": ("base", "land_use", ["subtype", "class", "names", "source_tags"]),
    "land": ("base", "land", ["subtype", "class", "names", "source_tags"]),
    "water": ("base", "water", ["subtype", "class", "names", "source_tags"]),
    "infrastructure": ("base", "infrastructure", ["subtype", "class", "names", "source_tags"]),
    "buildings": ("buildings", "building", ["subtype", "class", "names", "height", "num_floors"]),
    "segments": ("transportation", "segment", ["subtype", "class", "names", "road_flags"]),
    "places": ("places", "place", ["basic_category", "taxonomy", "names", "confidence", "operating_status"]),
}


def _filesystem() -> pafs.S3FileSystem:
    kwargs = {"anonymous": True, "region": "us-west-2"}
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    if proxy:
        kwargs["proxy_options"] = proxy
    ca = os.environ.get("SSL_CERT_FILE") or os.environ.get("AWS_CA_BUNDLE")
    if ca:
        kwargs["tls_ca_file_path"] = ca
    return pafs.S3FileSystem(**kwargs)


def _release(fs) -> str:
    if RELEASE:
        return RELEASE
    return max(f.base_name for f in fs.get_file_info(pafs.FileSelector(f"{BUCKET}/release")) if f.type == pafs.FileType.Directory)


def _read(region: Region, theme: str, typ: str, cols: list[str]) -> pd.DataFrame:
    west, south, east, north = region.lonlat_bbox(pad_m=1000)
    fs = _filesystem()
    dataset = ds.dataset(f"{BUCKET}/release/{_release(fs)}/theme={theme}/type={typ}/", filesystem=fs, format="parquet")
    bbox_filter = (
        (ds.field("bbox", "xmin") <= east)
        & (ds.field("bbox", "xmax") >= west)
        & (ds.field("bbox", "ymin") <= north)
        & (ds.field("bbox", "ymax") >= south)
    )
    return dataset.to_table(filter=bbox_filter, columns=["id", "geometry", *cols]).to_pandas()


def _flatten(df: pd.DataFrame) -> pd.DataFrame:
    if "names" in df:
        df["name"] = df.pop("names").map(lambda n: (n or {}).get("primary") if isinstance(n, dict) else None)
    if "source_tags" in df:
        df["tags"] = df.pop("source_tags").map(lambda t: dict(t) if t is not None else {})
    if "taxonomy" in df:
        df["category"] = df.pop("taxonomy").map(lambda t: t.get("primary") if isinstance(t, dict) else None)
    if "road_flags" in df:
        df["is_bridge"] = df.pop("road_flags").map(_has_bridge_flag)
    return df


def _has_bridge_flag(flags) -> bool:
    if flags is None:
        return False
    for f in flags:
        values = f.get("values")
        if values is not None and "is_bridge" in list(values):
            return True
    return False


def fetch_layer(region: Region, layer: str, refresh: bool = False) -> gpd.GeoDataFrame:
    """Return the layer clipped to the region bbox (plus a 1 km pad), in BNG, cached as GeoParquet."""
    cache = region.cache_dir / f"overture_{layer}.parquet"
    if cache.exists() and not refresh:
        return gpd.read_parquet(cache)

    theme, typ, cols = LAYERS[layer]
    log.info("Overture %s: fetching %s/%s", layer, theme, typ)
    df = _flatten(_read(region, theme, typ, cols))
    gdf = gpd.GeoDataFrame(df, geometry=shapely.from_wkb(df.pop("geometry")), crs="EPSG:4326").to_crs(BNG)
    gdf = gdf[gdf.geometry.notna() & ~gdf.geometry.is_empty].reset_index(drop=True)
    # Parquet can't store dict columns with mixed keys well; keep tags as JSON-ish strings on disk.
    out = gdf.copy()
    if "tags" in out:
        out["tags"] = out["tags"].map(lambda t: "" if not t else repr(sorted(t.items())))
    out.to_parquet(cache)
    log.info("Overture %s: %d features", layer, len(gdf))
    return gdf if "tags" not in gdf else _restore_tags(out)


def _restore_tags(gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    import ast

    gdf = gdf.copy()
    gdf["tags"] = gdf["tags"].map(lambda s: dict(ast.literal_eval(s)) if s else {})
    return gdf


def load_layer(region: Region, layer: str) -> gpd.GeoDataFrame:
    gdf = fetch_layer(region, layer)
    if "tags" in gdf and len(gdf) and isinstance(gdf["tags"].iloc[0], str):
        gdf = _restore_tags(gdf)
    return gdf


# stretches of road and railway that aren't on the ground there: in a tunnel, inside a building, on a railway bridge, lifted
OFF_ROAD, OFF_RAIL = {"is_tunnel", "is_indoor"}, {"is_tunnel", "is_bridge", "is_abandoned", "is_under_construction"}


def off_ground(geometry, flags, which: set[str]) -> list:
    """The stretches of a line that carry one of these flags; `between` is a share of its length, none is all of it."""
    out = []
    for f in flags if flags is not None else []:
        if which & set(f["values"] if f.get("values") is not None else ()):
            a, b = f["between"] if f.get("between") is not None else (0.0, 1.0)
            out.append(shapely.ops.substring(geometry, a, b, normalized=True))
    return out


def load_off_ground(region: Region, refresh: bool = False) -> gpd.GeoDataFrame:
    """id of the segment + geometry of every such stretch, cached like a layer."""
    cache = region.cache_dir / "overture_offground.parquet"
    if cache.exists() and not refresh:
        return gpd.read_parquet(cache)
    df = _read(region, "transportation", "segment", ["subtype", "road_flags", "rail_flags"])
    lines = gpd.GeoSeries(shapely.from_wkb(df["geometry"]), crs="EPSG:4326").to_crs(BNG)      # metres first: the shares are of the real length
    ids, geom = [], []
    for i, sub, g, road, rail in zip(df["id"], df["subtype"], lines, df["road_flags"], df["rail_flags"]):
        parts = off_ground(g, rail, OFF_RAIL) if sub == "rail" else off_ground(g, road, OFF_ROAD) if sub == "road" else []
        ids += [i] * len(parts)
        geom += parts
    out = gpd.GeoDataFrame({"id": ids}, geometry=geom, crs=BNG)
    out.to_parquet(cache)
    log.info("Overture: %d stretches off the ground", len(out))
    return out


def load_bridges(region: Region, refresh: bool = False) -> gpd.GeoDataFrame:
    """id of the segment + geometry of every stretch of road or railway on a bridge (a segment's own `is_bridge` only says
    that some of it is, and it may be miles long). Cached like a layer."""
    cache = region.cache_dir / "overture_bridges.parquet"
    if cache.exists() and not refresh:
        return gpd.read_parquet(cache)
    df = _read(region, "transportation", "segment", ["subtype", "road_flags", "rail_flags"])
    lines = gpd.GeoSeries(shapely.from_wkb(df["geometry"]), crs="EPSG:4326").to_crs(BNG)
    ids, geom = [], []
    for i, sub, g, road, rail in zip(df["id"], df["subtype"], lines, df["road_flags"], df["rail_flags"]):
        parts = off_ground(g, rail if sub == "rail" else road, {"is_bridge"}) if sub in ("rail", "road") else []
        for no in off_ground(g, rail, {"is_abandoned", "is_under_construction"}) if sub == "rail" and parts else []:
            parts = [q for p in parts for q in shapely.get_parts(shapely.difference(p, shapely.buffer(no, 0.5, cap_style="flat"))) if q.length > 1]
        ids += [i] * len(parts)
        geom += parts
    out = gpd.GeoDataFrame({"id": ids}, geometry=geom, crs=BNG)
    out.to_parquet(cache)
    log.info("Overture: %d stretches on bridges", len(out))
    return out


def one_way(rules) -> int:
    """1: only the way the line is drawn, -1: only against it, 0: both. rules: a segment's `access_restrictions`."""
    for r in ([] if rules is None else rules):
        w, b = r.get("when") or {}, r.get("between")
        whole = b is None or b[1] - b[0] > 0.5
        if r.get("access_type") == "denied" and w.get("heading") and w.get("mode") is None and w.get("during") is None and w.get("vehicle") is None and whole:
            return 1 if w["heading"] == "backward" else -1
    return 0


def speed(limits) -> float:
    """Miles an hour over most of a segment, 0 where the map doesn't say. limits: its `speed_limits`."""
    share: dict[float, float] = {}
    for r in ([] if limits is None else limits):
        m, b = r.get("max_speed"), r.get("between")
        if m and m.get("value"):
            v = m["value"] * (1 if m.get("unit") == "mph" else 0.6214)
            share[v] = share.get(v, 0) + (1 if b is None else b[1] - b[0])
    return float(max(share, key=share.get)) if share else 0.0


def load_rules(region: Region, refresh: bool = False) -> pd.DataFrame:
    """id, way (one_way), mph, link (a slip road) of every road that has any of them. Cached like a layer."""
    cache = region.cache_dir / "overture_rules.parquet"
    if cache.exists() and not refresh:
        return pd.read_parquet(cache)
    df = _read(region, "transportation", "segment", ["subtype", "access_restrictions", "speed_limits", "road_flags"])
    df = df[df["subtype"] == "road"]
    link = [any("is_link" in r["values"] for r in ([] if f is None else f)) for f in df["road_flags"]]
    out = pd.DataFrame({"id": df["id"].to_numpy(), "way": [one_way(r) for r in df["access_restrictions"]], "mph": [speed(r) for r in df["speed_limits"]], "link": link})
    out = out[(out["way"] != 0) | (out["mph"] > 0) | out["link"]].reset_index(drop=True)
    out.to_parquet(cache)
    log.info("Overture: %d roads with rules, %d one way", len(out), (out["way"] != 0).sum())
    return out


def fetch_all(region: Region, refresh: bool = False) -> None:
    for layer in LAYERS:
        fetch_layer(region, layer, refresh=refresh)
    load_off_ground(region, refresh=refresh)
    load_bridges(region, refresh=refresh)
    load_rules(region, refresh=refresh)
