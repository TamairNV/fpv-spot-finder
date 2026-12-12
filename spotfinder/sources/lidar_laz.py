"""Environment Agency National LIDAR Programme (NLP) point-cloud (.laz) downloader.

Public endpoints (DEFRA Data Services Platform, no API key required):
- Discovery (tile search):
    POST https://environment.data.gov.uk/tiles/collections/survey/search
    Content-Type: application/geo+json
    Body: WGS84 (EPSG:4326) GeoJSON Geometry (Polygon / MultiPolygon).
    Returns JSON `{"count": N, "results": [...]}` listing available survey products,
    years, resolutions, 5 km tile IDs, and direct download URIs. Filter strictly to
    `product.id == "national_lidar_programme_point_cloud"` and matching `tile.id`
    (1 m nominal resolution, newest `year.id` first with fallback on HTTP 404).
- Download (5 km tile archive):
    GET https://environment.data.gov.uk/tiles/collections/survey/national_lidar_programme_point_cloud/{year}/{resolution}/{tile_id}
    Streams an `application/zip` archive containing the classified `.laz` point cloud
    (LAS 1.4 point format 6 for 2021+ Phase 2 surveys; LAS 1.2 point format 1 for
    2018-2019 Phase 1 surveys) in `EPSG:27700` (OSGB36 British National Grid).
- Companion metadata index (WFS, optional reference):
    https://environment.data.gov.uk/spatialdata/survey-index-files/wfs
    Feature type: `dataset-9f0fa3fc-a860-4729-adc9-47fe53f658d0:National_LIDAR_Programme_Index_Catalogue`

Tile grid & naming:
- NLP point clouds are distributed as 5 km x 5 km Ordnance Survey National Grid tiles.
- API `tile.id` is the 6-character SW-corner 5 km OS grid reference (e.g. `NZ2560`
  covering eastings 425000..430000, northings 560000..565000); `tile.label` is the
  OS 5 km quadrant name (e.g. `NZ26se`).
- Inside each downloaded zip, the LAZ member is named:
  `<TILENAME>_P_<SURVEY_ID>_<SDFLOWN>_<EDFLOWN>.laz`
  (e.g. `NZ2560_P_12517_20211124_20211124.laz`).
- Saved locally as `<raw_dir>/<tile_id>.laz` (default `/mnt/fpv2tb/lidar-laz/raw/<tile>.laz`)
  using `.part` staging and atomic rename, with per-tile sidecar metadata in
  `<raw_dir>/<tile_id>.json` (recording `year` so `prefer_year` is respected) and
  an aggregate `<raw_dir>/manifest.json`.

Typical sizes & capture:
- ~160-385 MB per inland 5 km tile (~8-15 MB/km²; coastal slivers 8-85 MB); ~2-3 pts/m².
- Captured in winter leaf-off months (Nov-Apr, 2017-2023 Phase 1 plus repeat Phase 2+ blocks).

Licence:
- Open Government Licence v3.0 (OGL):
  https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/
- Attribution: "© Environment Agency copyright and/or database right <year>. All rights reserved."
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import math
import time
import zipfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

import laspy
import requests

from ..config import WEB_DATA_DIR, Region, bng_to_lonlat, lonlat_to_bng

log = logging.getLogger(__name__)

SEARCH_URL = "https://environment.data.gov.uk/tiles/collections/survey/search"
DOWNLOAD_URL = (
    "https://environment.data.gov.uk/tiles/collections/survey/"
    "{product}/{year}/{resolution}/{tile_id}"
)
NLP_PRODUCT = "national_lidar_programme_point_cloud"
USER_AGENT = "fpv-spotter-pipeline"
DEFAULT_RAW_DIR = Path("/mnt/fpv2tb/lidar-laz/raw")
TILE_M = 5000
SQUARE_M = 1000
GIB = 1024 ** 3

_OS_LETTERS = "ABCDEFGHJKLMNOPQRSTUVWXYZ"  # 5x5 grid omitting I


@dataclass(frozen=True)
class TileRecord:
    """Metadata for one 5 km NLP point-cloud tile discovered from the EA survey API."""

    tile_id: str      # e.g. "NZ2560"
    label: str        # e.g. "NZ26se"
    year: str         # e.g. "2021"
    resolution: str   # e.g. "1"
    uri: str          # full download URL
    x0: int           # SW easting (m, EPSG:27700)
    y0: int           # SW northing (m, EPSG:27700)


@dataclass
class DownloadResult:
    tile_id: str
    status: str       # "ok", "cached", "missing", "capped", "error"
    path: Path | None = None
    size_bytes: int = 0
    year: str | None = None
    member: str | None = None
    elapsed_s: float = 0.0
    error: str | None = None


def bng_to_os_tile(x: float, y: float, tile_m: int = TILE_M) -> str:
    """Convert a BNG easting/northing to its SW-corner OS tile ID (e.g. `NZ2560` for 5 km)."""
    x0 = int(math.floor(x / tile_m)) * tile_m
    y0 = int(math.floor(y / tile_m)) * tile_m
    e100k, n100k = x0 // 100_000, y0 // 100_000
    l1 = (19 - n100k) - (19 - n100k) % 5 + (e100k + 10) // 5
    l2 = (19 - n100k) * 5 % 25 + e100k % 5
    if not (0 <= l1 < 25 and 0 <= l2 < 25):
        raise ValueError(f"BNG coordinate ({x}, {y}) outside OS 100 km grid")
    e_km = (x0 % 100_000) // 1000
    n_km = (y0 % 100_000) // 1000
    return f"{_OS_LETTERS[l1]}{_OS_LETTERS[l2]}{e_km:02d}{n_km:02d}"


def os_tile_bounds(tile_id: str, tile_m: int = TILE_M) -> tuple[int, int, int, int]:
    """Return `(xmin, ymin, xmax, ymax)` in BNG metres for a 6-char OS tile ID like `NZ2560`."""
    tid = tile_id.strip().upper()
    if len(tid) != 6 or tid[0] not in _OS_LETTERS or tid[1] not in _OS_LETTERS or not tid[2:].isdigit():
        raise ValueError(f"Invalid 6-character OS tile ID: {tile_id!r}")
    i1 = _OS_LETTERS.index(tid[0])
    i2 = _OS_LETTERS.index(tid[1])
    e100k = ((i1 % 5) - 2) * 5 + (i2 % 5)
    n100k = (3 - (i1 // 5)) * 5 + (4 - (i2 // 5))
    x0 = e100k * 100_000 + int(tid[2:4]) * 1000
    y0 = n100k * 100_000 + int(tid[4:6]) * 1000
    return (x0, y0, x0 + tile_m, y0 + tile_m)


def squares_to_tiles(squares_1km: Iterable[tuple[int, int]]) -> list[tuple[str, tuple[int, int]]]:
    """Map 1 km BNG SW-corner squares `(x0, y0)` to unique 5 km tiles `(tile_id, (x5, y5))`, preserving order."""
    seen: set[str] = set()
    out: list[tuple[str, tuple[int, int]]] = []
    for x, y in squares_1km:
        x5 = (int(x) // TILE_M) * TILE_M
        y5 = (int(y) // TILE_M) * TILE_M
        tid = bng_to_os_tile(x5, y5, TILE_M)
        if tid not in seen:
            seen.add(tid)
            out.append((tid, (x5, y5)))
    return out


def spot_squares(
    region: Region,
    top: int = 10,
    pad_m: float = 250.0,
    web_data_dir: Path | None = None,
    include_seeds: bool = True,
) -> list[tuple[int, int]]:
    """1 km BNG squares under the best `top` spots per profile (rank-ordered) plus seeds.

    Mirrors `lidar_wcs.spot_tiles` without importing geopandas/export, and orders squares
    by spot rank so size/tile caps always keep the highest-ranked spots first.
    """
    base = Path(web_data_dir) if web_data_dir is not None else WEB_DATA_DIR
    d = base / region.key
    files = sorted(d.glob("spots_*.geojson"))
    per_profile: list[list[tuple[float, float]]] = []
    for f in files:
        feats = json.loads(f.read_text()).get("features", [])
        if top > 0:
            feats = feats[:top]
        pts = []
        for ft in feats:
            props = ft.get("properties", {})
            prev = props.get("preview")
            if prev and "bng" in prev:
                bng = (float(prev["bng"][0]), float(prev["bng"][1]))
            else:
                lon, lat = ft["geometry"]["coordinates"][:2]
                bng = lonlat_to_bng(lon, lat)
            pts.append(bng)
        per_profile.append(pts)

    ordered_pts: list[tuple[float, float]] = []
    max_len = max((len(p) for p in per_profile), default=0)
    for idx in range(max_len):
        for p in per_profile:
            if idx < len(p):
                ordered_pts.append(p[idx])

    meta = d / "meta.json"
    if include_seeds and meta.exists():
        for seed in json.loads(meta.read_text()).get("seeds", []):
            ordered_pts.append(lonlat_to_bng(seed["lon"], seed["lat"]))

    if not ordered_pts:
        raise FileNotFoundError(
            f"No spot geojson features found under {d}; check --web-data / SPOTFINDER_WEB_DATA"
        )

    xmin, ymin, xmax, ymax = region.bbox
    seen: set[tuple[int, int]] = set()
    out: list[tuple[int, int]] = []
    for x, y in ordered_pts:
        center_sq = (
            xmin + int((x - xmin) // SQUARE_M) * SQUARE_M,
            ymin + int((y - ymin) // SQUARE_M) * SQUARE_M,
        )
        candidates = [center_sq]
        for tx in range(int((x - pad_m - xmin) // SQUARE_M), int((x + pad_m - xmin) // SQUARE_M) + 1):
            for ty in range(int((y - pad_m - ymin) // SQUARE_M), int((y + pad_m - ymin) // SQUARE_M) + 1):
                candidates.append((xmin + tx * SQUARE_M, ymin + ty * SQUARE_M))
        for x0, y0 in candidates:
            if xmin <= x0 < xmax and ymin <= y0 < ymax and (x0, y0) not in seen:
                seen.add((x0, y0))
                out.append((x0, y0))
    return out


def region_squares(region: Region) -> list[tuple[int, int]]:
    """Every 1 km BNG square inside `region.bbox`."""
    xmin, ymin, xmax, ymax = region.bbox
    return [(x, y) for y in range(ymin, ymax, SQUARE_M) for x in range(xmin, xmax, SQUARE_M)]


def _make_session() -> requests.Session:
    s = requests.Session()
    s.headers["User-Agent"] = USER_AGENT
    return s


def _retry_wait(response: requests.Response | None, attempt: int, base_delay: float = 2.0) -> float:
    if response is not None:
        retry_after = response.headers.get("Retry-After")
        if retry_after and retry_after.isdigit():
            return min(float(retry_after), 60.0)
    return min(base_delay * (2 ** attempt), 60.0)


def _request_with_backoff(
    session: requests.Session,
    method: str,
    url: str,
    tries: int = 4,
    base_delay: float = 2.0,
    **kwargs,
) -> requests.Response:
    """Polite sequential request with exponential backoff and Retry-After support."""
    last_exc: Exception | None = None
    for attempt in range(tries):
        try:
            r = session.request(method, url, **kwargs)
            if r.status_code in (200, 400, 404):
                return r
            wait = _retry_wait(r, attempt, base_delay=base_delay)
            log.warning("EA HTTP %s on %s (attempt %d/%d); retrying in %.1fs",
                        r.status_code, url, attempt + 1, tries, wait)
            r.close()
        except requests.RequestException as e:
            last_exc = e
            wait = _retry_wait(None, attempt, base_delay=base_delay)
            log.warning("EA request error on %s (attempt %d/%d): %s; retrying in %.1fs",
                        url, attempt + 1, tries, e, wait)
        if attempt + 1 < tries:
            time.sleep(wait)
    if last_exc is not None:
        raise RuntimeError(f"EA request failed after {tries} attempts: {url}") from last_exc
    raise RuntimeError(f"EA request kept returning error status after {tries} attempts: {url}")


def _bng_box_geojson(x0: int, y0: int, x1: int, y1: int) -> dict:
    corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
    ring = [list(bng_to_lonlat(x, y)) for x, y in corners]
    return {"type": "Polygon", "coordinates": [ring]}


def discover_tile_candidates(
    session: requests.Session,
    x5: int,
    y5: int,
    product: str = NLP_PRODUCT,
    prefer_year: str | None = None,
) -> list[TileRecord]:
    """Query the EA survey search endpoint for NLP point clouds matching 5 km tile `(x5, y5)`.

    Strictly filters to entries whose `tile.id` matches the requested 5 km tile (never
    returning a neighbouring tile). Candidates are ordered newest-first (or `prefer_year`
    first if specified) so callers can fall back if the newest year returns HTTP 404.
    """
    tile_id = bng_to_os_tile(x5, y5, TILE_M)
    geom = _bng_box_geojson(x5 + 500, y5 + 500, x5 + TILE_M - 500, y5 + TILE_M - 500)
    r = _request_with_backoff(
        session,
        "POST",
        SEARCH_URL,
        json=geom,
        headers={"Content-Type": "application/geo+json"},
        timeout=45,
    )
    if r.status_code != 200:
        return []
    results = r.json().get("results", [])
    matches = [
        item for item in results
        if item.get("product", {}).get("id") == product
        and item.get("tile", {}).get("id", "").upper() == tile_id
    ]
    if not matches:
        return []

    def _sort_key(item: dict) -> tuple[int, int, int]:
        yr_str = str(item.get("year", {}).get("id", "0"))
        yr = int(yr_str) if yr_str.isdigit() else 0
        res_str = str(item.get("resolution", {}).get("id", ""))
        is_1m = 1 if res_str == "1" else 0
        wanted = 1 if (prefer_year and yr_str == str(prefer_year)) else 0
        return (wanted, yr, is_1m)

    records: list[TileRecord] = []
    seen_uris: set[str] = set()
    for item in sorted(matches, key=_sort_key, reverse=True):
        tid = item["tile"]["id"].upper()
        yr = str(item["year"]["id"])
        res = str(item["resolution"]["id"])
        uri = item.get("uri") or DOWNLOAD_URL.format(product=product, year=yr, resolution=res, tile_id=tid)
        if uri in seen_uris:
            continue
        seen_uris.add(uri)
        records.append(
            TileRecord(
                tile_id=tid,
                label=str(item["tile"].get("label", tid)),
                year=yr,
                resolution=res,
                uri=uri,
                x0=x5,
                y0=y5,
            )
        )
    return records


def discover_tile(
    session: requests.Session,
    x5: int,
    y5: int,
    product: str = NLP_PRODUCT,
    prefer_year: str | None = None,
) -> TileRecord | None:
    """Return the newest NLP point-cloud `TileRecord` covering 5 km tile `(x5, y5)`, or None."""
    cands = discover_tile_candidates(session, x5, y5, product=product, prefer_year=prefer_year)
    return cands[0] if cands else None


def _is_valid_laz(path: Path) -> bool:
    """Quick structural validation that a `.laz` file is non-empty and readable by laspy."""
    if not path.exists() or path.stat().st_size == 0:
        return False
    try:
        with laspy.open(path) as reader:
            return reader.header.point_count > 0
    except Exception:
        return False


def _extract_laz_from_zip(
    zip_path: Path,
    dest_laz: Path,
    max_extracted_bytes: int | None = None,
) -> tuple[str, int] | None:
    """Extract `.laz` member(s) from an EA survey zip into `dest_laz` via `.part` + atomic rename.

    Returns `(member_name, size_bytes)`, or `None` if the extracted file exceeds
    `max_extracted_bytes` (cleaning up `.part` without touching `dest_laz`).
    """
    part_laz = dest_laz.with_suffix(".laz.part")
    try:
        with zipfile.ZipFile(zip_path) as zf:
            members = [m for m in zf.namelist() if m.lower().endswith(".laz") and not m.endswith("/")]
            if not members:
                raise RuntimeError(f"No .laz file inside {zip_path.name}; members={zf.namelist()}")
            if len(members) == 1:
                member = members[0]
                info = zf.getinfo(member)
                if max_extracted_bytes is not None and info.file_size > max_extracted_bytes:
                    log.info(
                        "Skipping %s: uncompressed LAZ member (%.1f MiB) exceeds remaining budget (%.1f MiB)",
                        dest_laz.stem, info.file_size / (1024 ** 2), max_extracted_bytes / (1024 ** 2),
                    )
                    return None
                with zf.open(member) as src, open(part_laz, "wb") as dst:
                    while True:
                        buf = src.read(4 * 1024 * 1024)
                        if not buf:
                            break
                        dst.write(buf)
                chosen = member
            else:
                infos = sorted((zf.getinfo(m) for m in members), key=lambda i: i.file_size, reverse=True)
                log.warning("%s contains %d .laz members; merging if compatible", zip_path.name, len(infos))
                extracted: list[Path] = []
                try:
                    for idx, info in enumerate(infos):
                        sub = dest_laz.with_suffix(f".m{idx}.part")
                        with zf.open(info.filename) as src, open(sub, "wb") as dst:
                            while True:
                                buf = src.read(4 * 1024 * 1024)
                                if not buf:
                                    break
                                dst.write(buf)
                        extracted.append(sub)
                    with laspy.open(extracted[0]) as r0:
                        hdr = r0.header
                        with laspy.open(part_laz, mode="w", header=hdr) as writer:
                            for sub in extracted:
                                with laspy.open(sub) as rsub:
                                    for ch in rsub.chunk_iterator(2_000_000):
                                        writer.write_points(ch)
                    chosen = ",".join(i.filename for i in infos)
                except Exception as e:
                    if extracted and extracted[0].exists() and _is_valid_laz(extracted[0]):
                        log.warning("LAZ merge failed (%s); keeping largest member %s", e, infos[0].filename)
                        extracted[0].replace(part_laz)
                        chosen = infos[0].filename
                    else:
                        raise
                finally:
                    for sub in extracted:
                        sub.unlink(missing_ok=True)

        extracted_size = part_laz.stat().st_size
        if max_extracted_bytes is not None and extracted_size > max_extracted_bytes:
            log.info(
                "Skipping %s: extracted LAZ (%.1f MiB) exceeds remaining budget (%.1f MiB)",
                dest_laz.stem, extracted_size / (1024 ** 2), max_extracted_bytes / (1024 ** 2),
            )
            part_laz.unlink(missing_ok=True)
            return None

        if not _is_valid_laz(part_laz):
            part_laz.unlink(missing_ok=True)
            raise RuntimeError(f"Extracted LAZ failed header validation: {dest_laz.name}")
        part_laz.replace(dest_laz)
        return chosen, extracted_size
    except Exception:
        part_laz.unlink(missing_ok=True)
        raise


def _sidecar_path(raw_dir: Path, tile_id: str) -> Path:
    return raw_dir / f"{tile_id.upper()}.json"


def read_tile_metadata(raw_dir: Path, tile_id: str, manifest: dict | None = None) -> dict:
    """Read per-tile sidecar `<tile_id>.json`, falling back to `manifest.json`."""
    sp = _sidecar_path(raw_dir, tile_id)
    if sp.exists():
        try:
            return json.loads(sp.read_text())
        except Exception:
            pass
    if manifest is not None and tile_id.upper() in manifest:
        return manifest[tile_id.upper()]
    return {}


def write_tile_metadata(raw_dir: Path, tile_id: str, meta: dict) -> Path:
    """Atomically write per-tile sidecar `<tile_id>.json`."""
    sp = _sidecar_path(raw_dir, tile_id)
    tmp = sp.with_suffix(".json.part")
    tmp.write_text(json.dumps(meta, indent=2, sort_keys=True) + "\n")
    tmp.replace(sp)
    return sp


def _load_manifest(raw_dir: Path) -> dict:
    p = raw_dir / "manifest.json"
    if p.exists():
        try:
            return json.loads(p.read_text())
        except Exception:
            return {}
    return {}


def _save_manifest(raw_dir: Path, manifest: dict) -> None:
    p = raw_dir / "manifest.json"
    tmp = p.with_suffix(".json.part")
    tmp.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    tmp.replace(p)


def _build_metadata(record: TileRecord, member: str | None, size_bytes: int) -> dict:
    return {
        **asdict(record),
        "member": member,
        "size_bytes": size_bytes,
        "downloaded_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "licence": "Open Government Licence v3.0 (OGL)",
        "attribution": f"© Environment Agency copyright and/or database right {record.year}. All rights reserved.",
    }


def download_tile(
    session: requests.Session,
    record: TileRecord,
    raw_dir: Path = DEFAULT_RAW_DIR,
    max_remaining_bytes: int | None = None,
    tries: int = 4,
    replace_existing: bool = False,
) -> DownloadResult:
    """Download one 5 km NLP LAZ tile into `raw_dir/<tile_id>.laz` (resumable, atomic).

    Uses a single unified retry loop (at most `tries` HTTP attempts — no nested retries).
    Checks `Content-Length` before streaming, enforces the budget during streaming, and
    re-checks the extracted `.laz` size before atomically replacing `<tile_id>.laz`.
    """
    raw_dir = Path(raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)
    dest = raw_dir / f"{record.tile_id}.laz"
    if not replace_existing and _is_valid_laz(dest):
        sz = dest.stat().st_size
        return DownloadResult(
            tile_id=record.tile_id,
            status="cached",
            path=dest,
            size_bytes=sz,
            year=record.year,
        )

    zip_part = raw_dir / f"{record.tile_id}.zip.part"
    t0 = time.time()
    last_exc: Exception | None = None
    last_status: int | None = None

    for attempt in range(tries):
        try:
            with session.request("GET", record.uri, stream=True, timeout=300) as r:
                last_status = r.status_code
                if r.status_code in (400, 404):
                    return DownloadResult(
                        tile_id=record.tile_id,
                        status="missing",
                        year=record.year,
                        error=f"HTTP {r.status_code}",
                    )
                if r.status_code != 200:
                    wait = _retry_wait(r, attempt, base_delay=3.0)
                    log.warning("EA HTTP %s on %s (attempt %d/%d); retrying in %.1fs",
                                r.status_code, record.uri, attempt + 1, tries, wait)
                    if attempt + 1 < tries:
                        time.sleep(wait)
                    continue

                cl_hdr = r.headers.get("Content-Length")
                if max_remaining_bytes is not None and cl_hdr and cl_hdr.isdigit():
                    if int(cl_hdr) > max_remaining_bytes:
                        log.info(
                            "Skipping %s: Content-Length (%.1f MiB) exceeds remaining budget (%.1f MiB)",
                            record.tile_id, int(cl_hdr) / (1024 ** 2), max_remaining_bytes / (1024 ** 2),
                        )
                        return DownloadResult(tile_id=record.tile_id, status="capped", year=record.year)

                written = 0
                with open(zip_part, "wb") as f:
                    for chunk in r.iter_content(chunk_size=1024 * 1024):
                        if not chunk:
                            continue
                        written += len(chunk)
                        if max_remaining_bytes is not None and written > max_remaining_bytes:
                            r.close()
                            zip_part.unlink(missing_ok=True)
                            log.info(
                                "Skipping %s: download exceeded remaining budget (%.1f MiB)",
                                record.tile_id, max_remaining_bytes / (1024 ** 2),
                            )
                            return DownloadResult(tile_id=record.tile_id, status="capped", year=record.year)
                        f.write(chunk)

            extracted = _extract_laz_from_zip(zip_part, dest, max_extracted_bytes=max_remaining_bytes)
            zip_part.unlink(missing_ok=True)
            if extracted is None:
                return DownloadResult(tile_id=record.tile_id, status="capped", year=record.year)
            member, sz = extracted
            write_tile_metadata(raw_dir, record.tile_id, _build_metadata(record, member, sz))
            dt_s = time.time() - t0
            return DownloadResult(
                tile_id=record.tile_id,
                status="ok",
                path=dest,
                size_bytes=sz,
                year=record.year,
                member=member,
                elapsed_s=dt_s,
            )
        except (requests.RequestException, zipfile.BadZipFile, RuntimeError) as e:
            last_exc = e
            zip_part.unlink(missing_ok=True)
            dest.with_suffix(".laz.part").unlink(missing_ok=True)
            wait = _retry_wait(None, attempt, base_delay=3.0)
            log.warning("Download/extract failed for %s (attempt %d/%d): %s; retrying in %.1fs",
                        record.tile_id, attempt + 1, tries, e, wait)
            if attempt + 1 < tries:
                time.sleep(wait)

    err = str(last_exc) if last_exc is not None else f"HTTP {last_status}"
    return DownloadResult(
        tile_id=record.tile_id,
        status="error",
        year=record.year,
        elapsed_s=time.time() - t0,
        error=err,
    )


def fetch_squares(
    squares_1km: Iterable[tuple[int, int]],
    raw_dir: Path = DEFAULT_RAW_DIR,
    max_bytes: int | None = 10 * GIB,
    max_tiles: int | None = 30,
    delay_s: float = 0.25,
    prefer_year: str | None = None,
) -> list[DownloadResult]:
    """Download NLP LAZ tiles covering `squares_1km`, polite (1 request at a time), resumable, capped.

    `max_bytes` caps the total size of ALL `.laz` files in `raw_dir` (pre-existing + newly
    downloaded; None or <=0 = unlimited; default 10 GiB).
    `max_tiles` caps the number of requested tiles completed (cached + downloaded; None or <=0 = unlimited).
    When `prefer_year` is set, cached tiles whose sidecar metadata records a different (or
    unknown) year are re-fetched if the preferred year is available.
    """
    raw_dir = Path(raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)
    tiles = squares_to_tiles(squares_1km)
    if max_bytes is not None and max_bytes <= 0:
        max_bytes = None
    if max_tiles is not None and max_tiles <= 0:
        max_tiles = None

    # Count all .laz files already present in raw_dir toward the disk-space cap.
    existing_sizes = {p.stem.upper(): p.stat().st_size for p in raw_dir.glob("*.laz") if p.is_file()}
    total_bytes = sum(existing_sizes.values())

    log.info(
        "LAZ fetch: %d unique 5 km tiles from input 1 km squares (existing %.2f GiB across %d files; cap: tiles=%s, GiB=%s)",
        len(tiles),
        total_bytes / GIB,
        len(existing_sizes),
        max_tiles if max_tiles is not None else "none",
        f"{max_bytes / GIB:.2f}" if max_bytes is not None else "none",
    )

    session = _make_session()
    manifest = _load_manifest(raw_dir)
    results: list[DownloadResult] = []
    done_tiles = 0

    for idx, (tid, (x5, y5)) in enumerate(tiles, 1):
        if max_tiles is not None and done_tiles >= max_tiles:
            log.info("Reached tile cap (%d tiles); stopping.", max_tiles)
            break

        dest = raw_dir / f"{tid}.laz"
        meta = read_tile_metadata(raw_dir, tid, manifest=manifest)
        cached_year = str(meta["year"]) if meta.get("year") is not None else None
        is_cached = _is_valid_laz(dest)
        year_matches = (prefer_year is None) or (cached_year == str(prefer_year))

        if is_cached and year_matches:
            sz = existing_sizes.get(tid, dest.stat().st_size)
            done_tiles += 1
            if meta and not _sidecar_path(raw_dir, tid).exists():
                write_tile_metadata(raw_dir, tid, meta)
            log.info("[%d/%d] %s cached (%s, %.1f MiB, dir total %.2f GiB)",
                     idx, len(tiles), tid, cached_year or "unknown-yr", sz / (1024 ** 2), total_bytes / GIB)
            results.append(DownloadResult(tile_id=tid, status="cached", path=dest, size_bytes=sz, year=cached_year))
            continue

        # Replacing an existing cached tile frees its old bytes upon atomic rename
        old_size = existing_sizes.get(tid, 0) if is_cached else 0
        remaining = None if max_bytes is None else max(0, max_bytes - (total_bytes - old_size))
        if remaining is not None and remaining == 0:
            log.info("Reached size cap (%.2f GiB in %s); stopping.", total_bytes / GIB, raw_dir)
            results.append(DownloadResult(tile_id=tid, status="capped"))
            break

        candidates = discover_tile_candidates(session, x5, y5, prefer_year=prefer_year)
        if delay_s > 0:
            time.sleep(delay_s)
        if not candidates:
            if is_cached:
                # Keep existing valid cached tile if discovery found nothing
                done_tiles += 1
                results.append(DownloadResult(tile_id=tid, status="cached", path=dest, size_bytes=old_size, year=cached_year))
                continue
            log.warning("[%d/%d] %s: no NLP point cloud found", idx, len(tiles), tid)
            results.append(DownloadResult(tile_id=tid, status="missing"))
            continue

        # If replacing for prefer_year, only re-download if the top candidate differs from cached_year
        if is_cached and cached_year is not None and candidates[0].year == cached_year:
            done_tiles += 1
            results.append(DownloadResult(tile_id=tid, status="cached", path=dest, size_bytes=old_size, year=cached_year))
            continue

        rec = candidates[0]
        res = DownloadResult(tile_id=tid, status="missing")
        for cand in candidates:
            rec = cand
            res = download_tile(
                session,
                cand,
                raw_dir=raw_dir,
                max_remaining_bytes=remaining,
                replace_existing=is_cached,
            )
            if res.status != "missing":
                break
            log.warning("[%d/%d] %s (%s) returned %s; trying older year if available",
                        idx, len(tiles), cand.tile_id, cand.year, res.error)
            if delay_s > 0:
                time.sleep(delay_s)
        results.append(res)

        if res.status == "ok":
            total_bytes = total_bytes - old_size + res.size_bytes
            existing_sizes[rec.tile_id] = res.size_bytes
            done_tiles += 1
            tile_meta = _build_metadata(rec, res.member, res.size_bytes)
            manifest[rec.tile_id] = tile_meta
            _save_manifest(raw_dir, manifest)
            log.info(
                "[%d/%d] %s (%s) downloaded %.1f MiB in %.1fs (total %d tiles, %.2f GiB in dir)",
                idx, len(tiles), rec.tile_id, rec.year, res.size_bytes / (1024 ** 2), res.elapsed_s,
                done_tiles, total_bytes / GIB,
            )
            if delay_s > 0:
                time.sleep(delay_s)
        elif res.status == "capped":
            log.info("Reached size cap (%.2f GiB in %s, %d tiles); stopping.", total_bytes / GIB, raw_dir, done_tiles)
            break
        else:
            log.warning("[%d/%d] %s status=%s error=%s", idx, len(tiles), tid, res.status, res.error)

    return results
