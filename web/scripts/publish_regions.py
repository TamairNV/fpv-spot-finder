#!/home/tnv/fpv-scoring/base/.venv/bin/python
"""Publish new region data safely into the website's data folder (web/public/data).

Replaces the manual publish steps with one checked, hard-link-safe, bind-mount-safe command:
  1. Checks everything BEFORE touching disk:
       - Every target region folder is complete (meta.json, spots_*.geojson for all 3 drones,
         spot_details_*.json, every preview named in spots/bandos/seeds exists, strict JSON
         with no NaN/Infinity).
       - Compares spot counts per drone against live and STOPS when any region loses more than
         40% of a drone's spots or drops to 0, unless --accept <region> is passed.
       - With --scenes: every scene *.json belongs to an existing preview and parses strictly;
         sets meta.json sources.scene3d = true ONLY when at least 95% of previews have a scene.
       - With --world: index.json is valid, every listed square <tx>_<ty>.json exists and
         parses strictly, far.png (if referenced) exists, stamps a fresh rev, sets
         sources.world = 1.
  2. Preserves scoring-independent and simulator assets when new data omits them:
       - tiles/, places.json, buildings/ (plus sources.buildings3d in meta.json).
       - world/ (plus sources.world in meta.json), since world squares do not depend on spots.
       - scene/ and ground/: files belong to preview names, so files whose preview is gone are
         dropped, matching files are kept, and sources.scene3d stays on only if at least 95%
         of previews have a scene. Every kept, dropped, and switched flag is reported in the
         plan so nothing is lost silently.
  3. Never writes into an existing file (live, staging mirrors, backups and source may share
     hard-linked inodes). Uses fast os.scandir hard-linking so 10,000-file simulator folders
     stage quickly, regenerates dots_*, national_*, national_bandos.json, regions.json (with
     bbox_bng and hand), national_heat* and offline.json (using the BNG hand-first nearest-
     centre ownership rule matching spotfinder/export.py and web/src/national.js), verifies
     the staged tree, then swaps inside --to (preserving the Docker bind-mount inode: regions
     first via atomic RENAME_EXCHANGE, index files last, regions.json very last). Rolls back
     automatically if any swap step fails, and keeps the full pre-publish snapshot as
     <to>.rollback-<timestamp>.
  4. Uses an exclusive non-blocking flock so two runs cannot overlap. --dry-run checks
     everything, prints the full plan, and writes nothing anywhere.
  5. Never runs docker, git, or systemctl; prints the exact rollback command and remaining
     manual steps (SEO pages, web rebuild, api restart, smoke-test).

Usage:
  publish_regions.py --from <src> --to <web/public/data> [--regions a,b]
                     [--scenes <dir>] [--world <dir>] [--accept r1,r2] [--dry-run]
  publish_regions.py --to <web/public/data> --scenes <dir> --only-scenes [--regions a,b] [--dry-run]
  publish_regions.py --to <web/public/data> --world <dir> --only-world [--regions a,b] [--dry-run]
  publish_regions.py --to <web/public/data> --rollback <rollback_dir> [--dry-run]
"""

from __future__ import annotations

import argparse
import ctypes
import dataclasses
import datetime as dt
import errno
import fcntl
import io
import json
import math
import os
import re
import shlex
import shutil
import sys
import tempfile
import tomllib
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image

PROFILES = ("freestyle5", "cine5", "cine85")
NATIONAL_TOP = 60
DEFAULT_HEAT_PX = 1200.0
EARTH_R = 6378137.0

# Exact integer thresholds to avoid float rounding edge cases:
# - stop when loss > 40%: 5 * (old - new) > 2 * old
# - scene3d = true when coverage >= 95%: matched * 100 >= total * 95
LOSS_STOP_NUM = 2
LOSS_STOP_DEN = 5
SCENE3D_MIN_NUM = 95
SCENE3D_MIN_DEN = 100

GRID_KEY_RE = re.compile(r"^g[a-z]{2}\d\d$")
REGION_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
WORLD_TILE_RE = re.compile(r"^-?\d+_-?\d+$")
OFFLINE_EXCLUDE_DIRS = frozenset({"previews", "scene", "scenes", "ground", "world"})
REPO_ROOT = Path(__file__).resolve().parents[2]

AT_FDCWD = -100
RENAME_EXCHANGE = 2


class PublishError(RuntimeError):
    """Validation, safety, or publish failure."""


class LockError(PublishError):
    """Another publish run holds the lock."""


@dataclasses.dataclass
class ScenePlan:
    # source: "arg" (--scenes), "from" (--from/<r>/scene), "live" (kept from live),
    #         "unchanged" (--only-world without --scenes), or "none"
    source: str = "none"
    source_dir: Path | None = None
    kept_files: list[Path] = dataclasses.field(default_factory=list)
    dropped_names: list[str] = dataclasses.field(default_factory=list)
    matched: int = 0
    total: int = 0
    old_flag: bool | None = None
    new_flag: bool | None = None
    flag_action: str | None = None


@dataclasses.dataclass
class GroundPlan:
    # source: "from" (--from/<r>/ground), "live" (kept from live),
    #         "unchanged" (--only-scenes / --only-world), or "none"
    source: str = "none"
    source_dir: Path | None = None
    kept_files: list[Path] = dataclasses.field(default_factory=list)
    dropped_names: list[str] = dataclasses.field(default_factory=list)


@dataclasses.dataclass
class WorldPlan:
    # source: "arg" (--world), "from" (--from/<r>/world), "live" (kept from live),
    #         "unchanged" (--only-scenes without --world), or "none"
    source: str = "none"
    source_dir: Path | None = None
    tile_files: list[Path] = dataclasses.field(default_factory=list)
    far_file: Path | None = None
    index_data: dict | None = None
    tile_count: int = 0
    old_rev: str | None = None
    new_rev: str | None = None
    old_flag: object = None
    new_flag: object = None
    flag_action: str | None = None


@dataclasses.dataclass
class RegionPlan:
    key: str
    source_dir: Path
    meta: dict
    counts: dict[str, int]
    live_counts: dict[str, int] | None
    preview_stems_disk: set[str]
    preview_stems_ref: set[str]
    keep_tiles: bool = False
    keep_places: bool = False
    keep_buildings: bool = False
    keep_buildings3d_meta: dict | None = None
    buildings3d_note: str | None = None
    scene: ScenePlan = dataclasses.field(default_factory=ScenePlan)
    ground: GroundPlan = dataclasses.field(default_factory=GroundPlan)
    world: WorldPlan = dataclasses.field(default_factory=WorldPlan)
    accepted_notes: list[str] = dataclasses.field(default_factory=list)
    warnings: list[str] = dataclasses.field(default_factory=list)


@dataclasses.dataclass
class PublishResult:
    changed: bool
    dry_run: bool
    changed_regions: list[str]
    changed_top_files: list[str]
    rollback_dir: Path | None
    rollback_cmd: str | None


# ---------------------------------------------------------------- JSON & FS primitives

def _reject_json_constant(value: str) -> None:
    raise ValueError(f"disallowed JSON constant: {value}")


def strict_json_loads(text: str | bytes, label: str) -> object:
    try:
        return json.loads(text, parse_constant=_reject_json_constant)
    except (ValueError, UnicodeDecodeError) as exc:
        raise ValueError(f"{label}: {exc}") from exc


def strict_json_load(path: Path) -> object:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise ValueError(f"{path}: cannot read ({exc})") from exc
    return strict_json_loads(raw, str(path))


def _is_finite_number(val: object) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def ensure_dir(path: Path) -> None:
    """Create `path` (and missing parents) with world-readable 0o755 permissions."""
    missing: list[Path] = []
    cur = path
    while not cur.exists():
        missing.append(cur)
        if cur.parent == cur:
            break
        cur = cur.parent
    path.mkdir(parents=True, exist_ok=True)
    for d in reversed(missing):
        os.chmod(d, 0o755)


def atomic_write_bytes(path: Path, data: bytes) -> None:
    """Write bytes to a brand-new inode and atomically replace `path`.

    NEVER writes into an existing file so hard-linked copies (staging, backups, source)
    cannot be mutated. Sets 0o644 so nginx inside containers can always read it.
    """
    ensure_dir(path.parent)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def files_equal(a: Path, b: Path) -> bool:
    if not (a.is_file() and b.is_file()):
        return False
    sa, sb = a.stat(), b.stat()
    if sa.st_ino == sb.st_ino and sa.st_dev == sb.st_dev:
        return True
    if sa.st_size != sb.st_size:
        return False
    with a.open("rb") as fa, b.open("rb") as fb:
        while True:
            ba = fa.read(65536)
            bb = fb.read(65536)
            if ba != bb:
                return False
            if not ba:
                return True


def atomic_write_if_changed(path: Path, data: bytes) -> bool:
    """Write `data` to a brand-new inode only if `path` does not exist or its content differs."""
    if path.is_file() and path.stat().st_size == len(data) and path.read_bytes() == data:
        return False
    atomic_write_bytes(path, data)
    return True


def _stream_copy_new_inode(src: Path, dst: Path) -> None:
    ensure_dir(dst.parent)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dst.name}.", suffix=".tmp", dir=dst.parent)
    tmp = Path(tmp_name)
    try:
        with src.open("rb") as fin, os.fdopen(fd, "wb") as fout:
            shutil.copyfileobj(fin, fout, length=65536)
            fout.flush()
        os.chmod(tmp, 0o644)
        os.replace(tmp, dst)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def _fast_link_or_copy(src_path: str, dst_path: str, *, is_symlink: bool, dst_fresh: bool) -> None:
    """Hard-link `src_path` to `dst_path` without ever writing into an existing inode.

    When `dst_fresh` is True the parent directory is newly created, saving stat/unlink syscalls
    on 10,000-file simulator folders. Falls back to streaming copy on EXDEV/EMLINK/symlink.
    """
    if not dst_fresh:
        try:
            os.unlink(dst_path)
        except FileNotFoundError:
            pass
    if is_symlink:
        _stream_copy_new_inode(Path(src_path), Path(dst_path))
        return
    try:
        os.link(src_path, dst_path)
    except FileExistsError:
        os.unlink(dst_path)
        os.link(src_path, dst_path)
    except OSError as exc:
        if exc.errno in (errno.EXDEV, errno.EPERM, errno.EMLINK, errno.EACCES):
            _stream_copy_new_inode(Path(src_path), Path(dst_path))
        else:
            raise


def link_or_copy(src: Path, dst: Path) -> None:
    """Hard-link `src` to `dst` (brand-new directory entry). Falls back to streaming copy on EXDEV/symlink."""
    ensure_dir(dst.parent)
    _fast_link_or_copy(str(src), str(dst), is_symlink=src.is_symlink(), dst_fresh=False)


def _link_file_list(files: list[Path], dst_dir: Path) -> None:
    """Hard-link an explicit list of files into a fresh directory (1 link syscall per file)."""
    existed = dst_dir.exists()
    ensure_dir(dst_dir)
    dst_str = str(dst_dir)
    fresh = not existed
    for src in files:
        _fast_link_or_copy(
            str(src),
            os.path.join(dst_str, src.name),
            is_symlink=src.is_symlink(),
            dst_fresh=fresh,
        )


def dir_has_files(path: Path) -> bool:
    """Return True as soon as any non-hidden regular file is found under `path`."""
    if not path.is_dir():
        return False
    stack = [str(path)]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    if entry.name.startswith("."):
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(entry.path)
                    elif entry.is_file(follow_symlinks=True):
                        return True
        except OSError:
            continue
    return False


def _copy_tree_hardlink_str(
    src_str: str,
    dst_str: str,
    *,
    skip_top: set[str] | None = None,
    dst_fresh: bool = False,
) -> None:
    existed = os.path.exists(dst_str)
    if not existed:
        os.makedirs(dst_str, exist_ok=True)
        os.chmod(dst_str, 0o755)
    fresh = dst_fresh or not existed
    with os.scandir(src_str) as it:
        for entry in it:
            name = entry.name
            if name.startswith(".") or (skip_top and name in skip_top):
                continue
            dst_entry = os.path.join(dst_str, name)
            if entry.is_dir(follow_symlinks=False):
                _copy_tree_hardlink_str(entry.path, dst_entry, dst_fresh=fresh)
            elif entry.is_file(follow_symlinks=False):
                _fast_link_or_copy(entry.path, dst_entry, is_symlink=False, dst_fresh=fresh)
            elif entry.is_symlink() and entry.is_file(follow_symlinks=True):
                _fast_link_or_copy(entry.path, dst_entry, is_symlink=True, dst_fresh=fresh)


def copy_tree_hardlink(src: Path, dst: Path, *, skip_top: set[str] | None = None) -> None:
    """Duplicate directory `src` to `dst` using fast os.scandir hard links for all non-hidden files."""
    ensure_dir(dst.parent)
    _copy_tree_hardlink_str(str(src), str(dst), skip_top=skip_top)


def _walk_visible_files(root: Path, *, skip_top: set[str] | None = None) -> dict[str, Path]:
    out: dict[str, Path] = {}
    root_str = str(root)
    for cur, dirs, files in os.walk(root_str):
        is_top = cur == root_str
        dirs[:] = [
            d for d in dirs
            if not d.startswith(".") and not (is_top and skip_top and d in skip_top)
        ]
        cur_p = Path(cur)
        for fn in files:
            if fn.startswith("."):
                continue
            p = cur_p / fn
            out[p.relative_to(root).as_posix()] = p
    return out


def _dirs_equal_str(a_str: str, b_str: str) -> bool:
    try:
        with os.scandir(a_str) as ita:
            ea = {e.name: e for e in ita if not e.name.startswith(".")}
        with os.scandir(b_str) as itb:
            eb = {e.name: e for e in itb if not e.name.startswith(".")}
    except OSError:
        return False
    if ea.keys() != eb.keys():
        return False
    for name, xa in ea.items():
        xb = eb[name]
        a_dir = xa.is_dir(follow_symlinks=False)
        b_dir = xb.is_dir(follow_symlinks=False)
        if a_dir != b_dir:
            return False
        if a_dir:
            if not _dirs_equal_str(xa.path, xb.path):
                return False
            continue
        if not (xa.is_file(follow_symlinks=True) and xb.is_file(follow_symlinks=True)):
            return False
        sa = xa.stat(follow_symlinks=True)
        sb = xb.stat(follow_symlinks=True)
        if sa.st_ino == sb.st_ino and sa.st_dev == sb.st_dev:
            continue
        if sa.st_size != sb.st_size:
            return False
        with open(xa.path, "rb") as fa, open(xb.path, "rb") as fb:
            while True:
                ba = fa.read(65536)
                bb = fb.read(65536)
                if ba != bb:
                    return False
                if not ba:
                    break
    return True


def dirs_equal(a: Path, b: Path) -> bool:
    if not (a.is_dir() and b.is_dir()):
        return False
    return _dirs_equal_str(str(a), str(b))


def _find_stray_tmp_files(root: Path) -> list[str]:
    """Find any leftover hidden `.foo.tmp` files under `root` without allocating Path per file."""
    found: list[str] = []
    stack = [str(root)]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    name = entry.name
                    if name.startswith("."):
                        if name.endswith(".tmp") and entry.is_file(follow_symlinks=False):
                            found.append(name)
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        stack.append(entry.path)
        except OSError:
            continue
    return found


_LIBC = None
_RENAMEAT2 = None


def _get_renameat2():
    global _LIBC, _RENAMEAT2
    if _LIBC is None:
        try:
            _LIBC = ctypes.CDLL(None, use_errno=True)
            fn = getattr(_LIBC, "renameat2", None)
            if fn is not None:
                fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
                fn.restype = ctypes.c_int
                _RENAMEAT2 = fn
        except OSError:
            _LIBC = False
    return _RENAMEAT2


