#!/usr/bin/env python3
"""The static pages people find through Google, written to web/public/:

  spots/index.html                 every region
  spots/<region>/index.html        one region: what's legal there, the best spots
  spots/<region>/<place>/          one named place (only the hand-picked ones in PLACES, with a picture)
  guides/where-to-fly-fpv-uk/      the rules, and what our own numbers say about them
  404.html, sitemap.xml, robots.txt, llms.txt

  python3 web/scripts/gen_seo_pages.py [--data web/public/data]

Run it after every region data update: the pages link to spots by id and ids move when a region is re-scored.
Pictures: seo_shots.py writes the list, shoot_places.mjs takes them, seo_shots.py --pack shrinks them.
Every rule stated here was checked on 2026-12-10 against the page it links to. Recheck them before changing RULES_CHECKED.
"""

from __future__ import annotations

import argparse
import collections
import html
import json
import re
from datetime import date
from pathlib import Path

from seo_places import km, load_places, slugify

BASE = "https://spotter.tamairnv.co.uk"
PUBLIC = Path(__file__).resolve().parent.parent / "public"
SPOTS = PUBLIC / "spots"
TODAY = date.today().isoformat()
RULES_CHECKED = "10 December 2026"
GUIDE = "/guides/where-to-fly-fpv-uk/"
CAA_WHERE = "https://www.caa.co.uk/drones/open-category/drone-code/where-you-can-fly-points-3-to-9/"
CAA_ID = "https://www.caa.co.uk/drones/open-category/drone-code/getting-what-you-need-to-fly-legally/"
CAA_FPV = "https://www.caa.co.uk/drones/open-category/moving-on-to-more-advanced-flying/first-person-view-fpv/"
NT_DRONES = "https://www.nationaltrust.org.uk/who-we-are/about-us/flying-drones-at-our-places"
NTYNE_DRONES = "https://www.northtyneside.gov.uk/property/events-and-activities-council-land"
# Policy of April 2025 (version 2), read 2026-12-11
DURHAM_DRONES = "https://www.durham.gov.uk/media/48160/Policy-on-flying-of-drones-over-Council-land/pdf/DronePolicy-FlyingOverCouncilLand.pdf"

# Places with a page of their own, checked by hand: parks, viaducts and beaches people know by name. Left out on
# purpose: live railways, city-centre road bridges, private houses and clubs, and places whose owner we couldn't tell.
PLACES = {
    "newcastle": """
        nine-arches-viaduct mowbray-park hagg-bank-bridge marsden-rock armstrong-bridge allensford-park
        king-edwards-bay paddy-freemans-park riverside-park northumberlandia jesmond-dene
        blackhill-and-consett-park the-heaps-country-park derwent-walk-country-park longsands
        derwenthaugh-country-park victoria-viaduct saltwell-park windmill-hills-park derwent-park-rowlands-gill
        sacriston-wood-local-nature-reserve elswick-park belmont-viaduct hendon-beach pontburn-viaduct
        north-marine-park penshaw-monument watergate-forest-park herd-sand exhibition-park
        hetton-lyons-country-park heaton-park hodgkin-park chirton-dene-park genesis-way-park causey-arch
        whitley-sands herrington-country-park leazes-park roker-park roker-beach hownsgill-viaduct
        ryton-willows-local-nature-reserve milkwellburn-wood dawdon-park armstrong-park northumberland-park
        town-moor denton-dene dunston-staithes cleadon-park richardson-dees-park rising-sun-country-park
        elemore-country-park tunstall-hills-local-nature-reserve
    """.split(),
}
# the page's own wording for names that need it
DISPLAY = {"st-marys-lighthouse": "St Mary's Lighthouse", "derwent-park-rowlands-gill": "Derwent Park, Rowlands Gill"}

COUNCIL = {"Sunderland": ("Sunderland", "Sunderland City Council"), "County Durham": ("County Durham", "Durham County Council"),
           "Newcastle upon Tyne": ("Newcastle", "Newcastle City Council"), "Gateshead": ("Gateshead", "Gateshead Council"),
           "Northumberland": ("Northumberland", "Northumberland County Council"), "North Tyneside": ("North Tyneside", "North Tyneside Council"),
           "South Tyneside": ("South Shields" , "South Tyneside Council")}
# A few sentences per place, written by hand. A place without any gets no page.
NOTES = json.loads(Path(__file__).with_name("place_notes.json").read_text(encoding="utf-8"))

# regions the pipeline could only name after their grid square
AREA = {"gnt80": "Otterburn and Coquetdale, Northumberland", "gnu24": "Bamburgh and Holy Island, Northumberland", "gnt40": "Kielder and the Scottish border",
        "gta48": "Flamborough Head, East Yorkshire", "gnx62": "the Cumbrian coast (north)", "gsd04": "Walney Island, Cumbria",
        "gtf86": "Wells and Blakeney, Norfolk", "gtg26": "Cley Marshes, Norfolk", "gso08": "Clun and Anchor, Shropshire", "gss26": "Lundy, Devon",
        "gtv88": "Pevensey Bay, East Sussex", "gsw80": "the Lizard, Cornwall", "gsw40": "Land's End and Lamorna, Cornwall", "gsv60": "the Isles of Scilly"}

