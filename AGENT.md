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
| Folder | `~/fpv-spot-finder` |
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

- ~/fpv-spot-finder-data (the Mac rsyncs pipeline output every 10 min); `mine/` is mounted read-only into web.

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
- 2026-11-25 (branch scoring/feedback, not deployed): added `python -m spotfinder feedback-export --db <spotter.db>` (read-only; anonymous crowd ratings -> config/ratings/<region>.json, ground-truth flags -> config/feedback/<region>.json; min 2 people per spot, counts only), per-profile recall@50/MRR in `eval`, and `python -m spotfinder fit` (proposes weights into config/weights_proposed.json, never edits PROFILES). 19 known spots outside the North East added with source URLs. Next: a venv on the server for the export cron (live checkout has none); decide whether to adopt the proposed weights (freestyle5 drops `space` and `permission` to 0, review that).
- 2026-11-25: Scoring improvements (review findings 2-8; #1 legality ranking left for later) on branch `scoring/merged` (lab worktrees in ~/fpv-scoring, not the deploy folder): fixed-scale taste with share ramp + 5 cine5 seeds, MIN_LIST 0.4 and absolute heat, frozen score scale (`score --region newcastle --set-scale`, SCORING_VERSION 3), noisy-OR subjects + centre hazard/road caps + places_w busy, scoring halo/ownership across regions, `--lidar built+top`, LiDAR confidence, beam run search, `feedback-export` and `fit` commands, 19 known spots outside the NE. 86 tests pass. Newcastle eval on built-up LiDAR: old code 22 found/17 listed/9 missed -> 23/17/8. Next (on the Mac): recompute features for every region, `score --region newcastle --set-scale`, then `score --region all`; review config/weights_proposed.json (keep `permission`).
