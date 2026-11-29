# Signal planner, smooth Watch line, sim removal: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the VTX line-of-sight overlay with a pilot + antenna signal planner. Make Watch line move like a real quad. Delete the Fly-It sim.

**Architecture:** The pure radio maths goes in a new `web/src/signal.js`, and the pure motion maths in a new `web/src/linemotion.js`. Both are tested with `node --test`, with no new dependencies. `preview3d.js` keeps the scene: it adds a pilot figure, a beam wedge, a settings panel and an overlay painted from `signal.js`, and drops everything from `startFly` to `physics`.

**Tech Stack:** Vanilla JS ES modules, three.js 0.169, Vite 5, Node 22 `node:test`.

**Spec:** `docs/superpowers/specs/2026-11-29-signal-planner-design.md`

## Global Constraints

- The default VTX power is 25 mW. Powers above that show: "Over 25 mW on 5.8 GHz needs a UK amateur radio licence."
- Powers are 25, 200, 400, 600 and 1000 mW. Flying height is 2-30 m (default 5). Pilot antenna height is 1.7 m. The quad antenna is 2 dBi.
- Zones: margin ≥ 10 dB is green, 0 to < 10 dB is amber, < 0 dB is red.
- The UI must say it's an estimate: "Estimate: ignores reflections and interference." It must also say "Beyond this square isn't modelled."
- Keep the pooled renderer and dispose every new texture and geometry in `dispose()`.
- Coordinates: x = east, z = −north, y = up. Heading is in degrees clockwise from north.
- Settings live in `store/save` (util.js) under the key `fpvspots:signal`.

## Review Focus

1. Pilot placed at or next to a target cell (distance under 1 m): must not divide by zero, and the zone is green. Test `near-zero distance` in Task 1.
2. Patch pointing away: points behind it must come out red at range, not green. Test `patch back is weak` in Task 1.
3. Very low or negative Fresnel parameter v, or a path that is completely clear: the loss is 0 and never NaN. Test `knife edge clear` in Task 1.
4. The path leaves the grid (pilot near the edge): samples outside the grid are skipped, not read as ground 0. This is handled in `computeVTX` by `idx < 0 → skip` (keep the existing behaviour).
5. Watch line with repeated or identical points (an orbit closing on itself): the orientation stays finite. Test `degenerate tangent` in Task 3.

---

### Task 1: Link model (`signal.js`)

**Files:** Create `web/src/signal.js`, `web/test/signal.test.mjs`.

**Produces:**
- `ANTENNAS`: `{ stubby, pagoda, patch, combo }`. Each is `{ label, parts: [{ kind: 'omni'|'patch', gain }] }`. Stubby is omni 1.5, pagoda is omni 2.5, patch is patch 8, combo is patch 8 plus omni 2.5.
- `SYSTEMS`: `{ analog: {label:'Analog', sens:-90}, hdzero: {label:'HDZero', sens:-88}, digital: {label:'Digital (DJI/Walksnail)', sens:-95} }`.
- `POWERS_MW`, and `DEFAULTS = { antenna:'pagoda', powerMw:25, system:'analog', altM:5 }`.
- `fsplDb(distM) -> dB`. Use 5800 MHz and clamp the distance to at least 1 m.
- `antennaGainDb(antennaKey, offAzDeg, elevDeg) -> dBi`. For a patch: `cosθ = cos(az)·cos(el)`. Pattern `10log10(cos²θ)` for θ < 90°, floored at −20 dB. For an omni: `10log10(max(cos²(el), 0.1))`. For combo: the max of its parts.
- `knifeEdgeDb(v) -> dB`. ITU-R P.526: `6.9 + 20log10(sqrt((v-0.1)²+1) + v - 0.1)` when v > −0.78, else 0.
- `foliageDb(depthM) -> dB`. Weissberger at f = 5.8: `0.45·f^.284·d` for d < 14, else `1.33·f^.284·d^.588`. Cap at 40.
- `zoneOf(marginDb) -> 0|1|2`.
- `linkMargin(settings, pilot{x,y,z,heading}, target{x,y,z}, samples[{u, top, tree}]) -> {margin, zone}`.
  - `samples` are the points along the path (u in 0..1) with the obstacle top height, and whether that cell is a tree.
  - Worst knife-edge: for each non-tree sample, h = top − rayY(u), and the v from `fresnelV`. Take the max v and convert it with `knifeEdgeDb`.
  - Tree depth: the number of samples that are trees with top > rayY, times the step length.
  - margin = 10log10(mW) + 2 + gain − fspl − knife − foliage − sens.