def _rename_exchange(a: Path, b: Path) -> bool:
    """Atomically exchange `a` and `b` via Linux renameat2(RENAME_EXCHANGE).

    Returns True on success, False if unsupported on this OS/filesystem.
    Raises OSError on genuine failures.
    """
    fn = _get_renameat2()
    if fn is None:
        return False
    ctypes.set_errno(0)
    rc = fn(AT_FDCWD, os.fsencode(a), AT_FDCWD, os.fsencode(b), RENAME_EXCHANGE)
    if rc == 0:
        return True
    err = ctypes.get_errno()
    if err in (errno.ENOSYS, errno.EINVAL, errno.EOPNOTSUPP):
        return False
    raise OSError(err, os.strerror(err), str(a), None, str(b))


def swap_dir(src: Path, dst: Path, backup: Path) -> None:
    """Replace directory `dst` with `src`, moving old `dst` to `backup` (both on same FS).

    Uses single-syscall RENAME_EXCHANGE when available so `dst` is never absent even for
    a microsecond; falls back to two-step rename otherwise. Restores `dst` if the second
    rename fails.
    """
    if not dst.exists():
        os.rename(src, dst)
        return
    if _rename_exchange(src, dst):
        try:
            os.rename(src, backup)
        except BaseException:
            _rename_exchange(src, dst)
            raise
    else:
        os.rename(dst, backup)
        try:
            os.rename(src, dst)
        except BaseException:
            os.rename(backup, dst)
            raise


def lock_path_for(to_dir: Path) -> Path:
    resolved = to_dir.resolve()
    return resolved.parent / f".{resolved.name}.publish.lock"


class PublishLock:
    """Exclusive non-blocking flock so two publish runs on the same target cannot overlap."""

    def __init__(self, to_dir: Path):
        self.path = lock_path_for(to_dir)
        self._fd: int | None = None

    def __enter__(self) -> PublishLock:
        ensure_dir(self.path.parent)
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o644)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            holder = ""
            try:
                holder = os.pread(fd, 256, 0).decode("utf-8", errors="replace").strip()
            except OSError:
                pass
            os.close(fd)
            detail = f" ({holder})" if holder else ""
            raise LockError(f"Another publish is already running for {self.path}{detail}") from None
        except BaseException:
            os.close(fd)
            raise
        self._fd = fd
        os.ftruncate(fd, 0)
        os.lseek(fd, 0, os.SEEK_SET)
        stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
        os.write(fd, f"pid={os.getpid()} started={stamp}\n".encode("utf-8"))
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        if self._fd is not None:
            try:
                fcntl.flock(self._fd, fcntl.LOCK_UN)
            finally:
                os.close(self._fd)
                self._fd = None


# ---------------------------------------------------------------- BNG projection & ownership

_TO_BNG_TRANSFORMER = None


