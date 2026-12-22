# Fly it: a flyable sim of the real spot (design + task list)

Approved by Tamair 2026-12-22. Branch `spot-sim` off `real3d`. Staging only; prod needs a separate OK.
Built by Claude (Opus 5.6), physics and radio code reviewed by GPT-6.3 Astra. No agy.

## Why
Practise the real spot before going, and learn where the video drops from where you'll stand. The first sim was removed
on 2026-11-29 because mapping a real radio was a pain, it was buggy, and Liftoff/Velocidrone fly better. So: the radio
comes first, and the selling point is the real place with a realistic analog link, not a generic sim.

## Asked for
- Flies well. Very easy to set up; every setting saves itself.
- Good drone models.
- Tamair's radio: Jumper Bumblebee (EdgeTX: USB id 1209:4F54, CH1-8 = axes 0-7).
- Realistic analog static.

## Anti-goals
A settings wall. A fake VHS filter instead of a radio link. Touch sticks. Anything that suggests flying there is allowed.

## Approaches
1. Extend the 3D view with a separately loaded module (picked): same world, lights and signal model, no cost until tapped.
2. A separate sim page: clean, but duplicates the loader and loses the pilot position and spot context.
3. Unity/WebGL build: better tools, tens of MB, a second renderer and none of the existing scene code.

## Parts (`web/src/sim/`, loaded on tap)
| File | Job |
|---|---|
| `rates.js` | Betaflight Actual / Betaflight / Quick rates + throttle curve (from BF 4.5 rc.c), CLI paste parser. Pure |
| `quads.js` | The quads: mass, inertia, thrust, drag, prop, camera, default rates. Pure |
| `physics.js` | 1 kHz rigid body, 4 lagged motors, rate controller + airmode mixer, inflow, drag, prop wash, ground effect, battery, contacts. Pure |
| `world.js` | Collision from the meshes that are drawn (what you see is what you hit), trees, wires, water. Pure |
| `radio.js` | Radio detection, one-tap EdgeTX guess, 4-move set-up, switches, saved per radio. Pure |
| `link.js` | Video link per scan line: margin (signal.js), quad antenna null, Rician fading in space, sync and colour lock. Pure |
| `analog.js` | GPU: lens + camera, composite NTSC encode, FM noise and clicks, decode |
| `dronemodel.js` | The quads in 3D |
| `osd.js`, `sound.js`, `flysim.js`, `sim.css` | Betaflight-style OSD (inside the video, so static eats it), motors, loop + UI |

## The static, for real
FM video is modelled, not painted. Carrier-to-noise per scan line comes from the link estimate plus fading that depends
on where the quad is (half-wave spacing 2.6 cm). Above ~10 dB: grain, colour noise first. Around threshold: clicks
("sparklies"), rate ~ erfc(sqrt(CNR)). Below: the picture fades by 1 - exp(-CNR), lines tear as horizontal sync slips,
the picture rolls when vertical sync goes, colour drops out when the burst can't lock.

## Tasks
1. rates, quads, physics, world + tests  2. radio + tests  3. link + analog pass + tests  4. drone models
5. OSD, sound, UI, hook into preview3d.js  6. browser check (desktop, fake Bumblebee, crash, reload keeps settings)
7. Astra review, fixes  8. staging, E2E, smoke-test, notes
