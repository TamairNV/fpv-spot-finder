"""Apple developer services: WeatherKit (weather) and MapKit JS (Look Around street imagery).

Settings in deploy/.env (values from the keys vault, service fpv-spotter):
  APPLE_TEAM_ID           10-character Team ID
  WEATHERKIT_KEY_ID       Key ID of a key with WeatherKit enabled
  WEATHERKIT_SERVICE_ID   the Services ID registered for WeatherKit, e.g. uk.co.tamairnv.spotter.weather
  WEATHERKIT_PRIVATE_KEY  the key's .p8 file: whole PEM, PEM with literal \\n, or just the base64 body
  MAPKIT_JS_TOKEN         a MapKit JS token from the Maps console, restricted to our domains
  or, to sign MapKit JS tokens here instead:
  MAPKIT_KEY_ID + MAPKIT_PRIVATE_KEY   (a key with MapKit JS enabled; may be the same key as WeatherKit)

Without them the app keeps working: weather comes from Open-Meteo and the Look Around button is hidden.
"""
import base64
import json
import os
import re
import threading
import time

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

ORIGINS = ("https://spotter.tamairnv.co.uk", "https://spotter-staging.isotopicstudios.co.uk")

_lock = threading.Lock()
_tokens: dict[tuple, tuple[float, str]] = {}


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def load_key(text: str):
    """A .p8 key however it was pasted into .env: whole PEM, PEM with literal \\n, or just the body."""
    body = text.replace("\\n", "\n")
    body = re.sub(r"-----(BEGIN|END) [A-Z ]*-----", "", body)
    body = re.sub(r"\s+", "", body)
    pem = "-----BEGIN PRIVATE KEY-----\n" + "\n".join(body[i:i + 64] for i in range(0, len(body), 64)) + "\n-----END PRIVATE KEY-----\n"
    return serialization.load_pem_private_key(pem.encode(), password=None)


def sign(header: dict, payload: dict, key) -> str:
    """ES256 JWT."""
    head = _b64(json.dumps({"alg": "ES256", **header}, separators=(",", ":")).encode())
    body = _b64(json.dumps(payload, separators=(",", ":")).encode())
    der = key.sign(f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return f"{head}.{body}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


def _cached(name: tuple, make, life: int) -> str:
    now = time.time()
    with _lock:
        hit = _tokens.get(name)
        if hit and hit[0] - now > 300:  # keep five minutes in hand
            return hit[1]
    tok = make(int(now), int(now) + life)
    with _lock:
        _tokens[name] = (now + life, tok)
    return tok


# ---------------------------------------------------------------- WeatherKit

def weatherkit_ready() -> bool:
    return all(_env(n) for n in ("APPLE_TEAM_ID", "WEATHERKIT_KEY_ID", "WEATHERKIT_SERVICE_ID", "WEATHERKIT_PRIVATE_KEY"))


def weatherkit_token() -> str:
    team, kid, sid = _env("APPLE_TEAM_ID"), _env("WEATHERKIT_KEY_ID"), _env("WEATHERKIT_SERVICE_ID")

    def make(iat, exp):
        return sign({"kid": kid, "id": f"{team}.{sid}"}, {"iss": team, "iat": iat - 60, "exp": exp, "sub": sid},
                    load_key(_env("WEATHERKIT_PRIVATE_KEY")))
    return _cached(("wk", team, kid, sid), make, 3600)


# ---------------------------------------------------------------- MapKit JS

def mapkit_ready() -> bool:
    return bool(_env("MAPKIT_JS_TOKEN") or (_env("APPLE_TEAM_ID") and _env("MAPKIT_KEY_ID") and _env("MAPKIT_PRIVATE_KEY")))


def _host(origin: str | None) -> str:
    """'https://a.b:8099/x' or 'a.b' -> 'a.b' (lower case, no port)."""
    o = (origin or "").strip().lower()
    o = o.split("://", 1)[-1]
    return o.split("/", 1)[0].split(":", 1)[0]


def _token_origin(token: str) -> str:
    """The site a MapKit console token is locked to (its `origin` claim), or '' if none or unreadable."""
    try:
        p = token.split(".")[1]
        p += "=" * (-len(p) % 4)
        return _host(str(json.loads(base64.urlsafe_b64decode(p)).get("origin") or ""))
    except Exception:
        return ""


def mapkit_token(origin: str | None) -> str:
    """A token for mapkit.init, or '' when the page's site can't use it.

    A console token locked to one site is only handed to pages on that site: anywhere else MapKit refuses it
    (and logs errors), so the app hides Look Around there instead. With no known origin we hand it out.
    A signed one is pinned to the page's origin when it is one of ours."""
    static = _env("MAPKIT_JS_TOKEN")
    if static:
        locked = _token_origin(static)
        if locked and origin and _host(origin) != locked:
            return ""
        return static
    team, kid = _env("APPLE_TEAM_ID"), _env("MAPKIT_KEY_ID")
    allowed = tuple(o.strip().rstrip("/") for o in (_env("MAPKIT_ORIGINS") or ",".join(ORIGINS)).split(",") if o.strip())
    origin = (origin or "").rstrip("/")
    pin = origin if origin in allowed else None

    def make(iat, exp):
        payload = {"iss": team, "iat": iat - 60, "exp": exp}
        if pin:
            payload["origin"] = pin
        return sign({"kid": kid, "typ": "JWT"}, payload, load_key(_env("MAPKIT_PRIVATE_KEY")))
    return _cached(("mk", team, kid, pin), make, 1800)
