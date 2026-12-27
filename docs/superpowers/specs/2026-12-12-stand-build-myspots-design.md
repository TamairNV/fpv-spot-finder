# Where to stand, Build a spot, My spots: design

Date: 2026-12-12. Approved by Tamair in conversation ("sounds right, go"). Launch target: this week.

## Why

Spotter is getting a big launch this week, and Tamair will promote it in posts about analog on DJI N3 goggles.
These are the first Pro features. They need a real wow moment, so a pilot sees something no other site does and tells others.
There is no payment yet. During the launch the features are labelled **"Pro preview, free during launch"**, so we learn
whether people use them before charging.

## Goals

1. **Where to stand**: for any line in the 3D view, find the best places for the pilot to stand and show why.
2. **Build a spot**: tap any place on the map inside a processed region and get a full spot (score, rules, 3D model, line) built for you, through a small queue.
3. **My spots**: one page showing everything that's yours: built spots, saved spots, your own lines.
4. All three look and feel finished: animations that explain what is happening, not decoration.

## Non-goals

- Building spots outside processed regions (anywhere in England comes after the launch; it needs a one-spot pipeline that downloads county OSM + LiDAR, minutes per build).
- Payments / Stripe. Lost quad finder (benched). Alerts or notifications of any kind (Spotter is a website). GPX/KML export (benched).
- Sharing built spots publicly (later). Line sync to accounts (later).

## Anti-goals (would be a failure even if it works)

- A build that silently gives a bad spot with a high-looking score. A poor spot must say plainly why it's poor.
- Anything that slows the main map or first load. All new code loads on demand.
- The server falling over: builds run one at a time, never in parallel, never more than one per person queued.
- Breaking prod data: builds never write into web/public/data or the region files.

## Approaches considered

| | How | Trade-off |
|---|---|---|
| **A. In-region build from cached region rasters (chosen)** | Reuse `export.spot_model` (already used by `/api/models`) and the scorer the API already runs for rerank, on the region's pipeline cache | Seconds per build, same scoring as every listed spot. Only works where the region has been processed |
| B. One-spot mini pipeline anywhere in England | Synthetic 1 km region, fetch county OSM PBF, Overture, EA LiDAR, VOM | Minutes per build, heavy downloads, days of new pipeline work. Later |
| C. Pre-render every cell | Bake previews for every grid cell | Huge disk, no queue wow, wasteful |

Where to stand: computed **in the browser** (a Web Worker) from the 3D tile already loaded, with the existing link-budget code (`signal.js linkMargin`, `pathSamples`). No server.

## Decided

- Builds only inside processed regions (now: Newcastle). Outside, the UI says so and offers "Tell me when my area is added" (POST /api/feedback kind `area`, with lat/lon).
- Credits: **5 to start, then 2 per day (UTC), kept up to 10**. One build = one place; it computes all three drones.
- A tap within **150 m** of a listed spot opens that spot instead and costs nothing.
- Signed-in accounts only on prod. Staging has no accounts (no mail), so env `SPOTTER_BUILDS_OPEN=1` lets any profile key build there.
- Built spots are private to the builder.
- Two Claude agents on separate branches (web; API + builder), agy Gemini reviews each. Staging first, prod only on Tamair's OK.

## Contract between the two halves (the API)

Auth exactly as today (`Authorization: Bearer <profile key>`, `main.py profile()`), plus an account check unless `SPOTTER_BUILDS_OPEN=1`.
Feature flag: `/api/health` `features` includes `"builds"` when the builder is ready for at least one region; web shows nothing new without it.

