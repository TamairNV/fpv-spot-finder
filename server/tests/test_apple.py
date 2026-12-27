import base64
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cryptography.hazmat.primitives import hashes, serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature  # noqa: E402

from spotter_api import apple, forecast  # noqa: E402


def _pem():
    k = ec.generate_private_key(ec.SECP256R1())
    pem = k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    return k, pem


def _part(tok, i):
    s = tok.split(".")[i]
    return json.loads(base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)))


def _verify(tok, pub):
    head, body, sig = tok.split(".")
    raw = base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4))
    assert len(raw) == 64
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    pub.verify(der, f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))  # raises if wrong


def test_key_pasted_any_way():
    k, pem = _pem()
    body = "".join(pem.strip().splitlines()[1:-1])
    for text in (pem, pem.replace("\n", "\\n"), body):
        tok = apple.sign({"kid": "K"}, {"x": 1}, apple.load_key(text))
        _verify(tok, k.public_key())


def test_weatherkit_token(monkeypatch):
    k, pem = _pem()
    apple._tokens.clear()
    for n, v in {"APPLE_TEAM_ID": "TEAM123456", "WEATHERKIT_KEY_ID": "KEY1234567",
                 "WEATHERKIT_SERVICE_ID": "uk.example.weather", "WEATHERKIT_PRIVATE_KEY": pem}.items():
        monkeypatch.setenv(n, v)
    assert apple.weatherkit_ready()
    tok = apple.weatherkit_token()
    _verify(tok, k.public_key())
    assert _part(tok, 0) == {"alg": "ES256", "kid": "KEY1234567", "id": "TEAM123456.uk.example.weather"}
    p = _part(tok, 1)
    assert p["iss"] == "TEAM123456" and p["sub"] == "uk.example.weather" and p["exp"] > p["iat"]
    assert apple.weatherkit_token() == tok  # cached


def test_mapkit_token(monkeypatch):
    k, pem = _pem()
    apple._tokens.clear()
    monkeypatch.delenv("MAPKIT_JS_TOKEN", raising=False)
    for n, v in {"APPLE_TEAM_ID": "TEAM123456", "MAPKIT_KEY_ID": "MKEY123456", "MAPKIT_PRIVATE_KEY": pem}.items():
        monkeypatch.setenv(n, v)
    assert apple.mapkit_ready()
    ours = apple.mapkit_token("https://spotter.tamairnv.co.uk")
    _verify(ours, k.public_key())
    assert _part(ours, 1)["origin"] == "https://spotter.tamairnv.co.uk"
    assert "origin" not in _part(apple.mapkit_token("https://evil.example"), 1)
    monkeypatch.setenv("MAPKIT_JS_TOKEN", "console-token")
    assert apple.mapkit_token(None) == "console-token"


def test_weatherkit_to_open_meteo_shape():
    js = {
        "forecastHourly": {"hours": [
            {"forecastStart": "2026-12-13T09:00:00Z", "windSpeed": 16.09344, "windGust": 32.18688, "windDirection": 250,
             "precipitationChance": 0.35, "precipitationAmount": 0.4},
            {"forecastStart": "2026-07-01T09:00:00Z", "windSpeed": 0, "windGust": None, "windDirection": 10,
             "precipitationChance": 0, "precipitationAmount": 0},
        ]},
        "forecastDaily": {"days": [{"sunrise": "2026-12-13T08:20:00Z", "sunset": "2026-12-13T15:30:00Z"}]},
    }
    fc = forecast.from_weatherkit(js)
    h = fc["hourly"]
    assert h["time"] == ["2026-12-13T09:00", "2026-07-01T10:00"]  # UK time (BST in summer)
    assert h["wind_speed_10m"][0] == 10.0 and h["wind_gusts_10m"][0] == 20.0  # km/h -> mph
    assert h["wind_gusts_10m"][1] is None
    assert h["precipitation_probability"] == [35, 0]
    assert fc["daily"] == {"sunrise": ["2026-12-13T08:20"], "sunset": ["2026-12-13T15:30"]}
    assert fc["source"] == "weatherkit"
    # and the forecast code reads it
    hrs = forecast.hours({"hourly": {**h, "time": ["2026-12-13T09:00", "2026-12-13T10:00"]}, "daily": fc["daily"]}, "freestyle5")
    assert [x["cls"] for x in hrs] == ["meh", "go"]


def test_fetch_falls_back_to_open_meteo(monkeypatch):
    forecast._cache.clear()
    monkeypatch.setattr(apple, "weatherkit_ready", lambda: True)

    def boom(k):
        raise RuntimeError("down")
    monkeypatch.setattr(forecast, "_weatherkit", boom)
    monkeypatch.setattr(forecast, "_open_meteo", lambda batch: [{"hourly": {"time": []}, "daily": {}, "source": "open-meteo"} for _ in batch])
    out = forecast.fetch([(-1.6, 54.97)])
    assert next(iter(out.values()))["source"] == "open-meteo"
    forecast._cache.clear()


def test_locked_console_token_only_for_its_site(monkeypatch):
    import base64, json
    body = base64.urlsafe_b64encode(json.dumps({"iss": "T", "iat": 1, "origin": "spotter.example.org"}).encode()).decode().rstrip("=")
    tok = f"eyJhbGciOiJFUzI1NiJ9.{body}.sig"
    monkeypatch.setenv("MAPKIT_JS_TOKEN", tok)
    assert apple.mapkit_token("https://spotter.example.org") == tok
    assert apple.mapkit_token("https://Spotter.Example.org:443") == tok
    assert apple.mapkit_token("http://127.0.0.1:8099") == ""        # MapKit would refuse it there
    assert apple.mapkit_token("https://evil.example.org") == ""
    assert apple.mapkit_token("") == tok                           # can't tell: hand it out
    monkeypatch.setenv("MAPKIT_JS_TOKEN", "not-a-jwt")             # no readable lock: hand it out
    assert apple.mapkit_token("http://127.0.0.1:8099") == "not-a-jwt"
