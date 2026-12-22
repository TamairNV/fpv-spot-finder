# Does the laser point cloud improve Newcastle spot scores?

**Keep the weights at zero. A gain is not provable with the known spots we have.** The combined features and open-under canopy selected zero in every fold. The two penalties each added 2.0 percentage points of pooled recall@50, but lowered pooled MRR and had confidence intervals spanning zero against both the existing scorer and shuffled controls.

## Results

I ran the stock `eval` at `e519ca034d5e10cdad1646d560d540731df7ed39` on the existing Newcastle cache. The catalogue in this checkout contains 55 spots. Newcastle contributes 36 places and 48 drone–spot pairs. The existing cache already has 1 m nDSM coverage averaging 65.1% and an EA vegetation-model fraction averaging 21.7%. The point cloud observes 83.9% of the box and 96.2% of the area in cells classified as land. All 36 known spot centre cells had some coverage. [Saved baseline with each spot's rank and score](laz-scoring-baseline.json)

| Run | Pairs | Found / listed lower / park only / missed | Recall@50 | MRR | Median percentile | Δ MRR vs baseline (95% CI) | Δ MRR vs shuffle (95% CI) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Stock freestyle5 | 15 | 5 / 5 / 0 / 5 | 33.3% | 0.1497 | 99.5 | — | — |
| Stock cine5 | 29 | 17 / 11 / 0 / 1 | 58.6% | 0.0846 | 99.8 | — | — |
| Stock cine85 | 4 | 4 / 0 / 0 / 0 | 100.0% | 0.1826 | 100.0 | — | — |
| Held-out baseline, pooled | 37 | — | 50.7% | 0.0841 | — | — | — |
| Held out, open under canopy | 37 | — | 50.7% | 0.0841 | — | 0.0000 [0.0000, 0.0000] | +0.0012 [−0.0056, +0.0083] |
| Held out, foliage density | 37 | — | 52.7% | 0.0535 | — | −0.0306 [−0.0998, +0.0069] | −0.0308 [−0.0951, +0.0047] |
| Held out, off-map solids | 37 | — | 52.7% | 0.0652 | — | −0.0189 [−0.0598, +0.0029] | −0.0198 [−0.0586, +0.0023] |
| Held out, all three | 37 | — | 50.7% | 0.0841 | — | 0.0000 [0.0000, 0.0000] | +0.0010 [−0.0071, +0.0101] |

Recall@50 is the fraction of known spots with a matching ranked pin in the top 50. Mean reciprocal rank (MRR) averages `1 / rank`, with zero credit when there is no matching ranked pin. The percentile is for the best-scoring cell near the known spot, compared with Newcastle land cells. A high percentile can still lead to a miss on the list because pins are spaced apart and only eligible cells can be picked.

The real-data fits used 0.05 in one fold each for density and solids, and zero in the other four. Both penalties moved the freestyle5 pin for Herd Sand and the Groyne into the top 50 (53 → 43 with density, 53 → 48 with solids). Cine5 stayed at 12 hits in 21 pairs, with MRR dropping from 0.0858 to 0.0494 for density and 0.0634 for solids. Finchale Priory moving from first to sixth and second, respectively, accounts for most of that loss. Cine85 stayed at 4 of 4 under every real-data fit. For each penalty the pooled recall gain was +2.0 percentage points with a 95% interval of [0.0, +6.0]. The pooled means of the shuffled controls were 0.0829 MRR for open-under, 0.0843 for density, 0.0850 for solids and 0.0831 for all three.

## What the test changed

- **Open under canopy** boosts the share of observed canopy columns with 2–8 m of clear vertical room. The scorer weights this share by how much of the window is canopy.
- **Foliage density** penalizes the average share of laser returns classified as vegetation over 1 m. The surveys are mostly leaf-off.
- **Off-map solids** penalizes the share of observed pixels containing a hard return away from mapped building and way pixels. It can include map misalignment and classification errors.

The loader aggregates the 1 m layers to 50 m cells. The profile windows reach 100 m for freestyle5, 150 m for cine5 and 50 m for cine85. Fully unobserved cells get zero adjustment, and partial coverage contributes only its observed area. These are vertical measurements and return classifications. The experiment assumes clearance is desirable and density and off-map solids are costs. The data cannot establish that an individual line is physically clear.

I froze the existing rule scale, taste model, eligibility, anchors, spacing and list threshold. I tested each term alone and all three with a shared strength at 0, 0.025 or 0.05 on the calibrated rule scale. For each of five folds, I chose the strength with the highest training-place MRR and took the smaller strength on ties. Each place contributed equally to the training average. Entries with overlapping eval search areas shared a group across drones and six groups overlapping scorer taste seeds were excluded. The test has 25 place groups and 37 drone–spot pairs (12 freestyle5, 21 cine5, 4 cine85).

For each variant I report the change on held-out places and use the same folds and training procedure on eight shuffled controls. Shuffling permutes 50 m locations among observed cells with similar coverage and the same land/water status. The three terms move together, preserving their association at a cell while breaking the original spatial pattern. The 95% intervals use 10,000 paired bootstrap resamples of whole places. Intervals against the shuffled control condition on those eight shuffles. They describe variation within this place sample and do not measure the uncertainty of transfer to another region.

I use MRR as the primary metric. For a clear gain, I require the pooled 95% intervals to clear zero against both the existing scorer and the shuffled control, with no decline in pooled recall@50. The existing scorer has already been developed around Newcastle. These folds hold out places from the LAZ weight choice, and the intervals condition on the fitted folds.

## Map changes with all three weights set to 0.05

The held-out combined fit leaves the map unchanged. To show where the features could matter, I ran the fixed 0.05-per-term setting and filled 300 ranked pins per drone for both maps. I kept the usual eligibility, spacing and anchor rules and lifted the score floor for this comparison. I counted exact 50 m pin changes and also matched pins one-to-one within 100 m.

- **freestyle5** replaced 95 exact pins and 40 locations.
- **cine5** replaced 117 exact pins and 56 locations. With the normal score floor it could fill 244 places before the change and 230 afterward.
- **cine85** replaced 107 exact pins and 48 locations.

The 10 largest rises entered the top 300 and the 10 largest falls left it, using proximity to match locations. “Out” means no matched pin within 100 m in that list, so a pin that shifted 112 m can appear as both an exit and an entry. Score changes below refer to the specified cell on the 0–100 score scale. A pin can enter even if its score falls, when nearby alternatives lose more and the spacing rules choose a different cell.

### Ten largest rises

1. **Redheugh Bridge**, cine5, BNG 424575 562925, out → #7. Fell 1.8 score points, while the former #8 at King Edward VII Bridge 141 m away lost 2.8, with a larger off-map solids cost.
2. **The Heaps Country Park**, freestyle5, BNG 409125 550725, out → #15. Open-under canopy outweighed both costs for a 0.5-point gain. The previous pin 112 m away lost 0.5.
3. **Queen Elizabeth II Bridge**, cine85, BNG 424675 563475, out → #16. Lost 3.0 points, while the former #10 112 m away lost 4.3 and had a larger solids cost.
4. **By Bywell Castle**, cine5, BNG 405025 561925, out → #21. Lost 0.7 points from the two costs. The old riverside pin 112 m away lost 2.1 with more foliage and off-map solids.
5. **Hylton Viaduct**, cine5, BNG 434825 556575, out → #24. The replacement lost 1.8 points. The old pin 141 m away lost 4.3 with a larger solids cost.
6. **King Edward VII Bridge**, cine85, BNG 424725 563025, out → #25. Lost 2.4 points. The nearby Redheugh pin 112 m away lost 4.1, with a larger solids cost.
7. **Causey Arch**, cine85, BNG 420025 555875, out → #28. Clearance and foliage cancelled. Its remaining solids cost lowered the score by 0.3 points, compared with 1.8 at the old pin 112 m away.
8. **Jesmond Dene**, cine85, BNG 425475 567375, out → #37. Clearance and foliage cancelled. Its solids cost lowered the score by 0.6 points. The nearest old pin, 141 m away, lost 4.3.
9. **Riverside Park, Hebburn**, freestyle5, BNG 430075 564325, out → #41. Clearance narrowly outweighed the costs for a 0.1-point gain. The old pin 112 m away lost 2.3.
10. **Near Horsley Hill**, cine5, BNG 439075 566125, out → #49. Lost 2.4 points, mostly from off-map solids. Its neighbouring former #44 lost 3.6 and was 112 m away.

### Ten largest falls

1. **King Edward VII Bridge**, cine5, BNG 424675 563025, #8 → out. The solids cost drove a 2.8-point loss. Redheugh Bridge 141 m away took #7.
2. **By Paddy Freeman’s Park**, freestyle5, BNG 425525 567425, #8 → out. Clearance and foliage cancelled and solids cost 1.6 score points. The nearest new ranked pin was 335 m away.
3. **King Edward VII Bridge**, cine85, BNG 424575 563425, #10 → out. The solids cost reached full strength and the pin lost 4.3 points. A pin 112 m away took #16.
4. **The Heaps Country Park**, freestyle5, BNG 409225 550675, #16 → out. The two costs outweighed the clearance boost by 0.5 score points. Its replacement 112 m away gained 0.5.
5. **Hylton Viaduct**, cine5, BNG 434925 556675, #22 → out. The solids cost reached full strength and drove a 4.3-point loss. The replacement 141 m away lost 1.8.
6. **Redheugh Bridge**, cine85, BNG 424625 562975, #23 → out. Foliage and off-map solids together outweighed clearance by 4.1 score points. A pin 112 m away took #25.
7. **By Armstrong Park**, cine85, BNG 426375 565975, #26 → out. Clearance and foliage cancelled and the solids cost lowered the score by 0.5 points. The nearest new pin was 206 m away at #39, so selection had effects beyond this pin’s score change.
8. **Causey Arch**, cine85, BNG 420125 555925, #33 → out. Clearance and foliage cancelled and solids lowered the score by 1.8 points. The pin 112 m away lost only 0.3.
9. **Near Horsley Hill**, freestyle5, BNG 439775 565225, #37 → out. The open-under boost was small and the solids cost drove a 2.1-point loss. The nearest new pin was 112 m away at #77.
10. **By River Tyne, Stocksfield Hall**, cine5, BNG 405125 561975, #41 → out. Foliage and solids outweighed clearance for a 2.1-point loss. The pin near Bywell Castle 112 m away lost 0.7.

## Evidence that would settle it

Freeze the features and candidate weights, then evaluate on independently labelled places in multiple regions. Collect both good and poor candidate sites for each drone, including under-canopy routes, dense woodland and confirmed off-map structures. Check a sample on the ground or on recent footage in leaf-on and leaf-off conditions. Include enough independent places to resolve a useful gain, for example a confidence interval narrow enough to distinguish a five-percentage-point recall improvement from zero, and require MRR to beat both controls. The four Newcastle cine85 labels and the absence of independent checks on the mapped adjustments are the main limits here. The cached web output had no bando layer to grade.

## Reproduce

```sh
export SPOTFINDER_DATA="$PWD/data" SPOTFINDER_WEB_DATA="$PWD/data/web"
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 GDAL_NUM_THREADS=1
nice -n 10 /home/tnv/fpv-scoring/base/.venv/bin/python -m spotfinder eval \
  --region newcastle --workers 1 --json data/out/laz-baseline.json
nice -n 10 /home/tnv/fpv-scoring/base/.venv/bin/python -m scripts.laz_scoring_test \
  --laz-dir /mnt/fpv2tb/lidar-laz/derived --out data/out/laz-study.json
```

Use `--laz-dir /mnt/fpv2tb/lidar-laz/derived` on `eval` or `score` to load the experimental features. `--laz-weights OPEN DENSITY HARD` takes non-negative magnitudes and defaults to `0 0 0`. The experiment writes its report locally. It uses cached Newcastle inputs and needs no download.
