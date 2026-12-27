"""scripts/copy_builder_data.sh: a refresh never leaves a live file missing or half written, keeps the old
one in ~/backups, and copes with a broken symlink where a file should be."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = next((p for p in (Path("/app/repo/scripts/copy_builder_data.sh"),
                           Path(__file__).resolve().parents[2] / "scripts" / "copy_builder_data.sh") if p.exists()), None)
pytestmark = pytest.mark.skipif(SCRIPT is None or not shutil.which("cmp"), reason="script or cmp not here")


def run(src, dst, home):
    return subprocess.run(["sh", str(SCRIPT), str(src), str(dst), "newcastle"], env={**os.environ, "HOME": str(home)},
                          capture_output=True, text=True)


def test_refresh_swaps_files_in_and_keeps_the_old(tmp_path):
    src, dst, home = tmp_path / "src", tmp_path / "dst", tmp_path / "home"
    for part in ("cache", "out"):
        (src / part / "newcastle").mkdir(parents=True)
    real = tmp_path / "lab.tif"
    real.write_text("raster v2")
    (src / "cache" / "newcastle" / "chm_1m.tif").symlink_to(real)  # the lab links its rasters
    (src / "out" / "newcastle" / "cells.npz").write_text("cells v2")
    (src / "out" / "newcastle" / "gaps.parquet").write_text("gaps")
    (dst / "cache" / "newcastle").mkdir(parents=True)
    (dst / "out" / "newcastle").mkdir(parents=True)
    old = dst / "out" / "newcastle" / "cells.npz"
    old.write_text("cells v1")
    old_inode = old.stat().st_ino
    (dst / "cache" / "newcastle" / "chm_1m.tif").symlink_to(tmp_path / "gone.tif")  # broken link
    r = run(src, dst, home)
    assert r.returncode == 0, r.stderr
    new = dst / "out" / "newcastle" / "cells.npz"
    assert new.read_text() == "cells v2"
    assert new.stat().st_ino != old_inode  # a new file put in place, not the old one rewritten
    chm = dst / "cache" / "newcastle" / "chm_1m.tif"
    assert not chm.is_symlink() and chm.read_text() == "raster v2"
    backups = sorted(p.name for p in (home / "backups").iterdir())
    assert any("cells.npz" in b for b in backups) and any("chm_1m.tif" in b for b in backups)
    assert next(p for p in (home / "backups").iterdir() if "cells.npz" in p.name).read_text() == "cells v1"
    assert not [p for p in (dst / "out" / "newcastle").iterdir() if p.name.startswith(".")]  # no temp files left
    # a second run with nothing new changes nothing
    n = len(list((home / "backups").iterdir()))
    assert run(src, dst, home).returncode == 0
    assert len(list((home / "backups").iterdir())) == n
