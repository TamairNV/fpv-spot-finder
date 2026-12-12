"""Runs "Build a spot" jobs: one at a time, first in first out, from the builds table.

The building itself happens in a separate Python process (ChildBuilder: `python -m spotter_api.builder
serve`), not in the API: it holds about 1-2 GB of map data while it works, and that memory goes back to the
machine when the process exits after IDLE_S without a job. While it stays up, each build takes well under
a second; the first one after a quiet spell takes about 10 s to open the region again.

The step the build is on is saved as the builder reports it, so the app's progress is real. A failed build
gets its credit back. After a restart, builds that were half done go back in the queue (start()).
Results go to DATA_DIR/builds/b<id>/ (spot.json, preview.png); never into the web data.
"""
import json
import logging
import queue
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import credits
from .builder import Outside

log = logging.getLogger("spotter.builds")

IDLE_S = 600       # the builder process exits after this long without a job
TIMEOUT_S = 300    # a build that takes longer than this is stopped and counted as failed
FAILED_TEXT = "Something went wrong building this spot, so your build was given back. Try again in a while."
OUTSIDE_TEXT = "This place is outside the area we've scanned, so your build was given back."


class BuildFailed(Exception):
    pass


class ChildBuilder:
    """builder.build in its own process, kept while busy, closed when idle. Called like builder.build."""

    def __init__(self, idle_s: float = IDLE_S, timeout_s: float = TIMEOUT_S):
        self.idle_s, self.timeout_s = idle_s, timeout_s
        self.proc: subprocess.Popen | None = None
        self.lines: queue.Queue = queue.Queue()
        self.lock = threading.Lock()
        self.last = time.time()
        threading.Thread(target=self._reaper, daemon=True, name="builder-reaper").start()

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def _start(self) -> None:
        self.lines = queue.Queue()
        self.proc = subprocess.Popen([sys.executable, "-m", "spotter_api.builder", "serve"], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, text=True, bufsize=1,
                                     cwd=str(Path(__file__).resolve().parent.parent))
        out, q = self.proc.stdout, self.lines

        def read():
            for line in out:
                q.put(line)
            q.put(None)  # the process has gone
        threading.Thread(target=read, daemon=True, name="builder-stdout").start()
        log.info("builder process started (pid %d)", self.proc.pid)

    def close(self) -> None:
        with self.lock:
            self._close()

    def _close(self) -> None:
        if self.proc is None:
            return
        try:
            self.proc.stdin.close()
            self.proc.wait(10)
        except Exception:
            self.proc.kill()
        log.info("builder process stopped")
        self.proc = None

    def _reaper(self) -> None:
        while True:
            time.sleep(max(0.2, min(self.idle_s, 30) / 2))
            if self.lock.acquire(blocking=False):
                try:
                    if self.alive() and time.time() - self.last > self.idle_s:
                        self._close()
                finally:
                    self.lock.release()

    def __call__(self, region: str, lat: float, lon: float, out_dir: Path, on_step) -> dict:
        with self.lock:
            try:
                if not self.alive():
                    self._start()
                self.proc.stdin.write(json.dumps({"region": region, "lat": lat, "lon": lon, "out_dir": str(out_dir)}) + "\n")
                self.proc.stdin.flush()
                end = time.time() + self.timeout_s
                while True:
                    try:
                        line = self.lines.get(timeout=max(0.1, end - time.time()))
                    except queue.Empty:
                        self.proc.kill()
                        self.proc = None
                        raise BuildFailed(f"timed out after {self.timeout_s} s")
                    if line is None:
                        self.proc = None
                        raise BuildFailed("the builder process stopped")
                    msg = json.loads(line)
                    if "step" in msg:
                        on_step(int(msg["step"]))
                    elif "ok" in msg:
                        return msg["ok"]
                    elif msg.get("kind") == "outside":
                        raise Outside(msg["error"])
                    else:
                        raise BuildFailed(msg.get("error", "unknown"))
            finally:
                self.last = time.time()


class BuildWorker:
    def __init__(self, db, data_dir: Path, build_fn=None):
        self.db, self.dir = db, Path(data_dir) / "builds"
        self.build_fn = build_fn if build_fn is not None else ChildBuilder()
        self.event = threading.Event()
        self.stopping = False
        self.thread: threading.Thread | None = None

    def start(self) -> "BuildWorker":
        self.stopping = False
        n = self.db.build_requeue_running()
        if n:
            log.info("%d half-done builds back in the queue", n)
        self.thread = threading.Thread(target=self._loop, daemon=True, name="build-worker")
        self.thread.start()
        self.kick()
        return self

    def kick(self) -> None:
        self.event.set()

    def stop(self) -> None:
        self.stopping = True
        self.event.set()
        if self.thread:
            self.thread.join(10)
        if hasattr(self.build_fn, "close"):
            self.build_fn.close()

    def _loop(self) -> None:
        while not self.stopping:
            try:
                job = self.db.build_next_queued()
            except Exception:
                log.exception("reading the build queue")
                job = None
            if job is None:
                self.event.wait(30)
                self.event.clear()
                continue
            self._run(job)

    def _run(self, job: dict) -> None:
        bid, owner = job["id"], job["owner"]
        out = self.dir / f"b{bid}"
        self.db.build_set(bid, status="building", step=0, started=time.time(), error=None)
        t = time.time()
        try:
            res = self.build_fn(job["region"], job["lat"], job["lon"], out, lambda i: self.db.build_set(bid, step=i))
            out.mkdir(parents=True, exist_ok=True)
            tmp = out / ".spot.json"
            tmp.write_text(json.dumps({k: res[k] for k in ("name", "r", "c", "spots")}, separators=(",", ":")))
            tmp.replace(out / "spot.json")
            self.db.build_set(bid, status="ready", step=4, name=str(res.get("name", ""))[:120], r=int(res["r"]),
                              c=int(res["c"]), done=time.time())
            log.info("build b%d ready in %.1f s (%s)", bid, time.time() - t, res.get("times"))
        except Exception as e:
            log.warning("build b%d failed after %.1f s: %s", bid, time.time() - t, e,
                        exc_info=not isinstance(e, (Outside, BuildFailed)))
            if self.db.build_get(bid) is not None:
                self.db.build_set(bid, status="failed", error=OUTSIDE_TEXT if isinstance(e, Outside) else FAILED_TEXT,
                                  done=time.time())
                credits.refund(self.db, owner)
            shutil.rmtree(out, ignore_errors=True)
        if self.db.build_get(bid) is None:  # deleted while it was building: leave nothing behind
            shutil.rmtree(out, ignore_errors=True)
