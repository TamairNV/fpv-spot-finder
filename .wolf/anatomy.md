# anatomy.md

> Auto-maintained by OpenWolf. Last scanned: 2026-12-13T16:14:25.182Z
> Files: 528 tracked | Anatomy hits: 0 | Misses: 0

> Project structure index. Auto-maintained by OpenWolf hooks and daemon.
> Run `openwolf scan` to generate, or wait for the first Claude Code session.
> Status: Pending initial scan

## ./

- `.dockerignore` — Docker ignore rules (~37 tok)
- `.gitignore` — Git ignore rules (~110 tok)
- `AGENT.md` — FPV Spotter (prod): AGENT.md (~2855 tok)
- `AGENTS.md` — OpenWolf (~75 tok)
- `CLAUDE.md` — OpenWolf (~102 tok)
- `GEMINI.md` — OpenWolf (~75 tok)
- `pyproject.toml` — Python project configuration (~210 tok)
- `README.md` — Project documentation (~6560 tok)

## .github/workflows/

- `ci.yml` — Tests and the web build on every pull request and push to main, so a change that breaks either shows on (~312 tok)

## config/

- `app.toml` — Which regions the app lists (web/public/data/regions.json, rewritten by every `score` or by (~113 tok)
- `known_spots.toml` — Real places people fly (or that are obviously worth a look), used to check the scorer. (~3837 tok)
- `reference_bandos.toml` — Known big bandos in Germany (NRW, from Tamair, 24 Oct 2026), kept as a yardstick for what a real (~946 tok)
- `regions_grid.toml` — Hand-made regions live in regions.toml; edit those, not this. (~4134 tok)
- `regions.toml` — Regions are boxes on the British National Grid (EPSG:27700), in metres. (~405 tok)
- `score_scale.json` (~34 tok)
- `seed_styles.json` (~170 tok)
- `seeds.toml` — Spots you already like. The scorer looks for places whose height and map (~313 tok)

## config/ratings/

- `.gitkeep` (~0 tok)

## deploy/

- `autodeploy.sh` — Rebuild and restart if the deploy branch has moved on GitHub. Meant for cron every few minutes; (~267 tok)
- `docker-compose.yml` — Docker Compose services (~376 tok)
- `Dockerfile.web` — The app, built and served by nginx, which also passes /api/ to the server container. (~101 tok)
- `env.example` — deploy/.env on the server (not in git; chmod 600). docker compose reads it for the API. (~186 tok)
- `nginx.conf` — Nginx configuration (~1267 tok)
- `update.sh` — Pull the deploy branch and rebuild now. (~28 tok)

## docs/superpowers/plans/

- `2026-11-29-signal-planner.md` — Signal planner, smooth Watch line, sim removal: Implementation Plan (~2613 tok)
- `2026-12-12-stand-build-myspots.md` — Where to stand, Build a spot, My spots: Implementation Plan (~3625 tok)

## docs/superpowers/specs/

- `2026-11-29-signal-planner-design.md` — Signal planner, smoother Watch line, sim removed (design) (~1606 tok)
- `2026-12-12-stand-build-myspots-design.md` — Where to stand, Build a spot, My spots: design (~2737 tok)

## server/

- `Dockerfile` — Docker container definition (~254 tok)
- `requirements.txt` — Python dependencies (~42 tok)

## server/sitestats/

- `__init__.py` — site-stats: a drop-in, admin-only traffic and security stats page for a FastAPI app. (~3808 tok)

## server/sitestats/static/

- `dashboard.js` — site-stats dashboard: renderStats(element, { fetchJson, title }) draws the admin stats page into (~3130 tok)

## server/spotter_api/

- `__init__.py` (~0 tok)
- `apple.py` — Apple developer services: WeatherKit (weather) and MapKit JS (Look Around street imagery). (~1236 tok)
- `db.py` — SQLite storage: profiles and accounts, synced items (ratings, notes, flights, saved spots, your own (~6636 tok)
- `forecast.py` — Flying forecast: the week's calm, dry daylight windows at the spots you like. (~1829 tok)
- `mail.py` — Account emails (confirm your address, passwordless 6-digit codes, password resets). (~2717 tok)
- `main.py` — The spot finder's server side: sync between devices, a flight log with photos, the flying (~10368 tok)
- `models.py` — 3D models made on request: the pipeline pre-makes previews only for each profile's best spots, (~648 tok)
- `oauth.py` — Sign in with Apple / Google for Spotter's own accounts (not Authentik). (~2136 tok)
- `ogcard.py` — Share-preview images (1200x630 PNG) for /s/<region>/<profile>/<id> links. (~2175 tok)
- `photos.py` — Flight photos: re-encoded as JPEG with the EXIF dropped (phone photos carry GPS), plus a thumbnail. (~304 tok)
- `push.py` — Web push: "good flying tomorrow" the evening before, at most once a day per device. (~488 tok)
- `rerank.py` — Re-rank a whole region with your 👍 / 👎: the pipeline's scorer, run on the server. (~2029 tok)
- `turnstile.py` — Cloudflare Turnstile: a free, usually invisible check that a person, not a script, is making an (~239 tok)

## server/tests/

- `test_api.py` — Tests: sync_last_write_wins_and_link, bad_key_and_region, photo_upload_strips_exif, forecast_windows + 6 more (~3611 tok)

## spotfinder/

- `__init__.py` (~0 tok)
- `__main__.py` (~9 tok)
- `bandos.py` — Bandos: derelict buildings and structures you can fly round and through, still standing. (~4356 tok)
- `basemap.py` — A light basemap the app can draw with no tile server (static vector tiles next to the app). (~2742 tok)
- `buildings3d.py` — 3D buildings for the map: every footprint with its height from the EA LiDAR. (~2408 tok)
- `cli.py` — Command line: `python -m spotfinder run --region newcastle` (or `--region durham,leeds`, or `--region all`). (~1836 tok)
- `config.py` — Regions, seed spots and on-disk paths. (~1065 tok)
- `context.py` — Context around each 50 m cell: terrain shape, water, bridges, bandos, hazards, busyness. (~5458 tok)
- `derived.py` — Features worked out from the per-cell grids at scoring time (fast, so they're easy to tune): (~1285 tok)
- `evaluate.py` — Grade the scorer against real spots (config/known_spots.toml): `python -m spotfinder eval`. (~2354 tok)
- `export.py` — Write everything the web app reads: spots, heatmaps, legal layers, 3D previews. (~22308 tok)
- `features.py` — Turn 1 m heights into the things an FPV pilot actually looks for. (~5206 tok)
- `grid.py` — Tile a whole country into 40 x 40 km regions (config/regions_grid.toml). (~1119 tok)
- `heights.py` — Read 1 m height tiles: EA LiDAR where we have it, tree-height model + building guesses elsewhere. (~1245 tok)
- `legal.py` — Where each drone may legally fly, on a 5 m grid. (~4359 tok)
- `lines.py` — Flyable lines: what makes a spot fun is a run you can chain together, not how many trees it has. (~5611 tok)
- `parks.py` — Public parks and commons. The ranking alone favours woods and riversides out of town, so every park (~1002 tok)
- `pipeline.py` — End-to-end run for one region: data -> features -> scores -> spots -> web files. (~3784 tok)
- `queue.py` — Work through many regions unattended, resumably. (~1535 tok)
- `rasterize.py` — Burn Overture vectors onto the region's 1 m grid (buildings, water, roads, paths). (~3906 tok)
- `scoring.py` — Score every 50 m cell for each drone profile, then pick the best spots. (~5910 tok)
- `shots.py` — Shots for the 5" cine: a way to film what a spot is named after. A lighthouse, castle, monument, ruin or (~2279 tok)

## spotfinder/sources/

- `__init__.py` (~0 tok)
- `airspace.py` — UK drone restriction zones from the NATS digital datasets. (~1216 tok)
- `canopy.py` — 1 m tree canopy heights from Meta / WRI's global canopy height map. (~1248 tok)
- `lidar_wcs.py` — EA LiDAR straight from the Environment Agency's Web Coverage Service. (~3200 tok)
- `osm.py` — Raw OpenStreetMap features from Geofabrik extracts. (~3130 tok)
- `overture.py` — Overture Maps layers (OSM-derived land use, water, roads and paths, buildings, places). (~1324 tok)
- `terrain.py` — Bare-earth terrain from the public AWS Terrain Tiles. (~1147 tok)

## tests/

- `test_core.py` — Fast checks on the bits that are easy to get subtly wrong. No network, no big data. (~12550 tok)
- `test_known_spots.py` — Tests: known_spots_are_sane, report_counts_statuses, bando_checks_are_sane (~335 tok)

## web/

- `index.html` — FPV Spot Finder UK — 1m LiDAR Drone Spots &amp; 3D Map (~4120 tok)
- `package.json` — Node.js package manifest (~157 tok)
- `vite.config.js` — Vite build configuration (~172 tok)

## web/public/

- `llms.txt` — FPV Spot Finder UK (~691 tok)
- `manifest.webmanifest` (~120 tok)
- `robots.txt` — Allow search engines and AI search crawlers; keep private/API routes unindexed (~48 tok)
- `sitemap.xml` (~5625 tok)
- `sw.js` — Offline support & multi-layer tile/data caching: (~1656 tok)

## web/public/data/

- `national_bandos.json` (~34607 tok)
- `national_cine5.json` (~120530 tok)
- `national_cine85.json` (~127041 tok)
- `national_freestyle5.json` (~124768 tok)
- `regions.json` (~4672 tok)

## web/public/data/durham/

- `bandos.geojson` (~704 tok)
- `dots_cine5.json` (~3682 tok)
- `dots_cine85.json` (~3000 tok)
- `dots_freestyle5.json` (~3086 tok)
- `meta.json` — Declares mark (~2569 tok)
- `offline.json` (~956 tok)
- `places.json` (~4676 tok)
- `spot_details_cine5.json` (~189060 tok)
- `spot_details_cine85.json` (~195651 tok)
- `spot_details_freestyle5.json` (~234597 tok)
- `spots_cine5.geojson` (~146760 tok)
- `spots_cine5.gpx` (~34268 tok)
- `spots_cine85.geojson` (~148365 tok)
- `spots_cine85.gpx` (~27393 tok)
- `spots_freestyle5.geojson` (~143863 tok)
- `spots_freestyle5.gpx` (~31286 tok)
- `zones.geojson` (~3051 tok)

## web/public/data/durham/tiles/10/506/

- `324.pbf` (~1240 tok)
- `325.pbf` (~1191 tok)
- `326.pbf` (~284 tok)

## web/public/data/durham/tiles/10/507/

- `324.pbf` (~7582 tok)
- `325.pbf` (~7395 tok)
- `326.pbf` (~1376 tok)

## web/public/data/durham/tiles/10/508/

- `324.pbf` (~2121 tok)
- `325.pbf` (~5255 tok)
- `326.pbf` (~3595 tok)

## web/public/data/durham/tiles/11/1013/

- `648.pbf` (~543 tok)
- `649.pbf` (~2039 tok)
- `650.pbf` (~1421 tok)
- `651.pbf` (~1215 tok)
- `652.pbf` (~527 tok)

## web/public/data/durham/tiles/11/1014/

- `648.pbf` (~1344 tok)
- `649.pbf` (~5036 tok)
- `650.pbf` (~4470 tok)
- `651.pbf` (~3449 tok)
- `652.pbf` (~906 tok)

## web/public/data/durham/tiles/11/1015/

- `648.pbf` (~1882 tok)
- `649.pbf` (~6141 tok)
- `650.pbf` (~4060 tok)
- `651.pbf` (~2421 tok)
- `652.pbf` (~1436 tok)

## web/public/data/durham/tiles/11/1016/

- `648.pbf` (~682 tok)
- `649.pbf` (~2544 tok)
- `650.pbf` (~3040 tok)
- `651.pbf` (~4579 tok)
- `652.pbf` (~4593 tok)

## web/public/data/durham/tiles/11/1017/

- `648.pbf` (~14 tok)
- `649.pbf` (~14 tok)
- `650.pbf` (~343 tok)
- `651.pbf` (~698 tok)
- `652.pbf` (~310 tok)

## web/public/data/durham/tiles/12/2026/

- `1297.pbf` (~245 tok)
- `1298.pbf` (~460 tok)
- `1299.pbf` (~133 tok)
- `1300.pbf` (~79 tok)
- `1301.pbf` (~270 tok)
- `1302.pbf` (~115 tok)
- `1303.pbf` (~119 tok)
- `1304.pbf` (~163 tok)

## web/public/data/durham/tiles/12/2027/

- `1297.pbf` (~1140 tok)
- `1298.pbf` (~3312 tok)
- `1299.pbf` (~1328 tok)
- `1300.pbf` (~1334 tok)
- `1301.pbf` (~1873 tok)
- `1302.pbf` (~1375 tok)
- `1303.pbf` (~1454 tok)
- `1304.pbf` (~1071 tok)

## web/public/data/durham/tiles/12/2028/

- `1297.pbf` (~1562 tok)
- `1298.pbf` (~3305 tok)
- `1299.pbf` (~1692 tok)
- `1300.pbf` (~2033 tok)
- `1301.pbf` (~2648 tok)
- `1302.pbf` (~2947 tok)
- `1303.pbf` (~608 tok)
- `1304.pbf` (~1014 tok)

## web/public/data/durham/tiles/12/2029/

- `1297.pbf` (~1399 tok)
- `1298.pbf` (~3301 tok)
- `1299.pbf` (~3442 tok)
- `1300.pbf` (~3644 tok)
- `1301.pbf` (~2162 tok)
- `1302.pbf` (~2951 tok)
- `1303.pbf` (~1361 tok)
- `1304.pbf` (~1098 tok)

## web/public/data/durham/tiles/12/2030/

- `1297.pbf` (~2368 tok)
- `1298.pbf` (~4554 tok)
- `1299.pbf` (~4229 tok)
- `1300.pbf` (~3504 tok)
- `1301.pbf` (~2386 tok)
- `1302.pbf` (~1884 tok)
- `1303.pbf` (~1357 tok)
- `1304.pbf` (~2184 tok)

## web/public/data/durham/tiles/12/2031/

- `1297.pbf` (~1102 tok)
- `1298.pbf` (~3012 tok)
- `1299.pbf` (~1805 tok)
- `1300.pbf` (~1939 tok)
- `1301.pbf` (~1479 tok)
- `1302.pbf` (~1560 tok)
- `1303.pbf` (~608 tok)
- `1304.pbf` (~531 tok)

## web/public/data/durham/tiles/12/2032/

- `1297.pbf` (~943 tok)
- `1298.pbf` (~2958 tok)
- `1299.pbf` (~2069 tok)
- `1300.pbf` (~2834 tok)
- `1301.pbf` (~1018 tok)
- `1302.pbf` (~1538 tok)
- `1303.pbf` (~1693 tok)
- `1304.pbf` (~2959 tok)

## web/public/data/durham/tiles/12/2033/

- `1297.pbf` (~14 tok)
- `1298.pbf` (~15 tok)
- `1299.pbf` (~224 tok)
- `1300.pbf` (~1228 tok)
- `1301.pbf` (~1768 tok)
- `1302.pbf` (~1486 tok)
- `1303.pbf` (~3790 tok)
- `1304.pbf` (~5319 tok)

## web/public/data/durham/tiles/12/2034/

- `1297.pbf` (~14 tok)
- `1298.pbf` (~14 tok)
- `1299.pbf` (~14 tok)
- `1300.pbf` (~15 tok)
- `1301.pbf` (~473 tok)
- `1302.pbf` (~395 tok)
- `1303.pbf` (~791 tok)
- `1304.pbf` (~486 tok)

## web/public/data/durham/tiles/8/126/

- `81.pbf` (~5221 tok)

## web/public/data/durham/tiles/8/127/

- `81.pbf` (~4579 tok)

## web/public/data/durham/tiles/9/253/

- `162.pbf` (~7251 tok)
- `163.pbf` (~819 tok)

## web/public/data/durham/tiles/9/254/

- `162.pbf` (~4018 tok)
- `163.pbf` (~2490 tok)

## web/public/data/gnt40/

- `bandos.geojson` (~67 tok)
- `dots_cine5.json` (~4270 tok)
- `dots_cine85.json` (~4332 tok)
- `dots_freestyle5.json` (~4311 tok)
- `meta.json` — Declares mark (~2568 tok)
- `offline.json` (~956 tok)
- `places.json` (~1 tok)
- `spot_details_cine5.json` (~68927 tok)
- `spot_details_cine85.json` (~100309 tok)
- `spot_details_freestyle5.json` (~147471 tok)
- `spots_cine5.geojson` (~109469 tok)
- `spots_cine5.gpx` (~24124 tok)
- `spots_cine85.geojson` (~109552 tok)
- `spots_cine85.gpx` (~20451 tok)
- `spots_freestyle5.geojson` (~115876 tok)
- `spots_freestyle5.gpx` (~23907 tok)
- `zones.geojson` (~646 tok)

## web/public/data/gnt40/tiles/10/502/

- `321.pbf` (~235 tok)
- `322.pbf` (~272 tok)
- `323.pbf` (~26 tok)

## web/public/data/gnt40/tiles/10/503/

- `321.pbf` (~1681 tok)
- `322.pbf` (~1703 tok)
- `323.pbf` (~410 tok)

## web/public/data/gnt40/tiles/10/504/

- `321.pbf` (~2778 tok)
- `322.pbf` (~3438 tok)
- `323.pbf` (~814 tok)

## web/public/data/gnt40/tiles/11/1005/

- `642.pbf` (~178 tok)
- `643.pbf` (~247 tok)
- `644.pbf` (~198 tok)
- `645.pbf` (~296 tok)
- `646.pbf` (~28 tok)

## web/public/data/gnt40/tiles/11/1006/

- `642.pbf` (~399 tok)
- `643.pbf` (~929 tok)
- `644.pbf` (~779 tok)
- `645.pbf` (~1167 tok)
- `646.pbf` (~562 tok)

## web/public/data/gnt40/tiles/11/1007/

- `642.pbf` (~980 tok)
- `643.pbf` (~1697 tok)
- `644.pbf` (~1036 tok)
- `645.pbf` (~750 tok)
- `646.pbf` (~440 tok)

## web/public/data/gnt40/tiles/11/1008/

- `642.pbf` (~1522 tok)
- `643.pbf` (~3868 tok)
- `644.pbf` (~2001 tok)
- `645.pbf` (~1988 tok)
- `646.pbf` (~528 tok)

## web/public/data/gnt40/tiles/11/1009/

- `642.pbf` (~1246 tok)
- `643.pbf` (~1963 tok)
- `644.pbf` (~994 tok)
- `645.pbf` (~2004 tok)
- `646.pbf` (~884 tok)

## web/public/data/gnt40/tiles/12/2011/

- `1285.pbf` (~362 tok)
- `1286.pbf` (~332 tok)
- `1287.pbf` (~131 tok)
- `1288.pbf` (~166 tok)
- `1289.pbf` (~277 tok)
- `1290.pbf` (~384 tok)
- `1291.pbf` (~234 tok)
- `1292.pbf` (~34 tok)

## web/public/data/gnt40/tiles/12/2012/

- `1285.pbf` (~378 tok)
- `1286.pbf` (~1339 tok)
- `1287.pbf` (~420 tok)
- `1288.pbf` (~256 tok)
- `1289.pbf` (~102 tok)
- `1290.pbf` (~167 tok)
- `1291.pbf` (~813 tok)
- `1292.pbf` (~369 tok)

## web/public/data/gnt40/tiles/12/2013/

- `1285.pbf` (~383 tok)
- `1286.pbf` (~370 tok)
- `1287.pbf` (~347 tok)
- `1288.pbf` (~887 tok)
- `1289.pbf` (~439 tok)
- `1290.pbf` (~609 tok)
- `1291.pbf` (~1145 tok)
- `1292.pbf` (~914 tok)

## web/public/data/gnt40/tiles/12/2014/

- `1285.pbf` (~730 tok)
- `1286.pbf` (~500 tok)
- `1287.pbf` (~943 tok)
- `1288.pbf` (~660 tok)
- `1289.pbf` (~556 tok)
- `1290.pbf` (~623 tok)
- `1291.pbf` (~784 tok)
- `1292.pbf` (~479 tok)

## web/public/data/gnt40/tiles/12/2015/

- `1285.pbf` (~1646 tok)
- `1286.pbf` (~935 tok)
- `1287.pbf` (~1426 tok)
- `1288.pbf` (~1117 tok)
- `1289.pbf` (~279 tok)
- `1290.pbf` (~498 tok)
- `1291.pbf` (~394 tok)
- `1292.pbf` (~532 tok)

## web/public/data/gnt40/tiles/12/2016/

- `1285.pbf` (~2528 tok)
- `1286.pbf` (~3309 tok)
- `1287.pbf` (~2798 tok)
- `1288.pbf` (~1247 tok)
- `1289.pbf` (~710 tok)
- `1290.pbf` (~1160 tok)
- `1291.pbf` (~1337 tok)
- `1292.pbf` (~481 tok)

## web/public/data/gnt40/tiles/12/2017/

- `1285.pbf` (~2109 tok)
- `1286.pbf` (~3541 tok)
- `1287.pbf` (~1911 tok)
- `1288.pbf` (~1391 tok)
- `1289.pbf` (~755 tok)
- `1290.pbf` (~961 tok)
- `1291.pbf` (~950 tok)
- `1292.pbf` (~589 tok)

## web/public/data/gnt40/tiles/12/2018/

- `1285.pbf` (~3666 tok)
- `1286.pbf` (~4047 tok)
- `1287.pbf` (~1975 tok)
- `1288.pbf` (~1203 tok)
- `1289.pbf` (~807 tok)
- `1290.pbf` (~1767 tok)
- `1291.pbf` (~2093 tok)
- `1292.pbf` (~1492 tok)

## web/public/data/gnt40/tiles/12/2019/

- `1285.pbf` (~309 tok)
- `1286.pbf` (~337 tok)
- `1287.pbf` (~146 tok)
- `1288.pbf` (~163 tok)
- `1289.pbf` (~62 tok)
- `1290.pbf` (~80 tok)
- `1291.pbf` (~281 tok)
- `1292.pbf` (~172 tok)

## web/public/data/gnt40/tiles/8/125/

- `80.pbf` (~766 tok)

## web/public/data/gnt40/tiles/8/126/

- `80.pbf` (~891 tok)

## web/public/data/gnt40/tiles/9/251/

- `160.pbf` (~824 tok)
- `161.pbf` (~948 tok)

## web/public/data/gnt40/tiles/9/252/

- `160.pbf` (~758 tok)
- `161.pbf` (~1618 tok)

## web/public/data/gnt80/

- `bandos.geojson` (~1426 tok)
- `dots_cine5.json` (~3804 tok)
- `dots_cine85.json` (~3945 tok)
- `dots_freestyle5.json` (~3705 tok)
- `meta.json` — Declares mark (~2566 tok)
- `offline.json` (~949 tok)
- `places.json` (~653 tok)
- `spot_details_cine5.json` (~71775 tok)
- `spot_details_cine85.json` (~106918 tok)
- `spot_details_freestyle5.json` (~148934 tok)
- `spots_cine5.geojson` (~111286 tok)
- `spots_cine5.gpx` (~25485 tok)
- `spots_cine85.geojson` (~110757 tok)
- `spots_cine85.gpx` (~21355 tok)
- `spots_freestyle5.geojson` (~116906 tok)
- `spots_freestyle5.gpx` (~24580 tok)
- `zones.geojson` (~1445 tok)

## web/public/data/gnt80/tiles/10/504/

- `321.pbf` (~1559 tok)
- `322.pbf` (~1821 tok)
- `323.pbf` (~440 tok)

## web/public/data/gnt80/tiles/10/505/

- `321.pbf` (~1912 tok)
- `322.pbf` (~3952 tok)
- `323.pbf` (~495 tok)

## web/public/data/gnt80/tiles/10/506/

- `321.pbf` (~858 tok)
- `322.pbf` (~2719 tok)
- `323.pbf` (~256 tok)

## web/public/data/gnt80/tiles/11/1009/

- `642.pbf` (~1492 tok)
- `643.pbf` (~2746 tok)
- `644.pbf` (~1304 tok)
- `645.pbf` (~1986 tok)
- `646.pbf` (~924 tok)

## web/public/data/gnt80/tiles/11/1010/

- `642.pbf` (~1146 tok)
- `643.pbf` (~1568 tok)
- `644.pbf` (~3161 tok)
- `645.pbf` (~2503 tok)
- `646.pbf` (~842 tok)

## web/public/data/gnt80/tiles/11/1011/

- `642.pbf` (~347 tok)
- `643.pbf` (~1536 tok)
- `644.pbf` (~964 tok)
- `645.pbf` (~1475 tok)
- `646.pbf` (~477 tok)

## web/public/data/gnt80/tiles/11/1012/

- `642.pbf` (~1084 tok)
- `643.pbf` (~1311 tok)
- `644.pbf` (~2606 tok)
- `645.pbf` (~3038 tok)
- `646.pbf` (~636 tok)

## web/public/data/gnt80/tiles/11/1013/

- `642.pbf` (~265 tok)
- `643.pbf` (~388 tok)
- `644.pbf` (~429 tok)
- `645.pbf` (~336 tok)
- `646.pbf` (~111 tok)

## web/public/data/gnt80/tiles/12/2018/

- `1285.pbf` (~974 tok)
- `1286.pbf` (~1466 tok)
- `1287.pbf` (~283 tok)
- `1288.pbf` (~391 tok)
- `1289.pbf` (~96 tok)
- `1290.pbf` (~186 tok)
- `1291.pbf` (~343 tok)
- `1292.pbf` (~206 tok)

## web/public/data/gnt80/tiles/12/2019/

- `1285.pbf` (~3495 tok)
- `1286.pbf` (~3212 tok)
- `1287.pbf` (~2747 tok)
- `1288.pbf` (~2213 tok)
- `1289.pbf` (~384 tok)
- `1290.pbf` (~791 tok)
- `1291.pbf` (~2753 tok)
- `1292.pbf` (~1642 tok)

## web/public/data/gnt80/tiles/12/2020/

- `1285.pbf` (~1292 tok)
- `1286.pbf` (~1565 tok)
- `1287.pbf` (~1316 tok)
- `1288.pbf` (~1747 tok)
- `1289.pbf` (~2648 tok)
- `1290.pbf` (~568 tok)
- `1291.pbf` (~2072 tok)
- `1292.pbf` (~1014 tok)

## web/public/data/gnt80/tiles/12/2021/

- `1285.pbf` (~1896 tok)
- `1286.pbf` (~895 tok)
- `1287.pbf` (~252 tok)
- `1288.pbf` (~556 tok)
- `1289.pbf` (~2339 tok)
- `1290.pbf` (~1175 tok)
- `1291.pbf` (~935 tok)
- `1292.pbf` (~1055 tok)

## web/public/data/gnt80/tiles/12/2022/

- `1285.pbf` (~441 tok)
- `1286.pbf` (~639 tok)
- `1287.pbf` (~533 tok)
- `1288.pbf` (~198 tok)
- `1289.pbf` (~727 tok)
- `1290.pbf` (~1167 tok)
- `1291.pbf` (~211 tok)
- `1292.pbf` (~273 tok)

## web/public/data/gnt80/tiles/12/2023/

- `1285.pbf` (~238 tok)
- `1286.pbf` (~171 tok)
- `1287.pbf` (~2235 tok)
- `1288.pbf` (~851 tok)
- `1289.pbf` (~432 tok)
- `1290.pbf` (~1212 tok)
- `1291.pbf` (~1516 tok)
- `1292.pbf` (~1003 tok)

## web/public/data/gnt80/tiles/12/2024/

- `1285.pbf` (~683 tok)
- `1286.pbf` (~517 tok)
- `1287.pbf` (~454 tok)
- `1288.pbf` (~1229 tok)
- `1289.pbf` (~1705 tok)
- `1290.pbf` (~1902 tok)
- `1291.pbf` (~1086 tok)
- `1292.pbf` (~606 tok)

## web/public/data/gnt80/tiles/12/2025/

- `1285.pbf` (~2402 tok)
- `1286.pbf` (~1266 tok)
- `1287.pbf` (~912 tok)
- `1288.pbf` (~1125 tok)
- `1289.pbf` (~2698 tok)
- `1290.pbf` (~2448 tok)
- `1291.pbf` (~1415 tok)
- `1292.pbf` (~745 tok)

## web/public/data/gnt80/tiles/12/2026/

- `1285.pbf` (~683 tok)
- `1286.pbf` (~633 tok)
- `1287.pbf` (~713 tok)
- `1288.pbf` (~253 tok)
- `1289.pbf` (~636 tok)
- `1290.pbf` (~397 tok)
- `1291.pbf` (~381 tok)
- `1292.pbf` (~182 tok)

## web/public/data/gnt80/tiles/8/126/

- `80.pbf` (~847 tok)

## web/public/data/gnt80/tiles/9/252/

- `160.pbf` (~933 tok)
- `161.pbf` (~2154 tok)

## web/public/data/gnt80/tiles/9/253/

- `160.pbf` (~186 tok)
- `161.pbf` (~693 tok)

## web/public/data/gnt84/

- `bandos.geojson` (~247 tok)
- `dots_cine5.json` (~4194 tok)
- `dots_cine85.json` (~4295 tok)
- `dots_freestyle5.json` (~4304 tok)
- `meta.json` — Declares mark (~2564 tok)
- `offline.json` (~1015 tok)
- `places.json` (~1654 tok)
- `spot_details_cine5.json` (~89782 tok)
- `spot_details_cine85.json` (~124845 tok)
- `spot_details_freestyle5.json` (~187348 tok)
- `spots_cine5.geojson` (~111258 tok)
- `spots_cine5.gpx` (~25184 tok)
- `spots_cine85.geojson` (~111472 tok)
- `spots_cine85.gpx` (~21336 tok)
- `spots_freestyle5.geojson` (~118668 tok)
- `spots_freestyle5.gpx` (~25506 tok)
- `zones.geojson` (~12 tok)

## web/public/data/gnt84/tiles/10/504/

- `319.pbf` (~448 tok)
- `320.pbf` (~1058 tok)
- `321.pbf` (~708 tok)

## web/public/data/gnt84/tiles/10/505/

- `319.pbf` (~2661 tok)
- `320.pbf` (~4232 tok)
- `321.pbf` (~1216 tok)

## web/public/data/gnt84/tiles/10/506/

- `319.pbf` (~748 tok)
- `320.pbf` (~2076 tok)
- `321.pbf` (~734 tok)

## web/public/data/gnt84/tiles/11/1009/

- `638.pbf` (~44 tok)
- `639.pbf` (~1211 tok)
- `640.pbf` (~1184 tok)
- `641.pbf` (~2017 tok)
- `642.pbf` (~1832 tok)

## web/public/data/gnt84/tiles/11/1010/

- `638.pbf` (~331 tok)
- `639.pbf` (~3077 tok)
- `640.pbf` (~3304 tok)
- `641.pbf` (~3691 tok)
- `642.pbf` (~2293 tok)

## web/public/data/gnt84/tiles/11/1011/

- `638.pbf` (~327 tok)
- `639.pbf` (~3499 tok)
- `640.pbf` (~2767 tok)
- `641.pbf` (~3244 tok)
- `642.pbf` (~1264 tok)

## web/public/data/gnt84/tiles/11/1012/

- `638.pbf` (~87 tok)
- `639.pbf` (~1568 tok)
- `640.pbf` (~2296 tok)
- `641.pbf` (~2408 tok)
- `642.pbf` (~1716 tok)

## web/public/pro/

- `index.html` — Spotter Pro: coming soon | FPV Spot Finder UK (~2780 tok)

## web/scripts/

- `build_national_heat.py` — One heat image per drone for the whole map, for the zoomed-out view (web/src/main.js layer 'heat-nat (~1212 tok)

## web/src/

- `legalfx.js` — "Not A3-clear" overlay as smooth zones instead of 20 m grey blocks. (~2386 tok)
- `lookaround.js` — Apple Look Around (street-level imagery) for a spot, through MapKit JS (loaded only on tap). (~1160 tok)
- `main.js` — MapLibre (~215 KB gzipped) loads alongside, not ahead of, the first screen: on a slow phone link the (~42190 tok)
- `nudge.js` — Small, dismissible one-line prompts ("snack bar") for the moments an account or a share actually (~426 tok)