# The pipeline names an area after towns near its middle, so central London was "Orpington and Bromley". Name it after
# the city people search for. (lon, lat) of the centre; the area whose middle is nearest among those covering it gets the name.
CITIES = {"London": (-0.1276, 51.507), "Birmingham": (-1.8904, 52.4862), "Liverpool": (-2.9916, 53.4084), "Bristol": (-2.5879, 51.4545),
          "Nottingham": (-1.1505, 52.9548), "Leicester": (-1.1332, 52.6369), "Coventry": (-1.5106, 52.4081), "Hull": (-0.3367, 53.7446),
          "Stoke-on-Trent": (-2.1794, 53.0027), "Derby": (-1.4746, 52.9225), "Southampton": (-1.4043, 50.9097), "Portsmouth": (-1.0880, 50.8198),
          "Plymouth": (-4.1427, 50.3755), "Exeter": (-3.5275, 50.7256), "Norwich": (1.2974, 52.6309), "Cambridge": (0.1218, 52.2053),
          "Oxford": (-1.2577, 51.7520), "Reading": (-0.9781, 51.4543), "Brighton": (-0.1372, 50.8225), "Bournemouth": (-1.8808, 50.7192),
          "Milton Keynes": (-0.7594, 52.0406), "Northampton": (-0.9027, 52.2405), "Peterborough": (-0.2405, 52.5695), "Luton": (-0.4200, 51.8787),
          "Swindon": (-1.7797, 51.5558), "Gloucester": (-2.2431, 51.8642), "Worcester": (-2.2216, 52.1936), "Preston": (-2.7035, 53.7632),
          "Blackpool": (-3.0357, 53.8175), "Lincoln": (-0.5406, 53.2307), "York": (-1.0873, 53.9590), "Carlisle": (-2.9329, 54.8925),
          "Canterbury": (1.0789, 51.2802), "Colchester": (0.8919, 51.8959), "Ipswich": (1.1482, 52.0567), "Southend-on-Sea": (0.7077, 51.5459),
          "Doncaster": (-1.1331, 53.5228), "Huddersfield": (-1.7850, 53.6458), "Wolverhampton": (-2.1288, 52.5862), "Taunton": (-3.1067, 51.0190),
          "Cheltenham": (-2.0783, 51.8994), "Hereford": (-2.7160, 52.0565), "Shrewsbury": (-2.7540, 52.7073), "Lancaster": (-2.8007, 54.0466)}

DRONE = {"freestyle5": '5" freestyle', "cine5": '5" cinematic', "cine85": "85 mm whoop"}
e = html.escape


def n_of(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


def join(xs: list[str]) -> str:
    return xs[0] if len(xs) == 1 else f"{', '.join(xs[:-1])} and {xs[-1]}"


def fit(options: list[str], limit: int) -> str:
    """The first wording short enough for a search result, else the last one cut at a word."""
    options = [o for o in options if o]
    for o in options:
        if len(o) <= limit:
            return o
    return options[-1][: limit - 1].rsplit(" ", 1)[0].rstrip(",:;") + "…"


CSS = """
@font-face{font-family:"Bricolage Grotesque";src:url("/fonts/bricolage-latin.woff2") format("woff2");font-weight:400 800;font-display:swap}
:root{color-scheme:dark;--bg:#201d1a;--raised:#2b2723;--sunk:#171513;--line:#3d3832;--ink:#fbf3e4;--muted:#b9ad9d;--signal:#d4ff3f;--on:#201d1a;--clear:#5cc3ee;--partly:#f0a830;--no:#ff7d98;--disp:"Bricolage Grotesque",ui-rounded,system-ui,sans-serif;--mono:ui-monospace,"SF Mono",Menlo,monospace}
*{box-sizing:border-box}
body{margin:0;font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:var(--clear)}a:focus-visible{outline:2px solid var(--signal);outline-offset:3px}
.wrap{max-width:1000px;margin:0 auto;padding:16px 20px 56px}
header,footer{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
header{padding-bottom:14px;border-bottom:1.5px solid var(--line)}
.brand{display:inline-flex;align-items:center;gap:9px;font:800 22px/1 var(--disp);letter-spacing:-.03em;color:var(--ink);text-decoration:none}
.brand svg{width:30px;height:30px}
.btn{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border:1.5px solid var(--line);border-radius:999px;color:var(--ink);font-weight:650;text-decoration:none;background:var(--raised)}
.btn.go{background:var(--signal);border-color:var(--signal);color:var(--on)}
.acts{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0 26px}
.crumb{font-size:14px;color:var(--muted);margin:18px 0 6px}.crumb a{color:var(--muted)}
h1{font:800 clamp(30px,5vw,46px)/1.06 var(--disp);letter-spacing:-.03em;margin:6px 0 12px}
h2{font:750 24px/1.2 var(--disp);letter-spacing:-.02em;margin:38px 0 10px}
h3{font:700 17px/1.3 var(--disp);margin:0}
p{max-width:70ch;margin:0 0 12px}.lead{font-size:18px;color:var(--muted)}.small{font-size:14px;color:var(--muted)}
figure{margin:0 0 8px}figure img{display:block;width:100%;height:auto;border-radius:16px;background:var(--raised)}figcaption{font-size:14px;color:var(--muted);margin-top:8px}
.ans{background:var(--raised);border-radius:16px;padding:18px 20px;margin:12px 0}.ans b:first-child{font:750 19px/1.3 var(--disp)}.ans p:last-child{margin:0}
.yes b:first-child{color:var(--clear)}.part b:first-child{color:var(--partly)}.no b:first-child{color:var(--no)}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:1px;background:var(--line);border-radius:14px;overflow:hidden;margin:0 0 8px;padding:0}
.facts div{background:var(--raised);padding:12px 14px}.facts dt{font-size:13px;color:var(--muted)}.facts dd{margin:0;font:700 19px/1.3 var(--mono)}
.list{list-style:none;margin:12px 0 0;padding:0}.list li{padding:14px 0;border-top:1px solid var(--line)}
.row{display:flex;justify-content:space-between;gap:14px;align-items:baseline}.row b{font:700 15px/1 var(--mono);color:var(--signal);white-space:nowrap}
.list p{margin:4px 0 0;font-size:15px;color:var(--muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px;margin-top:14px;padding:0;list-style:none}
.cards a{display:block;color:var(--ink);text-decoration:none}.cards img{display:block;width:100%;height:auto;aspect-ratio:16/9;border-radius:12px;background:var(--raised)}
.cards span{display:block;margin-top:8px;font-weight:650;line-height:1.3}.cards small{color:var(--muted);font-size:14px}.cards a:hover span{text-decoration:underline}
.cols{columns:3 230px;column-gap:24px;list-style:none;padding:0;margin:14px 0}.cols li{break-inside:avoid;padding:7px 0}
table{border-collapse:collapse;width:100%;font-size:15px;margin:10px 0 16px}th,td{text-align:left;padding:9px 12px 9px 0;border-top:1px solid var(--line);vertical-align:top}th{font-weight:650}
footer{margin-top:48px;padding-top:16px;border-top:1.5px solid var(--line);font-size:14px;color:var(--muted)}footer a{color:var(--muted);display:inline-block;padding:6px 0;margin-right:16px}
""".strip()

MARK = ('<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 11 29 29M29 11 11 29" stroke="#fbf3e4" stroke-width="4" stroke-linecap="round"/>'
        '<g fill="#201d1a" stroke="#fbf3e4" stroke-width="3"><circle cx="9" cy="9" r="6.5"/><circle cx="31" cy="9" r="6.5"/><circle cx="9" cy="31" r="6.5"/><circle cx="31" cy="31" r="6.5"/></g>'
        '<rect x="14" y="14" width="12" height="12" rx="3.5" fill="#d4ff3f" stroke="#fbf3e4" stroke-width="3"/></svg>')


def page(path: str, title: str, desc: str, main: str, crumbs: list[tuple[str, str]] = (), ld: list[dict] = (),
         image: str = "/og-image.png", size=(1200, 630), alt: str = "", head: str = "", index: bool = True) -> str:
    url = BASE + path
    graph = list(ld)
    crumb_html = ""
    if crumbs:
        trail = [("Map", "/"), *crumbs]
        graph.append({"@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": i + 1, "name": n, "item": BASE + (h or path)} for i, (n, h) in enumerate(trail)]})
        crumb_html = '<nav class="crumb" aria-label="Breadcrumb">' + " / ".join(
            f'<a href="{h}">{e(n)}</a>' if h else e(n) for n, h in trail) + "</nav>"
    ld_html = f'<script type="application/ld+json">{json.dumps({"@context": "https://schema.org", "@graph": graph}, ensure_ascii=False).replace("</", "<\\/")}</script>' if graph else ""
    robots = f'<link rel="canonical" href="{url}" />' if index else '<meta name="robots" content="noindex" />'
    return f"""<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>{e(title)}</title>
  <meta name="description" content="{e(desc)}" />
  {robots}
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Spotter" />
  <meta property="og:title" content="{e(title)}" />
  <meta property="og:description" content="{e(desc)}" />
  <meta property="og:url" content="{url}" />
  <meta property="og:image" content="{BASE}{image}" />
  <meta property="og:image:width" content="{size[0]}" />
  <meta property="og:image:height" content="{size[1]}" />
  <meta property="og:image:alt" content="{e(alt or title)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="theme-color" content="#201d1a" />
  <link rel="icon" type="image/svg+xml" href="/logos/spotter-app-icon.svg" />
  <link rel="preload" href="/fonts/bricolage-latin.woff2" as="font" type="font/woff2" crossorigin />
  {head}{ld_html}
  <style>{CSS}</style>
</head>
<body>
  <div class="wrap">
    <header><a class="brand" href="/">{MARK}<span>Spotter</span></a><a class="btn go" href="/">Open the map</a></header>
    {crumb_html}
    <main>{main}</main>
    <footer><span>Heights: Environment Agency LiDAR (OGL). Map: © OpenStreetMap contributors (ODbL). Airspace: NATS.</span>
      <nav aria-label="Footer"><a href="/">Map</a><a href="/spots/">All areas</a><a href="{GUIDE}">Where you can fly</a><a href="/welcome/">How Spotter works</a><a href="/privacy/">Privacy</a><a href="/terms/">Terms</a></nav></footer>
  </div>
</body>
</html>
"""


