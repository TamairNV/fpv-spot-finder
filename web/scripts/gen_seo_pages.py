#!/usr/bin/env python3
"""Generate static SEO artifacts under web/public/:
- web/public/robots.txt
- web/public/llms.txt
- web/public/sitemap.xml
- web/public/spots/index.html
- web/public/spots/<key>/index.html (123 England regional landing pages)
"""

from __future__ import annotations

import html
import json
import math
from datetime import date
from pathlib import Path

BASE_URL = "https://spotter.tamairnv.co.uk"
PUBLIC_DIR = Path(__file__).resolve().parent.parent / "public"
DATA_DIR = PUBLIC_DIR / "data"
SPOTS_DIR = PUBLIC_DIR / "spots"
TODAY = date.today().isoformat()


def haversine_km(a: list[float], b: list[float]) -> float:
    lon1, lat1 = math.radians(a[0]), math.radians(a[1])
    lon2, lat2 = math.radians(b[0]), math.radians(b[1])
    dlon, dlat = lon2 - lon1, lat2 - lat1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371.0 * 2.0 * math.asin(min(1.0, math.sqrt(h)))


def trim_title(name: str) -> str:
    t = f"FPV Drone Spots in {name} — 1m LiDAR Map & A3 Rules"
    if len(t) <= 60:
        return t
    t2 = f"FPV Spots in {name} — 1m LiDAR Map"
    if 30 <= len(t2) <= 60:
        return t2
    t3 = f"FPV Spots in {name} | 3D LiDAR"
    if len(t3) <= 60:
        return t3
    return t3[:57].rstrip() + "..."


def make_description(name: str, total: int, a3_cnt: int, bandos: int, tops: list[str]) -> str:
    top_str = " and ".join(tops[:2]) if len(tops) >= 2 else (tops[0] if tops else name)
    bando_bit = f", {bandos} standing bandos" if bandos else ""
    base = (
        f"Explore {total} LiDAR-scored FPV drone spots in {name}, including {top_str}. "
        f"{a3_cnt} A3-clear picks{bando_bit}, CAA rules and 3D flythroughs."
    )
    if len(base) <= 160:
        if len(base) >= 120:
            return base
        extra = f" Scout free UK flying sites around {name} with 1 m EA elevation data."
        out = base + extra
        return out[:158].rsplit(" ", 1)[0] + "." if len(out) > 160 else out
    short = f"Explore {total} LiDAR-scored FPV drone spots in {name} including {tops[0] if tops else name}. Check {a3_cnt} A3-clear sites, CAA rules and 3D previews."
    if len(short) <= 160:
        return short
    return short[:157].rsplit(" ", 1)[0] + "."


def badge_for(pct: int) -> tuple[str, str]:
    if pct >= 90:
        return "A3 Clear (5\")", "ok"
    if pct >= 30:
        return f"Part A3 ({pct}%)", "part"
    return "Sub-250g A1", "no"


