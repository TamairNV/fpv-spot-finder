# Where to stand, Build a spot, My spots: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three Pro-preview features for the Spotter launch: find where to stand for a line, build a spot anywhere inside a processed region through a credit queue, and a My spots page.

**Architecture:** Two halves joined only by the HTTP contract in the spec. Half B (branch `pro-build`, worktree `~/apps/fpv-spotter-wt/pro-build`) adds a `builds` table, a single worker thread and routes to the existing FastAPI app, reusing `export.spot_model` and the scorer on a frozen copy of the region's pipeline data. Half A (branch `pro-web`, worktree `~/apps/fpv-spotter-wt/pro-web`) adds on-demand web modules: a stand finder in a Web Worker, the build flow, built spots on the map, and a `#me` page.

**Tech Stack:** Python 3 / FastAPI / sqlite (`server/spotter_api`), spotfinder pipeline (numpy, rasterio), vanilla JS ES modules + MapLibre 4.7.1 + three.js, Vite, `node --test`, Playwright (chromium-1255 + swiftshader, see `web/test/e2e.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-12-stand-build-myspots-design.md` (read it whole first, including "Calls made after the builder check").

## Global Constraints

- API contract: exactly the routes, status codes and `Build` shape in the spec section "Contract between the two halves". Neither half changes it without the lead.
- Credits: start 5, +2 per passed UTC midnight, cap 10; failed build refunds; delete doesn't. Max 50 builds per account. One queued/building build per person. POST limited to 20/hour/IP.
- 150 m: tap near a listed spot -> 409 existing. 50 m: tap near your own non-failed build -> 200 that build, no charge.
- Step labels verbatim: `Reading the laser scan`, `Finding trees, walls and gaps`, `Checking the rules`, `Scoring it`, `Planning a line`.
- UI copy: "Pro preview, free during launch"; "Build a spot here · N left"; "Sign in to build spots"; "Not scanned yet"; "Check you're allowed to stand here"; "Draw a line first"; pins "Best signal", "Sees the whole line", "Nearest the path"; "Built by you".
- Nothing new in the first-load bundle: new web modules are dynamic imports. No new npm dependencies.
- Never write into `web/public/data` or region files. Builds go to `data/builds/<id>/`.
- Design system: `web/src/tokens.css`, Bricolage display font, OSD corner brackets, battery cells (`web/src/shapes.js`), lime `--signal`. Both themes (Night default, Daylight). Desktop 1180x720 and phone 390x844.
- No deploys, no pushes, no prod. The lead deploys to staging. Commit on your branch only.
- Plain English in UI text and comments; no emoji.

## Review Focus

1. Tap on water / a building / the sea edge for Build -> builds anyway, but the result says plainly why it scores low (test in B2: a cell on the Tyne gets a low score and a reason).
2. Region rasters missing or partial on the server -> `features` has no `builds` for that region and POST says "Not scanned yet", never a 500 (test in B4).
3. API restarts mid-build -> the job resumes from queued, the user's card keeps polling and finishes (test in B3).
4. Stand finder on a tile where almost nothing is standable (dense woodland, all water) -> shows "No good place to stand in this square" instead of pins on trees (test in A1).
5. Phone: polling and the scan animation stop when the card is closed or the tab hidden; no leaked intervals after closing the 3D view (test in A3 via the browser check counting active timers / requests after close).

---

## Half B: API + builder (branch `pro-build`)

Base: `server` + merged `council-land` (done, 0bf8d8a). Run API tests with the project's existing test command (see `server/tests/`; note `test_models_on_request_need_the_region_rasters` already fails in a bare container on `server`, not your bug).

### Task B1: builds table and credits

**Files:** Modify `server/spotter_api/db.py`; Create `server/spotter_api/credits.py`; Test `server/tests/test_builds_db.py`

**Interfaces — Produces:**
- `credits.state(db, owner: str, now: float) -> dict` -> `{"left": int, "cap": 10, "daily": 2, "next_in_s": int | None}` (applies the lazy top-up and stores it).
- `credits.spend(db, owner, now) -> bool`, `credits.refund(db, owner, now) -> None`.
- `db` functions: `build_create(owner, region, lat, lon, r, c) -> int`, `build_get(id) -> dict | None`, `build_list(owner) -> list[dict]`, `build_set(id, **fields)`, `build_next_queued() -> dict | None`, `build_requeue_running() -> int`, `build_delete(id)`, `builds_queued_before(id) -> int`.
- `owner` = account id string on prod (`"a<id>"`), profile id (`"p<id>"`) when `SPOTTER_BUILDS_OPEN=1`.

- [ ] Step 1: tests: new owner gets left=5; after spend x5 left=0 and spend returns False; next UTC day left=2; three days later capped at 10; refund adds 1 but never above 10; `next_in_s` is seconds to next UTC midnight, None at cap; two threads spending the last credit at once: exactly one True.
- [ ] Step 2: run, see them fail. Step 3: implement (tables created alongside the existing schema; use the existing RLock). Step 4: pass. Step 5: commit.

### Task B2: build one cell

**Files:** Create `server/spotter_api/builder.py`; Test `server/tests/test_builder.py`; one-off script `scripts/copy_builder_data.sh` (copies `~/fpv-scoring/data-lines/{cache,out}/newcastle` into `$SPOTTER_DATA_DIR/pipeline/{cache,out}/newcastle` with `cp -al` where on the same filesystem else `cp -a`, prints size).

**Interfaces — Produces:**
- `builder.region_for(lat: float, lon: float) -> str | None` (processed regions only: those whose pipeline cache + out hold everything needed).
- `builder.ready_regions() -> list[dict]` -> `[{"key", "name", "bbox_lonlat": [w, s, e, n]}]`.
- `builder.build(region: str, lat: float, lon: float, out_dir: Path, on_step: Callable[[int], None]) -> dict` -> `{"name": str, "r": int, "c": int, "spots": {drone: {"feature", "detail", "model"}}}` for all of `scoring.PROFILES`; `on_step(0..4)` called as each real part starts; preview PNG written to `out_dir/preview.png` and model `preview.file` = `api/builds/<id>/preview.png` (the caller passes the id via out_dir name).
- `builder.near_listed(region, drone, lat, lon, within_m=150) -> dict | None` -> `{"region", "id", "drone"}` from the published `spots_<drone>.geojson` in web data.

- [ ] Step 1: run the copy script on the server (data dir `~/data/fpv-spot-finder-data`; staging's own dir from `~/apps/fpv-spotter-staging/deploy/.env` `SPOTTER_DATA_DIR`). Record sizes in the commit message.
- [ ] Step 2: tests: `region_for` of a Newcastle park is "newcastle" and of London is None; `build` on 10 listed Newcastle freestyle5 spots returns features whose `properties` have the same keys as the published ones plus `built: true`, and prints published vs built score (fail if any gap > 5 without an explanation comment); a cell on the Tyne gives a low score and a non-empty reason; `model` has the same keys as `/api/models` output; `on_step` saw 0,1,2,3,4 in order.
- [ ] Step 3: fail. Step 4: implement: reuse `export.spot_model` (as `models.py` does) and the region's computed cell features from `pipeline/out/<region>` with the frozen scale and weights (look at `rerank.py` for how the server already scores); legal + council flags from the same data the export uses; name = nearest OSM/Overture place or road from the region cache. Step 5: pass, log per-step timings, commit.

### Task B3: worker

**Files:** Create `server/spotter_api/buildworker.py`; Modify `server/spotter_api/main.py` (start on app startup); Test `server/tests/test_buildworker.py`

**Interfaces — Consumes:** B1 db functions, `builder.build`. **Produces:** `BuildWorker(db, data_dir).start()`, `.kick()`.

- [ ] Step 1: tests: jobs run one at a time FIFO; step field advances; failure sets `failed` + `error` and refunds; on start, `building` rows go back to `queued` and finish; a job whose owner deleted it while queued is skipped.
- [ ] Step 2-5: fail, implement (one daemon thread, waits on an Event, `kick()` after POST), pass, commit.

### Task B4: routes

**Files:** Modify `server/spotter_api/main.py`; Test `server/tests/test_builds_api.py`

- [ ] Step 1: tests for every status in the contract: 201, 200-own-near (no charge), 409 existing (listed within 150 m), 409 full (50), 402 with `next_in_s`, 422 outside with regions, 429 one in flight, 429 IP limit (21st POST in an hour), 401 without account on prod mode, works with profile key when `SPOTTER_BUILDS_OPEN=1`, GET/DELETE/preview owner-only (404 for others), `/api/health` lists `builds` only when `ready_regions()` is non-empty, region rasters missing -> 422 not 500. Account deletion deletes the owner's builds and files.
- [ ] Step 2-5: fail, implement, pass, commit.

---

## Half A: web (branch `pro-web`)

Run `node --test web/test/*.test.mjs` (137 pass at start). Until Half B is on staging, fake the API in browser checks with Playwright `page.route('**/api/builds**', ...)` using the contract's shapes, and `/api/health` features with `builds` added.

### Task A1: stand finder core

**Files:** Create `web/src/standfind.js` (pure), `web/src/stand.worker.js`; Test `web/test/standfind.test.mjs`

**Interfaces — Consumes:** `signal.js` `linkMargin`, `pathSamples`; preview grid `{w, cls, h, g, res}` (see `preview3d.js` decode); `previewcls.js` classes; line stations from `linesignal.js` `stations()`.
**Produces:**
- `standable(grid, x, z, legalAt?) -> boolean` per spec call 6.
- `findStands(grid, stations, settings, opts) -> { cells: Float32Array /* score 0..1 per candidate, NaN = not standable */, step: number, picks: Array<{kind: 'signal'|'sight'|'path', x, z, signalPct, sightPct, walkM}> }`; opts `{ step: 4, maxMs, legalAt, pathCells }`. Picks deduped within 15 m. Empty picks when nothing standable scores above a floor.
- Worker protocol: post `{grid, stations, settings, legal}` -> messages `{progress, cells}` then `{done, picks}`.

- [ ] Step 1: tests on synthetic grids: water/tree/building/hard never standable; a path next to the line ranks as 'path' pick; a wall between a cell and the line lowers its sight %; a far (> 300 m) cell scores below a near one with equal signal; an all-tree grid gives no picks; result in < 1500 ms for a 160x160 grid in node.
- [ ] Step 2-5: fail, implement, pass, commit.

### Task A2: Where to stand UI

**Files:** Create `web/src/standui.js`; Modify `web/src/preview3d.js` (button in the full view tool row, beside Signal), `web/src/style.css`

**Interfaces — Consumes:** A1 worker; `signal3d.js` SignalPlanner `moveTo`; line editor / `mylines.js` to save a custom line with the new take-off ("Stand here").
- [ ] Step 1: browser check script `web/test/stand-check.mjs` (pattern: `~/apps/fpv-spotter-wt/p3/edit-browser-check.mjs`): open a listed Newcastle spot with a line in the full view, press "Where to stand", expect a sweep, then 1-3 pins with the exact labels, card text including "Check you're allowed to stand here"; tap a pin moves the pilot; "Stand here" changes the take-off and survives reload; a spot without a line shows "Draw a line first"; zero console errors; desktop + phone.
- [ ] Step 2-5: fail, implement (sweep = a moving bright band across the tile, then per-candidate tint fading in, pins dropping with a short bounce; reduced-motion: no sweep, instant), pass, commit.

### Task A3: Build a spot flow

**Files:** Create `web/src/builds.js` (API client + polling), `web/src/buildui.js` (chip, card, reveal); Modify `web/src/main.js` (empty-map tap hook, only when `features` has `builds`), `web/src/preview3d.js` (`rise` option: terrain grows from flat over ~1 s), `web/src/style.css`

**Interfaces — Produces:** `builds.list() -> Promise<{credits, regions, builds}>`, `builds.create(lat, lon)`, `builds.get(id)`, `builds.remove(id)`, `builds.watch(id, cb) -> stop()` (polls 1.5 s, stops when ready/failed, paused while `document.hidden`); event `fpvspots:builds-changed` on window.
- [ ] Step 1: browser check `web/test/build-check.mjs` with the faked API: tap empty map -> chip "Build a spot here · 5 left"; signed out -> "Sign in to build spots"; outside -> "Not scanned yet" + tell-me button posts feedback kind `area`; confirm -> card with the 5 step labels lighting up as fake `step` advances, queue position when `ahead > 0`; ready -> 3D rises, score, line plays once, then the normal sheet; 409 opens the existing spot; 402 shows when more arrive; closing the card stops polling (no further /api/builds requests); zero console errors; desktop + phone.
- [ ] Step 2-5: fail, implement, pass, commit.

### Task A4: built spots on the map and list

**Files:** Modify `web/src/main.js`, `web/src/detail.js` (label "Built by you", no rank number), `web/src/style.css`
- [ ] Step 1: extend `build-check.mjs`: ready builds show as "yours" pins in their region for the current drone, open from the pin and from `#<drone>.b<id>`, can be saved (ratings key `<drone>/b<id>`), are not numbered in the ranked list.
- [ ] Step 2-5: fail, implement, pass, commit.

### Task A5: My spots page

**Files:** Create `web/src/myspots.js`; Modify `web/src/main.js` (route `#me`, header icon), `web/src/server.js` (link from the signed-in account view), `web/src/style.css`
- [ ] Step 1: browser check `web/test/myspots-check.mjs`: `#me` shows Built (with live progress for a building one), Saved (from localStorage across regions), My lines; builds left + "Pro preview, free during launch"; empty states; each card opens its spot; delete a build asks to confirm; zero console errors; desktop + phone.
- [ ] Step 2-5: fail, implement, pass, commit.

### Task A6: Pro page

**Files:** Modify `web/public/pro/index.html`
- [ ] Ideas become: Build any spot (live as preview), Where to stand (live as preview), Branding-free video, More saved lines, Flight log upload (coming soon), Just support it. Keep the form and its POST. Commit.

---

## Lead (main session) after both halves

- [ ] Merge `pro-build` and `pro-web` into one branch; run all tests; agy Gemini review of each diff (`broker run`, short brief); fix findings.
- [ ] Staging: copy region data into staging's pipeline dir, set `SPOTTER_BUILDS_OPEN=1` in staging `.env`, rebuild web + api, run the three browser checks against the real API, `web/test/e2e.mjs`, `p3/edit-browser-check.mjs`, smoke-test.
- [ ] Tell Tamair; prod only on his OK.