def write(path: str, body: str) -> None:
    out = PUBLIC / path.strip("/") / "index.html" if path.endswith("/") else PUBLIC / path.strip("/")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(body, encoding="utf-8")


# ---------- regions ----------

def name_areas(regions: list[dict]) -> None:
    """NAMES (shown) and SLUG (address) for every area."""
    city_of = collections.defaultdict(list)
    for city, at in CITIES.items():
        inside = [r for r in regions if r["bbox"][0] <= at[0] <= r["bbox"][2] and r["bbox"][1] <= at[1] <= r["bbox"][3]]
        if inside:
            city_of[min(inside, key=lambda r: km(r["center"], at))["key"]].append(city)
    for r in regions:
        key, old = r["key"], re.sub(r" \([A-Z]{2}\d\d\)$", "", r["name"])
        cities = city_of.get(key, [])[:2]
        if key in AREA:
            name = AREA[key]
        elif not GRID_KEY.match(key) or not cities or all(re.search(rf"\b{c}\b", old) for c in cities):
            name = old
        else:
            rest = next((t for t in old.split(" and ") if not any(c in t for c in cities)), "")
            name = join(cities + ([rest] if rest and len(cities) < 2 else []))
        NAMES[key] = name
        SLUG[key] = key if not GRID_KEY.match(key) else slugify(cities[0] if cities else name.removeprefix("the ").split(",")[0])
    assert len(set(SLUG.values())) == len(SLUG), [k for k, n in collections.Counter(SLUG.values()).items() if n > 1]


GRID_KEY = re.compile(r"^g[a-z]{2}\d\d$")
SLUG: dict[str, str] = {}


def feats_of(rdir: Path, prof: str) -> list[dict]:
    f = rdir / f"spots_{prof}.geojson"
    if not f.exists():
        return []
    return sorted(json.loads(f.read_text(encoding="utf-8"))["features"], key=lambda x: x["properties"].get("rank", 9999))


def map_link(region: str, prof: str, sid: str) -> str:
    return f"/?region={region}#{prof}.{sid}"


def spot_row(region: str, prof: str, f: dict, show_drone: bool = False) -> str:
    p, s = f["properties"], f["properties"].get("stats") or {}
    a3 = int((p.get("legal") or {}).get("a3_clear_pct") or 0)
    bits = []
    if s.get("gaps"):
        bits.append(n_of(int(s["gaps"]), "gap"))
    if s.get("lone_trees"):
        bits.append(n_of(int(s["lone_trees"]), "lone tree"))
    if (s.get("max_height_m") or 0) >= 5:
        bits.append(f"tallest {round(s['max_height_m'])} m")
    if (s.get("relief_m") or 0) >= 12:
        bits.append(f"{round(s['relief_m'])} m of height change")
    legal = f"{a3}% clear for a 5-inch quad" if a3 else "under 250 g only"
    where = f", {e(p['locality'])}" if p.get("locality") and p["locality"] not in p["title"] else ""
    drone = f"{DRONE[prof]}: " if show_drone else ""
    return (f'<li><div class="row"><h3><a href="{map_link(region, prof, p["id"])}">{e(p["title"])}</a>{where}</h3><b>{int(p["score"])}/100</b></div>'
            f'<p>{e(drone)}{e(", ".join(bits) + "; " if bits else "")}{legal}. {e(p.get("gridref") or "")}</p></li>')


