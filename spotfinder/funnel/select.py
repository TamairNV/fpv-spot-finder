"""Which squares go on to the next level."""

from __future__ import annotations

import numpy as np

DROPPED, BEST, LOCAL, ALWAYS, AUDIT = 0, 1, 2, 3, 4
REASONS = {DROPPED: "dropped", BEST: "best", LOCAL: "best of its area", ALWAYS: "always kept", AUDIT: "audit"}
AREA_KM = 20      # every AREA_KM square of country...
AREA_KEEP = 8     # ...keeps at least this many 1 km squares (2%), however it ranks overall
AUDIT_SHARE = 0.01


def choose(score: np.ndarray, keep: float, alive: np.ndarray | None = None, always: np.ndarray | None = None,
           area_keep: int = AREA_KEEP, audit: float = AUDIT_SHARE, seed: int = 0) -> np.ndarray:
    """A reason code per square. `keep` is the share of ALL squares the ranking may take; `alive` are the ones
    still in the running (the level before kept them), so level 2's 30% means 30% of the country, not of the 50%."""
    alive = np.ones(score.shape, bool) if alive is None else alive
    out = np.zeros(score.shape, dtype="uint8")
    s = np.where(alive, score, -np.inf)
    n = min(int(round(keep * score.size)), int(alive.sum()))
    if n:
        out.flat[np.argsort(-s, axis=None, kind="stable")[:n]] = BEST
    h, w = score.shape
    for r in range(0, h, AREA_KM):
        for c in range(0, w, AREA_KM):
            part, o = s[r:r + AREA_KM, c:c + AREA_KM], out[r:r + AREA_KM, c:c + AREA_KM]
            top = np.argsort(-part, axis=None, kind="stable")[:area_keep]
            top = top[np.isfinite(part.flat[top]) & (o.flat[top] == DROPPED)]
            o.flat[top] = LOCAL
    if always is not None:
        out[always & alive & (out == DROPPED)] = ALWAYS
    rest = np.flatnonzero((out == DROPPED) & alive)
    pick = np.random.default_rng(seed).choice(rest, int(round(audit * len(rest))), replace=False)
    out.flat[pick] = AUDIT
    return out
