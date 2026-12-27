"""Build credits: what "Build a spot" costs.

Everyone starts with START. Each UTC midnight that has passed since the last top-up adds DAILY, never
above CAP. The top-up is lazy: it happens when the credits are read or spent, and is stored then, so it
survives restarts. A failed build gives its credit back; a deleted one doesn't.

All reads and writes go through db.write (one transaction under the database's lock), so two requests
racing for the last credit can't both get it.
"""
import time

START = 5
DAILY = 2
CAP = 10
DAY_S = 86400


def _day(now: float) -> int:
    return int(now // DAY_S)


def _topped_up(c, owner: str, now: float) -> int:
    """Credits left after any top-up due by `now`, stored. Runs inside a write transaction."""
    today = _day(now)
    row = c.execute("SELECT left_n, day FROM build_credits WHERE owner = ?", (owner,)).fetchone()
    if row is None:
        c.execute("INSERT INTO build_credits (owner, left_n, day) VALUES (?, ?, ?)", (owner, START, today))
        return START
    left, day = row["left_n"], row["day"]
    if today > day:
        left = min(CAP, left + DAILY * (today - day)) if left < CAP else left
        c.execute("UPDATE build_credits SET left_n = ?, day = ? WHERE owner = ?", (left, today, owner))
    return left


def _shape(left: int, now: float) -> dict:
    next_in = None if left >= CAP else int((_day(now) + 1) * DAY_S - now)
    return {"left": left, "cap": CAP, "daily": DAILY, "next_in_s": next_in}


def state(db, owner: str, now: float | None = None) -> dict:
    now = time.time() if now is None else now
    return _shape(db.write(lambda c: _topped_up(c, owner, now)), now)


def spend(db, owner: str, now: float | None = None) -> bool:
    """Take one credit. False (and nothing taken) when there are none left."""
    now = time.time() if now is None else now

    def go(c):
        left = _topped_up(c, owner, now)
        if left <= 0:
            return False
        c.execute("UPDATE build_credits SET left_n = left_n - 1 WHERE owner = ?", (owner,))
        return True
    return db.write(go)


def refund(db, owner: str, now: float | None = None) -> None:
    """Give one credit back (a build that failed), never above CAP."""
    now = time.time() if now is None else now

    def go(c):
        left = _topped_up(c, owner, now)
        c.execute("UPDATE build_credits SET left_n = ? WHERE owner = ?", (min(CAP, left + 1), owner))
    db.write(go)


def forget(db, owner: str) -> None:
    """An account was deleted: its credit state goes too."""
    db.write(lambda c: c.execute("DELETE FROM build_credits WHERE owner = ?", (owner,)))
