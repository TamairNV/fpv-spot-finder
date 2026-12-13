"""Reproducible comparison of LAZ-derived `canopy_top` against EA WCS 1 m nDSM.

Reuses `spotfinder.sources.lidar_wcs` (`tile_url`, `_get`, `encode`) to fetch EA
composite 1 m first-return DSM, last-return DSM, and DTM for the Newcastle pilot
spot squares, caches the resulting 1 m WCS `ndsm` and `porosity` GeoTIFFs under
`/mnt/fpv2tb/lidar-laz/wcs/`, and prints the per-square and pooled agreement stats
plus the three worked example windows quoted in `PILOT.md`.

Usage:
    .venv/bin/python scripts/compare_wcs.py
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
import types
from pathlib import Path

import numpy as np
import rasterio
import requests
from rasterio.transform import from_origin
from rasterio.windows import from_bounds

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    from spotfinder.sources import lidar_wcs
except ModuleNotFoundError as exc:
    if exc.name != "tqdm":
        raise
    # lidar_wcs only uses tqdm inside fetch_region(), not tile_url/_get/encode.
    _tqdm_mod = types.ModuleType("tqdm")
    _tqdm_mod.tqdm = lambda it, *a, **kw: it
    sys.modules["tqdm"] = _tqdm_mod
    from spotfinder.sources import lidar_wcs

from spotfinder.config import BNG
from spotfinder.sources.lidar_laz import USER_AGENT, read_tile_metadata

log = logging.getLogger(__name__)

DEFAULT_RAW_DIR = Path("/mnt/fpv2tb/lidar-laz/raw")
DEFAULT_DERIVED_DIR = Path("/mnt/fpv2tb/lidar-laz/derived")
DEFAULT_WCS_DIR = Path("/mnt/fpv2tb/lidar-laz/wcs")

# 12 diverse 1 km BNG squares under Newcastle's top-10 spots
SAMPLE_SQUARES: list[tuple[str, str, int, int]] = [
    ("Queen Alexandra Bridge", "NZ3555", 438000, 557000),
    ("Ouseburn / Castle Keep", "NZ2560", 426000, 564000),
    ("Lambton Castle", "NZ2550", 429000, 552000),
    ("BALTIC / High Level Bridge", "NZ2560", 425000, 563000),
    ("Northumberlandia", "NZ2075", 423000, 577000),
    ("Fish Quay / Tynemouth", "NZ3565", 436000, 568000),
    ("Allensford Park", "NZ0550", 407000, 550000),
    ("Nine Arches Viaduct", "NZ1555", 418000, 559000),
    ("Former Marley Tile Factory", "NZ0555", 409000, 556000),
    ("Town Moor", "NZ2065", 423000, 566000),
    ("Derwent Walk (north)", "NZ1560", 418000, 560000),
    ("Hawthorn Dene Viaduct", "NZ4045", 444000, 545000),
]

# Three 400 m x 400 m worked example windows (aligned to 1 km squares we cache)
EXAMPLE_WINDOWS: list[tuple[str, str, int, int, int, int]] = [
    ("NZ1555", "Derwent Walk / Nine Arches Viaduct", 418000, 559500, 418400, 559900),
    ("NZ2560", "Newcastle Castle Keep / High Level Bridge", 425000, 563600, 425400, 564000),
    ("NZ0550", "Allensford Park", 407500, 550050, 407900, 550450),
]


def _write_wcs_tif(path: Path, arr: np.ndarray, x0: int, y0: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part.tif")
    with rasterio.open(
        tmp,
        "w",
        driver="GTiff",
        width=arr.shape[1],
        height=arr.shape[0],
        count=1,
        dtype="uint8",
        crs=BNG,
        transform=from_origin(x0, y0 + lidar_wcs.TILE, 1.0, 1.0),
        compress="deflate",
        nodata=lidar_wcs.NODATA_U8,
    ) as dst:
        dst.write(arr, 1)
    tmp.replace(path)


def fetch_or_load_wcs_square(
    session: requests.Session,
    wcs_dir: Path,
    x0: int,
    y0: int,
    delay_s: float = 0.3,
) -> tuple[np.ndarray, np.ndarray] | None:
    """Return `(ndsm_m, porosity_m)` float32 arrays for 1 km square `(x0, y0)` using `lidar_wcs`."""
    ndsm_p = wcs_dir / f"{x0}_{y0}_ndsm.tif"
    por_p = wcs_dir / f"{x0}_{y0}_porosity.tif"
    if ndsm_p.exists() and por_p.exists():
        with rasterio.open(ndsm_p) as sn, rasterio.open(por_p) as sp:
            enc_n = sn.read(1)
            enc_p = sp.read(1)
    else:
        layers = {}
        for k in ("first", "last", "dtm"):
            layers[k] = lidar_wcs._get(session, lidar_wcs.tile_url(k, x0, y0))
            if delay_s > 0:
                time.sleep(delay_s)
        if layers["first"] is None or layers["dtm"] is None:
            return None
        enc = lidar_wcs.encode(layers["first"], layers["last"], layers["dtm"])
        enc_n = enc["ndsm"]
        enc_p = enc["porosity"]
        _write_wcs_tif(ndsm_p, enc_n, x0, y0)
        _write_wcs_tif(por_p, enc_p, x0, y0)

    ndsm = np.where(enc_n == lidar_wcs.NODATA_U8, np.nan, enc_n.astype(np.float32) / 4.0)
    por = np.where(enc_p == lidar_wcs.NODATA_U8, np.nan, enc_p.astype(np.float32) / 4.0)
    return ndsm, por


def compare_squares(
    squares: list[tuple[str, str, int, int]],
    raw_dir: Path = DEFAULT_RAW_DIR,
    derived_dir: Path = DEFAULT_DERIVED_DIR,
    wcs_dir: Path = DEFAULT_WCS_DIR,
    delay_s: float = 0.3,
    session: requests.Session | None = None,
) -> dict:
    """Run the `canopy_top` vs EA WCS 1 m nDSM comparison and return structured stats."""
    sess = session or requests.Session()
    sess.headers["User-Agent"] = USER_AGENT
    manifest_p = raw_dir / "manifest.json"
    manifest = json.loads(manifest_p.read_text()) if manifest_p.exists() else {}

    per_square: list[dict] = []
    all_a: list[np.ndarray] = []
    all_b: list[np.ndarray] = []
    all_at: list[np.ndarray] = []
    all_bt: list[np.ndarray] = []

    for name, tid, x0, y0 in squares:
        ctop_p = derived_dir / tid / "canopy_top.tif"
        if not ctop_p.exists():
            log.warning("Missing derived tile %s; skipping %s", tid, name)
            continue
        wcs_pair = fetch_or_load_wcs_square(sess, wcs_dir, x0, y0, delay_s=delay_s)
        if wcs_pair is None:
            log.warning("WCS returned no data for %s (%d, %d)", name, x0, y0)
            continue
        wcs_ndsm, _ = wcs_pair

        with rasterio.open(ctop_p) as src:
            win = from_bounds(x0, y0, x0 + lidar_wcs.TILE, y0 + lidar_wcs.TILE, transform=src.transform)
            ctop = src.read(1, window=win)

        ok = np.isfinite(wcs_ndsm) & np.isfinite(ctop)
        if not ok.any():
            continue
        a = np.clip(ctop[ok], 0.0, 63.5)
        b = wcs_ndsm[ok]
        diff = a - b
        r = float(np.corrcoef(a, b)[0, 1]) if a.size > 1 and np.std(a) > 0 and np.std(b) > 0 else float("nan")
        tall = (a >= 2.0) | (b >= 2.0)
        dt = diff[tall]
        meta = read_tile_metadata(raw_dir, tid, manifest=manifest)
        row = {
            "name": name,
            "tile_id": tid,
            "year": str(meta.get("year", "?")),
            "x0": x0,
            "y0": y0,
            "n_px": int(a.size),
            "r": round(r, 4),
            "med_diff_m": round(float(np.median(diff)), 3),
            "mean_diff_m": round(float(np.mean(diff)), 3),
            "mae_m": round(float(np.mean(np.abs(diff))), 3),
            "rmse_m": round(float(np.sqrt(np.mean(diff ** 2))), 3),
            "within_0_5m": round(float(np.mean(np.abs(diff) <= 0.5)), 4),
            "within_1m": round(float(np.mean(np.abs(diff) <= 1.0)), 4),
            "within_2m": round(float(np.mean(np.abs(diff) <= 2.0)), 4),
            "tall_n_px": int(dt.size),
            "tall_med_diff_m": round(float(np.median(dt)), 3) if dt.size else float("nan"),
            "tall_mae_m": round(float(np.mean(np.abs(dt))), 3) if dt.size else float("nan"),
        }
        per_square.append(row)
        all_a.append(a)
        all_b.append(b)
        if dt.size:
            all_at.append(a[tall])
            all_bt.append(b[tall])

    pooled: dict = {}
    if all_a:
        A = np.concatenate(all_a)
        B = np.concatenate(all_b)
        D = A - B
        AT = np.concatenate(all_at) if all_at else np.empty(0, dtype=np.float32)
        BT = np.concatenate(all_bt) if all_bt else np.empty(0, dtype=np.float32)
        DT = AT - BT
        pooled = {
            "n_squares": len(per_square),
            "n_px": int(A.size),
            "med_diff_m": round(float(np.median(D)), 3),
            "mean_diff_m": round(float(np.mean(D)), 3),
            "mae_m": round(float(np.mean(np.abs(D))), 3),
            "rmse_m": round(float(np.sqrt(np.mean(D ** 2))), 3),
            "r": round(float(np.corrcoef(A, B)[0, 1]), 4) if A.size > 1 and np.std(A) > 0 and np.std(B) > 0 else float("nan"),
            "within_0_5m": round(float(np.mean(np.abs(D) <= 0.5)), 4),
            "within_1m": round(float(np.mean(np.abs(D) <= 1.0)), 4),
            "within_2m": round(float(np.mean(np.abs(D) <= 2.0)), 4),
            "tall_n_px": int(AT.size),
            "tall_med_diff_m": round(float(np.median(DT)), 3) if AT.size else float("nan"),
            "tall_mae_m": round(float(np.mean(np.abs(DT))), 3) if AT.size else float("nan"),
            "tall_rmse_m": round(float(np.sqrt(np.mean(DT ** 2))), 3) if AT.size else float("nan"),
            "tall_r": round(float(np.corrcoef(AT, BT)[0, 1]), 4) if AT.size > 1 and np.std(AT) > 0 and np.std(BT) > 0 else float("nan"),
            "tall_p90_abs_m": round(float(np.percentile(np.abs(DT), 90)), 2) if AT.size else float("nan"),
        }
    return {"per_square": per_square, "pooled": pooled}


def summarize_examples(
    windows: list[tuple[str, str, int, int, int, int]],
    derived_dir: Path = DEFAULT_DERIVED_DIR,
    wcs_dir: Path = DEFAULT_WCS_DIR,
) -> list[dict]:
    """Compare cached 1 km WCS `ndsm`+`porosity` vs derived LAZ layers inside each 400 m window."""
    out = []
    for tid, name, x0, y0, x1, y1 in windows:
        sq_x = (x0 // lidar_wcs.TILE) * lidar_wcs.TILE
        sq_y = (y0 // lidar_wcs.TILE) * lidar_wcs.TILE
        ndsm_p = wcs_dir / f"{sq_x}_{sq_y}_ndsm.tif"
        por_p = wcs_dir / f"{sq_x}_{sq_y}_porosity.tif"
        if not (ndsm_p.exists() and por_p.exists() and (derived_dir / tid / "canopy_top.tif").exists()):
            continue
        with rasterio.open(ndsm_p) as sn, rasterio.open(por_p) as sp:
            win = from_bounds(x0, y0, x1, y1, transform=sn.transform)
            en = sn.read(1, window=win)
            ep = sp.read(1, window=win)
        ndsm = np.where(en == lidar_wcs.NODATA_U8, np.nan, en.astype(np.float32) / 4.0)
        por = np.where(ep == lidar_wcs.NODATA_U8, np.nan, ep.astype(np.float32) / 4.0)

        arrs = {}
        for k in ("canopy_top", "canopy_base", "hard", "veg_density", "open_under"):
            with rasterio.open(derived_dir / tid / f"{k}.tif") as src:
                arrs[k] = src.read(1, window=from_bounds(x0, y0, x1, y1, transform=src.transform))
        ctop, cbase, hard, vden, ou = (
            arrs["canopy_top"], arrs["canopy_base"], arrs["hard"], arrs["veg_density"], arrs["open_under"]
        )
        ok = np.isfinite(ndsm) & np.isfinite(por) & np.isfinite(ctop) & (hard != 255)
        bh = ok & (hard == 1) & (ctop >= 2.0) & (ctop <= 5.0) & (ndsm >= 1.5)
        bs = ok & (hard == 0) & (ctop >= 2.0) & (ctop <= 5.0) & np.isfinite(cbase) & (ndsm >= 1.5)
        tv = ok & (hard == 0) & (ctop >= 8.0) & (ndsm >= 8.0) & np.isfinite(ou)
        fly = tv & (ou >= 4.0)
        chk = tv & (ou < 1.5)
        tall_h = ok & (hard == 1) & (ctop >= 8.0)

        rec: dict = {"tile_id": tid, "name": name, "bounds": [x0, y0, x1, y1]}
        if bh.any():
            rec["band_hard"] = {
                "n": int(bh.sum()),
                "wcs_ndsm_med": round(float(np.median(ndsm[bh])), 1),
                "wcs_por_med": round(float(np.median(por[bh])), 2),
                "wcs_por_le05_pct": round(100.0 * float(np.mean(por[bh] <= 0.5)), 0),
                "laz_ctop_med": round(float(np.median(ctop[bh])), 1),
                "laz_vden_mean": round(float(np.mean(vden[bh])), 3),
            }
        if bs.any():
            rec["band_hedge"] = {
                "n": int(bs.sum()),
                "wcs_ndsm_med": round(float(np.median(ndsm[bs])), 1),
                "wcs_por_med": round(float(np.median(por[bs])), 2),
                "wcs_por_le05_pct": round(100.0 * float(np.mean(por[bs] <= 0.5)), 0),
                "laz_ctop_med": round(float(np.median(ctop[bs])), 1),
                "laz_cbase_med": round(float(np.median(cbase[bs])), 1),
                "laz_vden_mean": round(float(np.mean(vden[bs])), 3),
            }
        if fly.any():
            rec["open_under_ge4m"] = {
                "n": int(fly.sum()),
                "wcs_ndsm_med": round(float(np.median(ndsm[fly])), 1),
                "wcs_por_med": round(float(np.median(por[fly])), 2),
                "laz_ctop_med": round(float(np.median(ctop[fly])), 1),
                "laz_cbase_med": round(float(np.median(cbase[fly])), 1),
                "laz_ou_med": round(float(np.median(ou[fly])), 1),
                "laz_vden_med": round(float(np.median(vden[fly])), 3),
            }
        if chk.any():
            rec["choked_lt1_5m"] = {
                "n": int(chk.sum()),
                "wcs_ndsm_med": round(float(np.median(ndsm[chk])), 1),
                "wcs_por_med": round(float(np.median(por[chk])), 2),
                "laz_ctop_med": round(float(np.median(ctop[chk])), 1),
                "laz_cbase_med": round(float(np.median(cbase[chk])), 1),
                "laz_ou_med": round(float(np.median(ou[chk])), 1),
                "laz_vden_med": round(float(np.median(vden[chk])), 3),
            }
        if tall_h.any():
            rec["tall_hard_ge8m"] = {
                "n": int(tall_h.sum()),
                "wcs_ndsm_med": round(float(np.median(ndsm[tall_h])), 1),
                "wcs_por_med": round(float(np.median(por[tall_h])), 2),
                "laz_ctop_med": round(float(np.median(ctop[tall_h])), 1),
                "laz_vden_mean": round(float(np.mean(vden[tall_h])), 3),
            }
        out.append(rec)
    return out


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description="Compare derived LAZ canopy_top against EA WCS 1 m nDSM.")
    ap.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    ap.add_argument("--derived-dir", type=Path, default=DEFAULT_DERIVED_DIR)
    ap.add_argument("--wcs-dir", type=Path, default=DEFAULT_WCS_DIR)
    ap.add_argument("--delay", type=float, default=0.3, help="polite delay (s) between WCS requests")
    ap.add_argument("--json-out", type=Path, default=None, help="optional JSON output path")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s: %(message)s")
    res = compare_squares(
        SAMPLE_SQUARES,
        raw_dir=args.raw_dir,
        derived_dir=args.derived_dir,
        wcs_dir=args.wcs_dir,
        delay_s=args.delay,
    )
    examples = summarize_examples(EXAMPLE_WINDOWS, derived_dir=args.derived_dir, wcs_dir=args.wcs_dir)
    res["examples"] = examples

    print("\n| 1 km Square (Spot) | Tile (Year) | r | Med diff | MAE | <= 1 m | <= 2 m | >= 2 m Med diff | >= 2 m MAE |")
    print("|---|---|---:|---:|---:|---:|---:|---:|---:|")
    for r in res["per_square"]:
        print(
            f"| {r['name']} (`{r['x0']//1000},{r['y0']//1000}`) | `{r['tile_id']}` ({r['year']}) "
            f"| {r['r']:.4f} | {r['med_diff_m']:+.2f} m | {r['mae_m']:.2f} m "
            f"| {100*r['within_1m']:.1f}% | {100*r['within_2m']:.1f}% "
            f"| {r['tall_med_diff_m']:+.2f} m | {r['tall_mae_m']:.2f} m |"
        )

    p = res["pooled"]
    if p:
        print(
            f"\nPooled ({p['n_squares']} squares, {p['n_px']:,} px): "
            f"med={p['med_diff_m']:+.3f} m, mean={p['mean_diff_m']:+.3f} m, "
            f"MAE={p['mae_m']:.3f} m, RMSE={p['rmse_m']:.3f} m, r={p['r']:.4f}, "
            f"<=0.5m={100*p['within_0_5m']:.1f}%, <=1m={100*p['within_1m']:.1f}%, <=2m={100*p['within_2m']:.1f}%"
        )
        print(
            f"Obs (>=2m, {p['tall_n_px']:,} px): "
            f"med={p['tall_med_diff_m']:+.3f} m, MAE={p['tall_mae_m']:.3f} m, "
            f"RMSE={p['tall_rmse_m']:.3f} m, r={p['tall_r']:.4f}, P90={p['tall_p90_abs_m']:.2f} m"
        )

    if examples:
        print("\n=== Worked examples ===")
        for ex in examples:
            print(json.dumps(ex, indent=2))

    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(res, indent=2) + "\n")


if __name__ == "__main__":
    main()