def _helmert_lonlat_to_bng(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    """WGS84 (lon, lat) -> British National Grid (EPSG:27700) easting/northing in metres.

    Pure-Python fallback using the OS 7-parameter Helmert shift (WGS84 -> OSGB36 Airy 1830)
    and OSGB Transverse Mercator, matching web/src/national.js lonlatToBng() to ~1 mm on UK land.
    """
    a1, b1 = 6378137.0, 6356752.314245179
    e2_1 = 1.0 - (b1 * b1) / (a1 * a1)
    phi, lam = math.radians(lat_deg), math.radians(lon_deg)
    sphi, cphi = math.sin(phi), math.cos(phi)
    slam, clam = math.sin(lam), math.cos(lam)
    v1 = a1 / math.sqrt(1.0 - e2_1 * sphi * sphi)
    x1, y1, z1 = v1 * cphi * clam, v1 * cphi * slam, (1.0 - e2_1) * v1 * sphi

    sec = math.pi / (180.0 * 3600.0)
    s = 1.0 + 20.4894e-6
    rx, ry, rz = -0.1502 * sec, -0.2470 * sec, -0.8421 * sec
    x2 = -446.448 + s * x1 - rz * y1 + ry * z1
    y2 = 125.157 + rz * x1 + s * y1 - rx * z1
    z2 = -542.060 - ry * x1 + rx * y1 + s * z1

    a, b = 6377563.396, 6356256.909
    e2 = 1.0 - (b * b) / (a * a)
    p = math.hypot(x2, y2)
    phi2 = math.atan2(z2, p * (1.0 - e2))
    for _ in range(10):
        sp = math.sin(phi2)
        v = a / math.sqrt(1.0 - e2 * sp * sp)
        nxt = math.atan2(z2 + e2 * v * sp, p)
        if abs(nxt - phi2) < 1e-12:
            phi2 = nxt
            break
        phi2 = nxt
    lam2 = math.atan2(y2, x2)

    F0, phi0, lam0, N0, E0 = 0.9996012717, math.radians(49.0), math.radians(-2.0), -100000.0, 400000.0
    n = (a - b) / (a + b)
    n2, n3 = n * n, n * n * n
    sp, cp, tp = math.sin(phi2), math.cos(phi2), math.tan(phi2)
    tp2, cp3, cp5 = tp * tp, cp ** 3, cp ** 5
    denom = 1.0 - e2 * sp * sp
    v = (a * F0) / math.sqrt(denom)
    rho = (a * F0 * (1.0 - e2)) / (denom * math.sqrt(denom))
    eta2 = v / rho - 1.0
    dp, sp_sum = phi2 - phi0, phi2 + phi0
    M = b * F0 * (
        (1.0 + n + 1.25 * n2 + 1.25 * n3) * dp
        - (3.0 * n + 3.0 * n2 + 2.625 * n3) * math.sin(dp) * math.cos(sp_sum)
        + (1.875 * n2 + 1.875 * n3) * math.sin(2.0 * dp) * math.cos(2.0 * sp_sum)
        - (35.0 / 24.0) * n3 * math.sin(3.0 * dp) * math.cos(3.0 * sp_sum)
    )
    I = M + N0
    II = (v / 2.0) * sp * cp
    III = (v / 24.0) * sp * cp3 * (5.0 - tp2 + 9.0 * eta2)
    IIIA = (v / 720.0) * sp * cp5 * (61.0 - 58.0 * tp2 + tp2 * tp2)
    IV = v * cp
    V = (v / 6.0) * cp3 * (v / rho - tp2)
    VI = (v / 120.0) * cp5 * (5.0 - 18.0 * tp2 + tp2 * tp2 + 14.0 * eta2 - 58.0 * tp2 * eta2)
    dl = lam2 - lam0
    dl2 = dl * dl
    return (
        E0 + IV * dl + V * dl * dl2 + VI * dl * dl2 * dl2,
        I + II * dl2 + III * dl2 * dl2 + IIIA * dl2 * dl2 * dl2,
    )


def lonlat_to_bng(lon: float, lat: float) -> tuple[float, float]:
    """Convert WGS84 (lon, lat) to British National Grid (easting, northing) in metres.

    Uses pyproj's EPSG:4326 -> EPSG:27700 when installed (matching spotfinder/config.py
    bit-for-bit) and falls back to the OS 7-parameter Helmert transform otherwise.
    """
    global _TO_BNG_TRANSFORMER
    if _TO_BNG_TRANSFORMER is None:
        try:
            from pyproj import Transformer
            _TO_BNG_TRANSFORMER = Transformer.from_crs("EPSG:4326", "EPSG:27700", always_xy=True)
        except Exception:
            _TO_BNG_TRANSFORMER = False
    if _TO_BNG_TRANSFORMER is not False:
        x, y = _TO_BNG_TRANSFORMER.transform(lon, lat)
        return float(x), float(y)
    return _helmert_lonlat_to_bng(lon, lat)


def _is_hand_entry(r: dict) -> bool:
    if isinstance(r.get("hand"), bool):
        return r["hand"]
    return not bool(GRID_KEY_RE.match(r.get("key", "")))


def _bng_box_valid(val: object) -> bool:
    return (
        isinstance(val, (list, tuple))
        and len(val) == 4
        and all(_is_finite_number(v) for v in val)
        and val[0] < val[2]
        and val[1] < val[3]
    )


def owner_of(regions: list[dict], lon: float, lat: float) -> int | None:
    """Index of the region owning (lon, lat), matching spotfinder/export.py and web/src/national.js.

    Rule: hand-made regions before grid boxes, then nearest BNG box centre, then listing order.
    Uses half-open BNG boxes [xmin, xmax) x [ymin, ymax) when every entry has bbox_bng;
    falls back to closed lon/lat boxes with the same hand-first priority otherwise.
    """
    if not regions or not (_is_finite_number(lon) and _is_finite_number(lat)):
        return None
    if all(_bng_box_valid(r.get("bbox_bng")) for r in regions):
        x, y = lonlat_to_bng(lon, lat)
        best: int | None = None
        best_key: tuple[int, float, int] | None = None
        for i, r in enumerate(regions):
            xmin, ymin, xmax, ymax = r["bbox_bng"]
            if not (xmin <= x < xmax and ymin <= y < ymax):
                continue
            cx = (xmin + xmax) / 2.0
            cy = (ymin + ymax) / 2.0
            key = (0 if _is_hand_entry(r) else 1, (x - cx) ** 2 + (y - cy) ** 2, i)
            if best_key is None or key < best_key:
                best, best_key = i, key
        return best

    best = None
    best_key = None
    k = math.cos(math.radians(lat))
    for i, r in enumerate(regions):
        w, s, e, n = r["bbox"]
        if not (w <= lon <= e and s <= lat <= n):
            continue
        key = (0 if _is_hand_entry(r) else 1, ((lon - r["center"][0]) * k) ** 2 + (lat - r["center"][1]) ** 2, i)
        if best_key is None or key < best_key:
            best, best_key = i, key
    return best


# ---------------------------------------------------------------- Phase 1: Validation

def _check_safe_relpath(region_dir: Path, region_resolved: Path, rel: str) -> Path | None:
    if not isinstance(rel, str) or not rel or rel.startswith("/"):
        return None
    parts = Path(rel).parts
    if any(p in ("", ".", "..") for p in parts):
        return None
    cand = region_dir / rel
    if cand.is_symlink():
        try:
            cand.resolve().relative_to(region_resolved)
        except ValueError:
            return None
    return cand


def _region_bbox_from_meta(meta: dict) -> list[float] | None:
    reg = meta.get("region")
    if not isinstance(reg, dict):
        return None
    corners = reg.get("corners")
    if isinstance(corners, list) and len(corners) >= 4:
        if all(isinstance(c, (list, tuple)) and len(c) >= 2 and _is_finite_number(c[0]) and _is_finite_number(c[1])
               for c in corners):
            return [
                round(min(c[0] for c in corners), 5),
                round(min(c[1] for c in corners), 5),
                round(max(c[0] for c in corners), 5),
                round(max(c[1] for c in corners), 5),
            ]
    bbox = reg.get("bbox")
    if isinstance(bbox, list) and len(bbox) == 4 and all(_is_finite_number(v) for v in bbox):
        return [round(v, 5) for v in bbox]
    return None


def _region_bbox_bng_from_meta(meta: dict) -> list[int | float] | None:
    reg = meta.get("region")
    if not isinstance(reg, dict):
        return None
    bb = reg.get("bbox_bng")
    if not _bng_box_valid(bb):
        return None
    return [int(v) if isinstance(v, int) or (isinstance(v, float) and v.is_integer()) else float(v) for v in bb]


def validate_region_dir(
    region_dir: Path,
    key: str,
) -> tuple[dict | None, dict[str, int], set[str], set[str], list[str], list[str]]:
    """Validate one region folder completely.

    Returns (meta, counts, preview_stems_disk, preview_stems_ref, errors, warnings).
    """
    errors: list[str] = []
    warnings: list[str] = []
    counts: dict[str, int] = {}
    preview_stems_ref: set[str] = set()
    meta: dict | None = None

    if not region_dir.is_dir():
        return None, counts, set(), set(), [f"{key}: region folder not found ({region_dir})"], warnings
    region_resolved = region_dir.resolve()

    # 1. meta.json
    meta_path = region_dir / "meta.json"
    if not meta_path.is_file():
        errors.append(f"{key}: missing meta.json")
    else:
        try:
            loaded = strict_json_load(meta_path)
            if not isinstance(loaded, dict):
                errors.append(f"{key}: meta.json must be a JSON object")
            else:
                meta = loaded
                reg = meta.get("region")
                if not isinstance(reg, dict):
                    errors.append(f"{key}: meta.json missing 'region' object")
                else:
                    mkey = reg.get("key")
                    if mkey != key:
                        errors.append(f"{key}: meta.json region.key is {mkey!r}, expected {key!r}")
                    if not isinstance(reg.get("name"), str) or not reg["name"].strip():
                        errors.append(f"{key}: meta.json missing region.name")
                    ctr = reg.get("center")
                    if not (isinstance(ctr, list) and len(ctr) == 2 and all(_is_finite_number(v) for v in ctr)):
                        errors.append(f"{key}: meta.json invalid region.center")
                    if _region_bbox_from_meta(meta) is None:
                        errors.append(f"{key}: meta.json missing valid region.corners or region.bbox")
                    if "bbox_bng" in reg and reg["bbox_bng"] is not None and not _bng_box_valid(reg["bbox_bng"]):
                        errors.append(f"{key}: meta.json invalid region.bbox_bng")
                if not isinstance(meta.get("generated_at"), str) or not meta["generated_at"].strip():
                    errors.append(f"{key}: meta.json missing generated_at")
                if not isinstance(meta.get("profiles"), dict):
                    errors.append(f"{key}: meta.json missing profiles")
                seeds = meta.get("seeds")
                if isinstance(seeds, list):
                    for idx, seed in enumerate(seeds):
                        if isinstance(seed, dict) and isinstance(seed.get("preview"), dict):
                            pfile = seed["preview"].get("file")
                            if pfile:
                                ppath = _check_safe_relpath(region_dir, region_resolved, pfile)
                                if ppath is None or not ppath.is_file() or ppath.stat().st_size == 0:
                                    errors.append(f"{key}: meta.json seeds[{idx}] missing preview {pfile!r}")
                                else:
                                    preview_stems_ref.add(Path(pfile).stem)
        except ValueError as exc:
            errors.append(f"{key}: invalid meta.json ({exc})")

    # 2. spots_<drone>.geojson & spot_details_<drone>.json for all three drones
    for prof in PROFILES:
        spots_path = region_dir / f"spots_{prof}.geojson"
        details_path = region_dir / f"spot_details_{prof}.json"

        feats: list | None = None
        if not spots_path.is_file():
            errors.append(f"{key}: missing spots_{prof}.geojson")
        else:
            try:
                gj = strict_json_load(spots_path)
                if not isinstance(gj, dict) or gj.get("type") != "FeatureCollection" or not isinstance(gj.get("features"), list):
                    errors.append(f"{key}: spots_{prof}.geojson must be a FeatureCollection with a features list")
                else:
                    feats = gj["features"]
                    counts[prof] = len(feats)
            except ValueError as exc:
                errors.append(f"{key}: invalid spots_{prof}.geojson ({exc})")

        details: dict | None = None
        if not details_path.is_file():
            errors.append(f"{key}: missing spot_details_{prof}.json")
        else:
            try:
                loaded_d = strict_json_load(details_path)
                if not isinstance(loaded_d, dict):
                    errors.append(f"{key}: spot_details_{prof}.json must be a JSON object")
                else:
                    details = loaded_d
            except ValueError as exc:
                errors.append(f"{key}: invalid spot_details_{prof}.json ({exc})")

        if feats is not None:
            missing_details = 0
            missing_previews: list[str] = []
            for idx, feat in enumerate(feats):
                if not isinstance(feat, dict):
                    errors.append(f"{key}: spots_{prof}.geojson feature[{idx}] is not an object")
                    continue
                geom = feat.get("geometry")
                coords = geom.get("coordinates") if isinstance(geom, dict) else None
                if not (isinstance(coords, list) and len(coords) >= 2
                        and _is_finite_number(coords[0]) and _is_finite_number(coords[1])):
                    errors.append(f"{key}: spots_{prof}.geojson feature[{idx}] has invalid coordinates")
                props = feat.get("properties")
                if not isinstance(props, dict) or not isinstance(props.get("id"), str) or not props["id"]:
                    errors.append(f"{key}: spots_{prof}.geojson feature[{idx}] missing properties.id")
                    continue
                sid = props["id"]
                if details is not None and sid not in details:
                    missing_details += 1
                pv = props.get("preview")
                if pv is not None:
                    if not isinstance(pv, dict) or not isinstance(pv.get("file"), str):
                        errors.append(f"{key}: spots_{prof}.geojson spot {sid!r} has invalid preview object")
                    else:
                        pfile = pv["file"]
                        ppath = _check_safe_relpath(region_dir, region_resolved, pfile)
                        if ppath is None or not ppath.is_file() or ppath.stat().st_size == 0:
                            missing_previews.append(f"{sid} -> {pfile}")
                        else:
                            preview_stems_ref.add(Path(pfile).stem)
            if missing_details:
                errors.append(f"{key}: spot_details_{prof}.json missing {missing_details} spot id(s) from spots_{prof}.geojson")
            if missing_previews:
                sample = ", ".join(missing_previews[:5])
                more = f" (+{len(missing_previews) - 5} more)" if len(missing_previews) > 5 else ""
                errors.append(f"{key}: spots_{prof}.geojson missing {len(missing_previews)} preview(s): {sample}{more}")

    # 3. Optional JSON files that exist in the region folder (bandos, zones, places)
    for opt_name in ("bandos.geojson", "zones.geojson", "places.json"):
        opt_path = region_dir / opt_name
        if opt_path.exists():
            try:
                loaded_opt = strict_json_load(opt_path)
                if opt_name == "bandos.geojson" and isinstance(loaded_opt, dict):
                    b_feats = loaded_opt.get("features")
                    if not isinstance(b_feats, list):
                        errors.append(f"{key}: bandos.geojson missing features list")
                    else:
                        for idx, feat in enumerate(b_feats):
                            pv = feat.get("properties", {}).get("p") if isinstance(feat, dict) else None
                            if isinstance(pv, dict) and pv.get("file"):
                                pfile = pv["file"]
                                ppath = _check_safe_relpath(region_dir, region_resolved, pfile)
                                if ppath is None or not ppath.is_file() or ppath.stat().st_size == 0:
                                    errors.append(f"{key}: bandos.geojson feature[{idx}] missing preview {pfile!r}")
                                else:
                                    preview_stems_ref.add(Path(pfile).stem)
            except ValueError as exc:
                errors.append(f"{key}: invalid {opt_name} ({exc})")

    # 4. Warn if heatlo_*.png missing despite heat corners, and check existing rasters are non-empty
    if meta and isinstance(meta.get("region"), dict):
        has_heat_corners = bool(meta["region"].get("heat_lo_corners") or meta["region"].get("heat_corners"))
        if has_heat_corners:
            for prof in PROFILES:
                hp = region_dir / f"heatlo_{prof}.png"
                if not hp.is_file():
                    warnings.append(f"{key}: heatlo_{prof}.png missing (skipped in national_heat_{prof}.png)")
                elif hp.stat().st_size == 0:
                    errors.append(f"{key}: heatlo_{prof}.png is empty")

    previews_dir = region_dir / "previews"
    preview_stems_disk: set[str] = set()
    if previews_dir.is_dir():
        with os.scandir(previews_dir) as it:
            for entry in it:
                name = entry.name
                if name.startswith(".") or not name.endswith(".png"):
                    continue
                if entry.is_file(follow_symlinks=True):
                    preview_stems_disk.add(name[:-4])
    return meta, counts, preview_stems_disk, preview_stems_ref, errors, warnings


def read_live_spot_counts(live_region_dir: Path) -> dict[str, int] | None:
    if not live_region_dir.is_dir() or not (live_region_dir / "meta.json").is_file():
        return None
    counts: dict[str, int] = {}
    for prof in PROFILES:
        p = live_region_dir / f"spots_{prof}.geojson"
        if not p.is_file():
            continue
        try:
            gj = strict_json_load(p)
            if isinstance(gj, dict) and isinstance(gj.get("features"), list):
                counts[prof] = len(gj["features"])
        except ValueError:
            continue
    return counts if counts else None


def check_spot_counts(
    key: str,
    new_counts: dict[str, int],
    live_counts: dict[str, int] | None,
    accepted: set[str],
) -> tuple[list[str], list[str]]:
    """Compare spot counts per drone against live. Returns (errors, accepted_notes)."""
    errors: list[str] = []
    notes: list[str] = []
    is_accepted = key in accepted

    for prof in PROFILES:
        if prof not in new_counts:
            continue
        new_n = new_counts[prof]
        if live_counts is None:
            if new_n == 0:
                msg = f"{key}/{prof}: new region has 0 spots"
                if is_accepted:
                    notes.append(f"{msg} (accepted via --accept {key})")
                else:
                    errors.append(f"{msg} (pass --accept {key} to allow)")
            continue

        live_n = live_counts.get(prof, 0)
        if live_n > 0 and new_n == 0:
            msg = f"{key}/{prof}: spots dropped to 0 (was {live_n})"
            if is_accepted:
                notes.append(f"{msg} (accepted via --accept {key})")
            else:
                errors.append(f"{msg} (pass --accept {key} to allow)")
        elif live_n > 0 and LOSS_STOP_DEN * (live_n - new_n) > LOSS_STOP_NUM * live_n:
            loss_pct = 100.0 * (live_n - new_n) / live_n
            msg = f"{key}/{prof}: lost {loss_pct:.1f}% of spots ({live_n} -> {new_n}, limit 40%)"
            if is_accepted:
                notes.append(f"{msg} (accepted via --accept {key})")
            else:
                errors.append(f"{msg} (pass --accept {key} to allow)")
    return errors, notes


def validate_scenes_dir(
    scenes_region_dir: Path,
    key: str,
    preview_stems_disk: set[str],
    preview_stems_ref: set[str],
    *,
    allow_drop_orphans: bool = False,
) -> tuple[list[Path], list[str], int, int, bool, set[str], list[str]]:
    """Validate scene JSON files against the region's previews.

    When `allow_drop_orphans` is False (explicit --scenes), any scene without a matching
    preview is an error. When True (re-scoring over existing scene/ files), scenes whose
    preview is gone are returned in `dropped_names` so they are dropped cleanly.

    Returns (kept_files, dropped_names, matched, total, scene3d_ok, wants_ground, errors).
    """
    errors: list[str] = []
    kept_files: list[Path] = []
    dropped_names: list[str] = []
    scene_stems: set[str] = set()
    wants_ground: set[str] = set()
    orphans: list[str] = []

    target_stems = preview_stems_ref if preview_stems_ref else preview_stems_disk

    if not scenes_region_dir.is_dir():
        return [], [], 0, len(target_stems), False, set(), [
            f"{key}: scene folder not found ({scenes_region_dir})"
        ]

    entries: list[os.DirEntry] = []
    with os.scandir(scenes_region_dir) as it:
        for entry in it:
            if not entry.name.startswith("."):
                entries.append(entry)
    entries.sort(key=lambda e: e.name)

    for entry in entries:
        name = entry.name
        if entry.is_dir(follow_symlinks=False):
            errors.append(f"{key}: unexpected subdirectory inside scene folder: {name}")
            continue
        if not name.endswith(".json"):
            errors.append(f"{key}: unexpected non-JSON file inside scene folder: {name}")
            continue
        stem = name[:-5]
        if allow_drop_orphans:
            if stem not in target_stems:
                dropped_names.append(name)
                continue
        else:
            if stem not in preview_stems_disk:
                orphans.append(name)
                continue
        p = Path(entry.path)
        try:
            loaded = strict_json_load(p)
            if not isinstance(loaded, dict):
                errors.append(f"{key}: scene JSON {name} must be a JSON object")
                continue
            if loaded.get("ground"):
                wants_ground.add(stem)
        except ValueError as exc:
            errors.append(f"{key}: invalid scene JSON {name} ({exc})")
            continue
        kept_files.append(p)
        scene_stems.add(stem)

    if orphans:
        sample = ", ".join(orphans[:5])
        more = f" (+{len(orphans) - 5} more)" if len(orphans) > 5 else ""
        errors.append(f"{key}: {len(orphans)} scene file(s) do not match any preview: {sample}{more}")

    matched = len(scene_stems & target_stems)
    total = len(target_stems)
    scene3d_ok = total > 0 and (matched * SCENE3D_MIN_DEN >= total * SCENE3D_MIN_NUM)
    return kept_files, dropped_names, matched, total, scene3d_ok, wants_ground, errors


def _plan_ground_dir(
    ground_dir: Path,
    key: str,
    valid_stems: set[str],
    *,
    strict_check: bool,
) -> tuple[list[Path], list[str], list[str]]:
    """Scan a ground/ folder of per-preview .webp files, dropping any whose preview is gone."""
    kept: list[Path] = []
    dropped: list[str] = []
    errors: list[str] = []

    entries: list[os.DirEntry] = []
    with os.scandir(ground_dir) as it:
        for entry in it:
            if not entry.name.startswith("."):
                entries.append(entry)
    entries.sort(key=lambda e: e.name)

    for entry in entries:
        name = entry.name
        if entry.is_dir(follow_symlinks=False):
            if strict_check:
                errors.append(f"{key}: unexpected subdirectory inside ground folder: {name}")
            continue
        if not name.endswith(".webp"):
            if strict_check:
                errors.append(f"{key}: unexpected non-webp file inside ground folder: {name}")
            continue
        stem = name[:-5]
        if stem not in valid_stems:
            dropped.append(name)
            continue
        if strict_check:
            try:
                if entry.stat(follow_symlinks=True).st_size == 0:
                    errors.append(f"{key}: ground/{name} is empty")
                    continue
            except OSError as exc:
                errors.append(f"{key}: cannot stat ground/{name} ({exc})")
                continue
        kept.append(Path(entry.path))
    return kept, dropped, errors


def validate_world_dir(
    world_region_dir: Path,
    key: str,
) -> tuple[dict | None, list[Path], Path | None, list[str], list[str]]:
    """Validate a world folder (`index.json` + `<tx>_<ty>.json` squares + optional `far.png`).

    Checks every square listed in `index.json` exists and parses strictly (no NaN/Infinity),
    discarding each parsed object immediately so memory stays low even on 10,000 squares.
    Returns (index_data, tile_files, far_file, errors, warnings).
    """
    errors: list[str] = []
    warnings: list[str] = []
    tile_files: list[Path] = []
    far_file: Path | None = None

    if not world_region_dir.is_dir():
        return None, [], None, [f"{key}: world folder not found ({world_region_dir})"], warnings

    files_on_disk: dict[str, os.DirEntry] = {}
    with os.scandir(world_region_dir) as it:
        for entry in it:
            name = entry.name
            if name.startswith("."):
                continue
            if entry.is_dir(follow_symlinks=False):
                errors.append(f"{key}: unexpected subdirectory inside world folder: {name}")
                continue
            files_on_disk[name] = entry

    index_entry = files_on_disk.get("index.json")
    if index_entry is None or not index_entry.is_file(follow_symlinks=True):
        errors.append(f"{key}: world folder missing index.json ({world_region_dir})")
        return None, [], None, errors, warnings

    index_path = Path(index_entry.path)
    try:
        loaded = strict_json_load(index_path)
    except ValueError as exc:
        errors.append(f"{key}: invalid world index.json ({exc})")
        return None, [], None, errors, warnings

    if not isinstance(loaded, dict):
        errors.append(f"{key}: world index.json must be a JSON object")
        return None, [], None, errors, warnings
    index_data = loaded

    v = index_data.get("v")
    if not isinstance(v, int) or isinstance(v, bool) or v < 1:
        errors.append(f"{key}: world index.json has invalid 'v'")
    size = index_data.get("size")
    if not (_is_finite_number(size) and size > 0):
        errors.append(f"{key}: world index.json has invalid 'size'")
    gn = index_data.get("gn")
    if not isinstance(gn, int) or isinstance(gn, bool) or gn < 2:
        errors.append(f"{key}: world index.json has invalid 'gn'")

    bng = index_data.get("bng")
    if not isinstance(bng, dict):
        errors.append(f"{key}: world index.json missing 'bng' object")
    else:
        for bk in ("o", "e", "n", "lon", "lat"):
            bv = bng.get(bk)
            if not (isinstance(bv, list) and len(bv) > 0 and all(_is_finite_number(x) for x in bv)):
                errors.append(f"{key}: world index.json bng.{bk} is missing or invalid")

    far = index_data.get("far")
    far_name: str | None = None
    if far is not None:
        if not isinstance(far, dict):
            errors.append(f"{key}: world index.json 'far' must be an object")
        elif "file" in far and far["file"] is not None:
            fn = far["file"]
            if not isinstance(fn, str) or not fn or "/" in fn or "\\" in fn or fn in (".", "..", "index.json") or fn.startswith("."):
                errors.append(f"{key}: world index.json invalid far.file {fn!r}")
            else:
                far_name = fn
                fe = files_on_disk.get(fn)
                if fe is None or not fe.is_file(follow_symlinks=True):
                    errors.append(f"{key}: world folder missing far file {fn!r}")
                else:
                    fp = Path(fe.path)
                    if fe.stat(follow_symlinks=True).st_size == 0:
                        errors.append(f"{key}: world far file {fn!r} is empty")
                    else:
                        if fn.lower().endswith(".png"):
                            try:
                                with Image.open(fp) as im:
                                    im.verify()
                            except Exception as exc:
                                errors.append(f"{key}: world far image {fn!r} is corrupt ({exc})")
                        far_file = fp

    tiles = index_data.get("tiles")
    if not isinstance(tiles, list) or not tiles:
        errors.append(f"{key}: world index.json must have a non-empty 'tiles' list")
        return index_data, [], far_file, errors, warnings

    seen_tiles: set[str] = set()
    dup_tiles: list[str] = []
    bad_names: list[str] = []
    missing_tiles: list[str] = []
    invalid_tiles: list[str] = []

    for tk in tiles:
        if not isinstance(tk, str) or not WORLD_TILE_RE.match(tk):
            bad_names.append(repr(tk))
            continue
        if tk in seen_tiles:
            dup_tiles.append(tk)
            continue
        seen_tiles.add(tk)
        fn = f"{tk}.json"
        te = files_on_disk.get(fn)
        if te is None or not te.is_file(follow_symlinks=True):
            missing_tiles.append(fn)
            continue
        tp = Path(te.path)
        try:
            sq = strict_json_load(tp)
            if not isinstance(sq, dict):
                invalid_tiles.append(f"{fn}: must be a JSON object")
                continue
        except ValueError as exc:
            invalid_tiles.append(f"{fn}: {exc}")
            continue
        tile_files.append(tp)

    if bad_names:
        sample = ", ".join(bad_names[:5])
        more = f" (+{len(bad_names) - 5} more)" if len(bad_names) > 5 else ""
        errors.append(f"{key}: world index.json has {len(bad_names)} invalid tile key(s): {sample}{more}")
    if dup_tiles:
        sample = ", ".join(dup_tiles[:5])
        more = f" (+{len(dup_tiles) - 5} more)" if len(dup_tiles) > 5 else ""
        errors.append(f"{key}: world index.json lists {len(dup_tiles)} duplicate tile(s): {sample}{more}")
    if missing_tiles:
        sample = ", ".join(missing_tiles[:5])
        more = f" (+{len(missing_tiles) - 5} more)" if len(missing_tiles) > 5 else ""
        errors.append(f"{key}: world folder missing {len(missing_tiles)} square(s) listed in index.json: {sample}{more}")
    if invalid_tiles:
        sample = "; ".join(invalid_tiles[:5])
        more = f" (+{len(invalid_tiles) - 5} more)" if len(invalid_tiles) > 5 else ""
        errors.append(f"{key}: world folder has {len(invalid_tiles)} invalid square JSON file(s): {sample}{more}")

    expected_names = {"index.json"} | {f"{tk}.json" for tk in seen_tiles}
    if far_name:
        expected_names.add(far_name)
    extra_json = sorted(n for n in files_on_disk if n.endswith(".json") and n not in expected_names)
    if extra_json:
        sample = ", ".join(extra_json[:5])
        more = f" (+{len(extra_json) - 5} more)" if len(extra_json) > 5 else ""
        warnings.append(
            f"{key}: world folder has {len(extra_json)} unlisted .json file(s) not in index.json (not installed): {sample}{more}"
        )

    return index_data, tile_files, far_file, errors, warnings


def _fresh_world_rev(avoid: set[str | None]) -> str:
    """Stamp a fresh UTC world rev string distinct from every value in `avoid`."""
    avoid_strs = {v for v in avoid if isinstance(v, str) and v}
    base = dt.datetime.now(dt.timezone.utc).strftime("%y%m%d%H%M%S")
    if base not in avoid_strs:
        return base
    num = int(base)
    for step in range(1, 10000):
        cand = f"{num + step:012d}"
        if cand not in avoid_strs:
            return cand
    raise PublishError("Could not generate a fresh world rev")


def _read_live_world_summary(live_world_dir: Path) -> tuple[int, str | None, str | None]:
    """Read (tile_count, rev, warning) from an existing live world/index.json without parsing squares."""
    idx_p = live_world_dir / "index.json"
    if not idx_p.is_file():
        return 0, None, "existing live world/ has no index.json"
    try:
        idx = strict_json_load(idx_p)
    except ValueError as exc:
        return 0, None, f"existing live world/index.json unreadable ({exc})"
    if not isinstance(idx, dict):
        return 0, None, "existing live world/index.json is not a JSON object"
    tiles = idx.get("tiles")
    n_tiles = len(tiles) if isinstance(tiles, list) else 0
    rev = idx.get("rev") if isinstance(idx.get("rev"), str) and idx.get("rev") else None
    return n_tiles, rev, None


def _flag_transition(prev_present: bool, prev_on: bool, new_on: bool) -> str:
    if prev_present:
        if prev_on and new_on:
            return "kept-on"
        if prev_on and not new_on:
            return "switched-off"
        if not prev_on and new_on:
            return "switched-on"
        return "kept-off"
    return "set-on" if new_on else "set-off"


def build_plan(
    *,
    from_dir: Path | None,
    to_dir: Path,
    regions_filter: list[str] | None,
    scenes_dir: Path | None,
    world_dir: Path | None,
    accept: set[str],
    only_scenes: bool,
    only_world: bool,
) -> list[RegionPlan]:
    """Run ALL Phase 1 checks before touching disk. Raises PublishError listing every problem."""
    errors: list[str] = []
    only_overlay = only_scenes or only_world

    if not to_dir.is_dir():
        raise PublishError(f"--to directory does not exist: {to_dir}")

    if only_scenes:
        if scenes_dir is None:
            raise PublishError("--only-scenes requires --scenes <dir>")
        if not scenes_dir.is_dir():
            raise PublishError(f"--scenes directory does not exist: {scenes_dir}")
        if not only_world and world_dir is not None:
            raise PublishError("--world cannot be combined with --only-scenes unless --only-world is also set")
    if only_world:
        if world_dir is None:
            raise PublishError("--only-world requires --world <dir>")
        if not world_dir.is_dir():
            raise PublishError(f"--world directory does not exist: {world_dir}")
        if not only_scenes and scenes_dir is not None:
            raise PublishError("--scenes cannot be combined with --only-world unless --only-scenes is also set")
    if not only_overlay:
        if from_dir is None:
            raise PublishError("--from <dir> is required (unless --only-scenes or --only-world is set)")
        if not from_dir.is_dir():
            raise PublishError(f"--from directory does not exist: {from_dir}")
        if scenes_dir is not None and not scenes_dir.is_dir():
            raise PublishError(f"--scenes directory does not exist: {scenes_dir}")
        if world_dir is not None and not world_dir.is_dir():
            raise PublishError(f"--world directory does not exist: {world_dir}")

    # Determine target region keys
    if regions_filter is not None:
        target_keys = list(dict.fromkeys(regions_filter))
        for k in target_keys:
            if not REGION_NAME_RE.match(k):
                errors.append(f"invalid region name: {k!r}")
    elif only_overlay:
        keys_set: set[str] = set()
        if only_scenes:
            assert scenes_dir is not None
            sc_keys = [p.name for p in scenes_dir.iterdir() if p.is_dir() and not p.name.startswith(".")]
            if not sc_keys:
                errors.append(f"--scenes has no region folders: {scenes_dir}")
            keys_set.update(sc_keys)
        if only_world:
            assert world_dir is not None
            wd_keys = [p.name for p in world_dir.iterdir() if p.is_dir() and not p.name.startswith(".")]
            if not wd_keys:
                errors.append(f"--world has no region folders: {world_dir}")
            keys_set.update(wd_keys)
        target_keys = sorted(keys_set)
    else:
        assert from_dir is not None
        target_keys = sorted(p.name for p in from_dir.iterdir() if p.is_dir() and not p.name.startswith("."))
        if not target_keys:
            errors.append(f"--from has no region folders: {from_dir}")

    if errors:
        raise PublishError("Validation failed:\n  - " + "\n  - ".join(errors))

    plans: list[RegionPlan] = []
    matched_any_scene_dir = False
    matched_any_world_dir = False

    for key in target_keys:
        if not REGION_NAME_RE.match(key):
            errors.append(f"invalid region name: {key!r}")
            continue
        live_rdir = to_dir / key
        sc_arg_dir: Path | None = None
        wd_arg_dir: Path | None = None

        if only_overlay:
            if not live_rdir.is_dir():
                errors.append(f"{key}: region not found in live --to ({live_rdir})")
                continue
            src_rdir = live_rdir
            if only_scenes:
                assert scenes_dir is not None
                cand_sc = scenes_dir / key
                if cand_sc.is_dir():
                    sc_arg_dir = cand_sc
                    matched_any_scene_dir = True
                elif not only_world:
                    errors.append(f"{key}: scenes folder not found ({cand_sc})")
                    continue
            if only_world:
                assert world_dir is not None
                cand_wd = world_dir / key
                if cand_wd.is_dir():
                    wd_arg_dir = cand_wd
                    matched_any_world_dir = True
                elif not only_scenes:
                    errors.append(f"{key}: world folder not found ({cand_wd})")
                    continue
            if sc_arg_dir is None and wd_arg_dir is None:
                errors.append(f"{key}: not found in --scenes or --world")
                continue
        else:
            assert from_dir is not None
            src_rdir = from_dir / key
            if not src_rdir.is_dir():
                errors.append(f"{key}: region folder not found in --from ({src_rdir})")
                continue
            if scenes_dir is not None and (scenes_dir / key).is_dir():
                sc_arg_dir = scenes_dir / key
                matched_any_scene_dir = True
            if world_dir is not None and (world_dir / key).is_dir():
                wd_arg_dir = world_dir / key
                matched_any_world_dir = True

        meta, counts, disk_stems, ref_stems, reg_errs, reg_warns = validate_region_dir(src_rdir, key)
        errors.extend(reg_errs)

        live_counts = read_live_spot_counts(live_rdir)
        accepted_notes: list[str] = []
        if not only_overlay:
            cnt_errs, accepted_notes = check_spot_counts(key, counts, live_counts, accept)
            errors.extend(cnt_errs)

        # Read live meta.json once for flag preservation & explicit plan reporting
        live_sources: dict = {}
        live_meta_p = live_rdir / "meta.json"
        if live_rdir.is_dir() and live_meta_p.is_file():
            try:
                lm = strict_json_load(live_meta_p)
                if isinstance(lm, dict) and isinstance(lm.get("sources"), dict):
                    live_sources = lm["sources"]
            except ValueError:
                pass
        src_sources: dict = (meta.get("sources") or {}) if isinstance(meta, dict) and isinstance(meta.get("sources"), dict) else {}

        # Scoring-independent assets: tiles/, places.json, buildings/
        keep_tiles = False
        keep_places = False
        keep_buildings = False
        keep_b3d_meta: dict | None = None
        buildings3d_note: str | None = None
        if not only_overlay and live_rdir.is_dir():
            if not dir_has_files(src_rdir / "tiles") and dir_has_files(live_rdir / "tiles"):
                keep_tiles = True
            if not (src_rdir / "places.json").is_file() and (live_rdir / "places.json").is_file():
                keep_places = True
            if not dir_has_files(src_rdir / "buildings") and dir_has_files(live_rdir / "buildings"):
                keep_buildings = True
                b3d = live_sources.get("buildings3d")
                if b3d and "buildings3d" not in src_sources:
                    keep_b3d_meta = b3d
                    buildings3d_note = "kept"
            elif dir_has_files(src_rdir / "buildings") and live_sources.get("buildings3d") and not src_sources.get("buildings3d"):
                buildings3d_note = "dropped (new buildings/ has no sources.buildings3d)"
            elif not dir_has_files(src_rdir / "buildings") and not dir_has_files(live_rdir / "buildings") and live_sources.get("buildings3d"):
                buildings3d_note = "dropped (no buildings/ folder)"

        valid_preview_stems = ref_stems if ref_stems else disk_stems

        # ---- Scene plan (scene/ + sources.scene3d)
        live_has_sc_key = "scene3d" in live_sources
        live_sc_on = bool(live_sources.get("scene3d"))
        src_has_sc_key = "scene3d" in src_sources
        src_sc_on = bool(src_sources.get("scene3d"))
        prev_sc_present = live_has_sc_key or src_has_sc_key
        prev_sc_on = live_sc_on if live_has_sc_key else (src_sc_on if src_has_sc_key else False)

        wants_ground: set[str] = set()
        scene_plan = ScenePlan(old_flag=prev_sc_on if prev_sc_present else None)

        if only_overlay and sc_arg_dir is None:
            # --only-world without --scenes: preserve live scene/ and sources.scene3d untouched
            live_sc_dir = live_rdir / "scene"
            scene_plan = ScenePlan(
                source="unchanged",
                source_dir=live_sc_dir if dir_has_files(live_sc_dir) else None,
                old_flag=live_sc_on if live_has_sc_key else None,
                new_flag=None,
                flag_action="kept-on" if live_sc_on else ("kept-off" if live_has_sc_key else None),
            )
        elif sc_arg_dir is not None:
            kept, dropped, matched, total, sc_ok, wants_ground, sc_errs = validate_scenes_dir(
                sc_arg_dir, key, disk_stems, ref_stems, allow_drop_orphans=False
            )
            errors.extend(sc_errs)
            scene_plan = ScenePlan(
                source="arg",
                source_dir=sc_arg_dir,
                kept_files=kept,
                dropped_names=dropped,
                matched=matched,
                total=total,
                old_flag=prev_sc_on if prev_sc_present else None,
                new_flag=sc_ok,
                flag_action=_flag_transition(prev_sc_present, prev_sc_on, sc_ok),
            )
        else:
            src_sc_dir = src_rdir / "scene"
            live_sc_dir = live_rdir / "scene"
            if dir_has_files(src_sc_dir):
                kept, dropped, matched, total, sc_ok, wants_ground, sc_errs = validate_scenes_dir(
                    src_sc_dir, key, disk_stems, ref_stems, allow_drop_orphans=True
                )
                errors.extend(sc_errs)
                scene_plan = ScenePlan(
                    source="from",
                    source_dir=src_sc_dir,
                    kept_files=kept,
                    dropped_names=dropped,
                    matched=matched,
                    total=total,
                    old_flag=prev_sc_on if prev_sc_present else None,
                    new_flag=sc_ok,
                    flag_action=_flag_transition(prev_sc_present, prev_sc_on, sc_ok),
                )
            elif live_rdir.is_dir() and dir_has_files(live_sc_dir):
                kept, dropped, matched, total, sc_ok, wants_ground, sc_errs = validate_scenes_dir(
                    live_sc_dir, key, disk_stems, ref_stems, allow_drop_orphans=True
                )
                errors.extend(sc_errs)
                scene_plan = ScenePlan(
                    source="live",
                    source_dir=live_sc_dir,
                    kept_files=kept,
                    dropped_names=dropped,
                    matched=matched,
                    total=total,
                    old_flag=prev_sc_on if prev_sc_present else None,
                    new_flag=sc_ok,
                    flag_action=_flag_transition(prev_sc_present, prev_sc_on, sc_ok),
                )
            elif prev_sc_present:
                scene_plan = ScenePlan(
                    source="none",
                    source_dir=None,
                    matched=0,
                    total=len(valid_preview_stems),
                    old_flag=prev_sc_on,
                    new_flag=False,
                    flag_action="switched-off" if prev_sc_on else "kept-off",
                )

        # ---- Ground plan (ground/*.webp, tied to preview names)
        ground_plan = GroundPlan()
        if only_overlay:
            live_gr_dir = live_rdir / "ground"
            ground_plan = GroundPlan(
                source="unchanged" if dir_has_files(live_gr_dir) else "none",
                source_dir=live_gr_dir if dir_has_files(live_gr_dir) else None,
            )
            if wants_ground and live_gr_dir.is_dir():
                gr_stems = {
                    e.name[:-5] for e in os.scandir(live_gr_dir)
                    if not e.name.startswith(".") and e.name.endswith(".webp") and e.is_file(follow_symlinks=True)
                }
                missing_gr = wants_ground - gr_stems
                if missing_gr:
                    reg_warns.append(f"{key}: {len(missing_gr)} scene(s) set ground=1 but ground/*.webp is missing")
            elif wants_ground:
                reg_warns.append(f"{key}: {len(wants_ground)} scene(s) set ground=1 but no ground/ folder exists")
        else:
            src_gr_dir = src_rdir / "ground"
            live_gr_dir = live_rdir / "ground"
            if dir_has_files(src_gr_dir):
                g_kept, g_dropped, g_errs = _plan_ground_dir(src_gr_dir, key, valid_preview_stems, strict_check=True)
                errors.extend(g_errs)
                ground_plan = GroundPlan(source="from", source_dir=src_gr_dir, kept_files=g_kept, dropped_names=g_dropped)
            elif live_rdir.is_dir() and dir_has_files(live_gr_dir):
                g_kept, g_dropped, g_errs = _plan_ground_dir(live_gr_dir, key, valid_preview_stems, strict_check=False)
                errors.extend(g_errs)
                ground_plan = GroundPlan(source="live", source_dir=live_gr_dir, kept_files=g_kept, dropped_names=g_dropped)

            if wants_ground:
                kept_gr_stems = {p.stem for p in ground_plan.kept_files}
                missing_gr = wants_ground - kept_gr_stems
                if missing_gr:
                    reg_warns.append(f"{key}: {len(missing_gr)} scene(s) set ground=1 but ground/*.webp is missing")

        # ---- World plan (world/ + sources.world)
        live_has_wd_key = "world" in live_sources
        live_wd_val = live_sources.get("world")
        live_wd_on = bool(live_wd_val)
        src_has_wd_key = "world" in src_sources
        src_wd_val = src_sources.get("world")
        src_wd_on = bool(src_wd_val)
        prev_wd_present = live_has_wd_key or src_has_wd_key
        prev_wd_on = live_wd_on if live_has_wd_key else (src_wd_on if src_has_wd_key else False)

        live_wd_dir = live_rdir / "world"
        live_wd_exists = live_rdir.is_dir() and dir_has_files(live_wd_dir)
        live_wd_tiles, live_wd_rev, live_wd_warn = (
            _read_live_world_summary(live_wd_dir) if live_wd_exists else (0, None, None)
        )

        world_plan = WorldPlan(old_flag=live_wd_val if live_has_wd_key else (src_wd_val if src_has_wd_key else None))

        if only_overlay and wd_arg_dir is None:
            # --only-scenes without --world: preserve live world/ and sources.world untouched
            world_plan = WorldPlan(
                source="unchanged" if live_wd_exists else "none",
                source_dir=live_wd_dir if live_wd_exists else None,
                tile_count=live_wd_tiles,
                old_rev=live_wd_rev,
                new_rev=live_wd_rev,
                old_flag=live_wd_val if live_has_wd_key else None,
                new_flag=None,
                flag_action="kept-on" if live_wd_on else ("kept-off" if live_has_wd_key else None),
            )
        elif wd_arg_dir is not None:
            idx_data, wd_tiles, far_file, wd_errs, wd_warns = validate_world_dir(wd_arg_dir, key)
            errors.extend(wd_errs)
            reg_warns.extend(wd_warns)
            incoming_rev = (
                idx_data.get("rev")
                if isinstance(idx_data, dict) and isinstance(idx_data.get("rev"), str) and idx_data.get("rev")
                else None
            )
            fresh_rev = _fresh_world_rev({live_wd_rev, incoming_rev})
            world_plan = WorldPlan(
                source="arg",
                source_dir=wd_arg_dir,
                tile_files=wd_tiles,
                far_file=far_file,
                index_data=idx_data,
                tile_count=len(wd_tiles),
                old_rev=live_wd_rev,
                new_rev=fresh_rev,
                old_flag=live_wd_val if live_has_wd_key else (src_wd_val if src_has_wd_key else None),
                new_flag=1,
                flag_action=_flag_transition(prev_wd_present, prev_wd_on, True),
            )
        else:
            src_wd_dir = src_rdir / "world"
            if dir_has_files(src_wd_dir):
                idx_data, wd_tiles, far_file, wd_errs, wd_warns = validate_world_dir(src_wd_dir, key)
                errors.extend(wd_errs)
                reg_warns.extend(wd_warns)
                incoming_rev = (
                    idx_data.get("rev")
                    if isinstance(idx_data, dict) and isinstance(idx_data.get("rev"), str) and idx_data.get("rev")
                    else None
                )
                if incoming_rev is None:
                    new_rev = _fresh_world_rev({live_wd_rev})
                elif live_wd_exists and incoming_rev == live_wd_rev and not dirs_equal(src_wd_dir, live_wd_dir):
                    new_rev = _fresh_world_rev({live_wd_rev, incoming_rev})
                else:
                    new_rev = incoming_rev
                world_plan = WorldPlan(
                    source="from",
                    source_dir=src_wd_dir,
                    tile_files=wd_tiles,
                    far_file=far_file,
                    index_data=idx_data,
                    tile_count=len(wd_tiles),
                    old_rev=live_wd_rev,
                    new_rev=new_rev,
                    old_flag=live_wd_val if live_has_wd_key else (src_wd_val if src_has_wd_key else None),
                    new_flag=1,
                    flag_action=_flag_transition(prev_wd_present, prev_wd_on, True),
                )
            elif live_wd_exists:
                if live_wd_warn:
                    reg_warns.append(f"{key}: {live_wd_warn}")
                if live_wd_on:
                    new_w_flag: object = live_wd_val
                    w_action = "kept-on"
                elif src_wd_on:
                    new_w_flag = src_wd_val
                    w_action = "switched-on"
                elif live_has_wd_key:
                    new_w_flag = live_wd_val
                    w_action = "kept-off"
                else:
                    new_w_flag = None
                    w_action = "kept-off"
                world_plan = WorldPlan(
                    source="live",
                    source_dir=live_wd_dir,
                    tile_count=live_wd_tiles,
                    old_rev=live_wd_rev,
                    new_rev=live_wd_rev,
                    old_flag=live_wd_val if live_has_wd_key else (src_wd_val if src_has_wd_key else None),
                    new_flag=new_w_flag,
                    flag_action=w_action,
                )
            elif prev_wd_present:
                world_plan = WorldPlan(
                    source="none",
                    source_dir=None,
                    old_flag=live_wd_val if live_has_wd_key else src_wd_val,
                    new_flag=0 if prev_wd_on else (live_wd_val if live_has_wd_key else src_wd_val),
                    flag_action="switched-off" if prev_wd_on else "kept-off",
                )

        if meta is not None:
            plans.append(RegionPlan(
                key=key,
                source_dir=src_rdir,
                meta=meta,
                counts=counts,
                live_counts=live_counts,
                preview_stems_disk=disk_stems,
                preview_stems_ref=ref_stems,
                keep_tiles=keep_tiles,
                keep_places=keep_places,
                keep_buildings=keep_buildings,
                keep_buildings3d_meta=keep_b3d_meta,
                buildings3d_note=buildings3d_note,
                scene=scene_plan,
                ground=ground_plan,
                world=world_plan,
                accepted_notes=accepted_notes,
                warnings=reg_warns,
            ))

    if scenes_dir is not None and not matched_any_scene_dir:
        errors.append(f"--scenes ({scenes_dir}) has no subfolder matching any target region ({', '.join(target_keys)})")
    if world_dir is not None and not matched_any_world_dir:
        errors.append(f"--world ({world_dir}) has no subfolder matching any target region ({', '.join(target_keys)})")

    if errors:
        raise PublishError("Validation failed - nothing was modified:\n  - " + "\n  - ".join(errors))

    return plans


# ---------------------------------------------------------------- Phase 2: Regeneration

def _load_config_regions() -> tuple[list[str], set[str], dict[str, list[int]]]:
    """Return (canonical_order, hand_keys, bbox_bng_by_key) from config/regions*.toml."""
    order: list[str] = []
    hand_keys: set[str] = set()
    bboxes: dict[str, list[int]] = {}
    cfg_dir = REPO_ROOT / "config"
    for fn, is_hand in (("regions.toml", True), ("regions_grid.toml", False)):
        p = cfg_dir / fn
        if not p.is_file():
            continue
        try:
            raw = tomllib.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for k, val in raw.items():
            if k not in order:
                order.append(k)
            if is_hand:
                hand_keys.add(k)
            if isinstance(val, dict):
                bb = val.get("bbox")
                if _bng_box_valid(bb):
                    bboxes[k] = [int(v) for v in bb]
    return order, hand_keys, bboxes


def _grid_name(region_dir: Path, fallback: str, cx: float, cy: float) -> str:
    """Matches spotfinder/export.py:_grid_name for grid-square regions (e.g. 'Hexham and Prudhoe')."""
    p = region_dir / "places.json"
    if not p.is_file():
        return fallback
    try:
        places = strict_json_load(p)
    except ValueError:
        return fallback
    if not isinstance(places, list):
        return fallback
    towns = [x for x in places if isinstance(x, list) and len(x) >= 4 and x[3] == 1]
    if not towns:
        return fallback
    cos_y = math.cos(math.radians(cy))
    towns.sort(key=lambda x: math.hypot((x[1] - cx) * cos_y, x[2] - cy))
    return " and ".join(str(t[0]) for t in towns[:2])


def _bando_id(feat: dict) -> str:
    m = re.search(r"/(node|way|relation)/(\d+)", feat.get("properties", {}).get("osm") or "")
    if m:
        return f"{m.group(1)[0]}{m.group(2)}"
    lon, lat = feat["geometry"]["coordinates"][:2]
    return f"{lon:.5f},{lat:.5f}"


def _resolve_region_dir(root: Path, key: str, fallback_dir: Path | None) -> Path:
    cand = root / key
    if cand.is_dir():
        return cand
    if fallback_dir is not None:
        return fallback_dir / key
    return cand


def build_regions_index(
    root: Path,
    existing_live_order: list[str],
    *,
    fallback_dir: Path | None = None,
    existing_live_by_key: dict[str, dict] | None = None,
) -> list[dict]:
    """Compute regions.json entries matching spotfinder/export.py:write_regions_index.

    Each entry carries key, name, center, bbox, bbox_bng (when known), and hand.
    """
    present: set[str] = set()
    for base in (root, fallback_dir):
        if base is None or not base.is_dir():
            continue
        with os.scandir(base) as it:
            for entry in it:
                if entry.name.startswith(".") or not entry.is_dir(follow_symlinks=False):
                    continue
                if os.path.isfile(os.path.join(entry.path, "meta.json")):
                    present.add(entry.name)

    cfg_order, cfg_hand, cfg_bboxes = _load_config_regions()
    cfg_known = set(cfg_order)
    ordered_keys: list[str] = []
    seen: set[str] = set()
    for k in cfg_order:
        if k in present and k not in seen:
            ordered_keys.append(k)
            seen.add(k)
    for k in existing_live_order:
        if k in present and k not in seen:
            ordered_keys.append(k)
            seen.add(k)
    for k in sorted(present - seen):
        ordered_keys.append(k)

    live_map = existing_live_by_key or {}
    out: list[dict] = []
    for key in ordered_keys:
        rdir = _resolve_region_dir(root, key, fallback_dir)
        meta = strict_json_load(rdir / "meta.json")
        assert isinstance(meta, dict)
        mr = meta["region"]
        cx, cy = float(mr["center"][0]), float(mr["center"][1])
        bbox = _region_bbox_from_meta(meta)
        if bbox is None:
            raise PublishError(f"{key}: meta.json missing corners/bbox during index build")
        hand = (key in cfg_hand) if key in cfg_known else (not bool(GRID_KEY_RE.match(key)))
        bbox_bng = _region_bbox_bng_from_meta(meta)
        if bbox_bng is None and key in cfg_bboxes:
            bbox_bng = list(cfg_bboxes[key])
        if bbox_bng is None:
            live_bb = (live_map.get(key) or {}).get("bbox_bng")
            if _bng_box_valid(live_bb):
                bbox_bng = list(live_bb)
        name = _grid_name(rdir, mr["name"], cx, cy) if not hand else mr["name"]
        entry: dict = {
            "key": key,
            "name": name,
            "center": [round(cx, 5), round(cy, 5)],
            "bbox": bbox,
        }
        if bbox_bng is not None:
            entry["bbox_bng"] = bbox_bng
        entry["hand"] = hand
        out.append(entry)
    return out


def regenerate_national_and_dots(
    root: Path,
    regions: list[dict],
    *,
    fallback_dir: Path | None = None,
) -> set[str]:
    """Regenerate dots_<drone>.json, national_<drone>.json, and national_bandos.json.

    Matches spotfinder/export.py:write_national and write_national_bandos. When a region lives
    only in `fallback_dir` (untouched live region) and its dots_<drone>.json changes, it is
    hard-linked into `root/<key>` first so live files are never written in place.
    Returns the set of region keys whose dots_*.json changed.
    """
    by_profile: dict[str, list] = {prof: [] for prof in PROFILES}
    dots_changed_regions: set[str] = set()

    for i, reg in enumerate(regions):
        key = reg["key"]
        rdir = _resolve_region_dir(root, key, fallback_dir)
        meta = strict_json_load(rdir / "meta.json")
        assert isinstance(meta, dict)
        profiles = list(meta.get("profiles") or PROFILES)
        for prof in profiles:
            sp_path = rdir / f"spots_{prof}.geojson"
            if not sp_path.is_file():
                continue
            feats = list(strict_json_load(sp_path)["features"])  # type: ignore[index]
            feats.sort(key=lambda f: f["properties"].get("rank", 1e9))
            dots: list = []
            for feat in feats:
                lon, lat = feat["geometry"]["coordinates"][:2]
                if owner_of(regions, lon, lat) != i:
                    continue
                props = feat["properties"]
                dots.append([round(lon, 5), round(lat, 5), props.get("score", 0), props["id"], props.get("title", "")])
            rows = by_profile.setdefault(prof, [])
            rows.extend([lon, lat, score, i, sid, title] for lon, lat, score, sid, title in dots[:NATIONAL_TOP])

            dots_bytes = json.dumps(dots, separators=(",", ":")).encode("utf-8")
            cur_dots_path = rdir / f"dots_{prof}.json"
            unchanged = (
                cur_dots_path.is_file()
                and cur_dots_path.stat().st_size == len(dots_bytes)
                and cur_dots_path.read_bytes() == dots_bytes
            )
            if not unchanged:
                stg_rdir = root / key
                if not stg_rdir.is_dir() and fallback_dir is not None and (fallback_dir / key).is_dir():
                    copy_tree_hardlink(fallback_dir / key, stg_rdir)
                    rdir = stg_rdir
                atomic_write_bytes(stg_rdir / f"dots_{prof}.json", dots_bytes)
                dots_changed_regions.add(key)

    keys = [r["key"] for r in regions]
    for prof, rows in by_profile.items():
        data = json.dumps({"regions": keys, "spots": rows}, separators=(",", ":")).encode("utf-8")
        atomic_write_if_changed(root / f"national_{prof}.json", data)

    # national_bandos.json
    bando_rows: list = []
    for i, reg in enumerate(regions):
        rdir = _resolve_region_dir(root, reg["key"], fallback_dir)
        bp = rdir / "bandos.geojson"
        if not bp.is_file():
            continue
        feats = strict_json_load(bp)["features"]  # type: ignore[index]
        for feat in feats:
            lon, lat = feat["geometry"]["coordinates"][:2]
            if owner_of(regions, lon, lat) != i:
                continue
            p = feat["properties"]
            bando_rows.append([
                round(lon, 5), round(lat, 5), i,
                p.get("s", -1), p.get("h"), p.get("a", 0),
                p.get("n") or "", p.get("k", ""), _bando_id(feat),
            ])
    bando_rows.sort(key=lambda b: (b[3] != 1, -(b[4] or 0) * (b[5] or 0)))
    atomic_write_if_changed(
        root / "national_bandos.json",
        json.dumps({"regions": keys, "bandos": bando_rows}, separators=(",", ":")).encode("utf-8"),
    )
    return dots_changed_regions


def _merc(lon: float, lat: float) -> tuple[float, float]:
    return EARTH_R * math.radians(lon), EARTH_R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def _unmerc(x: float, y: float) -> tuple[float, float]:
    return math.degrees(x / EARTH_R), math.degrees(2 * math.atan(math.exp(y / EARTH_R)) - math.pi / 2)


def _rect_merc(corners: list) -> tuple[float, float, float, float]:
    lons = [c[0] for c in corners]
    lats = [c[1] for c in corners]
    x0, y0 = _merc(min(lons), min(lats))
    x1, y1 = _merc(max(lons), max(lats))
    return x0, y0, x1, y1


def regenerate_national_heat(
    root: Path,
    regions: list[dict],
    px: float = DEFAULT_HEAT_PX,
    *,
    fallback_dir: Path | None = None,
) -> bool:
    """Regenerate national_heat_<drone>.png and national_heat.json inside `root`.

    Matches web/scripts/build_national_heat.py byte-for-byte. Returns True if written.
    """
    found: list[tuple[str, Path, tuple[float, float, float, float]]] = []
    for reg in regions:
        rdir = _resolve_region_dir(root, reg["key"], fallback_dir)
        meta_p = rdir / "meta.json"
        if not meta_p.is_file():
            continue
        m = strict_json_load(meta_p)["region"]  # type: ignore[index]
        corners = m.get("heat_lo_corners") or m.get("heat_corners")
        if corners:
            found.append((reg["key"], rdir, _rect_merc(corners)))
    if not found:
        return False

    X0 = min(b[0] for _, _, b in found)
    Y0 = min(b[1] for _, _, b in found)
    X1 = max(b[2] for _, _, b in found)
    Y1 = max(b[3] for _, _, b in found)
    W = max(1, math.ceil((X1 - X0) / px))
    H = max(1, math.ceil((Y1 - Y0) / px))
    X1, Y1 = X0 + W * px, Y0 + H * px

    wrote_any = False
    for prof in PROFILES:
        nat = np.zeros((H, W), dtype=np.uint8)
        palette = None
        transparency = None
        for _, rdir, (x0, y0, x1, y1) in found:
            hp = rdir / f"heatlo_{prof}.png"
            if not hp.is_file():
                continue
            with Image.open(hp) as im:
                if im.mode != "P":
                    continue
                if palette is None:
                    palette = im.getpalette()
                    transparency = im.info.get("transparency")
                idx = np.asarray(im)
            h, w = idx.shape
            ys, xs = np.nonzero(idx)
            if not len(xs):
                continue
            mx = x0 + (xs + 0.5) * (x1 - x0) / w
            my = y1 - (ys + 0.5) * (y1 - y0) / h
            cols = np.clip(((mx - X0) / px).astype(int), 0, W - 1)
            rows = np.clip(((Y1 - my) / px).astype(int), 0, H - 1)
            np.maximum.at(nat, (rows, cols), idx[ys, xs])
        if palette is None:
            continue
        out_img = Image.fromarray(nat, "P")
        out_img.putpalette(palette)
        kw = {"transparency": transparency} if transparency is not None else {}
        buf = io.BytesIO()
        out_img.save(buf, format="PNG", optimize=True, **kw)
        atomic_write_if_changed(root / f"national_heat_{prof}.png", buf.getvalue())
        wrote_any = True

    if wrote_any:
        (w_, n_), (e_, s_) = _unmerc(X0, Y1), _unmerc(X1, Y0)
        info = {"corners": [[w_, n_], [e_, n_], [e_, s_], [w_, s_]], "px_m": px, "regions": len(found)}
        atomic_write_if_changed(root / "national_heat.json", json.dumps(info, separators=(",", ":")).encode("utf-8"))
    return wrote_any


def build_offline_bytes(region_dir: Path, generated_at: str) -> bytes:
    """Matches spotfinder/export.py:write_offline_list, skipping previews/ and simulator dirs."""
    files: list[str] = []
    root_str = str(region_dir)
    for cur, dirs, filenames in os.walk(root_str):
        is_top = cur == root_str
        dirs[:] = [
            d for d in dirs
            if not d.startswith(".") and not (is_top and d in OFFLINE_EXCLUDE_DIRS)
        ]
        rel_dir = "" if is_top else os.path.relpath(cur, root_str).replace(os.sep, "/")
        for fn in filenames:
            if fn.startswith(".") or fn.endswith(".gpx"):
                continue
            if is_top and fn == "offline.json":
                continue
            files.append(fn if not rel_dir else f"{rel_dir}/{fn}")
    files.sort()
    return json.dumps({"generated_at": generated_at, "files": files}, indent=0).encode("utf-8")


def _compute_updated_meta_bytes(plan: RegionPlan) -> bytes | None:
    """Return new meta.json bytes if sources.buildings3d, sources.scene3d, or sources.world changed."""
    meta = json.loads(json.dumps(plan.meta))  # deep copy
    changed = False
    if plan.keep_buildings3d_meta is not None:
        sources = meta.setdefault("sources", {})
        if sources.get("buildings3d") != plan.keep_buildings3d_meta:
            sources["buildings3d"] = plan.keep_buildings3d_meta
            changed = True
    if plan.scene.new_flag is not None:
        sources = meta.setdefault("sources", {})
        if "scene3d" not in sources or sources.get("scene3d") is not plan.scene.new_flag:
            sources["scene3d"] = plan.scene.new_flag
            changed = True
    if plan.world.new_flag is not None:
        sources = meta.setdefault("sources", {})
        cur_w = sources.get("world")
        if "world" not in sources or cur_w != plan.world.new_flag or type(cur_w) is not type(plan.world.new_flag):
            sources["world"] = plan.world.new_flag
            changed = True
    if not changed:
        return None
    return json.dumps(meta, indent=2).encode("utf-8")


def _write_staged_world(world_plan: WorldPlan, dst_world: Path, live_rdir: Path) -> None:
    """Populate staged `<region>/world/` without mutating any existing hard-linked file."""
    if world_plan.source in ("none", "unchanged"):
        return
    if world_plan.source == "live":
        copy_tree_hardlink(live_rdir / "world", dst_world)
        return
    # source in ("arg", "from")
    assert world_plan.source_dir is not None and world_plan.index_data is not None
    _link_file_list(world_plan.tile_files, dst_world)
    if world_plan.far_file is not None:
        _fast_link_or_copy(
            str(world_plan.far_file),
            str(dst_world / world_plan.far_file.name),
            is_symlink=world_plan.far_file.is_symlink(),
            dst_fresh=False,
        )
    incoming_rev = world_plan.index_data.get("rev")
    if world_plan.new_rev is not None and incoming_rev != world_plan.new_rev:
        idx = dict(world_plan.index_data)
        idx["rev"] = world_plan.new_rev
        atomic_write_bytes(dst_world / "index.json", json.dumps(idx, separators=(",", ":")).encode("utf-8"))
    else:
        link_or_copy(world_plan.source_dir / "index.json", dst_world / "index.json")


def stage_tree(
    *,
    staging_dir: Path,
    to_dir: Path,
    plans: list[RegionPlan],
    only_scenes: bool,
    only_world: bool,
) -> list[dict]:
    """Build a staged tree next to `to_dir` using fast hard links and regenerate derived files.

    Untouched live regions are NOT copied into `staging_dir` unless their dots_*.json changes
    or they lack offline.json, avoiding needless links on 10,000-file world/ folders.
    """
    ensure_dir(staging_dir)
    only_overlay = only_scenes or only_world
    target_map = {p.key: p for p in plans}

    # Preserve existing live order and metadata for non-config regions
    live_order: list[str] = []
    live_by_key: dict[str, dict] = {}
    live_reg_json = to_dir / "regions.json"
    if live_reg_json.is_file():
        try:
            loaded = strict_json_load(live_reg_json)
            if isinstance(loaded, list):
                for r in loaded:
                    if isinstance(r, dict) and isinstance(r.get("key"), str):
                        live_order.append(r["key"])
                        live_by_key[r["key"]] = r
        except ValueError:
            pass

    # 1. Hard-link top-level files from live (only ~9 files)
    with os.scandir(to_dir) as it:
        for entry in it:
            if entry.name.startswith("."):
                continue
            if entry.is_file(follow_symlinks=True):
                _fast_link_or_copy(
                    entry.path,
                    str(staging_dir / entry.name),
                    is_symlink=entry.is_symlink(),
                    dst_fresh=True,
                )

    # 2. Populate every target region in staging_dir
    for plan in plans:
        dst_rdir = staging_dir / plan.key
        live_rdir = to_dir / plan.key
        if only_overlay:
            skip = {"offline.json"}
            if plan.scene.source != "unchanged":
                skip.update({"scene", "scenes"})
            if plan.world.source != "unchanged":
                skip.add("world")
            copy_tree_hardlink(live_rdir, dst_rdir, skip_top=skip)
        else:
            skip = {"offline.json", "scene", "scenes", "ground", "world", *(f"dots_{p}.json" for p in PROFILES)}
            copy_tree_hardlink(plan.source_dir, dst_rdir, skip_top=skip)
            if plan.keep_tiles:
                copy_tree_hardlink(live_rdir / "tiles", dst_rdir / "tiles")
            if plan.keep_places:
                link_or_copy(live_rdir / "places.json", dst_rdir / "places.json")
            if plan.keep_buildings:
                copy_tree_hardlink(live_rdir / "buildings", dst_rdir / "buildings")

        # Hard-link kept scene/ files
        if plan.scene.source in ("arg", "from", "live") and plan.scene.kept_files:
            _link_file_list(plan.scene.kept_files, dst_rdir / "scene")

        # Hard-link kept ground/ files
        if plan.ground.source in ("from", "live") and plan.ground.kept_files:
            _link_file_list(plan.ground.kept_files, dst_rdir / "ground")

        # Populate world/ (kept from live, or installed with fresh rev in a brand-new inode)
        _write_staged_world(plan.world, dst_rdir / "world", live_rdir)

        # Update meta.json ONLY via a brand-new inode if flags changed
        new_meta_bytes = _compute_updated_meta_bytes(plan)
        if new_meta_bytes is not None:
            atomic_write_if_changed(dst_rdir / "meta.json", new_meta_bytes)

    # 3. Regenerate regions.json, dots_*, national_*, national_bandos.json, national_heat*, offline.json
    regions = build_regions_index(staging_dir, live_order, fallback_dir=to_dir, existing_live_by_key=live_by_key)
    atomic_write_if_changed(staging_dir / "regions.json", json.dumps(regions).encode("utf-8"))

    dots_changed = regenerate_national_and_dots(staging_dir, regions, fallback_dir=to_dir)
    regenerate_national_heat(staging_dir, regions, fallback_dir=to_dir)

    # Regenerate offline.json for every target region and any untouched region whose dots_* changed
    # (or that lacked offline.json).
    offline_targets = set(target_map) | dots_changed
    for reg in regions:
        key = reg["key"]
        rdir = _resolve_region_dir(staging_dir, key, to_dir)
        needs_off = key in offline_targets or not (rdir / "offline.json").is_file()
        if not needs_off:
            continue
        stg_rdir = staging_dir / key
        if not stg_rdir.is_dir():
            copy_tree_hardlink(to_dir / key, stg_rdir)
        meta = strict_json_load(stg_rdir / "meta.json")
        assert isinstance(meta, dict)
        off_bytes = build_offline_bytes(stg_rdir, str(meta["generated_at"]))
        atomic_write_if_changed(stg_rdir / "offline.json", off_bytes)

    return regions


def verify_staged_tree(staging_dir: Path, regions: list[dict], plans: list[RegionPlan]) -> None:
    """Verify the fully-built staged tree before touching live."""
    errors: list[str] = []

    reg_path = staging_dir / "regions.json"
    if not reg_path.is_file():
        errors.append("staged regions.json missing")
        loaded_regs: list = []
    else:
        loaded_regs = strict_json_load(reg_path)  # type: ignore[assignment]
        if not isinstance(loaded_regs, list):
            errors.append("staged regions.json is not a list")
            loaded_regs = []
    keys = [r["key"] for r in loaded_regs]
    expected_keys = [r["key"] for r in regions]
    if keys != expected_keys:
        errors.append("staged regions.json keys do not match expected region list")
    for r in loaded_regs:
        if not isinstance(r.get("hand"), bool):
            errors.append(f"staged regions.json entry {r.get('key')!r} missing boolean 'hand'")
    for plan in plans:
        if plan.key not in keys:
            errors.append(f"published region {plan.key!r} missing from staged regions.json")

    for prof in PROFILES:
        np_path = staging_dir / f"national_{prof}.json"
        if not np_path.is_file():
            errors.append(f"staged national_{prof}.json missing")
            continue
        nd = strict_json_load(np_path)
        if not isinstance(nd, dict) or nd.get("regions") != keys or not isinstance(nd.get("spots"), list):
            errors.append(f"staged national_{prof}.json has invalid structure")
        else:
            for s in nd["spots"]:
                if not (isinstance(s, list) and len(s) == 6 and 0 <= s[3] < len(keys)):
                    errors.append(f"staged national_{prof}.json has out-of-range spot entry")
                    break

    nb_path = staging_dir / "national_bandos.json"
    if not nb_path.is_file():
        errors.append("staged national_bandos.json missing")
    else:
        nb = strict_json_load(nb_path)
        if not isinstance(nb, dict) or nb.get("regions") != keys or not isinstance(nb.get("bandos"), list):
            errors.append("staged national_bandos.json has invalid structure")

    nh_path = staging_dir / "national_heat.json"
    if nh_path.is_file():
        nh = strict_json_load(nh_path)
        if not isinstance(nh, dict) or not isinstance(nh.get("corners"), list) or len(nh["corners"]) != 4:
            errors.append("staged national_heat.json has invalid corners")
        for prof in PROFILES:
            hp = staging_dir / f"national_heat_{prof}.png"
            if hp.is_file():
                try:
                    with Image.open(hp) as im:
                        im.verify()
                except Exception as exc:
                    errors.append(f"staged national_heat_{prof}.png is corrupt ({exc})")

    # Check every target region's regenerated files, simulator folders, and offline manifest
    for plan in plans:
        rdir = staging_dir / plan.key
        meta = strict_json_load(rdir / "meta.json")
        assert isinstance(meta, dict)
        sources = meta.get("sources") or {}

        if plan.scene.new_flag is not None:
            got_sc = sources.get("scene3d")
            if got_sc is not plan.scene.new_flag:
                errors.append(f"{plan.key}: staged sources.scene3d is {got_sc!r}, expected {plan.scene.new_flag!r}")
        if plan.scene.source in ("arg", "from", "live"):
            sc_dir = rdir / "scene"
            if plan.scene.kept_files:
                if not sc_dir.is_dir():
                    errors.append(f"{plan.key}: staged scene/ directory missing")
                else:
                    n_sc = sum(1 for e in os.scandir(sc_dir) if not e.name.startswith(".") and e.is_file(follow_symlinks=True))
                    if n_sc != len(plan.scene.kept_files):
                        errors.append(f"{plan.key}: staged scene/ has {n_sc} file(s), expected {len(plan.scene.kept_files)}")
            elif sc_dir.exists():
                errors.append(f"{plan.key}: staged scene/ should be absent when 0 scenes kept")

        if plan.ground.source in ("from", "live"):
            gr_dir = rdir / "ground"
            if plan.ground.kept_files:
                if not gr_dir.is_dir():
                    errors.append(f"{plan.key}: staged ground/ directory missing")
                else:
                    n_gr = sum(1 for e in os.scandir(gr_dir) if not e.name.startswith(".") and e.is_file(follow_symlinks=True))
                    if n_gr != len(plan.ground.kept_files):
                        errors.append(f"{plan.key}: staged ground/ has {n_gr} file(s), expected {len(plan.ground.kept_files)}")
            elif gr_dir.exists():
                errors.append(f"{plan.key}: staged ground/ should be absent when 0 ground files kept")

        if plan.world.new_flag is not None:
            got_wd = sources.get("world")
            if got_wd != plan.world.new_flag or type(got_wd) is not type(plan.world.new_flag):
                errors.append(f"{plan.key}: staged sources.world is {got_wd!r}, expected {plan.world.new_flag!r}")
        if plan.world.source in ("arg", "from"):
            wd_dir = rdir / "world"
            idx_p = wd_dir / "index.json"
            if not idx_p.is_file():
                errors.append(f"{plan.key}: staged world/index.json missing")
            else:
                idx = strict_json_load(idx_p)
                if not isinstance(idx, dict):
                    errors.append(f"{plan.key}: staged world/index.json is not an object")
                else:
                    if plan.world.new_rev is not None and idx.get("rev") != plan.world.new_rev:
                        errors.append(f"{plan.key}: staged world/index.json rev is {idx.get('rev')!r}, expected {plan.world.new_rev!r}")
                    present_names = {e.name for e in os.scandir(wd_dir) if not e.name.startswith(".")}
                    missing_t = [f"{tk}.json" for tk in idx.get("tiles", []) if f"{tk}.json" not in present_names]
                    if missing_t:
                        errors.append(f"{plan.key}: staged world/ missing {len(missing_t)} tile file(s)")
                    if plan.world.far_file is not None and plan.world.far_file.name not in present_names:
                        errors.append(f"{plan.key}: staged world/ missing {plan.world.far_file.name}")
        elif plan.world.source == "live":
            if not dir_has_files(rdir / "world"):
                errors.append(f"{plan.key}: kept world/ missing in staging")

        for prof in PROFILES:
            dp = rdir / f"dots_{prof}.json"
            if not dp.is_file():
                errors.append(f"{plan.key}: staged dots_{prof}.json missing")
            elif not isinstance(strict_json_load(dp), list):
                errors.append(f"{plan.key}: staged dots_{prof}.json is not a list")

        off_p = rdir / "offline.json"
        if not off_p.is_file():
            errors.append(f"{plan.key}: staged offline.json missing")
        else:
            off = strict_json_load(off_p)
            if not isinstance(off, dict) or off.get("generated_at") != meta.get("generated_at") or not isinstance(off.get("files"), list):
                errors.append(f"{plan.key}: staged offline.json invalid")
            else:
                bad_off = [f for f in off["files"] if f.split("/", 1)[0] in OFFLINE_EXCLUDE_DIRS]
                if bad_off:
                    errors.append(f"{plan.key}: staged offline.json must not include {bad_off[0]!r}")
                missing_off = [f for f in off["files"] if not (rdir / f).is_file()]
                if missing_off:
                    errors.append(f"{plan.key}: staged offline.json references {len(missing_off)} missing file(s)")

        for tmp_name in _find_stray_tmp_files(rdir):
            errors.append(f"{plan.key}: stray temp file in staging: {tmp_name}")

    for entry in os.scandir(staging_dir):
        if entry.name.startswith(".") and entry.name.endswith(".tmp"):
            errors.append(f"stray top-level temp file in staging: {entry.name}")

    if errors:
        raise PublishError("Staged tree verification failed - live untouched:\n  - " + "\n  - ".join(errors))


# ---------------------------------------------------------------- Phase 3: Mount-safe swap & rollback

def _top_file_order(names: list[str]) -> list[str]:
    """Order top-level files so heat PNGs go first, then heat JSON, national JSONs, and regions.json LAST."""
    def rank(name: str) -> tuple[int, str]:
        if name == "regions.json":
            return (4, name)
        if name.startswith("national_heat_") and name.endswith(".png"):
            return (1, name)
        if name == "national_heat.json":
            return (2, name)
        if name.startswith("national_"):
            return (3, name)
        return (0, name)
    return sorted(names, key=rank)


def _unique_sibling_dir(to_dir: Path, prefix: str, ts: str) -> Path:
    base = to_dir.parent / f"{to_dir.name}.{prefix}-{ts}"
    if not base.exists():
        return base
    for i in range(1, 1000):
        cand = to_dir.parent / f"{to_dir.name}.{prefix}-{ts}-{i}"
        if not cand.exists():
            return cand
    raise PublishError(f"Could not allocate unique backup directory next to {to_dir}")


def _rollback_swaps(
    *,
    to_dir: Path,
    staging_dir: Path,
    backup_dir: Path,
    done_regions: list[tuple[str, bool]],
    done_files: list[tuple[str, bool]],
    removed_regions: list[str],
    removed_files: list[str],
) -> list[str]:
    """Undo partially completed swaps in reverse order. Returns list of any rollback errors."""
    rb_errors: list[str] = []

    for key in reversed(removed_regions):
        try:
            bak = backup_dir / key
            dst = to_dir / key
            if bak.exists() and not dst.exists():
                os.rename(bak, dst)
        except BaseException as exc:
            rb_errors.append(f"restore removed region {key}: {exc}")

    for name in reversed(removed_files):
        try:
            bak = backup_dir / name
            dst = to_dir / name
            if bak.exists() and not dst.exists():
                os.rename(bak, dst)
        except BaseException as exc:
            rb_errors.append(f"restore removed file {name}: {exc}")

    for name, had_old in reversed(done_files):
        try:
            dst = to_dir / name
            bak = backup_dir / name
            if had_old:
                tmp = to_dir / f".rollback-{name}.{os.getpid()}.tmp"
                if tmp.exists():
                    tmp.unlink()
                os.link(bak, tmp)
                os.replace(tmp, dst)
            else:
                if dst.exists():
                    dst.unlink()
        except BaseException as exc:
            rb_errors.append(f"undo file {name}: {exc}")

    for key, had_old in reversed(done_regions):
        try:
            dst = to_dir / key
            bak = backup_dir / key
            stg = staging_dir / key
            if had_old:
                if _rename_exchange(bak, dst):
                    os.rename(bak, stg)
                else:
                    os.rename(dst, stg)
                    os.rename(bak, dst)
            else:
                if dst.exists():
                    os.rename(dst, stg)
        except BaseException as exc:
            rb_errors.append(f"undo region {key}: {exc}")

    return rb_errors


def swap_staged_into_live(
    *,
    staging_dir: Path,
    to_dir: Path,
    backup_prefix: str = "rollback",
    remove_missing: bool = False,
    before_swap: Callable[[str, str], None] | None = None,
) -> tuple[list[str], list[str], Path | None]:
    """Swap changed regions and top-level files inside `to_dir` (preserving `to_dir`'s mount inode).

    Order:
      1. Region directories (regions first so index files never point to missing regions)
      2. Top-level files (heat PNGs -> heat JSON -> national_* -> regions.json very last)
      3. Only if remove_missing=True (rollback mode): remove regions/files absent from staging_dir

    If any step fails, rolls back every completed step automatically.
    Returns (changed_regions, changed_top_files, rollback_dir_or_None).
    """
    stg_regions = sorted(p.name for p in staging_dir.iterdir() if p.is_dir() and not p.name.startswith("."))
    stg_files = _top_file_order([p.name for p in staging_dir.iterdir() if p.is_file() and not p.name.startswith(".")])
    live_regions = sorted(p.name for p in to_dir.iterdir() if p.is_dir() and not p.name.startswith("."))
    live_files = sorted(p.name for p in to_dir.iterdir() if p.is_file() and not p.name.startswith("."))

    changed_regions = [k for k in stg_regions if not (to_dir / k).is_dir() or not dirs_equal(staging_dir / k, to_dir / k)]
    unchanged_regions = [k for k in stg_regions if k not in set(changed_regions)]
    changed_files = [f for f in stg_files if not (to_dir / f).is_file() or not files_equal(staging_dir / f, to_dir / f)]
    unchanged_files = [f for f in stg_files if f not in set(changed_files)]

    extra_regions = [k for k in live_regions if k not in set(stg_regions)] if remove_missing else []
    extra_files = [f for f in live_files if f not in set(stg_files)] if remove_missing else []

    if not changed_regions and not changed_files and not extra_regions and not extra_files:
        shutil.rmtree(staging_dir)
        return [], [], None

    ts = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M%S")
    backup_dir = _unique_sibling_dir(to_dir, backup_prefix, ts)
    ensure_dir(backup_dir)

    done_regions: list[tuple[str, bool]] = []
    done_files: list[tuple[str, bool]] = []
    removed_files: list[str] = []
    removed_regions: list[str] = []

    try:
        # Step 1: regions first
        for key in changed_regions:
            if before_swap is not None:
                before_swap("region", key)
            had_old = (to_dir / key).exists()
            swap_dir(staging_dir / key, to_dir / key, backup_dir / key)
            done_regions.append((key, had_old))

        # Step 2: top-level index files last (regions.json very last)
        for name in changed_files:
            if before_swap is not None:
                before_swap("file", name)
            dst = to_dir / name
            had_old = dst.exists()
            if had_old:
                os.link(dst, backup_dir / name)
            os.replace(staging_dir / name, dst)
            done_files.append((name, had_old))

        # Step 3 (rollback mode only): move removed top-level files and regions into backup_dir
        for name in extra_files:
            if before_swap is not None:
                before_swap("remove_file", name)
            os.rename(to_dir / name, backup_dir / name)
            removed_files.append(name)

        for key in extra_regions:
            if before_swap is not None:
                before_swap("remove_region", key)
            os.rename(to_dir / key, backup_dir / key)
            removed_regions.append(key)

    except BaseException as exc:
        rb_errors = _rollback_swaps(
            to_dir=to_dir,
            staging_dir=staging_dir,
            backup_dir=backup_dir,
            done_regions=done_regions,
            done_files=done_files,
            removed_regions=removed_regions,
            removed_files=removed_files,
        )
        shutil.rmtree(staging_dir, ignore_errors=True)
        if not rb_errors:
            shutil.rmtree(backup_dir, ignore_errors=True)
            raise PublishError(f"Swap failed ({exc}); automatically rolled back all live changes.") from exc
        raise PublishError(
            f"Swap failed ({exc}) AND automatic rollback had errors: {'; '.join(rb_errors)}. "
            f"Partial backup kept at: {backup_dir}"
        ) from exc

    # Complete the rollback snapshot with hard-linked copies of every unchanged region & file
    for key in unchanged_regions:
        os.rename(staging_dir / key, backup_dir / key)
    for name in unchanged_files:
        link_or_copy(to_dir / name, backup_dir / name)
        (staging_dir / name).unlink(missing_ok=True)
    for key in live_regions:
        if key not in set(stg_regions) and not (backup_dir / key).exists():
            copy_tree_hardlink(to_dir / key, backup_dir / key)
    for name in live_files:
        if name not in set(stg_files) and not (backup_dir / name).exists():
            link_or_copy(to_dir / name, backup_dir / name)

    shutil.rmtree(staging_dir, ignore_errors=True)
    return changed_regions + extra_regions, changed_files + extra_files, backup_dir


# ---------------------------------------------------------------- Reporting & CLI

def _format_rollback_cmd(to_dir: Path, rollback_dir: Path) -> str:
    py = sys.executable or "/home/tnv/fpv-scoring/base/.venv/bin/python"
    script = Path(__file__).resolve()
    return (
        f"{shlex.quote(py)} {shlex.quote(str(script))} "
        f"--to {shlex.quote(str(to_dir.resolve()))} "
        f"--rollback {shlex.quote(str(rollback_dir.resolve()))}"
    )


def _format_count_delta(old_n: int | None, new_n: int) -> str:
    if old_n is None:
        return f"new:{new_n}"
    if old_n == 0:
        return f"0->{new_n}"
    pct = 100.0 * (new_n - old_n) / old_n
    return f"{old_n}->{new_n} ({pct:+.1f}%)"


def _format_flag_action(action: str | None, value: object) -> str:
    val_str = str(value).lower() if isinstance(value, bool) else str(value)
    if action == "kept-on":
        return f"kept on ({val_str})"
    if action == "kept-off":
        return f"kept off ({val_str})" if value is not None else "kept off"
    if action == "switched-on":
        return f"switched off -> on ({val_str})"
    if action == "switched-off":
        return f"switched on -> off ({val_str})"
    if action == "set-on":
        return f"set on ({val_str})"
    if action == "set-off":
        return f"set off ({val_str})"
    return f"{val_str}"


def _format_simulator_lines(plan: RegionPlan) -> list[str]:
    """Explicit plan lines for scene/, ground/, world/, and simulator flags (never silent)."""
    lines: list[str] = []
    sc = plan.scene
    if sc.source != "none" or sc.flag_action is not None:
        if sc.source == "unchanged":
            if sc.source_dir is not None or sc.flag_action is not None:
                fstr = f"; sources.scene3d {_format_flag_action(sc.flag_action, sc.old_flag)}" if sc.flag_action else ""
                lines.append(f"scene/:  kept unchanged from live{fstr}")
        else:
            pct = (100.0 * sc.matched / sc.total) if sc.total else 0.0
            verb = "install" if sc.source in ("arg", "from") else "keep"
            origin = {"arg": "--scenes", "from": "--from", "live": "live"}.get(sc.source, "")
            parts: list[str] = []
            if sc.source == "none":
                body = "none"
            else:
                if sc.kept_files:
                    parts.append(f"{verb} {len(sc.kept_files)} from {origin}")
                elif not sc.dropped_names:
                    parts.append(f"{verb} 0 from {origin}")
                if sc.dropped_names:
                    parts.append(f"drop {len(sc.dropped_names)} stale")
                body = f"{', '.join(parts)} ({sc.matched}/{sc.total} = {pct:.1f}%)"
            flag_str = ""
            if sc.flag_action is not None:
                flag_str = f"; sources.scene3d {_format_flag_action(sc.flag_action, sc.new_flag)}"
            lines.append(f"scene/:  {body}{flag_str}")

    gr = plan.ground
    if gr.source in ("from", "live"):
        verb = "install" if gr.source == "from" else "keep"
        origin = "--from" if gr.source == "from" else "live"
        gparts: list[str] = []
        if gr.kept_files:
            gparts.append(f"{verb} {len(gr.kept_files)} from {origin}")
        if gr.dropped_names:
            gparts.append(f"drop {len(gr.dropped_names)} stale")
        if gparts:
            lines.append(f"ground/: {', '.join(gparts)}")

    wd = plan.world
    if wd.source != "none" or wd.flag_action is not None:
        if wd.source == "unchanged":
            rev_str = f", rev={wd.old_rev}" if wd.old_rev else ""
            fstr = f"; sources.world {_format_flag_action(wd.flag_action, wd.old_flag)}" if wd.flag_action else ""
            lines.append(f"world/:  kept unchanged from live ({wd.tile_count} tiles{rev_str}){fstr}")
        elif wd.source == "live":
            rev_str = f", rev={wd.old_rev}" if wd.old_rev else ""
            fstr = f"; sources.world {_format_flag_action(wd.flag_action, wd.new_flag)}" if wd.flag_action else ""
            lines.append(f"world/:  keep {wd.tile_count} tiles from live ({rev_str.lstrip(', ') or 'no rev'}){fstr}")
        elif wd.source in ("arg", "from"):
            origin = "--world" if wd.source == "arg" else "--from"
            if wd.old_rev and wd.new_rev and wd.old_rev != wd.new_rev:
                rev_str = f"rev {wd.old_rev} -> {wd.new_rev}"
            elif wd.new_rev:
                rev_str = f"rev={wd.new_rev}"
            else:
                rev_str = "no rev"
            fstr = f"; sources.world {_format_flag_action(wd.flag_action, wd.new_flag)}" if wd.flag_action else ""
            lines.append(f"world/:  install {wd.tile_count} tiles from {origin} ({rev_str}){fstr}")
        else:
            fstr = f"; sources.world {_format_flag_action(wd.flag_action, wd.new_flag)}" if wd.flag_action else ""
            lines.append(f"world/:  none{fstr}")

    if plan.buildings3d_note is not None:
        lines.append(f"sources.buildings3d: {plan.buildings3d_note}")
    return lines


def _file_list_matches_dir(files: list[Path], live_dir: Path) -> bool:
    if not files:
        return not dir_has_files(live_dir)
    if not live_dir.is_dir():
        return False
    live_entries: dict[str, Path] = {}
    with os.scandir(live_dir) as it:
        for e in it:
            if not e.name.startswith(".") and e.is_file(follow_symlinks=True):
                live_entries[e.name] = Path(e.path)
    expected = {f.name: f for f in files}
    if live_entries.keys() != expected.keys():
        return False
    return all(files_equal(src, live_entries[name]) for name, src in expected.items())


def _estimate_region_status_readonly(
    plan: RegionPlan,
    to_dir: Path,
    only_scenes: bool,
    only_world: bool,
) -> str:
    """Read-only estimate for --dry-run (never writes anything to disk, skips unchanged large dirs)."""
    live_rdir = to_dir / plan.key
    if not live_rdir.is_dir():
        return "NEW"

    only_overlay = only_scenes or only_world
    overlay_label = "SIM" if (only_scenes and only_world) else ("WORLD" if only_world else "SCENES")

    # Check if meta.json would change
    new_meta = _compute_updated_meta_bytes(plan)
    if new_meta is not None:
        live_meta = live_rdir / "meta.json"
        if not live_meta.is_file() or live_meta.read_bytes() != new_meta:
            return overlay_label if only_overlay else "UPDATE"

    if only_overlay:
        if plan.world.source == "arg":
            return overlay_label  # fresh rev stamped into world/index.json
        if plan.scene.source == "arg":
            if not _file_list_matches_dir(plan.scene.kept_files, live_rdir / "scene"):
                return overlay_label
        return "UNCHANGED"

    # Quick checks on simulator directories before walking regular files
    if plan.world.source == "arg":
        return "UPDATE"
    if plan.world.source == "from":
        if plan.world.new_rev != plan.world.old_rev or not dirs_equal(plan.world.source_dir, live_rdir / "world"):  # type: ignore[arg-type]
            return "UPDATE"
    if plan.scene.dropped_names or plan.ground.dropped_names:
        return "UPDATE"
    if plan.scene.source in ("arg", "from"):
        if not _file_list_matches_dir(plan.scene.kept_files, live_rdir / "scene"):
            return "UPDATE"
    if plan.ground.source == "from":
        if not _file_list_matches_dir(plan.ground.kept_files, live_rdir / "ground"):
            return "UPDATE"

    # Compare non-generated, non-simulator files from source against live
    skip = {"offline.json", "scene", "scenes", "ground", "world", *(f"dots_{p}.json" for p in PROFILES)}
    src_files = _walk_visible_files(plan.source_dir, skip_top=skip)
    live_files = _walk_visible_files(live_rdir, skip_top={"scene", "scenes", "ground", "world"})
    expected_rels: dict[str, Path] = dict(src_files)
    if plan.keep_tiles:
        for rel, p in live_files.items():
            if rel.startswith("tiles/"):
                expected_rels[rel] = p
    if plan.keep_places and "places.json" in live_files:
        expected_rels["places.json"] = live_files["places.json"]
    if plan.keep_buildings:
        for rel, p in live_files.items():
            if rel.startswith("buildings/"):
                expected_rels[rel] = p

    live_comparable = {
        rel: p for rel, p in live_files.items()
        if rel != "offline.json" and not (rel.startswith("dots_") and rel.endswith(".json") and "/" not in rel)
    }
    if expected_rels.keys() != live_comparable.keys():
        return "UPDATE"
    for rel, p in expected_rels.items():
        if not files_equal(p, live_comparable[rel]):
            return "UPDATE"

    # Check if offline.json in live already matches the expected generated_at & file list
    live_off_p = live_rdir / "offline.json"
    if not live_off_p.is_file():
        return "UPDATE"
    expected_off_files = sorted(
        {
            rel for rel in expected_rels
            if not rel.endswith(".gpx") and rel.split("/", 1)[0] not in OFFLINE_EXCLUDE_DIRS
        }
        | {f"dots_{p}.json" for p in PROFILES}
    )
    try:
        live_off = strict_json_load(live_off_p)
        if (
            not isinstance(live_off, dict)
            or live_off.get("generated_at") != plan.meta.get("generated_at")
            or live_off.get("files") != expected_off_files
        ):
            return "UPDATE"
    except ValueError:
        return "UPDATE"

    return "UNCHANGED"


def _print_manual_next_steps(to_dir: Path, *, only_overlay: bool = False, rollback: bool = False) -> None:
    py = sys.executable or "/home/tnv/fpv-scoring/base/.venv/bin/python"
    seo_script = REPO_ROOT / "web" / "scripts" / "gen_seo_pages.py"
    print("\nLeft to do by hand (this script never runs docker, git, or systemctl):")
    if only_overlay:
        print("  1. Restart api (clears cached region metadata):  cd deploy && docker compose restart api")
        print("  2. Rebuild web if SEO pages also need updating:  "
              f"{shlex.quote(py)} {shlex.quote(str(seo_script))} --data {shlex.quote(str(to_dir.resolve()))} && cd deploy && docker compose up -d --build web")
        print("  3. Run smoke-test")
    else:
        verb = "after rollback" if rollback else "spot IDs change on re-score"
        print(f"  1. Regenerate SEO pages ({verb}):")
        print(f"       {shlex.quote(py)} {shlex.quote(str(seo_script))} --data {shlex.quote(str(to_dir.resolve()))}")
        print("  2. Rebuild web (for SEO pages) and restart api (clears in-memory share/OG/details caches):")
        print("       cd deploy && docker compose up -d --build web && docker compose restart api")
        print("  3. Run smoke-test")
        if not rollback:
            print("  4. If pipeline scoring data changed, refresh /mnt/fpv2tb/spotter-pipeline too (Build a spot)")


def print_dry_run_plan(
    *,
    from_dir: Path | None,
    to_dir: Path,
    scenes_dir: Path | None,
    world_dir: Path | None,
    plans: list[RegionPlan],
    only_scenes: bool,
    only_world: bool,
) -> None:
    only_overlay = only_scenes or only_world
    if only_scenes and only_world:
        mode = "only-scenes+world"
    elif only_scenes:
        mode = "only-scenes"
    elif only_world:
        mode = "only-world"
    else:
        mode = "publish"
    print(f"DRY RUN ({mode}) - all checks passed; nothing will be modified.")
    if from_dir is not None and not only_overlay:
        print(f"  from:   {from_dir}")
    print(f"  to:     {to_dir}")
    if scenes_dir is not None:
        print(f"  scenes: {scenes_dir}")
    if world_dir is not None:
        print(f"  world:  {world_dir}")
    print(f"  target regions ({len(plans)}):")

    for plan in plans:
        status = _estimate_region_status_readonly(plan, to_dir, only_scenes, only_world)
        deltas = "  ".join(
            f"{prof}={_format_count_delta(None if plan.live_counts is None else plan.live_counts.get(prof, 0), plan.counts[prof])}"
            for prof in PROFILES
        )
        kept = [
            name for flag, name in (
                (plan.keep_tiles, "tiles/"),
                (plan.keep_places, "places.json"),
                (plan.keep_buildings, "buildings/"),
                (plan.world.source == "live", "world/"),
            ) if flag
        ]
        keep_str = f"  keep[{', '.join(kept)}]" if kept else ""
        print(f"    {plan.key:<16} [{status:<9}] {deltas}{keep_str}")
        for line in _format_simulator_lines(plan):
            print(f"      {line}")
        for note in plan.accepted_notes:
            print(f"      ACCEPTED: {note}")
        for warn in plan.warnings:
            print(f"      WARNING:  {warn}")

    print("\nPlanned staging & swap steps:")
    print(f"  - Acquire exclusive lock: {lock_path_for(to_dir)}")
    print(f"  - Build staged tree next to {to_dir} (hard links for unchanged files, new inodes for writes)")
    print("  - Regenerate dots_*.json, national_*.json, national_bandos.json, regions.json (with bbox_bng & hand), national_heat*, offline.json")
    print("  - Verify staged tree")
    print(f"  - Swap inside {to_dir} (preserving Docker bind-mount inode): changed regions first, index files last (regions.json last)")
    print(f"  - Keep full pre-publish snapshot at {to_dir}.rollback-<YYYYMMDD-HHMMSS>")
    _print_manual_next_steps(to_dir, only_overlay=only_overlay)


# ---------------------------------------------------------------- Public orchestration API

def publish_regions(
    *,
    from_dir: Path | None,
    to_dir: Path,
    regions: list[str] | None = None,
    scenes_dir: Path | None = None,
    world_dir: Path | None = None,
    accept: set[str] | None = None,
    dry_run: bool = False,
    only_scenes: bool = False,
    only_world: bool = False,
    before_swap: Callable[[str, str], None] | None = None,
) -> PublishResult:
    """Validate, stage, verify, and atomically publish region data into `to_dir`."""
    to_dir = to_dir.resolve()
    from_dir = from_dir.resolve() if from_dir is not None else None
    scenes_dir = scenes_dir.resolve() if scenes_dir is not None else None
    world_dir = world_dir.resolve() if world_dir is not None else None
    accept_set = set(accept or ())
    plans = build_plan(
        from_dir=from_dir,
        to_dir=to_dir,
        regions_filter=regions,
        scenes_dir=scenes_dir,
        world_dir=world_dir,
        accept=accept_set,
        only_scenes=only_scenes,
        only_world=only_world,
    )

    if dry_run:
        print_dry_run_plan(
            from_dir=from_dir,
            to_dir=to_dir,
            scenes_dir=scenes_dir,
            world_dir=world_dir,
            plans=plans,
            only_scenes=only_scenes,
            only_world=only_world,
        )
        return PublishResult(
            changed=False,
            dry_run=True,
            changed_regions=[],
            changed_top_files=[],
            rollback_dir=None,
            rollback_cmd=None,
        )

    with PublishLock(to_dir):
        ts = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M%S")
        staging_dir = _unique_sibling_dir(to_dir, f"staging-{os.getpid()}", ts)
        try:
            all_regions = stage_tree(
                staging_dir=staging_dir,
                to_dir=to_dir,
                plans=plans,
                only_scenes=only_scenes,
                only_world=only_world,
            )
            verify_staged_tree(staging_dir, all_regions, plans)
        except BaseException:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

        changed_regions, changed_top_files, rollback_dir = swap_staged_into_live(
            staging_dir=staging_dir,
            to_dir=to_dir,
            backup_prefix="rollback",
            remove_missing=False,
            before_swap=before_swap,
        )

    if not changed_regions and not changed_top_files:
        print(f"Already up to date - no changes made to {to_dir}.")
        return PublishResult(
            changed=False,
            dry_run=False,
            changed_regions=[],
            changed_top_files=[],
            rollback_dir=None,
            rollback_cmd=None,
        )

    assert rollback_dir is not None
    rb_cmd = _format_rollback_cmd(to_dir, rollback_dir)
    print(f"Published to {to_dir}")
    print(f"  Regions updated ({len(changed_regions)}): {', '.join(changed_regions) if changed_regions else 'none'}")
    print(f"  Index files updated ({len(changed_top_files)}): {', '.join(changed_top_files) if changed_top_files else 'none'}")
    for plan in plans:
        deltas = "  ".join(
            f"{prof}={_format_count_delta(None if plan.live_counts is None else plan.live_counts.get(prof, 0), plan.counts[prof])}"
            for prof in PROFILES
        )
        print(f"    {plan.key}: {deltas}")
        for line in _format_simulator_lines(plan):
            print(f"      {line}")
        for note in plan.accepted_notes:
            print(f"      ACCEPTED: {note}")
        for warn in plan.warnings:
            print(f"      WARNING:  {warn}")
    print(f"\nRollback snapshot kept at: {rollback_dir}")
    print("Exact rollback command:")
    print(f"  {rb_cmd}")
    _print_manual_next_steps(to_dir, only_overlay=(only_scenes or only_world))

    return PublishResult(
        changed=True,
        dry_run=False,
        changed_regions=changed_regions,
        changed_top_files=changed_top_files,
        rollback_dir=rollback_dir,
        rollback_cmd=rb_cmd,
    )


def rollback_live(
    *,
    to_dir: Path,
    rollback_dir: Path,
    dry_run: bool = False,
    before_swap: Callable[[str, str], None] | None = None,
) -> PublishResult:
    """Restore `to_dir` from a previous `<to>.rollback-<timestamp>` snapshot safely inside the mount."""
    to_dir = to_dir.resolve()
    rollback_dir = rollback_dir.resolve()
    if not to_dir.is_dir():
        raise PublishError(f"--to directory does not exist: {to_dir}")
    if not rollback_dir.is_dir():
        raise PublishError(f"--rollback directory does not exist: {rollback_dir}")
    if rollback_dir.resolve() == to_dir.resolve():
        raise PublishError("--rollback cannot be the same directory as --to")
    try:
        rollback_dir.resolve().relative_to(to_dir.resolve())
        raise PublishError("--rollback cannot be inside --to")
    except ValueError:
        pass

    # Sanity-check snapshot contents before touching anything
    rb_regions = sorted(p.name for p in rollback_dir.iterdir() if p.is_dir() and not p.name.startswith("."))
    for key in rb_regions:
        if not (rollback_dir / key / "meta.json").is_file():
            raise PublishError(f"--rollback snapshot looks invalid: {rollback_dir / key} has no meta.json")

    if dry_run:
        live_regions = sorted(p.name for p in to_dir.iterdir() if p.is_dir() and not p.name.startswith("."))
        restore_r = [k for k in rb_regions if not (to_dir / k).is_dir() or not dirs_equal(rollback_dir / k, to_dir / k)]
        remove_r = [k for k in live_regions if k not in set(rb_regions)]
        print(f"DRY RUN (rollback) - would restore {to_dir} from {rollback_dir}:")
        print(f"  Regions to restore ({len(restore_r)}): {', '.join(restore_r) if restore_r else 'none'}")
        print(f"  Regions to remove  ({len(remove_r)}): {', '.join(remove_r) if remove_r else 'none'}")
        _print_manual_next_steps(to_dir, rollback=True)
        return PublishResult(
            changed=False,
            dry_run=True,
            changed_regions=[],
            changed_top_files=[],
            rollback_dir=None,
            rollback_cmd=None,
        )

    with PublishLock(to_dir):
        ts = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M%S")
        staging_dir = _unique_sibling_dir(to_dir, f"rollback-stg-{os.getpid()}", ts)
        try:
            copy_tree_hardlink(rollback_dir, staging_dir)
        except BaseException:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

        changed_regions, changed_top_files, pre_rb = swap_staged_into_live(
            staging_dir=staging_dir,
            to_dir=to_dir,
            backup_prefix="pre-rollback",
            remove_missing=True,
            before_swap=before_swap,
        )

    if not changed_regions and not changed_top_files:
        print(f"Live folder {to_dir} already matches rollback snapshot {rollback_dir}.")
        return PublishResult(
            changed=False,
            dry_run=False,
            changed_regions=[],
            changed_top_files=[],
            rollback_dir=None,
            rollback_cmd=None,
        )

    assert pre_rb is not None
    undo_cmd = _format_rollback_cmd(to_dir, pre_rb)
    print(f"Rolled back {to_dir} from {rollback_dir}")
    print(f"  Regions changed ({len(changed_regions)}): {', '.join(changed_regions) if changed_regions else 'none'}")
    print(f"  Index files changed ({len(changed_top_files)}): {', '.join(changed_top_files) if changed_top_files else 'none'}")
    print(f"  Previous state saved at: {pre_rb}")
    print(f"  Undo rollback command:\n    {undo_cmd}")
    _print_manual_next_steps(to_dir, rollback=True)
    return PublishResult(
        changed=True,
        dry_run=False,
        changed_regions=changed_regions,
        changed_top_files=changed_top_files,
        rollback_dir=pre_rb,
        rollback_cmd=undo_cmd,
    )


def _split_csv(values: list[str] | None) -> list[str] | None:
    if not values:
        return None
    out: list[str] = []
    for item in values:
        for part in item.split(","):
            s = part.strip()
            if s:
                out.append(s)
    return out


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="Safely validate, stage, and publish region data into web/public/data."
    )
    ap.add_argument("--from", dest="from_dir", type=Path, default=None,
                    help="Folder with one subfolder per region to publish")
    ap.add_argument("--to", dest="to_dir", type=Path, required=True,
                    help="Live web/public/data folder")
    ap.add_argument("--regions", action="append", default=None,
                    help="Comma-separated region key(s) to publish (repeatable)")
    ap.add_argument("--scenes", dest="scenes_dir", type=Path, default=None,
                    help="Folder with <region>/*.json 3D scene files")
    ap.add_argument("--world", dest="world_dir", type=Path, default=None,
                    help="Folder with <region>/index.json and <tx>_<ty>.json world squares")
    ap.add_argument("--accept", action="append", default=None,
                    help="Region key(s) allowed to lose >40%% of spots or drop to 0 (comma-separated or repeatable)")
    ap.add_argument("--dry-run", action="store_true",
                    help="Run all checks and print the full plan without modifying anything")
    ap.add_argument("--only-scenes", action="store_true",
                    help="Only publish scenes from --scenes onto existing live regions")
    ap.add_argument("--only-world", action="store_true",
                    help="Only publish world squares from --world onto existing live regions")
    ap.add_argument("--rollback", dest="rollback_dir", type=Path, default=None,
                    help="Restore --to from a timestamped rollback snapshot created by an earlier run")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        if args.rollback_dir is not None:
            rollback_live(to_dir=args.to_dir, rollback_dir=args.rollback_dir, dry_run=args.dry_run)
        else:
            publish_regions(
                from_dir=args.from_dir,
                to_dir=args.to_dir,
                regions=_split_csv(args.regions),
                scenes_dir=args.scenes_dir,
                world_dir=args.world_dir,
                accept=set(_split_csv(args.accept) or ()),
                dry_run=args.dry_run,
                only_scenes=args.only_scenes,
                only_world=args.only_world,
            )
    except PublishError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
