# Simulator: show the line (approved 2026-12-22)

Why: see where the spot's line goes while flying it, to learn it. Before: two rings ahead, or a 70 cm pipe meant for looking at from above.

- Flight tab, "Show the line": Off / Next stretch / Whole line, kept separately for "Fly around" (starts Off) and "Fly the line" (starts Next stretch).
- A thin see-through ribbon 0.5 m under the path, on the quad's own belly side (so outside the bend and outside a loop, like a track). Fades close to the camera, faint through trees and walls. Its shading runs forward, so the direction shows.
- Next stretch = 60 m from the nearest part of the line. In a run it keeps starting before the next ring that has to be flown until you've been through it (it does show what comes after), and turns round on the way back.
- A tag where each move starts, not on the way back (moves aren't flown backwards).
- Line picker in the menu when the spot has more than one. One line at a time; best times were already per line.
- The old switch now does gaps and power lines only.
- Part of the camera picture, so the static breaks it up too.

Approaches: reuse the 3D view's pipe (blocks the camera), more rings (doesn't show the path between them), a ribbon (picked).
Code: `sim/linetrack.js` (pure), `sim/lineshow.js` (drawing), wiring in `sim/flysim.js`, `showLine` in `sim/settings.js`.