- [ ] Write the tests:
  - fspl(1000) ≈ 107.7 ± 0.2.
  - 25 mW with pagoda, analog, clear path: margin at 100 m ≥ 10 (green), and margin at 2000 m < 0 (red).
  - `patch back is weak`: patch at 180° and 150 m is red; patch on axis at 150 m is green.
  - Patch at ±45° is 3 ± 0.2 dB below on-axis.
  - `knife edge clear`: knifeEdgeDb(−2) === 0, knifeEdgeDb(0) ≈ 6.0 ± 0.1.
  - `near-zero distance`: distance 0 gives a finite margin and zone 0.
  - foliageDb(30) between 14 and 18.
  - A 20 m wall halfway along gives a zone ≥ 1 (amber or red).
- [ ] Run `node --test web/test/` and confirm it fails (module missing).
- [ ] Implement `signal.js`.
- [ ] Run `node --test web/test/` and confirm all tests pass.
- [ ] Commit `feat(signal): link budget model`.

### Task 2: Signal planner in the 3D preview

**Files:** Modify `web/src/preview3d.js` (the VTX section, `buildUI`, `dispose`, `onEsc`), `web/src/style.css`, `web/src/icons.js` (only if a new icon is needed).

**Consumes:** Task 1 `linkMargin`, `ANTENNAS`, `SYSTEMS`, `POWERS_MW`, `DEFAULTS`.

**Produces:** `this.signal` (settings), `this.pilot` `{x, z, heading}`, `this.signalAt(x, y, z) -> zone` (used by Task 3), `this.signalOn` (bool), `computeSignal()`.

- [ ] Rename VTX to Signal. The button label is "Signal". Turning it on shows: the pilot figure, which starts at the take-off pad; a heading handle, a sphere 12 m in front of the pilot that you drag to rotate (pointer events with a raycast on the terrain); and the settings panel (`.p3d-signal`).
  - The panel has selects for antenna, power and system, a height slider, a "Move pilot" button (the next tap on the ground places them) and a "Top-down" button (camera above the pilot looking down, controls target = pilot).
  - It has a legend (Fly freely / Watch out / Video likely lost), the 25 mW licence note when power is over 25, and the two estimate lines.
- [ ] Rewrite `computeVTX` as `computeSignal`, keeping the canvas texture mesh. For each cell, build up to 60 samples (skip `idx < 0`) and call `linkMargin`. Colours are the existing green, amber and red RGBA. Tag text: `Signal · N% fly freely`.
- [ ] Beam wedge: when the antenna has a patch part, draw a translucent fan mesh on the terrain (±45°, radius = half × 1.5, clipped by the depth test) from the pilot. Rebuild it on move or rotate.
- [ ] While dragging, recompute at most once per animation frame. Save settings on every change.
- [ ] Manual check with `npx vite build` and a browser pass on staging (Task 5). The pure maths is already covered by Task 1.
- [ ] Commit `feat(preview3d): pilot + antenna signal planner`.

### Task 3: Watch line motion (`linemotion.js`)

**Files:** Create `web/src/linemotion.js`, `web/test/linemotion.test.mjs`. Modify `preview3d.js` `playLine` and `drawLine`.

