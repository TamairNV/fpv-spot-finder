# US scoring funnel: design (approved by Tamair 2026-12-22)

**Why:** score a country 60x England's size without storing or processing full laser data for all of it.
**First area:** Denver and Boulder (100 x 60 km: mountains, city, plains). Heavy work runs on the Mac.

## How it works
| Level | Looks at | Keeps |
|---|---|---|
| 1 | maps only (OSM, Overture), per 1 km square | best 50% |
| 2 | + rough heights (AWS terrain tiles, Meta/WRI canopy map) | best 20% |
| 3 | thinned laser points: the real scoring, picks spots | the spots |
| 4 | full laser points, only the square round each spot | gaps, lines, 3D |

- The ranking for levels 1 and 2 is learned from England's finished scores, with the SAME sources and the SAME
  code on both sides, so nothing England-only (EA LiDAR, VOM) may go into a feature.
- **Every area keeps something:** each 20 km square keeps its best few squares, whatever the overall ranking says.
- Never dropped: squares with a known ruin or a bridge worth flying, or on a caller's list (saved spots).
- About 1% of dropped squares go through anyway and are marked `audit`, to measure what the funnel misses.
- Every square's scores, level and reason are saved before raw data is deleted, so a re-run needs no new download.

## Approaches considered
- Drop farmland by rule: simple, but weaker (squares >= 50% farm are 27% of England and hold 5% of the best spots).
- Full data everywhere: ~a month of processing for 20% of the US alone.
- **Picked:** learned ranking, cheap data first.

## Not in this step
Levels 3-4, US flying rules (FAA airspace, national parks, state and city rules), anything on the website,
deleting raw data as it cycles (one area doesn't need it).
Federal land open to the public (National Forest, BLM) isn't in the England training data: known gap.