PAGE_CSS = """
:root { color-scheme: dark; --bg:#090c10; --card:#0f141a; --card2:#161e27; --line:rgba(148,163,184,.2); --text:#f0f4f8; --muted:#93a4b6; --volt:#c6ff33; --accent:#38bdf8; --ok:#4ade80; --part:#ffb800; --no:#94a3b8; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Space Grotesk", ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.wrap { max-width: 1060px; margin: 0 auto; padding: 20px 18px 56px; }
.topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
.brand { display: inline-flex; align-items: center; gap: 9px; font-weight: 700; font-size: 16px; color: var(--text); }
.brand-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--volt); display: inline-block; }
.crumb { font-size: 13px; color: var(--muted); margin: 16px 0 8px; }
.crumb a { color: var(--muted); }
h1 { font-size: clamp(26px, 4vw, 38px); line-height: 1.15; letter-spacing: -.02em; margin: 6px 0 10px; }
h2 { font-size: 20px; margin: 30px 0 12px; letter-spacing: -.01em; }
.lead { color: var(--muted); font-size: 15.5px; max-width: 760px; margin: 0 0 18px; }
.cta { display: inline-flex; align-items: center; gap: 8px; background: var(--volt); color: #080d03; font-weight: 700; padding: 10px 18px; border-radius: 10px; font-size: 14.5px; }
.cta:hover { text-decoration: none; filter: brightness(1.06); }
.cta-sec { display: inline-flex; align-items: center; background: var(--card2); border: 1px solid var(--line); color: var(--text); font-weight: 600; padding: 9px 15px; border-radius: 10px; font-size: 14px; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 22px; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 0 0 24px; }
.stat { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; }
.stat b { display: block; font-size: 22px; font-family: ui-monospace, Menlo, monospace; color: var(--volt); }
.stat span { font-size: 12.5px; color: var(--muted); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(295px, 1fr)); gap: 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 15px; display: flex; flex-direction: column; gap: 7px; }
.card-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.rank { font: 700 12px/1 ui-monospace, Menlo, monospace; color: var(--muted); }
.score { font: 700 13px/1 ui-monospace, Menlo, monospace; color: var(--volt); background: rgba(198,255,51,.12); border: 1px solid rgba(198,255,51,.35); padding: 4px 8px; border-radius: 999px; }
.card h3 { margin: 0; font-size: 16px; line-height: 1.25; }
.loc { font-size: 13px; color: var(--muted); }
.meta { font-size: 12.5px; color: var(--text); }
.badge { display: inline-block; font: 700 11px/1 ui-monospace, Menlo, monospace; padding: 3px 8px; border-radius: 6px; align-self: flex-start; }
.badge.ok { color: var(--ok); background: rgba(74,222,128,.12); }
.badge.part { color: var(--part); background: rgba(255,184,0,.12); }
.badge.no { color: var(--no); background: rgba(148,163,184,.12); }
.card-link { margin-top: auto; padding-top: 4px; font-size: 13px; font-weight: 700; }
.box { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px 18px; margin-top: 24px; }
.box p { margin: 0 0 10px; color: var(--muted); font-size: 14px; }
.box p:last-child { margin-bottom: 0; }
.near { display: flex; flex-wrap: wrap; gap: 8px; list-style: none; padding: 0; margin: 10px 0 0; }
.near a { display: inline-block; padding: 6px 12px; border-radius: 999px; background: var(--card2); border: 1px solid var(--line); font-size: 13px; color: var(--text); }
.near a:hover { border-color: var(--accent); text-decoration: none; }
.dir-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; margin-top: 14px; }
.dir-card { display: flex; justify-content: space-between; align-items: center; gap: 8px; background: var(--card); border: 1px solid var(--line); border-radius: 11px; padding: 11px 13px; color: var(--text); font-weight: 600; font-size: 14px; }
.dir-card:hover { border-color: var(--volt); text-decoration: none; }
.dir-card span { font: 700 11.5px/1 ui-monospace, Menlo, monospace; color: var(--muted); }
footer { margin-top: 38px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 12.5px; color: var(--muted); }
""".strip()


