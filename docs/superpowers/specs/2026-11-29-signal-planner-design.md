# Signal planner, smoother Watch line, sim removed (design)

2026-11-29, agreed with Tamair in chat. Covers `web/src/preview3d.js` (the spot's 3D preview) and small copy changes.

## Why

At a spot, Tamair walks around looking for a good place to stand and tries to picture where the goggle antennas' beams reach.
A 90° patch is hard to picture. The current "VTX" overlay doesn't help: it only checks for a clear straight line from the
take-off pad to a point 4 m up. It has no idea of antennas, range, or power, and it treats every tree as a solid wall.
The in-browser sim (Fly-It) was a pain to map to a real radio and buggy, and dedicated sims (Liftoff, Velocidrone) do it
far better, so it goes. The Watch line looks janky: the drone doesn't rotate like a quad, and the camera jitters.

## Goals

1. **Signal planner.** Place a pilot anywhere in the 3D preview and set which way they face. Pick goggle antennas and VTX power.
   The ground is coloured: **green** = fly freely, **amber** = watch out, **red** = expect to lose video.
2. **Watch line** moves like a real quad, with a steady camera.
3. **Remove the sim**: Fly-It, gamepad mapping, touch sticks, OSD, gate time trial, flight physics.

## Non-goals

- Signal on the main 2D map or outside the preview square (approach B, rejected: no terrain data there).
- Control link (ELRS/Crossfire) range. Video almost always runs out first.
- Reflections, multipath, interference, or a guarantee of video. This is a planning estimate and the UI says so.
- An FPV-cockpit camera for Watch line (possible later).

## Anti-goals

- A wall of RF settings. Defaults have to be right for a typical UK pilot, with a few picks at most.
- Settings that suggest something illegal. In the UK, 5.8 GHz video is 25 mW unless you hold an amateur licence,
  so 25 mW is the default and higher powers say so.

## Approaches considered

- **A. In the 3D preview (chosen).** It uses the LiDAR ground, tree and building heights already loaded for each spot
  (about 160 x 160 cells, about 2 m each, so roughly 300-400 m across). It answers "where can I fly from here?" with what blocks you.
- B. On the 2D map, anywhere. No terrain or height data there, so it needs new pipeline data and server work. Much bigger.
- C. Beam wedge only, no terrain. Cheap, and helps picture 90°, but can't say what's hidden behind a tree or building.

## Design

### Signal planner (replaces the VTX overlay)

- **Pilot**: a standing figure (1.7 m antenna height) with a heading arrow. It starts at the take-off pad but is separate from it.
  Tap or drag to move it. Drag the arrow's end, or use a rotate control, to turn. The take-off pad keeps its own Move button.
- **Panel** (one compact panel, settings remembered per browser):
  - Antennas: Stubby omni, Pagoda/lollipop omni, 90° patch, Patch + omni (diversity: best of the two at each point).
  - VTX power: 25 mW (default, UK legal), 200, 400, 600, 1000 mW, with a one-line licence note above 25 mW.
  - Flying height above ground: slider 2-30 m, default 5 m.
  - Video system: Analog (default), HDZero, Digital (DJI/Walksnail). This only sets the receiver sensitivity threshold.
- **On the terrain**: the green/amber/red overlay, plus a see-through beam wedge on the ground showing the patch's half-power
  edges (when a patch is chosen). A legend, and a tag with "% green".
- **Top-down button**: puts the camera straight above the pilot, so the beam and colours are easy to read.

### Link estimate per ground cell (my call: simple, standard models)

Received power = VTX power + quad antenna (about 2 dBi, treated as omni) + goggle antenna gain toward that point
− free-space loss at 5.8 GHz − obstruction loss.

- **Goggle gain**: omnis are flat in direction (gain about 1-2.5 dBi, with a soft drop straight up/down). The patch is about 8 dBi
  on its axis, about 3 dB down at ±45° (the 90° beam), falling to about −12 dBi behind (a smooth cos^n model in both directions).
- **Terrain and buildings**: sample the path from pilot to point. Use the worst knife-edge obstruction (ITU-R P.526 single edge)
  on ground plus building tops, so being just in shadow gives amber, not instant red.
- **Trees**: add loss per metre of path through tree canopy (Weissberger-style, capped), instead of treating trees as walls.
- **Zones**: margin = received power − system sensitivity. Green ≥ 10 dB, amber 0-10 dB, red < 0 dB. Constants live in one
  table so they're easy to tune after a real field test.
- Computed on the main thread over the preview grid, recalculated while dragging (throttled to one per frame).
  The grid is small enough (about 2 M samples) for this.
- The square's edge is the limit: a note says "beyond this square isn't modelled".

### Watch line

- Work the quad's orientation out from the path: acceleration plus gravity sets which way is "up" for the quad,
  so it tilts forward into speed and rolls into turns like a real quad. The nose follows the direction of travel.
- Smooth the orientation, bank, camera position and camera look-at point against real time
  (not per frame), so it looks the same at 30 or 144 fps.
- The camera's clearance over trees and buildings is smoothed too, instead of jumping by a tree's height.
- When the signal planner is on, the line is coloured by signal along it (green/amber/red), so you see where the line
  would break up from where you're standing.
- The Clip recorder stays.

### Removing the sim

- Delete Fly-It and everything only it uses: `startFly` … `physics`, the gamepad axis storage, touch sticks, OSD,
  the time trial and its tones, its buttons and CSS. Keep the gates (the line uses them) and the shared renderer code.
- Update the copy that sells it ("playable 3D", "test a line" in `index.html`, the welcome page and generated SEO pages).
  Watch line, the 3D look and the signal planner stay.

## Constraints

- The server copy is the `server` branch. Server-side commits are not on GitHub until moved over from the Mac
  (see AGENT.md). Don't run autodeploy/update.sh.
- Deploy to staging (:8099) first so Tamair can try it, then prod (:8098) after Tamair's OK. Back up and tag rollback images first.
  Run smoke-test after.
- Keep the earlier memory and performance fixes (pooled renderer, dispose everything).

## Left to the builder

The exact gain and loss constants (within the ranges above), UI placement within the existing toolbar style,
and the figure's look.
