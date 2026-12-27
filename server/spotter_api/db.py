"""SQLite storage: profiles and accounts, synced items (ratings, notes, flights, saved spots, your own
places, star reviews), photos, push subscriptions.

One file under DATA_DIR. Writes go through one lock; reads are cheap enough not to bother.
"""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from pathlib import Path

DATA_DIR = Path(os.environ.get("SPOTTER_DATA", "/data"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY,
  created REAL NOT NULL
);
-- one key per device; linking a device adds a key to the same profile
CREATE TABLE IF NOT EXISTS keys (
  key_hash TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL,
  created REAL NOT NULL,
  seen REAL NOT NULL
);
-- an account is a username, email and password on a profile: signing in on a device gives it a new
-- key. It can't sign in (and its reviews don't show) until the email is confirmed.
CREATE TABLE IF NOT EXISTS accounts (
  profile_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pw TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  created REAL NOT NULL
);
-- one-use links sent by email (kind: verify, reset); only the hash is kept
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS links (
  code TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL,
  expires REAL NOT NULL
);
-- kind: rating (k = "<drone>/<spot id>"), note (k = spot id), flight (k = flight id),
-- saved (k = "<drone>/<spot id>"), place (k = place id), review (k = "<drone>/<spot id>": stars + text).
-- value is the client's JSON (null = deleted); t is the client's edit time in ms (last write wins);
-- rev is this profile's change counter, so a device asks for "everything since rev N".
CREATE TABLE IF NOT EXISTS items (
  profile_id INTEGER NOT NULL,
  region TEXT NOT NULL,
  kind TEXT NOT NULL,
  k TEXT NOT NULL,
  value TEXT NOT NULL,
  t REAL NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (profile_id, region, kind, k)
);
CREATE INDEX IF NOT EXISTS items_rev ON items (profile_id, region, rev);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL,
  region TEXT NOT NULL,
  flight_id TEXT NOT NULL,
  w INTEGER, h INTEGER,
  created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_flight ON photos (profile_id, region, flight_id);
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL,
  sub TEXT NOT NULL,
  region TEXT NOT NULL,
  drone TEXT NOT NULL,
  created REAL NOT NULL,
  last_sent TEXT
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  profile_id INTEGER,
  region TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  created REAL NOT NULL,
  finished REAL,
  log TEXT
);
CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  magic_hash TEXT NOT NULL,
  expires REAL NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS email_codes_email ON email_codes (email);