def region_page(reg: dict, all_regs: list[dict], places: list[dict]) -> dict | None:
    key = reg["key"]
    rdir = DATA / key
    if not (rdir / "meta.json").exists():
        return None
    meta = json.loads((rdir / "meta.json").read_text(encoding="utf-8"))
    free, whoop = feats_of(rdir, "freestyle5"), feats_of(rdir, "cine85")
    named_first = lambda fs: sorted(fs, key=lambda f: f["properties"]["title"].startswith("Unnamed"))
    if not free:
        return None
    name, slug = NAMES[key], SLUG[key]
    a3 = [f for f in free if ((f["properties"].get("legal") or {}).get("a3_clear_pct") or 0) >= 50]
    bandos = int(((meta.get("sources") or {}).get("bandos") or {}).get("standing") or 0)
    path = f"/spots/{slug}/"
    tops = list(dict.fromkeys(re.sub(r" \((north|south|east|west|middle)[^)]*\)$", "", f["properties"]["title"]) for f in free
                              if not re.match(r"(?i)^(spot )?near |^by |^unnamed |.*\b(club|school|covert|farm|quarry|quarries)\b", f["properties"]["title"])))[:3]
    title = fit([f"Where to fly FPV drones in {name}: {len(free)} spots | Spotter", f"Where to fly FPV drones in {name} | Spotter",
                 f"FPV drone spots in {name} | Spotter", f"FPV drone spots in {name}", f"FPV spots: {name}"], 62)
    desc = fit([*(f"{len(free)} FPV drone spots in {name}, {len(a3)} mostly clear for a 5-inch quad. Best: {join(tops[:k])}. Free map in 3D." for k in (3, 2, 1) if len(tops) >= k),
                f"{len(free)} FPV drone spots in {name}, {len(a3)} of them mostly clear for a 5-inch quad. Free map with rules checks and 3D models.",
                f"{len(free)} FPV drone spots in {name}, with rules checks and 3D models."] if tops else
               [f"{len(free)} FPV drone spots in {name}, {len(a3)} of them mostly clear for a 5-inch quad. Free map with rules checks and 3D models."], 160)

    if a3:
        best = named_first(a3)[:6]
        share = round(100 * len(a3) / len(free))
        legal = (f'<p>For a normal 5-inch quad you need to be 150 m from houses, businesses, beaches and parks, and 50 m from people. '
                 f'In {e(name)}, <strong>{len(a3)} of the {len(free)} best spots ({share}%)</strong> are mostly clear of those. These score highest:</p>'
                 f'<ul class="list">{"".join(spot_row(key, "freestyle5", f) for f in best)}</ul>')
    else:
        legal = (f'<p>For a normal 5-inch quad you need to be 150 m from houses, businesses, beaches and parks, and 50 m from people. '
                 f'None of the {len(free)} best spots in {e(name)} is mostly clear of those, so plan on a drone under 250 g here, or check the map for the clear patches.</p>')
    near = sorted((r for r in all_regs if r["key"] != key), key=lambda r: km(reg["center"], r["center"]))[:6]
    near_html = "".join(f'<li><a href="/spots/{SLUG[r["key"]]}/">{e(NAMES[r["key"]])}</a></li>' for r in near)
    place_html = ""
    if places:
        cards = "".join(
            f'<li><a href="{path}{g["slug"]}/"><img src="{path}{g["slug"]}-600.webp" width="600" height="338" alt="" loading="{"eager" if i < 3 else "lazy"}" decoding="async" />'
            f'<span>{e(g["show"])}</span><small>{e(g["town"])} · best score {g["score"]}</small></a></li>' for i, g in enumerate(places))
        place_html = f'<h2>Parks, viaducts and beaches</h2><p>Each has its own page: what you can fly there, who to ask, and a 3D model from LiDAR.</p><ul class="cards">{cards}</ul>'
    bando = (f'<p>{n_of(bandos, "derelict building")} in this area still stand in the LiDAR. They are on the map as bandos; they are private property unless you know otherwise, so ask first.</p>' if bandos else "")
    main = f"""
      <h1>Where to fly FPV drones in {e(name)}</h1>
      <p class="lead">Spotter measured every 50 m square here from aerial laser scans, then ranked them by what's fun to fly: gaps, tall trees, banks, water, bridges and open ground. It found {len(free)} spots for a 5-inch quad{f" and {len(whoop)} for a whoop under 250 g" if whoop else ""}.</p>
      <div class="acts"><a class="btn go" href="/?region={key}">See them on the map</a><a class="btn" href="{GUIDE}">The rules in plain English</a></div>
      {place_html}
      <h2>Where a 5-inch quad is allowed</h2>
      {legal}
      <h2>Best freestyle spots</h2>
      <ul class="list">{"".join(spot_row(key, "freestyle5", f) for f in named_first(free)[:10])}</ul>
      {f'<h2>Best spots for a small drone</h2><p>A drone under 250 g can fly in parks and near buildings, but never over a crowd. These suit an 85 mm whoop:</p><ul class="list">{"".join(spot_row(key, "cine85", f) for f in named_first(whoop)[:6])}</ul>' if whoop else ""}
      <h2>Before you go</h2>
      <p>Scores come from measurements, not from someone having flown there. Check who owns the land, look for signs and livestock, and bring an observer: in goggles the law says you need one beside you. {RESERVE}</p>
      {bando}
      <h2>Nearby areas</h2><ul class="cols">{near_html}</ul>
      <p class="small">Spot data from {meta["generated_at"][:10]}.</p>"""
    ld = [{"@type": "CollectionPage", "name": title, "description": desc, "url": BASE + path, "about": {"@type": "Place", "name": name, "geo": {"@type": "GeoCoordinates", "latitude": reg["center"][1], "longitude": reg["center"][0]}}}]
    # nearly empty, or places we can't even name: fine as a page, useless as a search result
    named = sum(not f["properties"]["title"].startswith("Unnamed") for f in free)
    index = named >= 30 and named >= len(free) * 0.4
    write(path, page(path, title, desc, main, [("All areas", "/spots/"), (name, "")], ld, index=index))
    return {"index": index, "key": slug, "name": name, "total": len(free), "a3": len(a3), "bandos": bandos, "whoop": len(whoop)}


RESERVE = "Nature reserves and council parks often have their own drone rules, which no app shows."


# ---------- places ----------

def council_of(region: str, slug: str) -> str:
    f = Path(__file__).with_name(f"councils_{region}.json")  # nearest postcode's council, from postcodes.io
    return (json.loads(f.read_text()) if f.exists() else {}).get(slug) or ""


