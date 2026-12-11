"""Add the council drone warnings to a region that is already published, without re-scoring it.

A re-score moves the grid and changes most spot ids (shared links, search pages). This only adds the flag:
legal_lookup.png, each spot's legal.flags, the GPX notes and meta.flag_bits. Everything else stays byte for byte.

  SPOTFINDER_DATA=<the data the region was scored from> PYTHONPATH=. python scripts/patch_council_flags.py newcastle <web data dir>
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image

from spotfinder import export, legal, scoring
from spotfinder.config import load_region
from spotfinder.sources import osm



def main(name: str, web: Path) -> None:
    from rasterio.enums import Resampling

    region = load_region(name)
    out = web / name
    shape_, transform = legal.grid(region)
    areas = osm.extract(region)["areas"]
    areas = areas[areas.geom_type.isin(["Polygon", "MultiPolygon"])]
    fine = legal.council_flags(areas, shape_, transform)
    with np.load(region.out_dir / "legal20.npz") as z:
        k = shape_[0] // z["flags"].shape[0]
    shrink = lambda n: np.bitwise_or.reduce(np.bitwise_or.reduce(
        fine.reshape(shape_[0] // n, n, shape_[1] // n, n), axis=3), axis=1)

    # The map lookup: same pixels, plus the two new bits
    old = np.asarray(Image.open(out / "legal_lookup.png").convert("RGB"))
    add = shrink(k)
    extra, _ = export.to_mercator(region, np.stack([add & 0xFF, add >> 8, add * 0], axis=-1).astype("uint8"),
                                  export.LEGAL_RES, export.LEGAL_RES, Resampling.nearest)
    assert extra.shape == old.shape, (extra.shape, old.shape)
    new = old | extra
    assert (new[..., 2] == old[..., 2]).all() and (new[..., 0] == old[..., 0]).all()
    Image.fromarray(new, "RGB").save(out / "legal_lookup.png", optimize=True)

    from spotfinder.context import K

    cells = shrink(K)
    texts = {b: legal.FLAG_TEXT[b] for b in (legal.FLAG_COUNCIL_BAN, legal.FLAG_COUNCIL_LICENCE)}
    for key, p in scoring.PROFILES.items():
        path = out / f"spots_{key}.geojson"
        j = json.loads(path.read_text())
        n = {b: 0 for b in texts}
        for f in j["features"]:
            r, c = map(int, f["properties"]["id"].split("-"))
            R = p.radius_cells
            bits = int(np.bitwise_or.reduce(cells[max(r - R, 0): r + R + 1, max(c - R, 0): c + R + 1].ravel()))
            flags = [t for t in f["properties"]["legal"]["flags"] if t not in texts.values()]
            for b, t in texts.items():
                if bits & b:
                    flags.append(t)
                    n[b] += 1
            f["properties"]["legal"]["flags"] = flags
        path.write_text(json.dumps(j, separators=(",", ":")))
        (out / f"spots_{key}.gpx").write_text(export._gpx(j["features"], f"{p.label} spots, {region.name}"))
        print(f"{key}: {len(j['features'])} spots, {n[legal.FLAG_COUNCIL_BAN]} ban, {n[legal.FLAG_COUNCIL_LICENCE]} licence")

    meta = json.loads((out / "meta.json").read_text())
    meta["flag_bits"] = {str(b): t for b, t in legal.FLAG_TEXT.items()}
    meta["generated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")  # phones refetch their offline copy
    (out / "meta.json").write_text(json.dumps(meta, indent=2))
    export.write_offline_list(out, meta["generated_at"])


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
