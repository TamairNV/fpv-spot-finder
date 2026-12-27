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
    """builder.build in its own process, kept while busy, closed when idle. Called like builder.build.

    Every request carries a job number that the process echoes in each answer; answers for another job are
    dropped. On any trouble (a timeout, a line that isn't an answer, an error in on_step) the process is
    killed and reaped, so the next build starts clean and can't read what was left of the last one."""

    def __init__(self, idle_s: float = IDLE_S, timeout_s: float = TIMEOUT_S, cmd: list[str] | None = None):
        self.idle_s, self.timeout_s = idle_s, timeout_s
        self.cmd = cmd or [sys.executable, "-m", "spotter_api.builder", "serve"]
        self.proc: subprocess.Popen | None = None
        self.last_proc: subprocess.Popen | None = None
        self.lines: queue.Queue = queue.Queue()
        self.lock = threading.Lock()
        self.last = time.time()
        self.job = 0
        threading.Thread(target=self._reaper, daemon=True, name="builder-reaper").start()

    def alive(self) -> bool:
        p = self.proc
        return p is not None and p.poll() is None

    def _start(self) -> None:
        self.lines = queue.Queue()
        self.proc = self.last_proc = subprocess.Popen(
            self.cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
            cwd=str(Path(__file__).resolve().parent.parent))
        out, q = self.proc.stdout, self.lines

        def read():
            try:
                for line in out:
                    q.put(line)
            except (OSError, ValueError):
                pass
            q.put(None)  # the process has gone
        threading.Thread(target=read, daemon=True, name="builder-stdout").start()
        log.info("builder process started (pid %d)", self.proc.pid)

    def _reset(self, gently: bool = False) -> None:
        """Stop the process (politely when idle, else kill it), reap it and close its pipes."""
        p, self.proc = self.proc, None
        if p is None:
            return
        try:
            if gently:
                p.stdin.close()
                p.wait(10)
        except Exception:
            pass
        if p.poll() is None:
            p.kill()
        try:
            p.wait(10)
        except Exception:
            log.warning("builder process %d didn't exit", p.pid)
        for f in (p.stdin, p.stdout):
            try:
                f.close()
            except Exception:
                pass
        log.info("builder process stopped")

    def close(self) -> None:
        """Stop the process now, even in the middle of a build (that build then fails)."""
        if self.lock.acquire(timeout=1):
            try:
                self._reset(gently=True)
            finally:
                self.lock.release()
        else:  # a build holds the lock: kill the process so it returns, then reap it
            p = self.proc
            if p is not None and p.poll() is None:
                p.kill()
            with self.lock:
                self._reset()

    def _reaper(self) -> None:
        while True:
            time.sleep(max(0.2, min(self.idle_s, 30) / 2))
            if self.lock.acquire(blocking=False):
                try:
                    if self.proc is not None and (not self.alive() or time.time() - self.last > self.idle_s):
                        self._reset(gently=True)
                finally:
                    self.lock.release()

    def __call__(self, region: str, lat: float, lon: float, out_dir: Path, on_step) -> dict:
        with self.lock:
            self.job += 1
            job = self.job
            ok = False
            try:
                if not self.alive():
                    self._reset()
                    self._start()
                req = {"job": job, "region": region, "lat": lat, "lon": lon, "out_dir": str(out_dir)}
                self.proc.stdin.write(json.dumps(req) + "\n")
                self.proc.stdin.flush()
                end = time.time() + self.timeout_s
                while True:
                    try:
                        line = self.lines.get(timeout=max(0.1, end - time.time()))
                    except queue.Empty:
                        raise BuildFailed(f"timed out after {self.timeout_s} s")
                    if line is None:
                        raise BuildFailed("the builder process stopped")
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        raise BuildFailed(f"the builder said something unexpected: {line[:200]!r}")
                    if not isinstance(msg, dict) or msg.get("job") != job:
                        log.warning("dropped an answer for another build: %s", line[:200])
                        continue
                    if "step" in msg:
                        on_step(int(msg["step"]))
                    elif "ok" in msg:
                        ok = True
                        return msg["ok"]
                    elif msg.get("kind") == "outside":
                        ok = True  # a proper answer: the process is fine
                        raise Outside(msg["error"])
                    else:
                        ok = True
                        raise BuildFailed(msg.get("error", "unknown"))
            finally:
                if not ok:
                    self._reset()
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
        """Stop now. A build in progress is cut short and left as 'building': the next start() queues it again."""
        self.stopping = True
        self.event.set()
        if hasattr(self.build_fn, "close"):
            self.build_fn.close()  # ends a build in progress at once
        if self.thread:
            self.thread.join(10)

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
            if self.stopping:  # cut short by a shutdown, not the build's fault: it runs again after the restart
                log.info("build b%d stopped by a shutdown; it will run again", bid)
                shutil.rmtree(out, ignore_errors=True)
                return
            log.warning("build b%d failed after %.1f s: %s", bid, time.time() - t, e,
                        exc_info=not isinstance(e, (Outside, BuildFailed)))
            if self.db.build_get(bid) is not None:
                self.db.build_set(bid, status="failed", error=OUTSIDE_TEXT if isinstance(e, Outside) else FAILED_TEXT,
                                  done=time.time())
                credits.refund(self.db, owner)
            shutil.rmtree(out, ignore_errors=True)
        if self.db.build_get(bid) is None:  # deleted while it was building: leave nothing behind
            shutil.rmtree(out, ignore_errors=True)