def line_text(d: dict) -> str:
    line = d.get("line") or {}
    moves = line.get("moves") or []
    if len(moves) < 2 or (line.get("length_m") or 0) < 15:
        return ""
    kinds = collections.Counter({"gap": "gap", "arch": "arch", "skim": "skim", "edge": "skim", "wall": "skim", "orbit": "orbit", "dive": "dive"}.get(m[0], "move") for m in moves)
    tricks = list(dict.fromkeys(m[6]["name"].lower() for m in moves if len(m) > 6 and m[6] and m[6].get("name", "").lower() in ("power loop", "split-s", "gap + yaw spin", "arch weave")))
    t = f"a {round(line.get('length_m') or 0)} m line with {join([n_of(n, k, k + 'es' if k == 'arch' else None) for k, n in kinds.items()])}"
    return t + (f", including a {join(tricks)}".replace("gap + yaw spin", "yaw spin through a gap") if tricks else "")


def facts(g: dict) -> list[tuple[str, str]]:
    """What's there, measured over all its spots together."""
    st = [p["stats"] for _, p, _, _ in g["spots"]]
    top = lambda k: max(s.get(k) or 0 for s in st)
    close = lambda k, m: any(s.get(k) is not None and s[k] <= m for s in st)
    out = [("Best score", f"{g['score']}/100")]
    if top("gaps"):
        out.append(("Gaps in one spot", str(int(top("gaps")))))
    if top("max_height_m") >= 5:
        out.append(("Tallest thing", f"{round(top('max_height_m'))} m"))
    if top("relief_m") >= 5:
        out.append(("Height change", f"{round(top('relief_m'))} m"))
    if top("lone_trees"):
        out.append(("Lone trees", str(int(top("lone_trees")))))
    out.append(("Open ground", f"{round(top('open_pct'))}%"))
    if top("tree_pct") >= 5:
        out.append(("Trees", f"{round(top('tree_pct'))}%"))
    if close("water_m", 10):
        out.append(("Water", "beside it"))
    if close("bridge_m", 25):
        out.append(("Bridge", "in the spot"))
    return out


def verdict(g: dict) -> tuple[str, str, str, str]:
    """(css class, short answer, the explanation, one line for the description)"""
    flags = collections.Counter(f for _, p, _, _ in g["spots"] for f in p["legal"]["flags"])
    n = len(g["spots"])
    a3 = max(int(p["legal"].get("a3_clear_pct") or 0) for _, p, _, _ in g["spots"])
    small = "Under 250 g you may fly in parks and near buildings, but never over a crowd."
    if any(f.startswith("National Trust") for f in flags) or g["slug"] in ("penshaw-monument", "marsden-rock"):
        return ("no", "Not without the National Trust's permission.",
                f'This is National Trust land, and the Trust <a href="{NT_DRONES}">doesn\'t allow personal drone flying</a> on or over its places. Enjoy the view and the 3D model, and fly somewhere else nearby.',
                "National Trust land: no personal drone flying.")
    if g["council"] == "North Tyneside":
        return ("no", "Not on council land.",
                f'North Tyneside Council lists drone use among the <a href="{NTYNE_DRONES}">activities it doesn\'t allow</a> on land it owns or manages, and most parks and beaches here are council land. Ask the council before you plan a flight.',
                "North Tyneside Council doesn't allow drones on its land.")
    if any(f.startswith("County Durham open space") for f in flags):
        return ("part", "On council land, only with a licence.",
                f'Durham County Council wants you to have its <a href="{DURHAM_DRONES}">drone licence</a> before you fly on or over its land. It gives them to named flyers for set dates, and asks for £5m of public liability insurance. We can\'t see who owns this land, so ask the council first.',
                "On council land you need Durham County Council's licence.")
    if a3 >= 80:
        ans = ("yes", "By the CAA's distance rules, yes, even a 5-inch quad.",
               f"Up to {a3}% of the ground in the best spot is 150 m from houses, businesses and parks, and 50 m from buildings, which is what a quad over 250 g needs. {small}", f"{a3}% clear for a 5-inch quad.")
    elif a3 >= 20:
        ans = ("part", "Partly: some of it is clear for a 5-inch quad.",
               f"In the clearest spot about {a3}% of the ground is far enough from houses, businesses and parks (150 m) for a quad over 250 g. The map shades the rest. {small}", f"About {a3}% clear for a 5-inch quad.")
    else:
        ans = ("part", "A drone under 250 g, yes by the CAA's distance rules. A 5-inch quad, no.",
               f"A normal 5-inch quad has to stay 150 m from houses, businesses, beaches and parks, and there isn't the room here. {small}", "Fine under 250 g, not for a 5-inch quad.")
    return ans


FLAG_TEXT = {
    "Railway": "A railway runs within 30 m of at least one spot. Stay well clear of the line.",
    "Power lines": "Power lines within 30 m of at least one spot.",
    "Nature reserve": "Part of this is a nature reserve or a protected wildlife site. Byelaws there often ban drones, and birds nest from about March to August.",
    "Busy pedestrian": "It gets busy with people. Never fly over a crowd, whatever the drone weighs.",
    "Cemetery": "There is a cemetery or churchyard here. Not a place to fly.",
    "Golf": "Part of this is a golf course: private land.",
    "English Heritage": "English Heritage looks after a site here. No taking off or landing on it.",
    "Forestry": "Forestry England land: ask them first.",
    "Quarry": "There is a working quarry here, which is private.",
}