**Produces:**
- `damp(current, target, lambda, dt) -> number`, which is `target + (current - target)·exp(-lambda·dt)`.
- `quadAttitude(vel{x,y,z}, acc{x,y,z}, g=9.81) -> {up:{x,y,z}, fwd:{x,y,z}}`. `up` = normalise(acc + (0, g, 0)). `fwd` = vel with its `up` component removed, then normalised. If vel is near zero, fall back to a horizontal `fwd` of (0, 0, 1), giving finite output.
- [ ] Write the tests:
  - `damp` converges: at dt 0 it equals current; at large dt it gives target. damp(0, 1, 5, 1/60) twice is about damp(0, 1, 5, 1/30).
  - Hover (vel 0, acc 0) gives up = (0, 1, 0).
  - Forward acceleration 5 m/s² along +z tilts up toward +z (up.z > 0).
  - A left turn tilts up toward the turn centre.
  - `degenerate tangent`: vel 0 gives finite numbers.
- [ ] Run the tests and confirm they fail. Implement. Run the tests and confirm they pass.
- [ ] Wire it into `playLine`:
  - Use a real dt from `performance.now()`.
  - Velocity and acceleration come from central differences of `line.getPointAt` at m ± 2 m with speed `LINE_SPEED`.
  - Build the quad matrix from `quadAttitude` with `Matrix4.makeBasis(right, up, fwd)`, then slerp its quaternion with factor `1 - exp(-8·dt)`.
  - The camera target position uses `damp`-style lerps (λ 4). Its clearance height is damped separately (λ 2) rather than jumping. The look-at point is damped (λ 6).
  - Shot mode is unchanged apart from dt-based damping of the look target.
- [ ] Line colour by signal: when `signalOn`, `drawLine` gives the tube vertex colours from `signalAt` at each tube ring centre (green, amber, red). Otherwise it stays plain blue. Recolour when the signal is recomputed.
- [ ] Commit `fix(preview3d): quad-like Watch line, frame-rate independent camera`.

### Task 4: Remove the sim and fix the copy

**Files:** `preview3d.js` (delete `pbKey`, `startFly`, `buildOSD`, `buildTouchSticks`, `stopFly`, `resetDrone`, `readSticks`, `stepFly`, `physics`, `playTone` if unused, `AXES_KEY`, `DRONES` if unused, the keys/touchSticks fields, the Fly and trial buttons in `buildUI`, and `this.fly` checks). Also `style.css` (OSD, sticks, trial rules), `web/index.html:207`, `web/public/welcome/index.html`, `web/scripts/gen_seo_pages.py`, and `detail.js` / `main.js` if they reference fly mode.

- [ ] `grep -niE "gamepad|stepFly|startFly|touchStick|osd|trial|playable|Fly-It|fly it" web/src web/index.html web/public/welcome web/scripts` returns nothing for the sim (lines about the user flying the spot are fine).
- [ ] Copy: replace "playable 3D terrain previews … let you test a line" with wording about 3D previews, a Watch line flythrough and a signal planner for where to stand.
- [ ] `npx vite build` succeeds. Commit `chore: remove in-browser sim`.

### Task 5: Build, staging, prod

- [ ] Back up the code with `~/backups/fpv-spotter-code_<ts>.tgz` (web, deploy, docs, excluding web/public/data). Then rsync `web/src web/index.html web/public/welcome web/scripts` to `~/fpv-spotter-staging/web/`, tag the staging web image as rollback, and run `docker compose up -d --build web` in staging.
- [ ] Load staging in a headless browser if available, open a spot with a 3D preview, and check for no console errors. Otherwise `curl` the built JS to confirm it contains `computeSignal`.
- [ ] `smoke-test`: no new FAIL. Ask Tamair to try staging. Prod rebuild (`docker compose up -d --build web` in `~/fpv-spot-finder/deploy`, after tagging rollback) only after the OK.
- [ ] Update AGENT.md "where we left off", `.wolf` notes and the infra note.