CREATE TABLE IF NOT EXISTS spot_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  region TEXT NOT NULL,
  drone TEXT NOT NULL,
  spot TEXT NOT NULL,
  flag TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL,
  profile_id INTEGER,
  created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS spot_flags_spot ON spot_flags (region, drone, spot, created);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  page TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL,
  created REAL NOT NULL
);
-- "Build a spot": one row per place someone asked us to build. owner is "a<profile id>" for an account,
-- or "p<profile id>" where builds are open to any device (staging). The results live in
-- DATA_DIR/builds/<id>/ (spot.json, preview.png).
CREATE TABLE IF NOT EXISTS builds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  region TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  r INTEGER NOT NULL,
  c INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  step INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  error TEXT,
  created REAL NOT NULL,
  started REAL,
  done REAL,
  secret TEXT NOT NULL DEFAULT '',  -- in the preview picture's address, so <img> can load it without a key
  share TEXT UNIQUE                 -- the public link's token while the owner shares it, else NULL
);
CREATE INDEX IF NOT EXISTS builds_owner ON builds (owner, created);
CREATE INDEX IF NOT EXISTS builds_status ON builds (status, id);
-- build credits per owner: what's left, and the UTC day (days since 1970) they were last topped up
CREATE TABLE IF NOT EXISTS build_credits (
  owner TEXT PRIMARY KEY,
  left_n INTEGER NOT NULL,
  day INTEGER NOT NULL
);
-- Sign in with Apple / Google: which provider account is which Spotter account
CREATE TABLE IF NOT EXISTS oauth_ids (
  provider TEXT NOT NULL,
  sub TEXT NOT NULL,
  profile_id INTEGER NOT NULL,
  email TEXT,
  created REAL NOT NULL,
  PRIMARY KEY (provider, sub)
);
CREATE INDEX IF NOT EXISTS oauth_ids_profile ON oauth_ids (profile_id);
"""

BUILD_FIELDS = {"status", "step", "name", "error", "started", "done", "region", "r", "c", "share"}


def hash_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def hash_pw(pw: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${h.hex()}"


def check_pw(pw: str, stored: str) -> bool:
    try:
        _, salt, _ = stored.split("$")
    except ValueError:
        return False
    return secrets.compare_digest(hash_pw(pw, bytes.fromhex(salt)), stored)


class Taken(Exception):
    """.args[0] is which: 'username' or 'email'."""


class NotVerified(Exception):
    pass


TOKEN_LIFE = {"verify": 48 * 3600, "reset": 3600}


class DB:
    def __init__(self, path: Path | None = None):
        path = path or DATA_DIR / "spotter.db"
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA busy_timeout=5000")
        self.conn.executescript(SCHEMA)
        # pw_set: 0 = never chose a password (email-code / Apple / Google sign-up), 1 = chose one, NULL = older account
        if "pw_set" not in {r[1] for r in self.conn.execute("PRAGMA table_info(accounts)")}:
            self.conn.execute("ALTER TABLE accounts ADD COLUMN pw_set INTEGER")
        # One shared connection across FastAPI's threadpool: reads must hold the lock too, or two at once
        # raise sqlite3.InterfaceError ("bad parameter or other API misuse"). RLock so write(fn) can read.
        self.lock = threading.RLock()

    def q(self, sql, *args):
        with self.lock:
            return self.conn.execute(sql, args).fetchall()

    def one(self, sql, *args):
        with self.lock:
            return self.conn.execute(sql, args).fetchone()

    def write(self, fn):
        """Run fn(conn) in one transaction."""
        with self.lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                out = fn(self.conn)
                self.conn.execute("COMMIT")
                return out
            except BaseException:
                self.conn.execute("ROLLBACK")
                raise

    # ---- profiles

    def _add_key(self, c, pid: int) -> str:
        key = secrets.token_urlsafe(24)
        now = time.time()
        c.execute("INSERT INTO keys (key_hash, profile_id, created, seen) VALUES (?, ?, ?, ?)", (hash_key(key), pid, now, now))
        return key

    def new_profile(self) -> tuple[int, str]:
        def go(c):
            pid = c.execute("INSERT INTO profiles (created) VALUES (?)", (time.time(),)).lastrowid
            return pid, self._add_key(c, pid)
        return self.write(go)

    def profile_for(self, key: str) -> int | None:
        row = self.one("SELECT profile_id, seen FROM keys WHERE key_hash = ?", hash_key(key))
        if not row:
            return None
        if time.time() - row["seen"] > 3600:
            self.write(lambda c: c.execute("UPDATE keys SET seen = ? WHERE key_hash = ?", (time.time(), hash_key(key))))
        return row["profile_id"]

    def drop_key(self, key: str) -> None:
        self.write(lambda c: c.execute("DELETE FROM keys WHERE key_hash = ?", (hash_key(key),)))

    # ---- accounts

    def account(self, pid: int) -> dict | None:
        row = self.one("SELECT username, email, verified FROM accounts WHERE profile_id = ?", pid)
        return dict(row) if row else None

    def signup(self, pid: int | None, username: str, email: str, pw: str) -> tuple[int, str | None]:
        """An unconfirmed account on this device's profile (keeping what's on it), or on a new one.
        Returns the profile and, for a new profile, its first key."""
        pw_hash = hash_pw(pw)  # outside the lock: it's slow on purpose

        def go(c):
            if c.execute("SELECT 1 FROM accounts WHERE username = ?", (username,)).fetchone():
                raise Taken("username")
            if c.execute("SELECT 1 FROM accounts WHERE email = ?", (email,)).fetchone():
                raise Taken("email")
            p, key = pid, None
            if p is not None and c.execute("SELECT 1 FROM accounts WHERE profile_id = ?", (p,)).fetchone():
                p = None  # this device already belongs to an account: start a fresh profile
            if p is None:
                p = c.execute("INSERT INTO profiles (created) VALUES (?)", (time.time(),)).lastrowid
                key = self._add_key(c, p)
            c.execute("INSERT INTO accounts (profile_id, username, email, pw, verified, created, pw_set) VALUES (?, ?, ?, ?, 0, ?, 1)",
                      (p, username, email, pw_hash, time.time()))
            return p, key
        return self.write(go)

    def login(self, who: str, pw: str) -> str | None:
        """who is the username or the email. Raises NotVerified for a right password on an unconfirmed account."""
        row = self.one("SELECT profile_id, pw, verified FROM accounts WHERE username = ? OR email = ?", who, who)
        if not row:
            hash_pw(pw)  # same time either way, so it doesn't say which accounts exist
            return None
        if not check_pw(pw, row["pw"]):
            return None
        if not row["verified"]:
            raise NotVerified()
        return self.write(lambda c: self._add_key(c, row["profile_id"]))

    def by_email(self, email: str) -> dict | None:
        row = self.one("SELECT profile_id, username, email, verified FROM accounts WHERE email = ?", email)
        return dict(row) if row else None

    def new_token(self, pid: int, kind: str) -> str:
        tok = secrets.token_urlsafe(32)
        now = time.time()

        def go(c):
            c.execute("DELETE FROM tokens WHERE expires < ? OR (profile_id = ? AND kind = ?)", (now, pid, kind))
            c.execute("INSERT INTO tokens (token_hash, profile_id, kind, expires) VALUES (?, ?, ?, ?)",
                      (hash_key(tok), pid, kind, now + TOKEN_LIFE[kind]))
        self.write(go)
        return tok

    def use_token(self, tok: str, kind: str) -> int | None:
        def go(c):
            row = c.execute("SELECT profile_id FROM tokens WHERE token_hash = ? AND kind = ? AND expires > ?",
                            (hash_key(tok), kind, time.time())).fetchone()
            if not row:
                return None
            c.execute("DELETE FROM tokens WHERE token_hash = ?", (hash_key(tok),))
            return row["profile_id"]
        return self.write(go)

    def verify(self, tok: str) -> str | None:
        """Confirms the email; returns a new key for the device that opened the link."""
        pid = self.use_token(tok, "verify")
        if pid is None:
            return None

        def go(c):
            c.execute("UPDATE accounts SET verified = 1 WHERE profile_id = ?", (pid,))
            return self._add_key(c, pid)
        return self.write(go)

    def reset_password(self, tok: str, pw: str) -> str | None:
        """A new password from an emailed link: every device is signed out, this one gets a new key.
        Opening the link proves the email, so it confirms the account too."""
        pw_hash = hash_pw(pw)
        pid = self.use_token(tok, "reset")
        if pid is None:
            return None

        def go(c):
            c.execute("UPDATE accounts SET pw = ?, verified = 1, pw_set = 1 WHERE profile_id = ?", (pw_hash, pid))
            c.execute("DELETE FROM keys WHERE profile_id = ?", (pid,))
            c.execute("DELETE FROM tokens WHERE profile_id = ? AND kind = 'reset'", (pid,))
            return self._add_key(c, pid)
        return self.write(go)

    def has_password(self, pid: int) -> bool:
        row = self.one("SELECT pw_set FROM accounts WHERE profile_id = ?", pid)
        return bool(row) and row["pw_set"] != 0

    def set_password(self, pid: int, old: str, new: str, keep_key: str) -> bool:
        """Change it (old must match), or set a first one when the account never had one."""
        row = self.one("SELECT pw, pw_set FROM accounts WHERE profile_id = ?", pid)
        if not row or (row["pw_set"] != 0 and not check_pw(old, row["pw"])):
            return False
        pw_hash = hash_pw(new)

        def go(c):
            c.execute("UPDATE accounts SET pw = ?, pw_set = 1 WHERE profile_id = ?", (pw_hash, pid))
            # every other device has to sign in again with the new one
            c.execute("DELETE FROM keys WHERE profile_id = ? AND key_hash != ?", (pid, hash_key(keep_key)))
        self.write(go)
        return True

    def delete_account(self, pid: int) -> None:
        """The account and everything on its profile (photos' files are the caller's job)."""
        def go(c):
            for t in ("accounts", "keys", "links", "items", "photos", "push_subs", "tokens", "oauth_ids"):
                c.execute(f"DELETE FROM {t} WHERE profile_id = ?", (pid,))
            c.execute("DELETE FROM profiles WHERE id = ?", (pid,))
        self.write(go)

    def devices(self, pid: int) -> int:
        return self.one("SELECT COUNT(*) AS n FROM keys WHERE profile_id = ?", pid)["n"]

    def new_link(self, pid: int) -> str:
        # 8 characters from an alphabet without look-alikes, valid for 10 minutes
        alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        code = "".join(secrets.choice(alphabet) for _ in range(8))
        now = time.time()

        def go(c):
            c.execute("DELETE FROM links WHERE expires < ? OR profile_id = ?", (now, pid))
            c.execute("INSERT INTO links (code, profile_id, expires) VALUES (?, ?, ?)", (code, pid, now + 600))
        self.write(go)
        return code

    def claim_link(self, code: str) -> str | None:
        """Swap a link code for a new device key on the same profile."""
        code = code.strip().upper().replace("-", "").replace(" ", "")

        def go(c):
            row = c.execute("SELECT profile_id FROM links WHERE code = ? AND expires > ?", (code, time.time())).fetchone()
            if not row:
                return None
            c.execute("DELETE FROM links WHERE code = ?", (code,))
            return self._add_key(c, row["profile_id"])
        return self.write(go)

    # ---- synced items

    def merge(self, pid: int, region: str, changes: list[dict]) -> None:
        """Last write wins per item, by the client's edit time."""
        def go(c):
            rev = c.execute("SELECT COALESCE(MAX(rev), 0) FROM items WHERE profile_id = ? AND region = ?",
                            (pid, region)).fetchone()[0]
            for ch in changes:
                old = c.execute("SELECT t FROM items WHERE profile_id = ? AND region = ? AND kind = ? AND k = ?",
                                (pid, region, ch["kind"], ch["k"])).fetchone()
                if old and old["t"] >= ch["t"]:
                    continue
                rev += 1
                c.execute("INSERT OR REPLACE INTO items (profile_id, region, kind, k, value, t, rev) VALUES (?, ?, ?, ?, ?, ?, ?)",
                          (pid, region, ch["kind"], ch["k"], json.dumps(ch["value"]), ch["t"], rev))
        self.write(go)

    def since(self, pid: int, region: str, rev: int) -> tuple[list[dict], int]:
        rows = self.q("SELECT kind, k, value, t, rev FROM items WHERE profile_id = ? AND region = ? AND rev > ? ORDER BY rev",
                      pid, region, rev)
        top = self.one("SELECT COALESCE(MAX(rev), 0) AS r FROM items WHERE profile_id = ? AND region = ?", pid, region)["r"]
        return [{"kind": r["kind"], "k": r["k"], "value": json.loads(r["value"]), "t": r["t"]} for r in rows], top

    def items(self, pid: int, region: str, kind: str) -> list[dict]:
        """Live (not deleted) items of one kind, newest edit first."""
        rows = self.q("SELECT k, value, t FROM items WHERE profile_id = ? AND region = ? AND kind = ? AND value != 'null' ORDER BY t DESC",
                      pid, region, kind)
        return [{"k": r["k"], "t": r["t"], **json.loads(r["value"])} for r in rows]

    def counts(self, pid: int) -> dict:
        rows = self.q("SELECT region, kind, COUNT(*) AS n FROM items WHERE profile_id = ? AND value != 'null' GROUP BY region, kind", pid)
        out: dict = {}
        for r in rows:
            out.setdefault(r["region"], {})[r["kind"]] = r["n"]
        return out

    # ---- reviews other people can see: stars and words from accounts, never notes

    def reviews(self, region: str, k: str) -> list[dict]:
        rows = self.q("""SELECT a.username, i.value, i.t FROM items i JOIN accounts a ON a.profile_id = i.profile_id
                         WHERE a.verified = 1 AND i.region = ? AND i.kind = 'review' AND i.k = ? AND i.value != 'null' ORDER BY i.t DESC""", region, k)
        out = []
        for r in rows:
            v = json.loads(r["value"])
            if isinstance(v.get("stars"), int) and 1 <= v["stars"] <= 5:
                out.append({"user": r["username"], "stars": v["stars"], "text": str(v.get("text") or "")[:2000], "t": r["t"]})
        return out

    def review_summary(self, region: str, drone: str) -> dict:
        """{spot id: [average stars, count]} for one drone's spots."""
        rows = self.q("""SELECT i.k, i.value FROM items i JOIN accounts a ON a.profile_id = i.profile_id
                         WHERE a.verified = 1 AND i.region = ? AND i.kind = 'review' AND i.k LIKE ? AND i.value != 'null'""", region, f"{drone}/%")
        acc: dict[str, list[int]] = {}
        for r in rows:
            stars = json.loads(r["value"]).get("stars")
            if isinstance(stars, int) and 1 <= stars <= 5:
                acc.setdefault(r["k"].split("/", 1)[1], []).append(stars)
        return {k: [round(sum(v) / len(v), 1), len(v)] for k, v in acc.items()}

    def hide_review(self, region: str, k: str, username: str) -> bool:
        """Moderation: blank one account's review of a spot (it syncs back to them as deleted)."""
        row = self.one("SELECT profile_id FROM accounts WHERE username = ?", username)
        if not row:
            return False
        self.merge(row["profile_id"], region, [{"kind": "review", "k": k, "value": None, "t": time.time() * 1000}])
        return True

    # ---- passwordless 6-digit codes & magic links

    def new_email_code(self, email: str) -> tuple[str, str]:
        code = f"{secrets.randbelow(1000000):06d}"
        tok = secrets.token_urlsafe(32)
        now = time.time()
        em = email.strip().lower()

        def go(c):
            c.execute("DELETE FROM email_codes WHERE expires < ? OR email = ?", (now, em))
            c.execute(
                "INSERT INTO email_codes (email, code_hash, magic_hash, expires, attempts) VALUES (?, ?, ?, ?, 0)",
                (em, hash_key(code), hash_key(tok), now + 900),
            )

        self.write(go)
        return code, tok

    def consume_email_code(self, email: str, code: str) -> bool:
        em = email.strip().lower()
        clean = re.sub(r"\D", "", code)
        if len(clean) != 6:
            return False

        def go(c):
            row = c.execute(
                "SELECT id, code_hash, attempts FROM email_codes WHERE email = ? AND expires > ? ORDER BY id DESC LIMIT 1",
                (em, time.time()),
            ).fetchone()
            if not row:
                return False
            if row["attempts"] >= 5:
                c.execute("DELETE FROM email_codes WHERE email = ?", (em,))
                return False
            if secrets.compare_digest(hash_key(clean), row["code_hash"]):
                c.execute("DELETE FROM email_codes WHERE email = ?", (em,))
                return True
            c.execute("UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?", (row["id"],))
            return False

        return self.write(go)

    def consume_magic_token(self, token: str) -> str | None:
        mh = hash_key(token)

        def go(c):
            row = c.execute("SELECT email FROM email_codes WHERE magic_hash = ? AND expires > ?", (mh, time.time())).fetchone()
            if not row:
                return None
            c.execute("DELETE FROM email_codes WHERE email = ?", (row["email"],))
            return row["email"]

        return self.write(go)

    def login_by_oauth(self, provider: str, sub: str, email: str, name: str, current_pid: int | None) -> tuple[str, str, bool]:
        """Apple/Google sign-in: the account linked to this provider id, else the one with this
        (provider-verified) email, else a new one. Links the provider id for next time."""
        row = self.one("SELECT o.profile_id, a.username FROM oauth_ids o JOIN accounts a ON a.profile_id = o.profile_id "
                       "WHERE o.provider = ? AND o.sub = ?", provider, sub)
        if row:
            return self.write(lambda c: self._add_key(c, row["profile_id"])), row["username"], False
        if not email:
            raise ValueError("no verified email from the provider")
        key, username, created = self.login_or_create_by_email(email, current_pid, name_hint=name)
        pid = self.one("SELECT profile_id FROM accounts WHERE email = ?", email.strip().lower())["profile_id"]
        self.write(lambda c: c.execute("INSERT OR REPLACE INTO oauth_ids (provider, sub, profile_id, email, created) VALUES (?, ?, ?, ?, ?)",
                                       (provider, sub, pid, email.strip().lower(), time.time())))
        return key, username, created

    def login_or_create_by_email(self, email: str, current_pid: int | None, name_hint: str = "") -> tuple[str, str, bool]:
        em = email.strip().lower()
        existing = self.one("SELECT profile_id, username FROM accounts WHERE email = ?", em)
        if existing:
            def go_existing(c):
                c.execute("UPDATE accounts SET verified = 1 WHERE profile_id = ?", (existing["profile_id"],))
                return self._add_key(c, existing["profile_id"])
            return self.write(go_existing), existing["username"], False

        # a name from Apple/Google beats an email's first half (Apple's hidden addresses are random letters)
        base = re.sub(r"[^A-Za-z0-9_.-]+", "", name_hint or "")[:18] or re.sub(r"[^A-Za-z0-9_.-]+", "", em.split("@")[0])[:18]
        while len(base) < 3:
            base = (base + "_fpv")[:6] if base else "pilot"
        pw_hash = hash_pw(secrets.token_urlsafe(32))

        def go_create(c):
            candidate = base
            for _ in range(25):
                if not c.execute("SELECT 1 FROM accounts WHERE username = ?", (candidate,)).fetchone():
                    break
                candidate = f"{base[:16]}_{secrets.randbelow(900) + 100}"
            else:
                candidate = f"pilot_{secrets.token_hex(4)}"

            p = current_pid
            if p is not None and c.execute("SELECT 1 FROM accounts WHERE profile_id = ?", (p,)).fetchone():
                p = None
            if p is None:
                p = c.execute("INSERT INTO profiles (created) VALUES (?)", (time.time(),)).lastrowid
            c.execute(
                "INSERT INTO accounts (profile_id, username, email, pw, verified, created, pw_set) VALUES (?, ?, ?, ?, 1, ?, 0)",
                (p, candidate, em, pw_hash, time.time()),
            )
            return self._add_key(c, p), candidate, True

        return self.write(go_create)

    def rename_username(self, pid: int, new_username: str) -> None:
        def go(c):
            row = c.execute("SELECT profile_id FROM accounts WHERE username = ?", (new_username,)).fetchone()
            if row and row["profile_id"] != pid:
                raise Taken("username")
            c.execute("UPDATE accounts SET username = ? WHERE profile_id = ?", (new_username, pid))

        self.write(go)

    # ---- ground-truth spot flags & product feedback

    def add_spot_flag(self, region: str, drone: str, spot: str, flag: str, note: str, ip_hash: str, pid: int | None) -> None:
        now = time.time()
        cutoff = now - 7 * 86400
        clean_note = note[:240]

        def go(c):
            if flag == "gap":
                key_prefix = clean_note.rsplit(" ", 1)[0] if " " in clean_note else clean_note
                esc = key_prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                c.execute(
                    "DELETE FROM spot_flags WHERE region = ? AND drone = ? AND spot = ? AND flag = 'gap' AND ip_hash = ? AND created > ? AND (note = ? OR note LIKE ? ESCAPE '\\')",
                    (region, drone, spot, ip_hash, cutoff, clean_note, esc + " %"),
                )
            else:
                c.execute(
                    "DELETE FROM spot_flags WHERE region = ? AND drone = ? AND spot = ? AND flag != 'gap' AND ip_hash = ? AND created > ?",
                    (region, drone, spot, ip_hash, cutoff),
                )
            c.execute(
                "INSERT INTO spot_flags (region, drone, spot, flag, note, ip_hash, profile_id, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (region, drone, spot, flag, clean_note, ip_hash, pid, now),
            )

        self.write(go)

    def spot_flags(self, region: str, drone: str, spot: str, max_age_s: int = 180 * 86400) -> dict:
        cutoff = time.time() - max_age_s
        rows = self.q(
            "SELECT flag, note, created FROM spot_flags WHERE region = ? AND drone = ? AND spot = ? AND created > ? ORDER BY created DESC",
            region, drone, spot, cutoff,
        )
        counts = {"clear": 0, "nodrones": 0, "fenced": 0, "busy": 0}
        recent = []
        for r in rows:
            if r["flag"] in counts:
                counts[r["flag"]] += 1
            if r["flag"] != "gap" and r["note"] and len(recent) < 5:
                recent.append({"flag": r["flag"], "note": r["note"], "t": int(r["created"] * 1000)})
        return {"counts": counts, "total": sum(counts.values()), "recent": recent}

    # ---- builds ("Build a spot")

    def build_create(self, owner: str, region: str, lat: float, lon: float, r: int, c: int) -> int:
        return self.write(lambda c_: c_.execute(
            "INSERT INTO builds (owner, region, lat, lon, r, c, created, secret) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (owner, region, lat, lon, r, c, time.time(), secrets.token_urlsafe(12))).lastrowid)

    def build_get(self, bid: int) -> dict | None:
        row = self.one("SELECT * FROM builds WHERE id = ?", bid)
        return dict(row) if row else None

    def build_list(self, owner: str) -> list[dict]:
        return [dict(r) for r in self.q("SELECT * FROM builds WHERE owner = ? ORDER BY id DESC", owner)]

    def build_set(self, bid: int, **fields) -> None:
        bad = set(fields) - BUILD_FIELDS
        if bad:
            raise ValueError(f"not a build field: {sorted(bad)}")
        cols = ", ".join(f"{k} = ?" for k in fields)
        self.write(lambda c: c.execute(f"UPDATE builds SET {cols} WHERE id = ?", (*fields.values(), bid)))

    def build_share_set(self, bid: int, token: str) -> str | None:
        """Give a build a share token unless it already has one; returns the token it ends up with."""
        def go(c):
            c.execute("UPDATE builds SET share = ? WHERE id = ? AND share IS NULL", (token, bid))
            row = c.execute("SELECT share FROM builds WHERE id = ?", (bid,)).fetchone()
            return row["share"] if row else None
        return self.write(go)

    def build_by_share(self, token: str) -> dict | None:
        row = self.one("SELECT * FROM builds WHERE share = ?", token) if token else None
        return dict(row) if row else None

    def build_delete_owner(self, owner: str) -> list[int]:
        """Every build of an owner (an account being deleted); returns their ids for the files."""
        def go(c):
            ids = [r["id"] for r in c.execute("SELECT id FROM builds WHERE owner = ?", (owner,)).fetchall()]
            c.execute("DELETE FROM builds WHERE owner = ?", (owner,))
            return ids
        return self.write(go)

    def build_next_queued(self) -> dict | None:
        row = self.one("SELECT * FROM builds WHERE status = 'queued' ORDER BY id LIMIT 1")
        return dict(row) if row else None

    def build_requeue_running(self) -> int:
        """After a restart: builds that were half done start again from the top."""
        return self.write(lambda c: c.execute(
            "UPDATE builds SET status = 'queued', step = 0, started = NULL WHERE status = 'building'").rowcount)

    def build_delete(self, bid: int) -> None:
        self.write(lambda c: c.execute("DELETE FROM builds WHERE id = ?", (bid,)))

    def builds_queued_before(self, bid: int) -> int:
        """How many queued builds are ahead of this one (the API's `ahead`)."""
        return self.one("SELECT COUNT(*) AS n FROM builds WHERE status = 'queued' AND id < ?", bid)["n"]

    def add_feedback(self, kind: str, message: str, email: str, page: str, ip_hash: str) -> None:
        self.write(lambda c: c.execute(
            "INSERT INTO feedback (kind, message, email, page, ip_hash, created) VALUES (?, ?, ?, ?, ?, ?)",
            (kind[:24], message[:2000], email[:254], page[:200], ip_hash, time.time()),
        ))
