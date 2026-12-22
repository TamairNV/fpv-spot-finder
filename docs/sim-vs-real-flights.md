# How the simulator compares with real flights

2026-12-22. Two race flights by a human pilot (nos. 14 and 16) from the TII drone racing dataset
(github.com/tii-racing/drone-racing-dataset, 5" quad, 500 Hz position, attitude, sticks and motors; README: CC BY 4.0).
The recorded sticks were fed to `web/src/sim/physics.js` and the turning it gave was compared with the recording.
Easier laps from the same set were used for drag and throttle.

| | Real | Before | Now |
|---|---|---|---|
| Delay, stick to turning (roll / pitch / yaw) | about 0-4 ms | about 42 ms (roll) | 6 / 0 / 2 ms |
| Roll acceleration, 99th percentile, deg/s² | 14,929 | 8,934 | 14,884 |
| Roll acceleration, 99.9th percentile | 19,408 | not kept | 19,363 |
| Throttle to hover | about 0.23 | 0.31 | 0.24 |

Delay is the best fit between the recorded sticks and the gyro (`cmp.py`), so any radio delay before the recording isn't in it.

What changed: `CTRL` (stick smoothing, feed-forward, motor lead), motor spin-up times, `THROTTLE_POW` (real throttle is
fuller in the middle), roughly double the sideways and rotor drag, and no hidden battery compensation on a real throttle.
Thrust lost with airspeed already matched. Level top speeds now: 144 (5"), 131 (5" + GoPro), 72 (3.5" whoop), 51 km/h (85 mm).

Limits: one kind of quad, flown racing. The other three quads are scaled from it by weight, props and motors, not
measured. No freestyle recording has been found, and no pilot has compared it with their own quad yet.

Scripts: `~/apps/fpv-spotter-wt/sim-check/real-flights/` on the server (the recordings themselves aren't kept there).

## After its pilot flew it (2026-12-22, later)

Tamair flew the 5" with a real radio: very good, wants a little more punch and a little less float. So the 5" freestyle quad (only
that one) moved off the measured race quad: thrust 57 -> 64 N, faster motors (17/21 ms), and idling props that brake when air
comes through them faster than they turn (`brake`). Full throttle from hover 6.1 -> 7.0 g; cut at 18 m/s upwards, it climbs on
for 1.51 s instead of 1.61. Hover stick 0.24 -> 0.22. Gauge: `~/apps/fpv-spotter-wt/sim-check/punch.mjs`.