def place_page(region: str, reg_name: str, g: dict, siblings: list[dict]) -> None:
    path = f"/spots/{region}/{g['slug']}/"
    name, town = g["show"], g["town"]
    cls, short, why, desc_bit = verdict(g)
    flags = {f for _, p, _, _ in g["spots"] for f in p["legal"]["flags"]}
    warn = [t for k, t in FLAG_TEXT.items() if any(f.startswith(k) for f in flags)]
    prof, bp, bd, at = g["best"]
    st = bp["stats"]
    n = len(g["spots"])
    city = COUNCIL.get(g["council"], (town,))[0]
    title = fit([f"Can you fly a drone at {name}, {city}? | Spotter"] if city.lower() not in name.lower() else [f"Can you fly a drone at {name}? | Spotter"], 999)
    title = fit([title, f"Can you fly a drone at {name}? FPV spots | Spotter",
                 f"Can you fly a drone at {name}? | Spotter", f"Drone flying at {name} | Spotter"], 62)
    gaps = max(int(s[1]["stats"].get("gaps") or 0) for s in g["spots"])
    tall = round(max(s[1]["stats"].get("max_height_m") or 0 for s in g["spots"]))
    what = join([x for x in (n_of(n, "FPV spot"), n_of(gaps, "gap") if gaps else "", f"{tall} m at its tallest" if tall >= 8 else "") if x])
    desc = fit([f"{desc_bit} {name}: {what}, measured by LiDAR. See who to ask, where to stand and a 3D model.",
                f"{desc_bit} {name}: {what}. Where to stand, and a 3D model.", f"{desc_bit} {name}: {what}."], 160)
    alt = f"3D model of {name} built from LiDAR heights, with fly-through gaps marked as pink rings" if gaps else f"3D model of {name} built from LiDAR heights"

    rows = []
    ranked = sorted(g["spots"], key=lambda s: -s[1]["score"])
    for pr, p, d, _ in ranked[:5]:
        ln = line_text(d)
        rows.append(spot_row(region, pr, {"properties": p}, True).replace("</p></li>", f" Spotter drew {e(ln)}.</p></li>" if ln else "</p></li>"))
    park = st.get("parking_m")
    tk = bp.get("takeoff") or {}
    stand = {"public": "public open ground", "beach": "the beach", "farm": "farmland, so ask the farmer"}.get(tk.get("on"), "")
    there = []
    if park is not None and park < 1500:
        there.append(f"The nearest car park on OpenStreetMap is about {max(20, round(park / 10) * 10)} m from the best spot" + (f", and the nearest path is right there" if (st.get("path_m") or 0) < 15 else f", and the nearest path {round(st['path_m'] / 10) * 10} m away" if st.get("path_m") else "") + ".")
    if tk.get("lat") and stand and cls != "no":
        there.append(f"Spotter suggests taking off from {stand}{' in ' + e(tk['on_name']) if tk.get('on_name') else ''}.")
    there.append(f'Grid reference {e(bp.get("gridref") or "")}. <a href="https://www.google.com/maps/dir/?api=1&amp;destination={at[1]:.5f},{at[0]:.5f}" rel="nofollow">Directions</a>.')
    near = sorted((s for s in siblings if s is not g), key=lambda s: km(g["at"], s["at"]))[:4]
    near_html = "".join(f'<li><a href="/spots/{region}/{s["slug"]}/"><img src="/spots/{region}/{s["slug"]}-600.webp" width="600" height="338" alt="" loading="lazy" decoding="async" /><span>{e(s["show"])}</span><small>{km(g["at"], s["at"]):.1f} km away</small></a></li>' for s in near)
    img = f"/spots/{region}/{g['slug']}"
    feats = "".join(f"<div><dt>{k}</dt><dd>{v}</dd></div>" for k, v in facts(g))
    main = f"""
      <h1>Flying a drone at {e(name)}</h1>
      <p class="lead">{e(NOTES[g["slug"]])}</p>
      <figure><img src="{img}.webp" srcset="{img}-600.webp 600w, {img}.webp 1200w" sizes="(max-width: 1000px) 94vw, 960px" width="1200" height="675" alt="{e(alt)}" fetchpriority="high" decoding="async" />
      <figcaption>The best spot in 3D, built from laser-scanned heights.{" Pink rings are gaps a quad fits through." if gaps else ""}</figcaption></figure>
      <div class="acts"><a class="btn go" href="{map_link(region, prof, bp["id"])}">Open it in 3D</a><a class="btn" href="/?region={region}">More spots on the map</a></div>
      <h2>Can you fly a drone at {e(name)}?</h2>
      <div class="ans {cls}"><p><b>{short}</b></p><p>{why}</p></div>
      {f'<p>Also worth knowing:</p><ul>{"".join(f"<li>{e(w)}</li>" for w in warn)}</ul>' if warn else ""}
      <p>{f"The landowner can still say no. Ask {e(COUNCIL[g['council']][1])} if you're not sure whose it is. " if cls != "no" and g["council"] in COUNCIL else ""}<a href="{GUIDE}">All the rules, goggles included</a>.</p>
      <h2>What the scan shows</h2>
      <dl class="facts">{feats}</dl>
      <h2>{"The spots" if n > 1 else "The spot"}</h2>
      <p>{f"Spotter ranked {n} here. These score highest:" if n > 5 else f"Spotter ranked {n_of(n, 'spot')} here:"}</p>
      <ul class="list">{"".join(rows)}</ul>
      <h2>Getting there</h2>
      <p>{" ".join(there)}</p>
      <h2>Nearby</h2>
      <ul class="cards">{near_html}</ul>
      <p class="small">Measured from laser scans and OpenStreetMap, not from someone flying it. Rules checked {RULES_CHECKED}.</p>"""
    ld = [{"@type": "WebPage", "name": title, "description": desc, "url": BASE + path, "primaryImageOfPage": f"{BASE}{img}.webp",
           "about": {"@type": "Place", "name": name, "address": {"@type": "PostalAddress", "addressLocality": city, "addressCountry": "GB"},
                     "geo": {"@type": "GeoCoordinates", "latitude": round(at[1], 5), "longitude": round(at[0], 5)}}}]
    write(path, page(path, title, desc, main, [("All areas", "/spots/"), (reg_name, f"/spots/{region}/"), (name, "")], ld, f"{img}.webp", (1200, 675), alt))


def region_places(region: str) -> list[dict]:
    want = PLACES.get(region, [])
    if not want:
        return []
    got = {g["slug"]: g for g in load_places(DATA / region)}
    out = []
    for slug in want:
        g = got.get(slug)
        if not g:
            print(f"  ! {region}/{slug}: no longer in the data, page dropped")
            continue
        if slug not in NOTES:
            print(f"  ! {region}/{slug}: nothing written about it (place_notes.json), page skipped")
            continue
        if not (SPOTS / region / f"{slug}.webp").exists():
            print(f"  ! {region}/{slug}: no picture yet (seo_shots.py), page skipped")
            continue
        g["show"] = DISPLAY.get(slug, g["name"])
        g["council"] = council_of(region, slug)
        loc = g["locality"]
        g["town"] = COUNCIL.get(g["council"], (loc,))[0]
        out.append(g)
    return sorted(out, key=lambda g: -g["score"])


