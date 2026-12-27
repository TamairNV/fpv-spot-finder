// The quads you can fly. Metres, kg, newtons. Body axes: +x right, +y up, -z forward.
// Thrust is static thrust of all four motors at a full battery; `pitchV` is the airspeed along the prop
// axis where thrust reaches zero at full rpm, which is what limits top speed. `brake` is the drag of idling props,
// as a share of their disc (the 5" was tuned with its pilot: harder pull, less hang; the rest leave it out).

const actual = (rc, srate, expo, yaw = [rc, srate, expo]) => ({
  type: 'actual',
  roll: { rc, srate, expo }, pitch: { rc, srate, expo }, yaw: { rc: yaw[0], srate: yaw[1], expo: yaw[2] },
  thrMid: 50, thrExpo: 0,
});

export const QUADS = {
  freestyle5: {
    label: '5" freestyle', blurb: 'Six cells, nine to one. Fast and punchy, and it drops when you cut it.',
    mass: 0.72, inertia: [0.0026, 0.0046, 0.0022], thrust: 64, pitchV: 58, tauUp: 0.017, tauDown: 0.021,
    cq: 0.014, k: [26, 13, 26], cda: [0.02, 0.017, 0.009], rotorDrag: 0.2, brake: 0.4,
    arm: [0.082, 0.078], propR: 0.0648, blades: 3, maxRpm: 27500, body: { r: 0.042, y: 0.0 }, motorY: 0.026,
    cells: 6, mah: 1300, rInt: 0.016, eff: 0.3, crash: 7.5, restitution: 0.32,
    cam: { pos: [0, 0.03, -0.068], tilt: 28, hfov: 112 }, rates: actual(7, 67, 0),
    wash: 34,
  },
  cine5: {
    label: '5" with a GoPro', blurb: 'The same quad with an action camera on top. Heavier and calmer.',
    mass: 0.86, inertia: [0.0036, 0.0058, 0.003], thrust: 57, pitchV: 58, tauUp: 0.021, tauDown: 0.03,
    cq: 0.014, k: [22, 11, 22], cda: [0.024, 0.022, 0.013], rotorDrag: 0.21,
    arm: [0.082, 0.078], propR: 0.0648, blades: 3, maxRpm: 27500, body: { r: 0.044, y: 0.0 }, motorY: 0.026,
    cells: 6, mah: 1300, rInt: 0.016, eff: 0.3, crash: 7, restitution: 0.3,
    cam: { pos: [0, 0.03, -0.068], tilt: 22, hfov: 112 }, rates: actual(6, 50, 20, [6, 40, 20]),
    wash: 30,
  },
  cinewhoop35: {
    label: '3.5" cinewhoop', blurb: 'Ducts all round. Slow and steady, forgiving near walls.',
    mass: 0.46, inertia: [0.0016, 0.0028, 0.0014], thrust: 21, pitchV: 40, tauUp: 0.024, tauDown: 0.034,
    cq: 0.011, k: [18, 9, 18], cda: [0.024, 0.034, 0.024], rotorDrag: 0.19,
    arm: [0.064, 0.064], propR: 0.0445, blades: 3, maxRpm: 31000, body: { r: 0.03, y: 0.0 }, motorY: 0.012, duct: 0.0515,
    cells: 4, mah: 850, rInt: 0.022, eff: 0.28, crash: 9, restitution: 0.42,
    cam: { pos: [0, 0.034, -0.062], tilt: 15, hfov: 112 }, rates: actual(5, 40, 25, [5, 36, 25]),
    wash: 26,
  },
  whoop85: {
    label: '85 mm whoop', blurb: 'Tiny, light, bounces off things. Wind and wash push it about.',
    mass: 0.072, inertia: [0.000062, 0.00011, 0.00006], thrust: 2.75, pitchV: 23, tauUp: 0.018, tauDown: 0.026,
    cq: 0.0062, k: [22, 11, 22], cda: [0.0052, 0.0068, 0.0052], rotorDrag: 0.026,
    arm: [0.03, 0.03], propR: 0.0202, blades: 3, maxRpm: 44000, body: { r: 0.017, y: 0.0 }, motorY: 0.006, duct: 0.0238,
    cells: 2, mah: 550, rInt: 0.05, eff: 0.25, crash: 11, restitution: 0.5,
    cam: { pos: [0, 0.022, -0.02], tilt: 18, hfov: 118 }, rates: actual(7, 60, 10, [7, 50, 10]),
    wash: 34,
  },
};
export const QUAD_KEYS = Object.keys(QUADS);

export const quadForProfile = (profile) => ({ freestyle5: 'freestyle5', cine5: 'cine5', cine85: 'whoop85' }[profile] || 'freestyle5');
