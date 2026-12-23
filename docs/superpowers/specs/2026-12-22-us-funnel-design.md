# US scoring funnel: design (approved by Tamair 2026-12-22)

**Why:** score a country 60x England's size without storing or processing full laser data for all of it.
**First area:** Denver and Boulder (100 x 60 km: mountains, city, plains). Heavy work runs on the Mac.

## How it works
| Level | Looks at | Keeps |
|---|---|---|
| 1 | maps only (OSM, Overture), per 1 km square | best 50% |
| 2 | + rough heights (AWS terrain tiles, Meta/WRI canopy map) | best 30% (20% kept only 93% of the best spots with worldwide data, 30% keeps 97.6%) |
| 3 | thinned laser points: the real scoring, picks spots | the spots |
| 4 | full laser points, only the square round each spot | gaps, lines, 3D |

- The ranking for levels 1 and 2 is learned from England's finished scores, with the SAME sources and the SAME
  code on both sides, so nothing England-only (EA LiDAR, VOM) may go into a feature.
- **Every area keeps something:** each 20 km square keeps its best few squares, whatever the overall ranking says.
- Never dropped: squares with a known ruin, a viaduct or a famous bridge, or on a caller's list (saved spots, not wired yet). Not every
  bridge over water: around Denver that was 18% of all squares.
- About 1% of dropped squares go through anyway and are marked `audit`, to measure what the funnel misses.
- Every square's scores, level and reason are saved before raw data is deleted, so a re-run needs no new download.

## Approaches considered
- Drop farmland by rule: simple, but weaker (squares >= 50% farm are 27% of England and hold 5% of the best spots).
- Full data everywhere: ~a month of processing for 20% of the US alone.
- **Picked:** learned ranking, cheap data first.

## Not in this step
Levels 3-4, FAA airspace, city rules nobody has read yet (Aurora, Lakewood, Westminster, Arvada...), anything on the website,
deleting raw data as it cycles (one area doesn't need it).

## What the Denver run showed (2026-12-22)
- 6,000 km2 -> 3,033 after level 1 -> 1,868 after level 2 (31%). About a minute on the Mac once downloaded.
- England check with these worldwide sources, on the half the model didn't see: 99% of the top-10% spots survive
  level 1 and 97.6% level 2; the top 1% all but fully. Neighbouring squares as extra input didn't help.
- **Public land comes from USGS PAD-US 4.1, not OSM** (`funnel/publicland.py`): OSM tags Arapaho National Forest
  `leisure=nature_reserve` but not Roosevelt or Pike. What each manager says about drones is in
  `config/us_land_rules.toml`, with the page it was read on. A square with a ban on half of it is out before ranking.
- Around Denver: 726 km2 banned (wilderness, refuges, state parks, Jeffco, Boulder city and county, Denver parks),
  377 km2 open (national forest), 252 km2 public with nobody's rule read yet. Of the 1,866 squares kept, 562 have
  confirmed open land, 503 only public land with unknown rules, 801 no public land at all.
- Download on the server (~49 MB/s, the Mac ~3.5 on Wi-Fi), shrink there (`funnel trees`), compute on the Mac.
- Overture keeps only its last two releases: set OVERTURE_RELEASE to a current one.