# ---------- the rest ----------

def directory(entries: list[dict], places: dict[str, list[dict]]) -> None:
    by = sorted(entries, key=lambda x: x["name"].lower())
    total, a3 = sum(x["total"] for x in by), sum(x["a3"] for x in by)
    items = "".join(f'<li><a href="/spots/{x["key"]}/">{e(x["name"])}</a> <span class="small">{x["total"]}</span></li>' for x in by)
    pl = "".join(f'<li><a href="/spots/{r}/{g["slug"]}/">{e(g["show"])}</a></li>' for r, gs in places.items() for g in sorted(gs, key=lambda g: g["show"]))
    main = f"""<h1>FPV drone spots in England, by area</h1>
      <p class="lead">{len(by)} areas cover all of England, with {total:,} ranked spots. In {a3:,} of them most of the ground is clear for a normal 5-inch quad. Pick an area for its best spots and what you can fly there.</p>
      <div class="acts"><a class="btn go" href="/">Open the map</a><a class="btn" href="{GUIDE}">Where you can fly, in plain English</a></div>
      <h2>Areas</h2><ul class="cols">{items}</ul>
      <h2>Places in the North East</h2><p>Parks, viaducts and beaches with a page of their own.</p><ul class="cols">{pl}</ul>"""
    title, desc = "FPV drone spots in England by area: free map | Spotter", f"{total:,} FPV drone spots across {len(by)} areas of England, ranked from LiDAR heights, with which ones a 5-inch quad can legally use. Free, no account."
    write("/spots/", page("/spots/", title, desc, main, [("All areas", "")], [{"@type": "CollectionPage", "name": title, "description": desc, "url": f"{BASE}/spots/"}]))


def guide(entries: list[dict]) -> None:
    total, a3 = sum(x["total"] for x in entries), sum(x["a3"] for x in entries)
    pct = round(100 * a3 / total)
    big = [x for x in entries if x["total"] >= 100]
    share = lambda x: round(100 * x["a3"] / x["total"])
    hi, lo = sorted(big, key=share, reverse=True)[:5], sorted(big, key=share)[:5]
    row = lambda x: f'<tr><td><a href="/spots/{x["key"]}/">{e(x["name"])}</a></td><td>{x["a3"]} of {x["total"]}</td><td>{share(x)}%</td></tr>'
    title = "Where can you fly an FPV drone in the UK? 2026 rules | Spotter"
    desc = f"The 2026 UK drone rules for FPV: what a 5-inch quad and a drone under 250 g can do, goggles and observers, IDs, parks. Only {pct}% of good spots suit a 5-inch."
    main = f"""<h1>Where can you fly an FPV drone in the UK?</h1>
      <p class="lead">Short version: a drone under 250 g can fly most places outside restricted airspace if the landowner doesn't mind. A normal 5-inch quad needs open country, 150 m from houses, shops, beaches and parks. In goggles you always need an observer beside you.</p>
      <h2>It comes down to weight</h2>
      <table><thead><tr><th></th><th>Under 250 g</th><th>250 g and over (a normal 5-inch)</th></tr></thead><tbody>
      <tr><th>People</th><td>May fly closer than 50 m and over people, never over a crowd</td><td>50 m away, never over them</td></tr>
      <tr><th>Houses, shops, beaches, parks</th><td>Allowed</td><td>150 m away</td></tr>
      <tr><th>A single building on its own</th><td>Allowed</td><td>50 m away</td></tr>
      <tr><th>Height</th><td>120 m above the ground</td><td>120 m above the ground</td></tr>
      <tr><th>Flyer ID</th><td>Yes, from 100 g</td><td>Yes</td></tr>
      <tr><th>Operator ID</th><td>Yes, from 100 g with a camera</td><td>Yes</td></tr></tbody></table>
      <p>Drones sold with a UK0, UK1 or C0 mark count as the small kind too. A home-built quad has no mark, so its weight decides. A higher flight needs more room: at 80 m up, stay 80 m away from people. Sources: the CAA on <a href="{CAA_WHERE}">where you can fly</a> and on <a href="{CAA_ID}">Flyer and Operator IDs</a>.</p>
      <h2>Flying in goggles</h2>
      <p>You must have an observer. They stand next to you, keep the drone in direct sight without binoculars or a screen, and can talk to you the whole time. They don't need a Flyer ID, but you have to tell them what to look out for. Goggles don't let you fly further than your observer can see. Source: <a href="{CAA_FPV}">the CAA on first person view</a>.</p>
      <h2>Only {pct}% of good spots suit a 5-inch quad</h2>
      <p>We ranked the {total:,} most promising freestyle spots in England from laser-scanned heights, then checked each against the 150 m and 50 m distances. In {a3:,} of them, {pct}%, at least half the ground is clear. The rest are in or beside a park, a beach or a street, where only a small drone can go. It varies a lot by area:</p>
      <table><thead><tr><th>Easiest for a 5-inch</th><th>Mostly clear spots</th><th>Share</th></tr></thead><tbody>{"".join(map(row, hi))}</tbody></table>
      <table><thead><tr><th>Hardest for a 5-inch</th><th>Mostly clear spots</th><th>Share</th></tr></thead><tbody>{"".join(map(row, lo))}</tbody></table>
      <h2>Can you fly in a park?</h2>
      <p>With a drone under 250 g the CAA's rules allow it. With a 5-inch they don't, because a park counts as a recreational area. Then there's the owner: councils can and do ban drones. <a href="{NTYNE_DRONES}">North Tyneside</a>, for one, lists drone use among the activities not allowed on council land. <a href="{DURHAM_DRONES}">County Durham</a> wants you to get a licence from the council first. Byelaws are rarely shown in apps, so check the council's site and the signs at the gate.</p>
      <h2>National Trust land</h2>
      <p>No. The Trust <a href="{NT_DRONES}">doesn't authorise personal drone flying</a> on or over its places, and its byelaws say so. Spotter marks Trust land on the map.</p>
      <h2>Airports and restricted areas</h2>
      <p>Most airports have a flight restriction zone, and you need the airport's permission to fly any drone inside it, whatever it weighs. Prisons and some other sites have their own. Spotter leaves these out of its spots and draws them on the map. Temporary restrictions aren't in our data, so check a live airspace map on the day.</p>
      <h2>Abandoned buildings</h2>
      <p>A bando is somebody's property. Get permission to be there, stay out of unsafe buildings, and remember the 50 m rule still counts for a 5-inch if people are about.</p>
      <h2>Find somewhere near you</h2>
      <p>Spotter has checked all of England. Search your town or postcode, pick your drone, and the map shows the spots and where each is clear.</p>
      <div class="acts"><a class="btn go" href="/">Open the map</a><a class="btn" href="/spots/">Browse by area</a></div>
      <p class="small">Rules checked against the CAA's pages on {RULES_CHECKED}. This is a plain-English summary, not legal advice: the <a href="https://www.caa.co.uk/drones/open-category/drone-code/">Drone Code</a> is what counts.</p>"""
    ld = [{"@type": "Article", "headline": "Where can you fly an FPV drone in the UK?", "description": desc, "url": BASE + GUIDE, "image": f"{BASE}/og-image.png",
           "datePublished": "2026-12-10", "dateModified": "2026-12-10", "author": {"@type": "Organization", "name": "Spotter", "url": BASE + "/"}, "publisher": {"@type": "Organization", "name": "Spotter", "url": BASE + "/"}}]
    write(GUIDE, page(GUIDE, title, desc, main, [("Where you can fly", "")], ld))


