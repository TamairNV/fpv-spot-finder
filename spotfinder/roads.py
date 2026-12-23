"""Roads, pavements, car parks and railways of a square of the open world, as lines the simulator paints on the ground close
to you (docs/world-contract.md, `rd`). From the map alone, so finished squares can be given theirs in minutes:
`python -m spotfinder.roads <region> <dir of squares>`."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from .config import load_region
from .sources import osm, overture

MAJOR, MINOR, SERVICE, WALK, PARK, RAIL = range(6)
# the map has no widths: kind and width in metres by the sort of road, British ones
ROADS = {
    "motorway": (MAJOR, 11.0), "trunk": (MAJOR, 7.3), "primary": (MAJOR, 7.3), "secondary": (MAJOR, 6.8), "tertiary": (MAJOR, 6.2),
    "residential": (MINOR, 5.6), "unclassified": (MINOR, 5.4), "living_street": (MINOR, 5.0), "service": (SERVICE, 3.6),
    "footway": (WALK, 1.8), "cycleway": (WALK, 2.6), "pedestrian": (WALK, 4.0),
}
TOWN = {"primary", "secondary", "tertiary", "residential", "unclassified", "living_street"}      # may have pavements
HOUSE_M = 28.0         # a house this near the middle of the road, along
HOUSE_SHARE = 0.4      # this much of it: it has pavements
PARK_MIN_M2 = 60.0
OFF_M, OFF_RUN_M = 1.5, 10.0      # this close to a tunnel for this long: it is the tunnel


def on_ground(lines, off) -> list:
    """The lines without the stretches that run in tunnels and the like. By place, not by id: the two may come from different
    releases of the map. Something that only crosses over a tunnel shares a few metres with it and stays whole."""
    lines = list(lines)
    if not len(off) or not lines:
        return lines
    near: dict[int, list] = {}
    for i, j in zip(*shapely.STRtree(off).query(np.array(lines, dtype=object), predicate="dwithin", distance=OFF_M)):
        near.setdefault(int(i), []).append(off[j])
    for i, o in near.items():
        for t in o:
            zone = shapely.buffer(t, OFF_M, cap_style="flat")
            same = [g for g in shapely.get_parts(shapely.intersection(lines[i], zone)) if g.geom_type == "LineString" and g.length > max(4.0, min(OFF_RUN_M, 0.6 * t.length))]
            if same:
                lines[i] = shapely.difference(lines[i], shapely.union_all([shapely.buffer(g, 0.05, cap_style="flat") for g in same]))
    return lines


def load(region) -> gpd.GeoDataFrame:
    """Every line and car park: kind, width, pave, geometry. Bridges have their own decks, tunnels nothing."""
    seg = overture.load_layer(region, "segments")
    seg = seg[~seg["is_bridge"].fillna(False).astype(bool)]
    road = seg[(seg["subtype"] == "road") & seg["class"].isin(list(ROADS))].reset_index(drop=True)
    b = overture.load_layer(region, "buildings").geometry.values
    town = road["class"].isin(list(TOWN)).to_numpy()
    lines = road.geometry.values
    share = np.zeros(len(road))
    at = [(i, d) for i in np.flatnonzero(town) for d in np.arange(5.0, max(6.0, shapely.length(lines[i])), 15.0)]
    if at:
        i, d = np.array([a[0] for a in at]), np.array([a[1] for a in at])
        pts = shapely.line_interpolate_point(lines[i], d)
        hit = np.zeros(len(pts), bool)
        hit[shapely.STRtree(b).query(pts, predicate="dwithin", distance=HOUSE_M)[0]] = True
        share = np.bincount(i, hit, len(road)) / np.maximum(1, np.bincount(i, minlength=len(road)))
    off = overture.load_off_ground(region)
    kind, width = zip(*(ROADS[c] for c in road["class"])) if len(road) else ((), ())
    out = [gpd.GeoDataFrame({"kind": kind, "width": width, "pave": share >= HOUSE_SHARE}, geometry=on_ground(lines, off.geometry.values[off["subtype"] == "road"]), crs=road.crs)]
    rail = seg[(seg["subtype"] == "rail") & seg["class"].isin(["standard_gauge", "light_rail", "tram"])]
    out.append(gpd.GeoDataFrame({"kind": [RAIL] * len(rail), "width": 3.4, "pave": False}, geometry=on_ground(rail.geometry.values, off.geometry.values[off["subtype"] == "rail"]), crs=out[0].crs))
    a = osm.extract(region)["areas"]
    # our extract doesn't keep whether one is multi-storey or grass: a building stands on the first, tilebuild.js looks at the colour
    p = a[a["tags"].map(lambda t: t.get("amenity") == "parking").astype(bool)]
    p = np.array([q for g in p.geometry for q in shapely.get_parts(g) if q.geom_type == "Polygon" and q.area > PARK_MIN_M2], dtype=object)
    if len(p) and len(b):
        i, j = shapely.STRtree(b).query(p, predicate="intersects")
        built = np.bincount(i, shapely.area(shapely.intersection(shapely.make_valid(p[i]), shapely.make_valid(b[j]))), len(p))
        p = p[built < 0.4 * shapely.area(p)]
    p = list(p)
    out.append(gpd.GeoDataFrame({"kind": [PARK] * len(p), "width": 0.0, "pave": False}, geometry=p, crs=out[0].crs))
    full = [o for o in (o[~o.geometry.is_empty] for o in out) if len(o)]
    return pd.concat(full, ignore_index=True) if full else out[0]


def solid(g) -> list:
    """A polygon as pieces without holes: islands in a car park stay green."""
    if g.geom_type != "Polygon":
        return [q for p in shapely.get_parts(g) if p.geom_type == "Polygon" for q in solid(p)] if g.geom_type in ("MultiPolygon", "GeometryCollection") else []
    if not g.interiors:
        return [g]
    x, (x0, y0, x1, y1) = g.interiors[0].centroid.x, g.bounds
    return [q for half in (shapely.box(x0 - 1, y0 - 1, x, y1 + 1), shapely.box(x, y0 - 1, x1 + 1, y1 + 1)) for q in solid(shapely.intersection(g, half))]


def square(net: gpd.GeoDataFrame, tree: shapely.STRtree, tx: int, ty: int, size: float) -> list[list[int]]:
    """[kind, width dm, pavement 0/1, x, z, x, z, ...] in decimetres from the square's middle, z south."""
    x0, y0 = tx * size, ty * size
    box = shapely.box(x0 - 0.5, y0 - 0.5, x0 + size + 0.5, y0 + size + 0.5)
    k = np.sort(tree.query(box, predicate="intersects"))
    if not len(k):
        return []
    cx, cy, out = x0 + size / 2, y0 + size / 2, []
    kinds, widths, paves = (net[c].to_numpy() for c in ("kind", "width", "pave"))
    for q, g in zip(k, shapely.intersection(net.geometry.values[k], box)):
        area = kinds[q] == PARK
        g = shapely.simplify(g, 0.25)
        for part in solid(g) if area else shapely.get_parts(g):
            if part.geom_type != ("Polygon" if area else "LineString") or (part.length if not area else part.area) < 1:
                continue
            c = shapely.get_coordinates(part.exterior if area else part)
            p = np.round((c - [cx, cy]) * [10, -10]).astype(int)
            out.append([int(kinds[q]), int(round(widths[q] * 10)), int(paves[q]), *p.ravel().tolist()])
    return out


def main(argv=None):
    a = argparse.ArgumentParser()
    a.add_argument("region")
    a.add_argument("dir", type=Path)
    a = a.parse_args(argv)
    net = load(load_region(a.region))
    tree = shapely.STRtree(net.geometry.values)
    print(len(net), "roads, car parks and railways", flush=True)
    n = lines = extra = 0
    for f in sorted(a.dir.glob("[0-9]*_*.json")):
        s = json.loads(f.read_text())
        rd = square(net, tree, *map(int, f.stem.split("_")), s["size"] / 100)
        if s.get("rd", []) == rd:
            continue
        s["rd"] = rd
        tmp = f.with_name(f".{f.name}.tmp")
        raw = json.dumps(s, separators=(",", ":"), allow_nan=False)
        tmp.write_text(raw)
        os.replace(tmp, f)
        n, lines, extra = n + 1, lines + len(rd), extra + len(json.dumps(rd, separators=(",", ":")))
    print(n, "squares changed,", lines, "lines,", round(extra / 1e6, 1), "MB more")


if __name__ == "__main__":
    main()
