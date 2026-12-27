"""Line quality on a fixed sample of real Newcastle spots (needs SPOTFINDER_DATA with the newcastle cache).

    SPOTFINDER_DATA=~/fpv-scoring/data-lines python scripts/line_stats.py [--n 60] [--profile freestyle5]

Prints coverage (spots with no line), moves per line, length, trick mix and style variety. Spot sample is the
first N spots of the saved spot list, so runs are comparable."""
import argparse, collections, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("SPOTFINDER_DATA", os.path.expanduser("~/fpv-scoring/data-lines"))
from pyproj import Transformer
from spotfinder import export, scoring
from spotfinder.config import load_region
from spotfinder.heights import HeightReader

ap = argparse.ArgumentParser()
ap.add_argument("--n", type=int, default=60)
ap.add_argument("--profile", default="freestyle5")
ap.add_argument("--spots", default=os.path.expanduser("~/fpv-scoring/line_stats_spots.json"))
a = ap.parse_args()
key = export.LINE_KEYS[a.profile]
reg = load_region("newcastle"); reader = HeightReader(reg); ground = export.Ground(reg)
pts = json.load(open(a.spots))[a.profile][: a.n]
rad = (scoring.PROFILES[a.profile].radius_cells + 0.5) * export.CELL
t0 = time.time(); nl = collections.Counter(); mv = collections.Counter(); tr = collections.Counter(); ln_m = []; styles = []
for x, y in pts:
    out = export.spot_lines(reader, x, y, key, rad, ground=ground)
    nl[len(out)] += 1
    styles.append(len({tuple(m[0] for m in l["moves"]) for l in out}))
    for l in out:
        mv[len(l["moves"])] += 1; ln_m.append(l["length_m"])
        for m in l["moves"]:
            x6 = m[6] if len(m) > 6 and m[6] else {}
            tr[x6.get("trick") or m[0]] += 1
tot = max(1, sum(tr.values())); nlines = max(1, sum(mv.values()))
print(f"{a.profile} {len(pts)} spots in {time.time() - t0:.0f}s")
print(f"  no line: {nl[0]} ({100 * nl[0] // len(pts)}%)   lines per spot: {dict(sorted(nl.items()))}")
print(f"  moves per line: mean {sum(k * v for k, v in mv.items()) / nlines:.1f}  {dict(sorted(mv.items()))}")
print(f"  length m: mean {sum(ln_m) / max(1, len(ln_m)):.0f}")
print(f"  trick mix: " + ", ".join(f"{k} {100 * v // tot}%" for k, v in tr.most_common()))