def not_found() -> None:
    main = """<h1>That page isn't here</h1><p class="lead">The link may be old: spots move a little when an area is measured again.</p>
      <div class="acts"><a class="btn go" href="/">Open the map</a><a class="btn" href="/spots/">Browse by area</a></div>"""
    write("/404.html", page("/404.html", "Page not found | Spotter", "This page doesn't exist.", main, index=False))


def sitemap(old: dict[str, tuple[str, bytes]]) -> int:
    """Every indexable page. lastmod only moves when the page itself changed, or Google learns to ignore it."""
    paths = ["/", "/welcome/", "/pro/", "/privacy/", "/terms/", GUIDE, "/spots/"]
    paths += sorted("/" + str(p.parent.relative_to(PUBLIC)) + "/" for p in SPOTS.glob("*/**/index.html") if 'name="robots" content="noindex"' not in p.read_text(encoding="utf-8"))
    nodes = []
    for p in paths:
        f = PUBLIC / p.strip("/") / "index.html" if p != "/" else PUBLIC.parent / "index.html"
        was = old.get(p)
        mod = was[0] if was and was[0] and was[1] == f.read_bytes() else TODAY
        img = PUBLIC / (p.strip("/") + ".webp")
        pic = f"<image:image><image:loc>{BASE}{p.rstrip('/')}.webp</image:loc></image:image>" if img.exists() else ""
        nodes.append(f"  <url><loc>{BASE}{p}</loc><lastmod>{mod}</lastmod>{pic}</url>")
    (PUBLIC / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n' + "\n".join(nodes) + "\n</urlset>\n", encoding="utf-8")
    return len(nodes)


def before() -> dict[str, tuple[str, bytes]]:
    sm = PUBLIC / "sitemap.xml"
    out = {}
    if sm.exists():
        for loc, mod in re.findall(r"<loc>([^<]+)</loc><lastmod>([^<]+)", sm.read_text(encoding="utf-8")):
            p = loc.removeprefix(BASE)
            f = PUBLIC / p.strip("/") / "index.html" if p != "/" else PUBLIC.parent / "index.html"
            if f.exists():
                out[p] = (mod, f.read_bytes())
    return out


def robots_llms(entries: list[dict], places: dict[str, list[dict]]) -> None:
    (PUBLIC / "robots.txt").write_text("# Cloudflare adds its own section above this one\nUser-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /mine/\n\n"
                                       f"Sitemap: {BASE}/sitemap.xml\n", encoding="utf-8")
    pl = "\n".join(f"- [{g['show']}, {g['town']}]({BASE}/spots/{r}/{g['slug']}/): best score {g['score']}/100. {verdict(g)[1]}" for r, gs in places.items() for g in gs)
    ar = "\n".join(f"- [{x['name']}]({BASE}/spots/{x['key']}/): {x['total']} spots, {x['a3']} mostly clear for a 5-inch quad" for x in entries)
    (PUBLIC / "llms.txt").write_text(f"""# Spotter: FPV drone spot finder for the UK

> Free map of places worth flying an FPV drone in England, ranked from 1 m Environment Agency LiDAR heights and OpenStreetMap, checked against the CAA's distance rules and NATS flight restriction zones, with a 3D model of every spot.

## Start here
- [Map]({BASE}/): search a town or postcode and pick a drone (5" freestyle, 5" cinematic, 85 mm whoop)
- [Where can you fly an FPV drone in the UK?]({BASE}{GUIDE}): the rules in plain English, with CAA sources
- [How Spotter works]({BASE}/welcome/)

## Places
{pl}

## Areas
{ar}
""", encoding="utf-8")


NAMES: dict[str, str] = {}
DATA = PUBLIC / "data"


def main() -> None:
    global DATA
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, default=DATA)
    DATA = ap.parse_args().data
    old = before()
    regions = json.loads((DATA / "regions.json").read_text(encoding="utf-8"))
    name_areas(regions)
    for stale in SPOTS.glob("*/*/index.html"):  # a place that left the data must not keep its old page
        stale.unlink()
        stale.parent.rmdir()
    for d in SPOTS.iterdir():  # areas that changed address
        if d.is_dir() and d.name not in SLUG.values():
            (d / "index.html").unlink()
            d.rmdir()
    moved = [f"/spots/{k}/ /spots/{v}/;\n/spots/{k} /spots/{v}/;" for k, v in SLUG.items() if k != v]
    (PUBLIC.parent.parent / "deploy" / "old-areas.map").write_text("# Made by web/scripts/gen_seo_pages.py: areas used to live at their grid square\n" + "\n".join(moved) + "\n")
    entries, places = [], {}
    for r in regions:
        gs = region_places(r["key"])
        x = region_page(r, regions, gs)
        if not x:
            continue
        entries.append(x)
        if gs:
            places[r["key"]] = gs
            for g in gs:
                place_page(r["key"], x["name"], g, gs)
    directory(entries, places)
    guide(entries)
    not_found()
    robots_llms(entries, places)
    print(f"{len(entries)} areas, {sum(map(len, places.values()))} places, {sitemap(old)} URLs in sitemap.xml")


if __name__ == "__main__":
    main()
