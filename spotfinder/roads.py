"""Roads, pavements, car parks and railways of a square of the open world, as lines the simulator paints on the ground close
to you (docs/world-contract.md, `rd`; `bd`: the same on bridge decks). From the map alone, so finished squares can be given theirs in minutes:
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
import shapely.ops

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
PAVE, ONE_WAY, FAST = 1, 2, 4      # the bits of a road's third number. One way: the way it's drawn. Fast: edge lines, and hard strips if one way
FAST_MPH, LINK_M = 50.0, 5.0      # a slip road has one lane
PARK_MIN_M2 = 60.0
ON_M = 2.0             # the road on the ground goes on this far under the end of a deck ...
OVER_M = 12.0          # ... and the one on the deck this far past it: the map's bridge and the measured one don't end in the same place
OFF_M = 1.0            # a line may have been redrawn a little between two releases of the map


def on_ground(seg: gpd.GeoDataFrame, off: gpd.GeoDataFrame) -> list:
    """The lines without the stretches that run in tunnels and the like. By the map's own ids, which last from release to release
    (99.8% in a month), so a road beside or above a tunnel is never taken for it; one with a new id stays painted."""
    lines = list(seg.geometry.values)
    at = {k: i for i, k in enumerate(seg["id"])}
    for k, t in zip(off["id"], off.geometry.values):
        if k in at:
            lines[at[k]] = shapely.difference(lines[at[k]], shapely.buffer(t, OFF_M, cap_style="flat"))
    return lines


def on_decks(seg: gpd.GeoDataFrame, up: gpd.GeoDataFrame) -> tuple[list, list]:
    """(the lines without their stretches on bridges, those stretches), a line each, empty where there is none."""
    ground, deck = list(seg.geometry.values), [[] for _ in range(len(seg))]
    at, gone = {k: i for i, k in enumerate(seg["id"])}, {}
    for k, t in zip(up["id"], up.geometry.values):
        if k not in at:
            continue
        i, line, L = at[k], seg.geometry.values[at[k]], t.length
        whole = line.geom_type == "LineString" and not line.is_empty
        a, b = sorted(line.project(shapely.Point(t.coords[q])) for q in (0, -1)) if whole else (0.0, 0.0)
        if whole and abs(b - a - L) < 2 + 0.05 * L:          # by the way along it, so a road under its own bridge stays where it is
            deck[i].append(shapely.ops.substring(line, max(0.0, a - OVER_M), b + OVER_M))
            gone.setdefault(i, []).append((a + ON_M, b - ON_M))
        else:                                      # redrawn, or in pieces: by the place
            deck[i].append(shapely.intersection(line, shapely.buffer(t, OVER_M)))
            if L > 2 * ON_M:
                ground[i] = shapely.difference(ground[i], shapely.buffer(shapely.ops.substring(t, ON_M, L - ON_M), OFF_M, cap_style="flat"))
    for i, cuts in gone.items():
        line, kept, last = seg.geometry.values[i], [], 0.0
        for a, b in [*sorted(c for c in cuts if c[1] > c[0]), (seg.geometry.values[i].length, np.inf)]:
            if a > last:
                kept.append(shapely.ops.substring(line, last, a))
            last = max(last, b)
        g = kept[0] if len(kept) == 1 else shapely.MultiLineString(kept)
        ground[i] = g if ground[i] is line else shapely.intersection(ground[i], shapely.buffer(g, 0.01))
    return ground, [shapely.LineString() if not d else d[0] if len(d) == 1 else shapely.union_all(d) for d in deck]


def load(region) -> gpd.GeoDataFrame:
    """Every line and car park: kind, width, pave, deck (on a bridge), geometry. Tunnels have nothing."""
    seg, up = overture.load_layer(region, "segments"), overture.load_bridges(region)
    # flagged as a bridge, but we don't know where (its id has changed): neither here nor there
    seg = seg[~seg["is_bridge"].fillna(False).astype(bool) | seg["id"].isin(up["id"])]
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
    kind, width, whole = np.array(kind, int), np.array(width, float), road.geometry.values
    rule = overture.load_rules(region).set_index("id").reindex(road["id"])
    way, mph, link = rule["way"].fillna(0).to_numpy(int), rule["mph"].fillna(0).to_numpy(float), rule["link"].fillna(False).to_numpy(bool)
    mph = np.where((mph == 0) & road["class"].isin(["motorway", "trunk"]), 60.0, mph)          # the map often leaves out the usual one
    width = np.where(link & (way != 0) & (kind == MAJOR), LINK_M, width)
    flags = ONE_WAY * ((way != 0) & (kind <= SERVICE)) + FAST * ((mph >= FAST_MPH) & (kind == MAJOR) & ~link)
    along = [shapely.reverse(g) if w < 0 else g if w else None for g, w in zip(whole, way)]          # the way it runs, for square()
    road = road.set_geometry(on_ground(road, off), crs=road.crs)
    low, high = on_decks(road, up)
    out = [gpd.GeoDataFrame({"kind": kind, "width": width, "pave": np.asarray(p, bool), "flags": flags, "along": along, "deck": d}, geometry=g, crs=road.crs)
           for g, d, p in ((low, False, share >= HOUSE_SHARE), (high, True, town))]
    rail = seg[(seg["subtype"] == "rail") & seg["class"].isin(["standard_gauge", "light_rail", "tram"])]
    for g, d in ((on_ground(rail, off), False), (on_decks(rail, up)[1], True)):
        out.append(gpd.GeoDataFrame({"kind": [RAIL] * len(rail), "width": 3.4, "pave": False, "deck": d}, geometry=g, crs=out[0].crs))
    a = osm.extract(region)["areas"]
    # our extract doesn't keep whether one is multi-storey or grass: a building stands on the first, tilebuild.js looks at the colour
    p = a[a["tags"].map(lambda t: t.get("amenity") == "parking").astype(bool)]
    p = np.array([q for g in p.geometry for q in shapely.get_parts(g) if q.geom_type == "Polygon" and q.area > PARK_MIN_M2], dtype=object)
    if len(p) and len(b):
        i, j = shapely.STRtree(b).query(p, predicate="intersects")
        built = np.bincount(i, shapely.area(shapely.intersection(shapely.make_valid(p[i]), shapely.make_valid(b[j]))), len(p))
        p = p[built < 0.4 * shapely.area(p)]
    p = list(p)
    out.append(gpd.GeoDataFrame({"kind": [PARK] * len(p), "width": 0.0, "pave": False, "deck": False}, geometry=p, crs=out[0].crs))
    full = [o for o in (o[~o.geometry.is_empty] for o in out) if len(o)]
    net = pd.concat(full, ignore_index=True) if full else out[0].iloc[:0]
    from .landmarks import REGIONS
    if legs := [k.legs for k in REGIONS.get(region.key, list)() if k.legs is not None]:          # a pier's boards aren't a path on the sand below
        net = net.set_geometry(net.geometry.difference(shapely.union_all(legs)), crs=net.crs)
        net = net[~net.geometry.is_empty].reset_index(drop=True)
    return net


def solid(g) -> list:
    """A polygon as pieces without holes: islands in a car park stay green."""
    if g.geom_type != "Polygon":
        return [q for p in shapely.get_parts(g) if p.geom_type == "Polygon" for q in solid(p)] if g.geom_type in ("MultiPolygon", "GeometryCollection") else []
    if not g.interiors:
        return [g]
    x, (x0, y0, x1, y1) = g.interiors[0].centroid.x, g.bounds
    return [q for half in (shapely.box(x0 - 1, y0 - 1, x, y1 + 1), shapely.box(x, y0 - 1, x1 + 1, y1 + 1)) for q in solid(shapely.intersection(g, half))]


def with_traffic(part, along):
    """A piece cut from a one-way road, drawn the way it runs (`along`: the whole of it): cutting may turn a line round."""
    a, b = part.length * 0.5, min(part.length * 0.5 + 2, part.length)
    s, t = (along.project(part.interpolate(q)) for q in (a, b))
    return shapely.reverse(part) if t < s else part


def square(net: gpd.GeoDataFrame, tree: shapely.STRtree, tx: int, ty: int, size: float, deck: bool = False) -> list[list[int]]:
    """On the ground, or on bridges: [kind, width dm, PAVE | ONE_WAY | FAST, x, z, x, z, ...] in decimetres from the square's middle, z south."""
    x0, y0 = tx * size, ty * size
    box = shapely.box(x0 - 0.5, y0 - 0.5, x0 + size + 0.5, y0 + size + 0.5)
    k = np.sort(tree.query(box, predicate="intersects"))
    if "deck" in net:
        k = k[net["deck"].to_numpy()[k] == deck]
    if not len(k):
        return []
    cx, cy, out = x0 + size / 2, y0 + size / 2, []
    kinds, widths, paves = (net[c].to_numpy() for c in ("kind", "width", "pave"))
    flags, along = (net[c].to_numpy() if c in net else None for c in ("flags", "along"))
    for q, g in zip(k, shapely.intersection(net.geometry.values[k], box)):
        area = kinds[q] == PARK
        g = shapely.simplify(g, 0.25)
        for part in solid(g) if area else shapely.get_parts(g):
            if part.geom_type != ("Polygon" if area else "LineString") or (part.length if not area else part.area) < 1:
                continue
            f = 0 if flags is None or flags[q] != flags[q] else int(flags[q])
            if f & ONE_WAY:
                part = with_traffic(part, along[q])
            c = shapely.get_coordinates(part.exterior if area else part)
            p = np.round((c - [cx, cy]) * [10, -10]).astype(int)
            out.append([int(kinds[q]), int(round(widths[q] * 10)), int(paves[q]) | f, *p.ravel().tolist()])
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
        rd, bd = (square(net, tree, *map(int, f.stem.split("_")), s["size"] / 100, deck) for deck in (False, True))
        if s.get("rd", []) == rd and s.get("bd", []) == bd:
            continue
        s["rd"] = rd
        s.pop("bd", None)
        if bd:
            s["bd"] = bd
        tmp = f.with_name(f".{f.name}.tmp")
        raw = json.dumps(s, separators=(",", ":"), allow_nan=False)
        tmp.write_text(raw)
        os.replace(tmp, f)
        n, lines, extra = n + 1, lines + len(rd), extra + len(json.dumps(rd, separators=(",", ":")))
    print(n, "squares changed,", lines, "lines,", round(extra / 1e6, 1), "MB more")


if __name__ == "__main__":
    main()
