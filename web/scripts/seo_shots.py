#!/usr/bin/env python3
"""Pictures for the place pages (gen_seo_pages.py PLACES).

  python3 seo_shots.py --data <data dir> list.json         what to shoot -> shoot_places.mjs <site> list.json <png dir>
  python3 seo_shots.py --pack <png dir> --region newcastle  PNG -> web/public/spots/<region>/<place>{,-600}.webp
"""
import argparse
import json
from pathlib import Path

from gen_seo_pages import PLACES, SPOTS
from seo_places import load_places

ap = argparse.ArgumentParser()
ap.add_argument("out", nargs="?", type=Path)
ap.add_argument("--data", type=Path)
ap.add_argument("--pack", type=Path)
ap.add_argument("--region", default="newcastle")
a = ap.parse_args()
if a.pack:
    from PIL import Image
    for f in sorted(a.pack.glob("*.png")):
        im = Image.open(f).convert("RGB")
        (SPOTS / a.region).mkdir(parents=True, exist_ok=True)
        im.save(SPOTS / a.region / f"{f.stem}.webp", quality=68, method=6)
        im.resize((600, 338), Image.Resampling.LANCZOS).save(SPOTS / a.region / f"{f.stem}-600.webp", quality=66, method=6)
else:
    got = {g["slug"]: g for g in load_places(a.data / a.region)}
    print("not in the data:", [s for s in PLACES[a.region] if s not in got])
    a.out.write_text(json.dumps([{"slug": s, "url": f"/?region={a.region}#{got[s]['best'][0]}.{got[s]['best'][1]['id']}"} for s in PLACES[a.region] if s in got]))
