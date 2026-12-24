"""The places people look for in a region (key `famous` in the squares' index.json), taken from the map: cathedrals, castles,
viaducts, stadiums, lighthouses, monuments. Known enough means it has a Wikidata entry in OpenStreetMap.

    python -m spotfinder.famous <region> <published world dir> [--most 14]

Leaves alone what landmarks.py wrote for its own regions (those lists are made by hand). Can be run again."""
from __future__ import annotations

import argparse
import ast
import json
from pathlib import Path

import geopandas as gpd
import pandas as pd

from .config import DATA_DIR
from .landmarks import REGIONS, write

APART_M = 90.0
SAME_SORT = 4          # of one sort in a region, unless there is room left
NOT = ("hotel", "school", "farm", "court", "car park", "station", "site of", "former", "shopping", "academy", "college", "golf", "hospital", "cemetery")


def number(v) -> float:
    try:
        return float(str(v).lower().removesuffix("m").strip())
    except ValueError:
        return 0.0


def worth(t: dict, area: float) -> tuple[float, str]:
    """How much somebody flying about would want to see it (0 = not at all), and its sort"""
    name, historic, building = t.get("name", "").lower(), t.get("historic", ""), t.get("building", "")
    if not name or any(w in name for w in NOT) or t.get("disused") == "yes" or "demolished:building" in t:
        return 0.0, ""
    big = min(1.0, area / 4000)
    if (building == "cathedral" or "cathedral" in name or "minster" in name.split()) and area > 900 and (building or t.get("amenity") == "place_of_worship"):
        return 8 + 3 * big, "cathedral"
    if historic in ("castle", "fort") or t.get("castle_type"):
        return (8 if building and area > 500 else 4) + big, "castle"
    if building and max(number(t.get("height")), 3.2 * number(t.get("building:levels"))) >= 80:
        return 5 + min(4.0, max(number(t.get("height")), 3.2 * number(t.get("building:levels"))) / 80), "tall"
    if t.get("man_made") == "lighthouse" or "lighthouse" in name and "church" not in name:
        return 8.0, "lighthouse"
    if "viaduct" in name or "transporter bridge" in name or t.get("bridge:movable") or (t.get("man_made") == "bridge" and "wikidata" in t):
        return 6 + big + (1 if t.get("bridge:movable") or "transporter" in name else 0), "bridge"
    if t.get("leisure") == "stadium" or building == "stadium":
        return 3 + 4 * min(1.0, area / 25000), "ground"
    if historic in ("monument", "abbey", "monastery", "ruins", "tower") or "abbey" in name or "priory" in name:
        return 5 + big, "monument"
    if t.get("man_made") in ("tower", "chimney", "windmill") or building in ("windmill", "tower", "palace") or t.get("tourism") == "attraction":
        return 4 + big, "sight"
    return 0.0, ""


def tags(v) -> dict:
    if isinstance(v, str):
        v = ast.literal_eval(v)
    return {str(k): str(w) for k, w in v}


def middle(geom):
    return geom.interpolate(0.5, normalized=True) if geom.geom_type == "LineString" else geom.representative_point()


def candidates(region: str, data: Path = DATA_DIR):
    """[(worth, sort, name, e, n)] in BNG"""
    d = data / "cache" / region
    out = []
    for f in ("osm_areas", "osm_lines", "osm_nodes"):
        g = gpd.read_parquet(d / f"{f}.parquet")
        if "tags" not in g or not len(g):          # an older cache, or nothing there
            continue
        g = g[g["tags"].astype(str).str.contains("wikidata", regex=False)].to_crs(27700)
        for raw, geom in zip(g["tags"], g.geometry):
            t = tags(raw)
            if t.get("bridge:name"):          # a railway's or road's own name is its line's
                t["name"] = t["bridge:name"]
            w, sort = worth(t, geom.area)
            if w > 0:
                c = middle(geom)
                out.append((w, sort, t["name"], c.x, c.y))
    g = gpd.read_parquet(d / "overture_infrastructure.parquet")          # viaducts, entry or not
    g = g[g["name"].astype(str).str.contains("viaduct", case=False)].to_crs(27700)
    for name, geom in zip(g["name"], g.geometry):
        c = middle(geom)
        out.append((worth({"name": name}, geom.area)[0] - 0.5, "bridge", name, c.x, c.y))
    b = gpd.read_parquet(d / "overture_buildings.parquet", columns=["class", "name", "geometry"])
    b = b[(b["class"] == "cathedral") & b["name"].notna()].to_crs(27700)
    for name, geom in zip(b["name"], b.geometry):
        c = geom.representative_point()
        out.append((*worth({"name": name, "building": "cathedral"}, geom.area), name, c.x, c.y))
    return [o for o in out if o[0] > 0 and pd.notna(o[3])]


def choose(found, tiles, most: int = 14):
    """The best ones that stand on a built square, none twice; at most four of a sort as long as there are others"""
    spare = sorted(found, key=lambda o: (-o[0], o[2]))
    out = []
    for cap in (SAME_SORT, most):          # first a few of each sort, then whatever is best
        for w, sort, name, x, y in spare:
            key = name.lower().removeprefix("the ").strip()
            if len(out) >= most or (int(x // 320), int(y // 320)) not in tiles or sum(o[1] == sort for o in out) >= cap:
                continue
            if not any(key == o[0] or (x - o[3]) ** 2 + (y - o[4]) ** 2 < APART_M**2 for o in out):
                out.append((key, sort, name, x, y))
    return [o[2:] for o in out]


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("dir", type=Path)
    ap.add_argument("--most", type=int, default=14)
    a = ap.parse_args(argv)
    if a.region in REGIONS:
        print("this region's list is made by hand (landmarks.py)")
        return
    from pyproj import Transformer
    there = Transformer.from_crs(27700, 4326, always_xy=True)
    f = a.dir / "index.json"
    index = json.loads(f.read_text())
    got = choose(candidates(a.region), {tuple(int(v) for v in k.split("_")) for k in index["tiles"]}, a.most)
    index["famous"] = [{"n": n, "e": round(x), "y": round(y), "at": [round(v, 6) for v in there.transform(x, y)]} for n, x, y in got]
    write(f, index)
    print("famous:", ", ".join(n for n, *_ in got) or "nothing")


if __name__ == "__main__":
    main()
