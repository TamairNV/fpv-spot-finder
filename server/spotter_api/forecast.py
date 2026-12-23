"""Flying forecast: the week's calm, dry daylight windows at the spots you like.

Weather from Apple WeatherKit when its keys are set (apple.py), else Open-Meteo (free, no key, but
non-commercial use only). Either way the result has Open-Meteo's shape (hourly arrays in mph, local
times), cached for an hour per ~2 km point. The app's own wind strip reads it through /api/weather.
The limits match web/src/conditions.js: a judgement call, not a rule.
"""
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx

from . import apple

log = logging.getLogger("spotter.forecast")

TZ = ZoneInfo(os.environ.get("SPOTTER_TZ", "Europe/London"))  # where the spots are
COUNTRY_CODE = os.environ.get("SPOTTER_COUNTRY", "GB")
LIMITS = {
    "freestyle5": {"gust": 28, "wind": 20},
    "cine5": {"gust": 28, "wind": 20},
    "cine85": {"gust": 12, "wind": 8},
}
RAIN_OK = 30  # % chance
MIN_HOURS = 2  # a window shorter than this isn't worth the drive
CACHE_S = 3600
MAX_POINTS = 30

_cache: dict[tuple, tuple[float, dict]] = {}
_lock = threading.Lock()


def _key(lon: float, lat: float) -> tuple:
    # points within ~1-2 km share a forecast: the model grid is coarser than that anyway
    return (round(lon / 0.02) * 0.02, round(lat / 0.02) * 0.02)


HOURLY = ("wind_speed_10m", "wind_gusts_10m", "wind_direction_10m", "precipitation_probability", "precipitation")
KMH_TO_MPH = 1 / 1.609344


def _local(iso: str) -> str:
    """'2026-12-13T08:00:00Z' -> '2026-12-13T08:00' in UK time, as Open-Meteo gives it."""
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(TZ).strftime("%Y-%m-%dT%H:%M")


def from_weatherkit(js: dict) -> dict:
    """WeatherKit's forecastHourly + forecastDaily -> Open-Meteo's shape."""
    hrs = (js.get("forecastHourly") or {}).get("hours") or []
    days = (js.get("forecastDaily") or {}).get("days") or []
    mph = lambda v: None if v is None else round(v * KMH_TO_MPH, 1)  # noqa: E731
    hourly = {
        "time": [_local(h["forecastStart"]) for h in hrs],
        "wind_speed_10m": [mph(h.get("windSpeed")) for h in hrs],
        "wind_gusts_10m": [mph(h.get("windGust")) for h in hrs],
        "wind_direction_10m": [h.get("windDirection") for h in hrs],
        "precipitation_probability": [None if h.get("precipitationChance") is None else round(h["precipitationChance"] * 100) for h in hrs],
        "precipitation": [h.get("precipitationAmount") for h in hrs],
    }
    days = [d for d in days if d.get("sunrise") and d.get("sunset")]
    return {"hourly": hourly,
            "daily": {"sunrise": [_local(d["sunrise"]) for d in days], "sunset": [_local(d["sunset"]) for d in days]},
            "source": "weatherkit"}


def _weatherkit(k: tuple) -> dict:
    lon, lat = k
    start = datetime.now(TZ).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    z = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    r = httpx.get(f"https://weatherkit.apple.com/api/v1/weather/en/{lat:.4f}/{lon:.4f}", timeout=15,
                  headers={"Authorization": f"Bearer {apple.weatherkit_token()}"},
                  params={"dataSets": "forecastHourly,forecastDaily", "timezone": TZ.key, "countryCode": COUNTRY_CODE,
                          "hourlyStart": z(start), "hourlyEnd": z(start + timedelta(days=7))})
    r.raise_for_status()
    fc = from_weatherkit(r.json())
    if not fc["hourly"]["time"] or not fc["daily"]["sunrise"]:
        raise ValueError("WeatherKit answered without hourly or daily data")
    return fc


def _open_meteo(batch: list[tuple]) -> list[dict]:
    r = httpx.get("https://api.open-meteo.com/v1/forecast", timeout=20, params={
        "latitude": ",".join(f"{k[1]:.3f}" for k in batch),
        "longitude": ",".join(f"{k[0]:.3f}" for k in batch),
        "hourly": ",".join(HOURLY),
        "daily": "sunrise,sunset",
        "wind_speed_unit": "mph", "timezone": TZ.key, "forecast_days": 7,
    })
    r.raise_for_status()
    js = r.json()
    if isinstance(js, dict):
        js = [js]
    return [{**j, "source": "open-meteo"} for j in js]


def fetch(points: list[tuple[float, float]]) -> dict[tuple, dict]:
    """Hourly + daily forecast for each point, keyed by the rounded point."""
    keys = list(dict.fromkeys(_key(lon, lat) for lon, lat in points))
    now = time.time()
    with _lock:
        missing = [k for k in keys if k not in _cache or now - _cache[k][0] > CACHE_S]
    got: dict[tuple, dict] = {}
    if missing and apple.weatherkit_ready():
        def one(k):
            try:
                return k, _weatherkit(k)
            except Exception as e:  # fall back to Open-Meteo for this point
                log.warning("weatherkit %s: %s", k, e.__class__.__name__ if not isinstance(e, httpx.HTTPStatusError) else e.response.status_code)
                return k, None
        with ThreadPoolExecutor(max_workers=6) as pool:
            got = {k: fc for k, fc in pool.map(one, missing) if fc}
    rest = [k for k in missing if k not in got]
    for i in range(0, len(rest), 50):
        batch = rest[i:i + 50]
        got.update(zip(batch, _open_meteo(batch)))
    with _lock:
        for k, fc in got.items():
            _cache[k] = (now, fc)
        return {k: _cache[k][1] for k in keys}