```
GET  /api/builds              -> { credits: {left, cap: 10, daily: 2, next_in_s}, regions: [{key, name, bbox_lonlat}], builds: [Build] }
POST /api/builds {lat, lon}   -> 201 Build
                                 409 { existing: {region, id, drone} }          (listed spot within 150 m)
                                 402 { error, next_in_s }                       (no credits)
                                 422 { error: "outside", regions: [...] }       (not in a processed region)
                                 429 { error, build }                           (already has one queued/building)
GET  /api/builds/{id}         -> Build                                          (owner only, 404 otherwise)
DELETE /api/builds/{id}       -> 204                                            (no refund)
GET  /api/builds/{id}/preview.png                                               (owner only)

Build = {
  id: "b<int>", status: "queued"|"building"|"ready"|"failed", step: 0..4, steps: [5 labels], ahead: <int queued before it>,
  lat, lon, region, name: "<nearest place / road name>", created, done, error,
  spots: { "<drone>": { feature: <GeoJSON Feature shaped like spots_<drone>.geojson, properties.id = build id, properties.built = true>,
                        detail: <object shaped like a spot_details_<drone>.json entry>,
                        model:  <exactly what GET /api/models/... returns: preview + lines> } }   // only when ready
}
```
Step labels (shown in the UI): `Reading the laser scan`, `Finding trees, walls and gaps`, `Checking the rules`, `Scoring it`, `Planning a line`.
`step` advances for real as the worker does each part (it is not a fake timer).

## Half 1: API + builder (agent B, branch `pro-build`)

