# FPV Spotter (prod): AGENT.md

> Read this first. It's the human-curated fact sheet for this project on TNV-server. Keep it true: fix any fact you find wrong.
> Learned memory lives in OpenWolf's `.wolf/` (`.wolf/cerebrum.md` = decisions and preferences, `.wolf/STATUS.md` = session handoff, `.wolf/buglog.json` = bugs; AGENT.md holds the facts, .wolf holds what agents learned). Server-wide: `~/AGENT.md` (index of every project), `~/.claude/CLAUDE.md`, and infra notes (`read_note("apps/fpv-spotter")` with the tnv-server MCP tools, or `~/infra/notes/apps/fpv-spotter.md`).
> **Before you finish a session, update "Current state / where we left off" at the bottom** (date, what changed, what's next).

## Purpose

spotter.tamairnv.co.uk: finds places worth flying an FPV quad in the UK (Newcastle for now) and says how each sits with the rules. Accounts, saved spots, reviews, admin site stats. The pipeline runs on the Mac; the server serves the results.

## Where it lives

| | |
|---|---|
| URL | https://spotter.tamairnv.co.uk |
| Login | Public, with its own email accounts (sign-up confirm, reset, Turnstile). Admin stats gated by SPOTTER_ADMIN_EMAILS |
| Folder | `~/apps/fpv-spotter` |
| Repo | TamairNV/fpv-spot-finder. Prod deploys the `server` branch (deploy/autodeploy.sh does `git reset --hard origin/server`) |
| Branch state | `server`, clean on 2026-11-08 |

## Run, deploy, roll back

- Deploy: on the Mac merge main into `server` and push, then `cd ~/fpv-spot-finder && DEPLOY_BRANCH=server deploy/update.sh`. Check `curl -s https://spotter.tamairnv.co.uk/api/health`.
- Staging copy: ~/fpv-spotter-staging (see its AGENT.md).
- Back up first: `tar czf ~/backups/fpv-spotter_$(date +%Y%m%d-%H%M%S).tgz -C /home/tnv fpv-spot-finder` (plus a copy of `.env`). For a Docker app also tag the running image: `docker tag <image> <image>:rollback-<date>`, then roll back by re-tagging it and `docker compose up -d --no-build`, or by restoring the tarball.

## Ports and binds

- 127.0.0.1:8098 -> 80 (web/nginx). The api container has no host port.

## Containers and processes

- Compose project `fpv-spotter` in deploy/: `fpv-spotter-web-1` (nginx + static), `fpv-spotter-api-1` (uvicorn spotter_api).

## Data

- ~/data/fpv-spot-finder-data (the Mac rsyncs pipeline output every 10 min); `mine/` is mounted read-only into web.

## Secrets (names only, never values)

- `deploy/.env` (chmod 600, untracked): SPOTTER_ADMIN_EMAILS, SMTP_USER, MAIL_FROM, SMTP_PASS, TURNSTILE_SITE_KEY, TURNSTILE_SECRET. The last three come from vault service `fpv-spotter`.

## Depends on

- Tunnel `house`.
- Pipeline output from the Mac.

## Health check

- `curl -s localhost:8098/api/health` (the site's /healthz returns the HTML page, so smoke-test checks the page title).
- Smoke-test site: `spotter`.
- After any change run `smoke-test` (and `smoke-test --tests` if you touched access-panel or house-finder). Don't finish with a new FAIL.

## Gotchas

- autodeploy resets to origin/server: local edits on the server are lost on the next deploy.
- Server can't push to GitHub.

## Current state / where we left off

Agents: add a dated line here at the end of every session, newest last, and trim old lines once they stop mattering.

- 2026-11-08: AGENT.md created from the code, compose files and infra notes (server map work).
- 2026-11-24: Deployed "finished product" release to prod (`web` + `api` on `:8098`) and synced to staging (`:8099`): branded HTML + Resend-ready emails with 6-digit passwordless sign-in code & magic link (`mail.py`, `db.py` `email_codes`, `/api/account/magic/*`, `/api/account/username`), 3-tab Auth modal (`Quick email` | `Password` | `Create account` with show/hide password eye, live 10-char check, auto-callsign suggestion in `server.js`/`server.css`), 1-tap no-login ground-truth flags (`/api/flags` + `detail.js`), 1-click Feedback modal (`/api/feedback`), dynamic spot share OG cards (`/s/<region>/<profile>/<id>`), dedicated landing page (`/welcome/` with instant `?q=` map search) + `/privacy/` + `/terms/`, and read-only `../web/public/data:/data/web_data:ro` volume on `api`. Latest backup `~/backups/fpv-spotter_20261124-153956.tgz`, rollback tags `fpv-spotter-web:rollback-20261124-153956` & `fpv-spotter-api:rollback-20261124-153956`. `smoke-test`: 18 pass, 3 warn, 0 fail. Note: local edits on `server` branch are not pushed to GitHub — do not run `deploy/autodeploy.sh` until merged/pushed from Mac.
- 2026-11-24: Performance & crash/freeze fix deployed to staging (`:8099`) and prod (`:8098`, `web` rebuilt): pooled single `WebGLRenderer` + shared gate/loop geometries, merged water quads, capped urban building meshes, lower `sat3d` & `pixelCache` caps, and full resource disposal (`preview3d.js`, `sat3d.js`); deferred single 3D mount (`detail.js`, `main.js`); MapLibre tile/pixelRatio caps, `webglcontextlost` fallback, viewport-culled `others-dots` (`national.js`), lazy `heat`/`legal` PNGs, on-demand `LegalLookup` with LRU clear (`legal.js`, `main.js`), `terrain` off by default & gated on zoom+pitch, O(1) spot index & deduplicated `spots` updates; `toBlob` + bounded LRU object-URL thumbnails (`thumbs.js`); `sw.js` `fpv-spots-v4` cache-first fix & skipped 845-file precache. Backup `~/backups/fpv-spotter-code_20261124-180030.tgz`, rollback tag `fpv-spotter-web:rollback-20261124-180030`. `smoke-test`: 18 pass, 3 warn, 0 fail. Note: local edits on `server` branch still not pushed to GitHub.
- 2026-11-25: Server edits from 11-24 committed locally on `server` as f5a2285 (code, pages, AGENT/OpenWolf files; region data under web/public/data left uncommitted, it comes from the Mac pipeline). Safety branch `server-local-20261125`, patch `~/backups/fpv-spotter-server-edits_20261125.patch`, bundle `~/backups/fpv-spotter-git_20261125-150348.bundle`. Still NOT on GitHub: apply the patch on the Mac (`git am`), push, then merge into `server`. Until then do not run autodeploy/update.sh (git reset would drop it from `server`; the safety branch keeps it).
- 2026-11-25: Read-only review of the scoring (scoring.py, features.py, lines.py, pipeline.py score_and_export, legal.py): main findings are that legality only labels spots by default (no gate, and parks are rewarded), freestyle in open country uses the canopy model under `--lidar built`, the taste term lifts half the map, there are seams between grid regions, and weights are hand-tuned against 54 NE-only known spots. Nothing changed in code. Next: decide which fixes go in before the Feb rescore.
- 2026-11-25: Scoring work (review findings 2-8) lives in lab worktrees under `~/fpv-scoring` (branch `scoring/merged`, 86 tests pass; data dirs ~13 GB, safe to delete once moved). To move it to the Mac: `~/backups/fpv-spotter-scoring-merged_20261125.bundle` (based on origin/server 1233fbd and includes the 11-24 server edits, so it supersedes the earlier .patch): `git fetch <bundle> scoring/merged:scoring/merged`. Gotcha: the server's pipeline cache had only raw `lidar_tiles` for Newcastle, so a plain `run` here scores with no LiDAR. Pipeline runs here need `--workers 1` (OOM at 3 workers next to Minecraft).
- 2026-11-29: Signal planner + Watch line fix + sim removed, on branch `signal-planner` (off `server`, commits 2ff6230..470d6d6; spec/plan in docs/superpowers/). New `web/src/signal.js` (link budget: FSPL 5.8 GHz, antenna patterns, P.526 knife-edge, Weissberger foliage; zones green ≥10 dB / amber 0-10 / red <0) + `web/src/signal3d.js` (pilot figure, drag ball to turn, patch wedge, panel, top-down); `web/src/linemotion.js` (quad attitude from accel+gravity, dt-based damping). Fly-It sim, gamepad, OSD, touch sticks, time trial deleted. Tests: `node --test web/test/*.test.mjs` (15). Merged (fast-forward) into `server` and LIVE on prod (:8098) and staging (:8099) 2026-11-29, plus d807080 (solid terrain base whose walls follow the ground edge, no gap or see-through at low angles). Rollback to before all of it: image `fpv-spotter-web:rollback-20261129-212406` (re-tag as fpv-spotter-web, `docker compose up -d --no-build web`), code `~/backups/fpv-spotter-code_20261129-212406.tgz`; staging `fpv-spotter-staging-web:rollback-20261129-205915`. smoke-test 19 pass, 3 warn, 0 fail. Prod spot ids differ from staging (test prod via a listed spot, e.g. Derwent Walk Country Park (north)). Still not on GitHub (same Mac caveat as above). Browser testing on the server: Firefox under `xvfb-run` with LIBGL_ALWAYS_SOFTWARE=1 and playwright-core 1.64.1 (matches ~/.cache/ms-playwright/firefox-1555); headless Firefox has no WebGL.
- 2026-11-29: Signal planner handles made obvious (2538108, on `server`): screen-size move puck (four-way arrows) under the pilot and a turn dial (arc with arrowheads, faint full track) shown only for patch antennas; hover cursors move/grab; first-use labels "Drag to move" / "Drag the ring to turn" (remembered in localStorage `fpvspots:signal-hints`); panel rows Stand (Pick on map, Take-off) and Face (turn ±15° buttons, compass readout, Q/E keys). On STAGING only; prod still has the first planner version until Tamair OKs a rebuild (back up + tag `fpv-spotter-web`, `docker compose up -d --build web` in deploy/).
- 2026-11-29 (later): on `server` + STAGING only (prod waits for Tamair's "deploy"): hoops the line flies through face along it (`alignGatesToLine`), better `gapAxis` guess for the rest; Watch line quad leans forward against drag (`LINE_DRAG` per profile, `quadAttitude(..., drag)`); bandos on by default (one-off migration via prefs `prefsV: 2`) and a "Bandos N" tab in `#list-sort` instead of a filter chip. Map freeze ("Attempting to run(), but is already running" from MapLibre 4.7.1): any error thrown inside a MapLibre task (camera animation 'zoom'/'zoomend'/'moveend' handlers) leaves TaskQueue._currentlyRunning stuck and the map dead. First error not yet captured (couldn't reproduce here). Our map handlers are now wrapped in `safe()`, the first 3 browser errors per page go to /api/feedback with kind `error` (read: `SELECT * FROM feedback WHERE kind='error'` in ~/data/fpv-spot-finder-data/spotter.db), and a stuck map shows "The map got stuck. Tap to reload". Next: read those error rows to find the real cause.
- 2026-11-29 (later): map "won't move after clicking a spot dot" (Tamair, desktop Chrome, live site): NOT reproduced here (Firefox + software GL, terrain on or off, staging and prod). Added `wireFreezeProbe` in main.js: if a drag of 40px+ gives no map 'move' within 0.9 s it posts `map did not move on drag {queueStuck, lost, moving, terrain, zoom, pitch, dragPan, spotOpen, p3d}` to /api/feedback kind `error` and, if MapLibre's TaskQueue is stuck, clears it and repaints. WebGL context loss is reported the same way. The console warning "Expected value to be of type number, but found null" is from the OpenMapTiles basemap style at zoom ~14+, harmless. Staging only until Tamair says deploy.
- 2026-11-29 22:07: everything above (handles, hoops, pitch, bandos tab/default, safe map handlers, error reports, freeze probe) is LIVE on prod at dd3e1dc. Rollback image `fpv-spotter-web:rollback-20261129-220707`, code `~/backups/fpv-spotter-code_20261129-220707.tgz`. smoke-test 19/3/0. Read freeze reports: `python3 -c "import sqlite3;c=sqlite3.connect('/home/tnv/data/fpv-spot-finder-data/spotter.db');[print(r) for r in c.execute(\"select created,page,message from feedback where kind='error' order by created desc limit 10\")]"`.
- 2026-12-04: Implemented the Spotter design system (`spotter-design-system.zip`) in `web/` and deployed to prod (`:8098`, `https://spotter.tamairnv.co.uk`) and staging (`:8099`) at commit `2924865`: Daylight paper (`#fdf6e8` default) & Night (`#201d1a`) tokens (`web/src/tokens.css`), Bricolage Grotesque display font, quad mark & logos (`web/public/logos/`), shapes & battery cells (`web/src/shapes.js`), 3-column wide desktop layout, `ScoreBlock` with OSD brackets + `BatteryCells`, `FactGrid`, `WindStrip`, `Verdict`, prop-guard `MapPin`, floating `MapLegend`, hatched no-fly zones, Cover race-gates onboarding, and matching `/welcome/`, `/privacy/`, `/terms/`, `manifest.webmanifest`, `sw.js` (`fpv-spots-v5`). Still NOT pushed to GitHub (same Mac caveat). Note: pipeline `heat_*.png` raster tiles remain on the Mac's previous ramp until the next Mac pipeline run. Backup `~/backups/fpv-spotter-code_20261204-171058.tgz`, `.env` backup `~/backups/fpv-spotter.env_20261204-171058`, rollback image `fpv-spotter-web:rollback-20261204-171058`. Verified with Playwright against prod (desktop 1440×900, mobile 390×844, Night toggle, Verdict, `/welcome/`, `/privacy/`, `/terms/`, `ERRORS: []`), 16/16 unit tests pass, `smoke-test`: 21 pass, 1 warn (`mc`), 0 fail.
- 2026-12-04: Fixed two UI regressions at commit `f934f16` and deployed to prod (`:8098`, `https://spotter.tamairnv.co.uk`): (1) map pins shifting on pan/zoom (`drawPins()` now passes an unstyled `.mk` wrapper to `maplibregl.Marker` and positions `.sp-pin-label` absolutely so `.sp-pin { position: relative }` and labels no longer break MapLibre's `.maplibregl-marker` positioning/anchor), (2) left-sidebar `SpotRow` highlight parity with `SpotRow/bundle.css` (`.row-item` `border: 0`, `.row-item.on` `--surface-raised` + 8 `::before` OSD corner brackets at `inset: 0`, `content-visibility: visible`, `340px` list column, `rank === 1` `#1` badge), plus `renderMapLegend()` nationwide bandos check when `followRegion()` enters a region without `sources.bandos`. Added Playwright E2E suite (`web/test/e2e.mjs`, 10 flows): passed on staging (`:8099`, `--allow-missing-national`) and strictly on prod (`:8098`, zero console/page/HTTP errors); 16/16 unit tests pass; `smoke-test`: 21 pass, 1 warn (`mc`), 0 fail.
- 2026-12-05: Replaced the old yellow-orange-magenta heatmap blur with the Spotter design system's rounded lime squares (`--heat-1` `#eef6c4`, `--heat-2` `#dcf27f`, `--heat-3` `#c6f432`) at commit `665885a` and deployed to staging (`:8099`) and prod (`:8098`): added `web/src/heat.js` (`spotter-heat://{gen}/{z}/{x}/{y}` MapLibre protocol decoding existing `heatlo_*.png` / `heat_*.png` via their monotonic alpha channel into `@2x` 512×512 tiles of 28×28 rounded squares with 4px gaps), wired into `web/src/main.js`, replaced the gradient Layers popover swatch in `web/index.html` + `web/src/style.css` with 3 flat rounded squares, bumped `sw.js` (`fpv-spots-v6`), updated `spotfinder/export.py` `_heat_png()` to emit the 3-band lime palette on future Mac pipeline runs, and added `web/test/heat.test.mjs` + Heatmap Design Spec checks in `web/test/e2e.mjs`. Backup `~/backups/fpv-spotter-code_20261205-003715.tgz`, rollback tags `fpv-spotter-web:rollback-20261205-003715` & `fpv-spotter-staging-web:rollback-20261205-003715`. Verified: 24/24 unit tests pass, E2E passed on staging & prod (0 errors), `smoke-test`: 21 pass, 1 warn (`mc`), 0 fail.
