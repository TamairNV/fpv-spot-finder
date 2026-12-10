"""Group a region's ranked spots into named places (a park, a viaduct, a beach), one landing page each.

People search for places, not for our 50 m squares: "Jesmond Dene drone" should find one page about Jesmond Dene,
with every spot in it, rather than three near-identical ones.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

PROFILES = ("freestyle5", "cine5", "cine85")
# Not a place anybody looks up, or far too big to be one place
VAGUE = re.compile(r"^(spot near|near |river |the river|a\d|b\d)|play area|golf club|\bhub$|plantation$|^west park$|^north beach$|^south beach$", re.I)


def slugify(s: str) -> str:
    s = s.lower().replace("&", " and ").replace("'", "").replace("’", "")
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def place_name(p: dict) -> str | None:
    """'Derwent Walk Country Park (north)' and 'By Derwent Walk Country Park' are both Derwent Walk Country Park."""
    title = p.get("title") or ""
    bare = re.sub(r"\s*\((north|south|east|west|middle)[^)]*\)$", "", title)
    own = not re.match(r"^(by|near|spot near) ", bare, re.I)
    name = re.sub(r"^by ", "", bare, flags=re.I)
    if own and bare and bare != p.get("park"):
        pass  # a landmark inside a park keeps its own page (Armstrong Bridge, in Jesmond Dene)
    elif p.get("park"):
        name = p["park"]
    if not name or VAGUE.search(name):
        return None
    return name[0].upper() + name[1:]


def km(a, b) -> float:
    (x1, y1), (x2, y2) = a, b
    dx = (x2 - x1) * math.cos(math.radians((y1 + y2) / 2))
    return math.hypot(dx, y2 - y1) * 111.32


def load_places(rdir: Path) -> list[dict]:
    """Best first. Each: name, slug, lat, lon, spots [(profile, properties, details)]."""
    groups: list[dict] = []
    for prof in PROFILES:
        f = rdir / f"spots_{prof}.geojson"
        if not f.exists():
            continue
        feats = json.loads(f.read_text(encoding="utf-8"))["features"]
        d = rdir / f"spot_details_{prof}.json"
        details = json.loads(d.read_text(encoding="utf-8")) if d.exists() else {}
        for ft in sorted(feats, key=lambda x: x["properties"]["rank"]):
            p = ft["properties"]
            name = place_name(p)
            if not name:
                continue
            pt = tuple(ft["geometry"]["coordinates"])
            g = next((g for g in groups if g["name"] == name and km(g["at"], pt) < 4), None)
            if not g:
                g = {"name": name, "at": pt, "spots": []}
                groups.append(g)
            g["spots"].append((prof, p, details.get(p["id"], {}), pt))
    seen: dict[str, int] = {}
    for g in groups:
        g["best"] = max(g["spots"], key=lambda s: (s[1]["score"], s[0] == "freestyle5"))
        g["score"] = g["best"][1]["score"]
        g["at"] = g["best"][3]
        g["locality"] = g["best"][1].get("locality") or ""
    groups.sort(key=lambda g: -g["score"])
    for g in groups:
        s = slugify(g["name"])
        if s in seen:
            s = f"{s}-{slugify(g['locality'])}"
        seen[s] = 1
        g["slug"] = s
    return groups