- Table `builds` (+ credit state) in `db.py`, created by the existing schema code. Credits derived or stored: builder's call, but must survive restarts and be race-free (the existing RLock).
- One worker thread in the api process (the API already runs spotfinder for `/api/models` and rerank), single job at a time, FIFO. On restart, `building` jobs go back to `queued`.
- Per build: snap to the region grid cell under the point (`export.CELL`), compute features/score for that cell for all three drones with the **same frozen scale and weights as the published Newcastle data**, legal + council flags, `export.spot_model` for preview + lines, and the nearest name. Output to `data/builds/<id>/`. Never touch web data.
- Region data: the prod pipeline cache for Newcastle (`data/pipeline/cache/newcastle`) is from 2026-10-24 and only has raw lidar tiles. The builder needs the current rasters and cells from the lab run that produced live Newcastle (`~/fpv-scoring/data-lines/{cache,out}/newcastle`, scored by branch `lines-p3`, council flags from `council-land`). Copy (not move) into the pipeline dir, and use the spotfinder code from those branches: `pro-build` = `server` + merge of `council-land` (AGENT.md conflicts: keep server's). Check that `/api/models` and rerank still work after this.
- Expected time per build: a few seconds. Log each step's time.
- Tests in `server/tests/` (credits, 409/402/422/429, owner-only, restart recovery, a real Newcastle build producing a feature + model).

## Half 2: web (agent A, branch `pro-web`)

All new modules load on demand (dynamic import), nothing added to first load.

**Where to stand** (full 3D view, button next to Signal; works on any spot with a line, built or listed):
- Candidates: every ~4 m cell of the tile that a person can stand on: ground, path, road edge OK, not water/building/hard/tree crown, not in a no-go legal zone (`LegalLookup`), not within 5 m of the line itself.
- For each: signal margin at line stations (every ~8 m along the flight, `linkMargin` with the user's saved kit, `fpvspots:signal`), line-of-sight to the quad (no solid block between eye 1.7 m and quad; trees partly block), distance (CAA: keep the quad in sight, so nearer is better, penalise > 300 m).
- Score = mix of worst-10% margin, share of the line in sight, distance; exact weights are the builder's call, shown as three plain numbers in the result.
- Runs in a Web Worker, time-boxed (target < 1.5 s on a phone), progressive results.
- Show: a scan sweep across the tile, ground tinted green/amber/red per candidate, then up to 3 pins drop: **Best signal**, **Sees the whole line**, **Nearest the path** (dedupe if the same place). Tap a pin: the pilot figure moves there, the line's signal colours update (`linesignal.js`), a card says "92% strong signal · sees 100% of the line · 40 m walk from the path". **Stand here** sets the line's take-off (custom line, saved like edited lines).

**Build a spot**:
- Tap empty map (not a pin), signed in, `builds` feature on: a small chip at the point, "Build a spot here · 4 left". Signed out: "Sign in to build spots" (opens the existing auth modal). Outside a region: "Not scanned yet" + the "tell me" button.
- After POST: a build card (sheet on phone, panel on desktop) with the 5 steps lighting up as `step` advances (poll `GET /api/builds/{id}` every 1.5 s while open), a laser-scan sweep over the satellite of that square, queue position if waiting.
- Ready: the 3D model **rises out of the ground** (terrain grows from flat over ~1 s), the score fills in with battery cells, the line flies once by itself. Then it is an ordinary spot sheet (renderSpot with the Build's feature/detail/model). A low score says why (from the detail's reasons).
- Built spots show on the map with their own pin style ("yours") and in the list when that region is open.
- 409 opens the existing spot. 402 says when the next builds arrive.

**My spots** (new page, from the account view and a header icon; route `#me`):
- Sections: **Built** (cards: thumbnail, name, score, status with live progress for queued/building), **Saved** (from localStorage saved spots, all regions), **My lines** (`mylines.js`). Builds left shown at the top with a "Pro preview, free during launch" note.
- Each card opens the spot. Empty states that teach ("Tap anywhere on the map to build your first spot").

**Pro page**: update `/pro/` ideas to: Build any spot, Where to stand, Branding-free video, More saved lines, Flight log upload (coming soon). Keep the waitlist form.

## Testing / definition of done

- Unit tests for pure parts (stand scoring, credit maths).
- API tests (above). `node --test web/test/*.test.mjs` and the server tests pass.
- Browser checks on staging, desktop 1180x720 + phone 390x844, zero console errors: build flow end to end (tap -> card -> ready -> spot opens -> appears in My spots), Where to stand on a listed spot and a built one, My spots page. Existing E2E (`web/test/e2e.mjs`) and `p3/edit-browser-check.mjs` still pass. smoke-test no new FAIL.
- Perf: first load unchanged (bytes of the entry bundle), Where to stand < 1.5 s at 4x CPU slowdown.

## Left to the builders

Exact visuals and animation details (follow the Spotter design system: tokens.css, Bricolage display font, OSD brackets, battery cells, lime `--signal`), file layout, stand-score weights, credit storage shape, how the worker computes a single cell's score (reuse rerank/scoring code where possible).

## Calls made after the builder check (Claude's, Tamair can overrule)

1. **Credits**: per account on prod (per profile key only on staging with `SPOTTER_BUILDS_OPEN=1`). Start with 5. At each UTC midnight that has passed since the last top-up, add 2, never above 10 (lazy top-up when read). `next_in_s` = seconds to the next UTC midnight, or null when at the cap. A **failed** build gives its credit back; a deleted one doesn't.
2. **Score honesty**: a built cell uses the same scorer, weights and frozen scale as the published data, but without the region-only parts (clustering, taste, seam halo). It is labelled "Built by you", never mixed into the ranked list numbering. Test: build 10 cells that are listed spots; report each published vs built score; within ±5 is fine, a bigger gap is a bug to explain before shipping, not a reason to reject builds.
3. **Tap to cell**: snap to the region grid cell under the point. The 409 check compares the tap with listed spot coordinates for the current drone (150 m). If the user already has a build (any status but failed) within 50 m, return that build with 200 and charge nothing.
4. **Region data for the builder** is a frozen copy taken at deploy time (`data/pipeline/{cache,out}/newcastle` from `~/fpv-scoring/data-lines`; check that it holds everything `HeightReader`, `spot_model` and the scorer read, and note its size). A future re-score of the region must refresh this copy in the same step (write that into AGENT.md). Rollback of code leaves the copy in place, which is harmless.
5. **Where to stand** shows only when the open spot has a line (suggested, edited or drawn). With no line, the button reads "Draw a line first" and opens the line editor.
6. **Standable ground** from the preview classes (`previewcls.js`): path (3) best, ground (0) and deck (6) OK, road (2) only within 2 m of its edge (skip for v1 if fiddly: then not standable), never water (1), tree (4), building (5), hard (7). Legal: `LegalLookup` no-go = not standable. Private land is unknown to us: the card always says "Check you're allowed to stand here".
7. **Keeping builds**: until the owner deletes them; at most 50 per account (POST over that = 409 `{error: "full"}` asking to delete some). Deleting an account deletes its builds. Saved built spots are keyed by build id and don't move with re-scores.
8. **Abuse**: besides credits and one build in flight per person, POST /api/builds is limited to 20 per hour per IP. "Account" on prod = signed into an existing Spotter account (they already confirm their email).
