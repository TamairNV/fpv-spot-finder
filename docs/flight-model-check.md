# Watch line flight model against real flights (2026-12-10)

Data: 18 human-piloted flights of a 5-inch quad, motion capture at 500 Hz, about 21 minutes moving, from
"Race Against the Machine" (github.com/tii-racing/drone-racing-dataset, v3.0.0; README licence CC BY 4.0).
Indoor racing and simple laps, no tricks, so loops and split-S are not checked by this.

| | Easy laps (12 flights) | Our freestyle lines (424, outside tricks) | Race track (6 flights) |
|---|---|---|---|
| Drag, k in a = k v^2 (1/m) | 0.045 | 0.035 | 0.034 |
| Speed p50 / p95 (m/s) | 5.0 / 7.4 | 11.5 / 15.5 | 9.7 / 17.4 |
| Force p99 (g) | 2.0 | 2.7 | 6.0 |
| Tilt p50 / p95 (deg) | 20 / 46 | 21 / 64 | 67 / 102 |
| Tilt rate p95 (deg/s) | 108 | 133 | 707 |
| Sideways acceleration p95 (m/s^2) | 8.5 | 11.0 | 45.6 |
| Jerk p95 (m/s^3) | 51 | 36 | 353 |

Conclusions: deriving tilt from acceleration + gravity + drag matches measured attitude (median error 0.15 m/s^2
sideways on the easy laps). Our drag is within 4% of the race fit; below about 8 m/s real drag is closer to
linear (0.31 v), so we lean slightly too little when slow. Our lines sit between relaxed laps and flat-out racing.
Nothing was changed. Gotcha in the data: `drone_rot[0..8]` is row-major the other way round (body axes are the rows).