def point(lon: float, lat: float, days: int = 3) -> dict:
    """One point's forecast for the app's wind strip and top-bar pill: the first `days` days."""
    fc = fetch([(lon, lat)])[_key(lon, lat)]
    n = days * 24
    return {"hourly": {k: v[:n] for k, v in fc["hourly"].items()},
            "daily": {k: v[:days] for k, v in fc.get("daily", {}).items()},
            "source": fc.get("source", "open-meteo")}


def hours(fc: dict, drone: str) -> list[dict]:
    """Each daylight hour with a go / meh / no verdict."""
    lim = LIMITS.get(drone, LIMITS["freestyle5"])
    h, d = fc["hourly"], fc["daily"]
    light = {s[:10]: (datetime.fromisoformat(s), datetime.fromisoformat(e)) for s, e in zip(d["sunrise"], d["sunset"])}
    out = []
    for i, t in enumerate(h["time"]):
        start = datetime.fromisoformat(t)
        day = light.get(t[:10])
        # an hour counts as daylight if most of it is between sunrise and sunset
        if not day or start + timedelta(minutes=30) < day[0] or start + timedelta(minutes=30) > day[1]:
            continue
        gust = h["wind_gusts_10m"][i] or 0
        wind = h["wind_speed_10m"][i] or 0
        rain = h["precipitation_probability"][i] or 0
        cls = ("no" if gust > lim["gust"] * 1.3 or rain > 60
               else "meh" if gust > lim["gust"] or wind > lim["wind"] or rain > RAIN_OK else "go")
        out.append({"t": start, "gust": gust, "wind": wind, "rain": rain, "cls": cls})
    return out


def windows(hrs: list[dict]) -> list[dict]:
    """Runs of consecutive good hours, at least MIN_HOURS long."""
    out, run = [], []
    for h in hrs + [None]:
        if h and h["cls"] == "go" and (not run or h["t"] - run[-1]["t"] == timedelta(hours=1)):
            run.append(h)
            continue
        if len(run) >= MIN_HOURS:
            out.append({
                "start": run[0]["t"], "end": run[-1]["t"] + timedelta(hours=1), "hours": len(run),
                "gust": round(max(x["gust"] for x in run)), "wind": round(max(x["wind"] for x in run)),
                "rain": max(x["rain"] for x in run),
            })
        run = [h] if h and h["cls"] == "go" else []
    return out


def week(spots: list[dict], drone: str, now: datetime | None = None) -> dict:
    """Best window per day across the spots, and the next one coming up.

    spots: [{id, title, lon, lat}]. Returns days (today + 6) with the best window and which
    spots are good in it, the next window, and an hour-by-hour strip per day for the best spot.
    """
    now = now or datetime.now(TZ).replace(tzinfo=None)
    spots = spots[:MAX_POINTS]
    fcs = fetch([(s["lon"], s["lat"]) for s in spots])
    per_spot = []
    for s in spots:
        hrs = hours(fcs[_key(s["lon"], s["lat"])], drone)
        hrs = [h for h in hrs if h["t"] + timedelta(hours=1) > now]
        per_spot.append((s, hrs, windows(hrs)))

    days = []
    for n in range(7):
        date = (now + timedelta(days=n)).date()
        best, good_spots = None, []
        for s, _, wins in per_spot:
            ws = [w for w in wins if w["start"].date() == date]
            if not ws:
                continue
            w = max(ws, key=lambda w: (w["hours"], -w["gust"]))
            good_spots.append({"id": s["id"], "title": s["title"], "drone": s.get("drone"), "hours": w["hours"], "gust": w["gust"]})
            if not best or (w["hours"], -w["gust"]) > (best["hours"], -best["gust"]):
                best = w
        good_spots.sort(key=lambda g: (-g["hours"], g["gust"]))
        # hourly strip from the first spot (they share weather closely within a region)
        strip = [{"h": h["t"].hour, "cls": h["cls"], "gust": round(h["gust"]), "rain": h["rain"]}
                 for h in (per_spot[0][1] if per_spot else []) if h["t"].date() == date]
        days.append({
            "date": date.isoformat(),
            "best": _fmt(best) if best else None,
            "spots": good_spots[:8],
            "n_spots": len(good_spots),
            "strip": strip,
        })
    upcoming = [(w, s) for s, _, wins in per_spot for w in wins]
    upcoming.sort(key=lambda ws: (ws[0]["start"], -ws[0]["hours"]))
    nxt = None
    if upcoming:
        w0 = upcoming[0][0]
        same = [s for w, s in upcoming if w["start"] == w0["start"]]
        nxt = {**_fmt(w0), "spots": [{"id": s["id"], "title": s["title"], "drone": s.get("drone")} for s in same[:5]], "n_spots": len(same)}
    return {"drone": drone, "limits": LIMITS.get(drone, LIMITS["freestyle5"]), "days": days, "next": nxt,
            "spots": len(spots), "updated": now.isoformat(timespec="minutes")}


def _fmt(w: dict) -> dict:
    return {**w, "start": w["start"].isoformat(timespec="minutes"), "end": w["end"].isoformat(timespec="minutes")}