def render_region_page(reg: dict, all_regs: list[dict]) -> dict | None:
    key = reg["key"]
    name = reg["name"]
    rdir = DATA_DIR / key
    meta_file = rdir / "meta.json"
    spots_file = rdir / "spots_freestyle5.geojson"
    if not meta_file.exists() or not spots_file.exists():
        return None

    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    geo = json.loads(spots_file.read_text(encoding="utf-8"))
    feats = geo.get("features") or []
    feats.sort(key=lambda f: f.get("properties", {}).get("rank", 9999))

    total = len(feats)
    a3_cnt = sum(1 for f in feats if (f.get("properties", {}).get("legal", {}).get("a3_clear_pct") or 0) >= 50)
    bandos_info = (meta.get("sources") or {}).get("bandos") or {}
    standing_bandos = int(bandos_info.get("standing") or 0)
    lidar_cov = meta.get("sources", {}).get("lidar_coverage")
    lidar_pct = f"{round(lidar_cov * 100)}%" if isinstance(lidar_cov, (int, float)) else "1m"

    top12 = feats[:12]
    top_names = [f["properties"].get("title", "") for f in top12 if f.get("properties", {}).get("title")]

    title = trim_title(name)
    desc = make_description(name, total, a3_cnt, standing_bandos, top_names)
    canonical = f"{BASE_URL}/spots/{key}/"

    near = sorted(
        (r for r in all_regs if r["key"] != key),
        key=lambda r: haversine_km(reg["center"], r["center"]),
    )[:6]

    cards_html = []
    for f in top12:
        p = f.get("properties") or {}
        s = p.get("stats") or {}
        sid = p.get("id", "")
        stitle = html.escape(p.get("title") or "FPV Spot")
        loc = html.escape(p.get("locality") or name)
        grid = html.escape(p.get("gridref") or "")
        score = int(p.get("score") or 0)
        rank = int(p.get("rank") or 0)
        pct = int((p.get("legal") or {}).get("a3_clear_pct") or 0)
        b_label, b_cls = badge_for(pct)
        gaps = int(s.get("gaps") or 0)
        lone = int(s.get("lone_trees") or 0)
        tall = round(float(s.get("max_height_m") or 0))
        drivers = ", ".join(p.get("drivers") or [])
        driver_line = f"<div class='loc'>{html.escape(drivers)}</div>" if drivers else ""
        cards_html.append(
            f"<article class='card'>"
            f"<div class='card-top'><span class='rank'>#{rank} · {grid}</span><span class='score'>{score}/100</span></div>"
            f"<h3>{stitle}</h3>"
            f"<div class='loc'>{loc}</div>"
            f"<span class='badge {b_cls}'>{html.escape(b_label)}</span>"
            f"<div class='meta'>{gaps} gaps · {lone} lone trees · tallest {tall} m</div>"
            f"{driver_line}"
            f"<a class='card-link' href='/?region={html.escape(key)}#freestyle5.{html.escape(sid)}'>Preview {stitle} in 3D →</a>"
            f"</article>"
        )

    near_html = "".join(
        f"<li><a href='/spots/{html.escape(r['key'])}/'>{html.escape(r['name'])} FPV spots</a></li>"
        for r in near
    )

    ld_json = json.dumps(
        {
            "@context": "https://schema.org",
            "@graph": [
                {
                    "@type": "CollectionPage",
                    "name": f"FPV Drone Spots in {name}",
                    "description": desc,
                    "url": canonical,
                    "isPartOf": {"@type": "WebApplication", "name": "FPV Spot Finder", "url": f"{BASE_URL}/"},
                },
                {
                    "@type": "BreadcrumbList",
                    "itemListElement": [
                        {"@type": "ListItem", "position": 1, "name": "FPV Spot Finder", "item": f"{BASE_URL}/"},
                        {"@type": "ListItem", "position": 2, "name": "England Regions", "item": f"{BASE_URL}/spots/"},
                        {"@type": "ListItem", "position": 3, "name": name, "item": canonical},
                    ],
                },
            ],
        },
        ensure_ascii=False,
    )

    body = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>{html.escape(title)}</title>
  <meta name="description" content="{html.escape(desc)}" />
  <link rel="canonical" href="{canonical}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="FPV Spot Finder" />
  <meta property="og:title" content="{html.escape(title)}" />
  <meta property="og:description" content="{html.escape(desc)}" />
  <meta property="og:url" content="{canonical}" />
  <meta property="og:image" content="{BASE_URL}/og-image.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{html.escape(title)}" />
  <meta name="twitter:description" content="{html.escape(desc)}" />
  <meta name="twitter:image" content="{BASE_URL}/og-image.png" />
  <script type="application/ld+json">{ld_json}</script>
  <style>{PAGE_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <a class="brand" href="/"><span class="brand-dot" aria-hidden="true"></span><span>FPV Spot Finder UK</span></a>
      <nav aria-label="Directory navigation"><a class="cta-sec" href="/spots/">All 123 England regions</a></nav>
    </header>
    <nav class="crumb" aria-label="Breadcrumb"><a href="/">Map</a> / <a href="/spots/">England Regions</a> / {html.escape(name)}</nav>
    <main>
      <h1>FPV Drone Spots in {html.escape(name)}</h1>
      <p class="lead">Real UK freestyle, cinematic 5&quot;, and sub-250 g micro drone spots around {html.escape(name)}, scored automatically from 1 m Environment Agency LiDAR heights, tree canopies, gaps, bridges, water, and CAA Open A3/A1 airspace checks.</p>
      <div class="actions">
        <a class="cta" href="/?region={html.escape(key)}">Open {html.escape(name)} in Live 3D Map →</a>
        <a class="cta-sec" href="/spots/">Browse other UK regions</a>
      </div>
      <div class="stats">
        <div class="stat"><b>{total}</b><span>Top scored 5&quot; spots</span></div>
        <div class="stat"><b>{a3_cnt}</b><span>Mostly Open A3 clear</span></div>
        <div class="stat"><b>{standing_bandos}</b><span>Standing bandos mapped</span></div>
        <div class="stat"><b>{lidar_pct}</b><span>EA LiDAR coverage</span></div>
      </div>
      <h2>Top {len(top12)} LiDAR-Scored FPV Spots in {html.escape(name)}</h2>
      <div class="grid">{''.join(cards_html)}</div>
      <section class="box">
        <h2>UK CAA Rules &amp; Field Scouting Around {html.escape(name)}</h2>
        <p>Every square in {html.escape(name)} checks NATS UAS flight restriction zones, railways, parks, and residential buffers. Spots badged <strong>A3 Clear</strong> stay mostly 150 m outside congested areas and residential parks for an 800 g 5&quot; freestyle quad, while closer public parks and wooded pockets suit an 85 mm whoop or sub-250 g drone flown responsibly under Open A1.</p>
        <p>In addition to freestyle spots, {standing_bandos} derelict or disused buildings (bandos) still standing in LiDAR are mapped across this region. These pages are starting points for scouting — always verify landowners, fences, livestock, nesting wildlife, and local park byelaws on site before arming, and bring a spotter when flying in goggles.</p>
      </section>
      <section class="box">
        <h2>Nearby England FPV Regions</h2>
        <ul class="near">{near_html}</ul>
      </section>
    </main>
    <footer>
      Data: Environment Agency 1 m LiDAR (OGL), OpenStreetMap contributors (ODbL), NATS UAS restriction zones. Updated {TODAY}.
    </footer>
  </div>
</body>
</html>
"""

    out_dir = SPOTS_DIR / key
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "index.html").write_text(body, encoding="utf-8")
    return {"key": key, "name": name, "total": total, "a3": a3_cnt, "bandos": standing_bandos}


def render_directory(entries: list[dict]) -> None:
    sorted_entries = sorted(entries, key=lambda e: e["name"].lower())
    cards = "".join(
        f"<a class='dir-card' href='/spots/{html.escape(e['key'])}/'>{html.escape(e['name'])}<span>{e['total']} spots</span></a>"
        for e in sorted_entries
    )
    title = "UK FPV Drone Spots by Region (123 Maps) — FPV Spot Finder"
    desc = "Browse all 123 England LiDAR FPV drone spot regions, standing bandos, CAA Open A3/A1 flight checks, and interactive 3D line previews."
    canonical = f"{BASE_URL}/spots/"
    ld_json = json.dumps(
        {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            "name": title,
            "description": desc,
            "url": canonical,
            "numberOfItems": len(entries),
        },
        ensure_ascii=False,
    )
    body = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>{html.escape(title)}</title>
  <meta name="description" content="{html.escape(desc)}" />
  <link rel="canonical" href="{canonical}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="FPV Spot Finder" />
  <meta property="og:title" content="{html.escape(title)}" />
  <meta property="og:description" content="{html.escape(desc)}" />
  <meta property="og:url" content="{canonical}" />
  <meta property="og:image" content="{BASE_URL}/og-image.png" />
  <meta name="twitter:card" content="summary_large_image" />
  <script type="application/ld+json">{ld_json}</script>
  <style>{PAGE_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <a class="brand" href="/"><span class="brand-dot" aria-hidden="true"></span><span>FPV Spot Finder UK</span></a>
      <a class="cta" href="/">Open Live 3D Map →</a>
    </header>
    <main>
      <h1>All {len(entries)} England FPV Drone Regions</h1>
      <p class="lead">Select any region below to preview its top 1 m LiDAR-scored freestyle gaps, lone trees, coastal passes, CAA Open A3/A1 legality counts, and standing bandos — or launch straight into the interactive 3D cockpit map.</p>
      <div class="dir-grid">{cards}</div>
    </main>
    <footer>FPV Spot Finder UK · Environment Agency 1 m LiDAR &amp; OpenStreetMap scouting maps · Updated {TODAY}.</footer>
  </div>
</body>
</html>
"""
    SPOTS_DIR.mkdir(parents=True, exist_ok=True)
    (SPOTS_DIR / "index.html").write_text(body, encoding="utf-8")


def write_robots_sitemap_llms(entries: list[dict]) -> None:
    robots = (
        "# Allow search engines and AI search crawlers; keep private/API routes unindexed\n"
        "User-agent: *\n"
        "Allow: /\n"
        "Disallow: /api/\n"
        "Disallow: /mine/\n"
        "\n"
        f"Sitemap: {BASE_URL}/sitemap.xml\n"
    )
    (PUBLIC_DIR / "robots.txt").write_text(robots, encoding="utf-8")

    urls = [
        (f"{BASE_URL}/", "1.0", "weekly"),
        (f"{BASE_URL}/welcome/", "0.95", "weekly"),
        (f"{BASE_URL}/spots/", "0.9", "weekly"),
        (f"{BASE_URL}/privacy/", "0.3", "monthly"),
        (f"{BASE_URL}/terms/", "0.3", "monthly"),
    ] + [(f"{BASE_URL}/spots/{e['key']}/", "0.8", "monthly") for e in entries]

    url_nodes = "\n".join(
        f"  <url><loc>{html.escape(u)}</loc><lastmod>{TODAY}</lastmod><changefreq>{freq}</changefreq><priority>{prio}</priority></url>"
        for u, prio, freq in urls
    )
    sitemap = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{url_nodes}\n"
        "</urlset>\n"
    )
    (PUBLIC_DIR / "sitemap.xml").write_text(sitemap, encoding="utf-8")

    sample_links = "\n".join(
        f"- [{e['name']} FPV Spots]({BASE_URL}/spots/{e['key']}/): {e['total']} scored spots, {e['a3']} A3-clear, {e['bandos']} standing bandos"
        for e in entries[:15]
    )
    llms = f"""# FPV Spot Finder UK

> Interactive UK FPV drone spot finder powered by 1 m Environment Agency LiDAR heights, OpenStreetMap features, NATS UAS restriction zones, and 3D terrain previews with a video signal planner across {len(entries)} England regions.

## Core Pages
- [Interactive Map & 3D Previews]({BASE_URL}/): National search by town/UK postcode, drone profiles (5" freestyle, 5" cine, 85 mm sub-250 g), live Open-Meteo wind flyability, 3D signal planner (where you keep video for your antennas), and "Can I fly here?" point legality checker.
- [All {len(entries)} England Regions Directory]({BASE_URL}/spots/): Regional landing pages with top scored spots, gap/tree metrics, standing bandos, and direct 3D previews.

## Sample Regional Pages
{sample_links}
"""
    (PUBLIC_DIR / "llms.txt").write_text(llms, encoding="utf-8")


def main() -> None:
    regions = json.loads((DATA_DIR / "regions.json").read_text(encoding="utf-8"))
    entries = []
    for reg in regions:
        res = render_region_page(reg, regions)
        if res:
            entries.append(res)
    render_directory(entries)
    write_robots_sitemap_llms(entries)
    print(f"Generated {len(entries)} region pages + /spots/ + sitemap.xml + robots.txt + llms.txt")


if __name__ == "__main__":
    main()
