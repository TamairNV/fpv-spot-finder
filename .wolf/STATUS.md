---
description: session handoff, regenerate with /handoff when a quest finishes
budget_tokens: 1000
---
# STATUS — fpv-spot-finder

> Single source of truth for resuming work. Read this FIRST when starting a session.
> Update this file at the end of every work phase so the next `/clear` resumes in 1 read.
> Last updated: 2026-11-24

---

## ✅ Done

<!-- Move items here from "🚀 Next phase" when finished. Group by area. -->

- **2026-11-24 — Web performance & crash/freeze optimization (prod `:8098` + staging `:8099`)**:
  - Pooled single `THREE.WebGLRenderer` + canvas across `Preview3D` instances (`preview3d.js`), added `webglcontextlost`/`restored` handling, merged contiguous water quads, thinned dense urban boxes (>2800), shared gate & lone-tree geometries/materials, removed per-frame `Vector3` churn in `playLine()`, and fixed full disposal of quad, shadow maps, and VTX canvas.
  - Lowered `sat3d.js` caches (`MAX_TILES=48`, `MAX_SATS=4`, `768px` desktop, `anisotropy=2`) and released evicted canvases; lowered `PIXEL_CACHE_MAX=6`.
  - Deferred `Preview3D` mount in `detail.js` until `detailsReady` settles and stopped double `showSpot()` rebuilds in `main.js`; hid `#map` behind fullscreen 3D (`style.css`).
  - Defaulted `terrain` off and gated MapLibre `setTerrain()` on `zoom >= 13 && pitch >= 8` (`zoomend`/`pitchend` only); capped `maxTileCacheSize` / `pixelRatio`, lazy-loaded `heat` and `legal` PNGs on `zoomend`, cleared inactive `LegalLookup` buffers (`legal.js`), removed eager profile prefetching, added viewport culling for `others-dots` (`national.js`), added O(1) `byId` lookup + `_baseHay` + `lastSpotsSig` dedup in `main.js`.
  - Switched `thumbs.js` to async `toBlob` + IndexedDB `Blob` storage + 120-entry LRU object-URL cache; updated `sw.js` to `fpv-spots-v4` with cache-first fix, throttled tile pruning, and core-only precache.
  - Backup `~/backups/fpv-spotter-code_20261124-180030.tgz`, rollback tag `fpv-spotter-web:rollback-20261124-180030`, `smoke-test`: 18 pass, 3 warn, 0 fail.

---

## 🚀 Next phase

**Goal:** _<what we're building next, in 1 sentence>_

### Acceptance criteria
1. _<concrete user-visible outcome>_
2. _<...>_

### Files to create / edit
| Type | File | Content |
|---|---|---|
| new | `path/to/file.ts` | _what it does_ |

### Closed decisions
- _<choice + reasoning>_

### Open decisions
- _<question to ask the user before coding>_

---

## 📁 Active architecture

- **Stack:** _<frameworks, libraries, runtime>_
- **Key tables / modules:** _<list>_
- **Patterns:** _<conventions enforced project-wide>_

---

## ⚠️ External blockers (don't block coding)

- _<env vars, secrets, external accounts, manual steps>_

---

## 🔧 Useful commands

```bash
# add the most-used commands here so the next session has them ready
```

---

## 📚 References (read IF needed)

- `.wolf/cerebrum.md` — User Preferences + Do-Not-Repeat + Decision Log
- `.wolf/anatomy.md` — token-efficient file index
- `.wolf/buglog.json` — known bugs + fixes
