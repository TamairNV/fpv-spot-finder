import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  damp,
  dampFactor,
  quadAttitude,
  CAM_MODES,
  validCamMode,
  nextCamMode,
  fpvCameraBasis,
  autoSlowFactor,
  occluderFadeStep,
  placeChaseCamera,
} from '../src/linemotion.js';

const finite = (v) => [v.x, v.y, v.z].every(Number.isFinite);
const len = (v) => Math.hypot(v.x, v.y, v.z);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

test('damp converges and is frame-rate independent', () => {
  assert.equal(damp(0, 1, 5, 0), 0);
  assert.ok(Math.abs(damp(0, 1, 5, 100) - 1) < 1e-9);
  const twice = damp(damp(0, 1, 5, 1 / 60), 1, 5, 1 / 60);
  assert.ok(Math.abs(twice - damp(0, 1, 5, 1 / 30)) < 1e-9);
});

test('hover is level', () => {
  const { up, fwd } = quadAttitude({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(up.y - 1) < 1e-9);
  assert.ok(Math.abs(len(fwd) - 1) < 1e-9);
});

test('accelerating forward tilts the nose down (up leans forward)', () => {
  const { up, fwd } = quadAttitude({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: 5 });
  assert.ok(up.z > 0.3);
  assert.ok(fwd.z > 0.8);
  assert.ok(Math.abs(up.x * fwd.x + up.y * fwd.y + up.z * fwd.z) < 1e-9, 'fwd is perpendicular to up');
});

test('turning left banks into the turn', () => {
  // moving +z, centripetal acceleration toward +x (centre of the turn)
  const { up } = quadAttitude({ x: 0, y: 0, z: 12 }, { x: 8, y: 0, z: 0 });
  assert.ok(up.x > 0.3);
});

test('degenerate tangent', () => {
  const { up, fwd } = quadAttitude({ x: 0, y: 0, z: 0 }, { x: 0, y: -9.81, z: 0 });
  assert.ok(finite(up) && finite(fwd));
  const r2 = quadAttitude({ x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 });
  assert.ok(finite(r2.up) && finite(r2.fwd));
});

test('cruising at constant speed pitches forward against drag', () => {
  // 5" freestyle at 15 m/s: thrust must cancel drag (0.035·v²) as well as gravity -> ~39° nose down
  const { up } = quadAttitude({ x: 0, y: 0, z: 15 }, { x: 0, y: 0, z: 0 }, 9.81, 0.035);
  const tilt = (Math.acos(up.y) * 180) / Math.PI;
  assert.ok(up.z > 0, 'leans into the direction of travel');
  assert.ok(tilt > 33 && tilt < 45, `tilt ${tilt}`);
  // no drag argument keeps the old behaviour (level at constant speed)
  assert.ok(Math.abs(quadAttitude({ x: 0, y: 0, z: 15 }, { x: 0, y: 0, z: 0 }).up.y - 1) < 1e-9);
});

test('camera mode cycling and validation', () => {
  assert.deepEqual(CAM_MODES, ['chase', 'fpv', 'pilot', 'side', 'top']);
  assert.equal(validCamMode('fpv'), 'fpv');
  assert.equal(validCamMode('"pilot"'), 'pilot');
  assert.equal(validCamMode('bogus'), 'chase');
  assert.equal(validCamMode(null), 'chase');
  assert.equal(nextCamMode('chase'), 'fpv');
  assert.equal(nextCamMode('fpv'), 'pilot');
  assert.equal(nextCamMode('pilot'), 'side');
  assert.equal(nextCamMode('side'), 'top');
  assert.equal(nextCamMode('top'), 'chase');
});

test('fpvCameraBasis applies 25 deg uptilt and forms an orthonormal right-handed basis', () => {
  const { right, up, back, look } = fpvCameraBasis({ x: 0, y: 0, z: 1 }, { x: 0, y: 1, z: 0 }, 25);
  assert.ok(Math.abs(len(right) - 1) < 1e-9);
  assert.ok(Math.abs(len(up) - 1) < 1e-9);
  assert.ok(Math.abs(len(back) - 1) < 1e-9);
  assert.ok(Math.abs(dot(right, up)) < 1e-9);
  assert.ok(Math.abs(dot(right, back)) < 1e-9);
  assert.ok(Math.abs(dot(up, back)) < 1e-9);
  // Look direction tilted 25 deg upward from +Z toward +Y
  const pitchDeg = (Math.asin(look.y) * 180) / Math.PI;
  assert.ok(Math.abs(pitchDeg - 25) < 1e-6, `got pitch ${pitchDeg}`);
  // Determinant of [right, up, back] must be +1 (right-handed, no reflection)
  const cross = {
    x: right.y * up.z - right.z * up.y,
    y: right.z * up.x - right.x * up.z,
    z: right.x * up.y - right.y * up.x,
  };
  assert.ok(Math.abs(dot(cross, back) - 1) < 1e-9);
});

test('fpvCameraBasis level mode keeps horizon flat with zero roll or pitch wobble', () => {
  // Quad strongly banked and nose-down during a diving turn
  const { right, up, back, look } = fpvCameraBasis(
    { x: 0.6, y: -0.5, z: 0.62 },
    { x: -0.5, y: 0.7, z: 0.5 },
    25,
    true,
  );
  assert.deepEqual(up, { x: 0, y: 1, z: 0 });
  assert.equal(look.y, 0);
  assert.equal(right.y, 0);
  assert.ok(Math.abs(len(look) - 1) < 1e-9);
  assert.ok(Math.abs(dot(right, look)) < 1e-9);
  const cross = {
    x: right.y * up.z - right.z * up.y,
    y: right.z * up.x - right.x * up.z,
    z: right.x * up.y - right.y * up.x,
  };
  assert.ok(Math.abs(dot(cross, back) - 1) < 1e-9);
});

test('autoSlowFactor slows to 0.5x within 8 m and eases smoothly back to 1x', () => {
  assert.equal(autoSlowFactor(0), 0.5);
  assert.equal(autoSlowFactor(8), 0.5);
  const mid = autoSlowFactor(9.5);
  assert.ok(mid > 0.7 && mid < 0.8, `midpoint smoothstep: ${mid}`);
  assert.equal(autoSlowFactor(11), 1);
  assert.equal(autoSlowFactor(50), 1);
  assert.equal(autoSlowFactor(Infinity), 1);
});

test('occluderFadeStep fades to 0.25 when hit and recovers to 1.0 over 0.4 s', () => {
  let a = 1;
  for (let i = 0; i < 20; i++) a = occluderFadeStep(a, true, 0.016);
  assert.equal(a, 0.25);
  // Halfway through 0.4 s recovery (0.2 s) -> halfway from 0.25 to 1.0 (= 0.625)
  const half = occluderFadeStep(0.25, false, 0.2);
  assert.ok(Math.abs(half - 0.625) < 1e-9);
  const full = occluderFadeStep(0.25, false, 0.4);
  assert.equal(full, 1);
});

test('placeChaseCamera keeps chase camera out of tree crowns by shifting sideways or lifting above obstacles', () => {
  const groundAt = () => 0;

  // 1) Open space: leaves chase position unchanged
  const openPos = { x: 0, y: 5.2, z: 8.5 };
  const openRes = placeChaseCamera({
    pos: openPos,
    quad: { x: 0, y: 2, z: 0 },
    vel: { x: 0, y: 0, z: -12 },
    groundAt,
    topAt: () => 0,
  });
  assert.deepEqual(openRes, openPos);

  // 2) Skim beside a 14 m tree line on the left (x <= -2): chase pos at x = -0.5 sits inside sideRadius=3.0
  // Should move sideways onto the open flight-path side (x > 1.0) at chase height instead of entering crowns
  const edgeTop = (x) => (x <= -2 ? 14 : 0);
  const out = { x: 0, y: 0, z: 0 };
  const sideRes = placeChaseCamera({
    pos: { x: -0.5, y: 5.2, z: 8.5 },
    quad: { x: 0.8, y: 2, z: 0 },
    vel: { x: 0, y: 0, z: -12 },
    groundAt,
    topAt: edgeTop,
    clearM: 2.5,
    sideRadius: 3.0,
    out,
  });
  assert.equal(sideRes, out, 'must reuse caller-supplied out object');
  assert.ok(sideRes.x >= 1.0, `expected sideways shift away from left tree edge (x >= 1.0), got x=${sideRes.x}`);
  assert.equal(sideRes.y, 5.2, 'expected low chase height preserved when open side clears crowns');
  assert.equal(edgeTop(sideRes.x), 0, 'camera must not sit inside tree crown');

  // 3) Surrounded on both sides by 14 m canopy: must lift above crown top + clearM (>= 16.5 m)
  const canopyTop = () => 14;
  const liftRes = placeChaseCamera({
    pos: { x: 0, y: 5.2, z: 8.5 },
    quad: { x: 0, y: 2, z: 0 },
    vel: { x: 0, y: 0, z: -12 },
    groundAt,
    topAt: canopyTop,
    clearM: 2.5,
    sideRadius: 3.0,
  });
  assert.ok(liftRes.y >= 16.5 - 1e-6, `expected lift above 14+2.5 m canopy, got y=${liftRes.y}`);
});

test('placeChaseCamera stays continuous with bounded acceleration past a tree edge at 60 Hz and never enters a crown', () => {
  const groundAt = () => 0;
  // Discrete 14 m tree edge along x <= -2, z in [-20, 0]
  const treeTop = (x, z) => (x <= -2 && z >= -20 && z <= 0 ? 14 : 0);
  const dt = 1 / 60;

  // 1) Direct stateless evaluation at 60 Hz along a 12 m/s pass right beside the crown edge
  const directPts = [];
  for (let i = 0; i <= 240; i++) {
    const z = 10 - 12 * (i * dt);
    directPts.push(placeChaseCamera({
      pos: { x: -0.5, y: 5.2, z },
      quad: { x: 0.5, y: 2, z: z - 8.5 },
      vel: { x: 0, y: 0, z: -12 },
      groundAt,
      topAt: treeTop,
      clearM: 2.5,
      sideRadius: 3.0,
    }));
  }

  let maxDirectAcc = 0;
  for (let i = 0; i < directPts.length; i++) {
    const p = directPts[i];
    const top = treeTop(p.x, p.z);
    assert.ok(!(top > 0 && p.y < top), `direct camera entered crown at step ${i}: (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`);
    if (i >= 2) {
      const a = Math.hypot(
        directPts[i].x - 2 * directPts[i - 1].x + directPts[i - 2].x,
        directPts[i].y - 2 * directPts[i - 1].y + directPts[i - 2].y,
        directPts[i].z - 2 * directPts[i - 1].z + directPts[i - 2].z,
      ) / (dt * dt);
      if (a > maxDirectAcc) maxDirectAcc = a;
    }
  }
  // Old discrete lookup jumped > 10,000 m/s^2 at cell edges; smooth lattice kernel stays well bounded
  assert.ok(maxDirectAcc < 600, `direct chase camera acceleration spiked to ${maxDirectAcc.toFixed(1)} m/s^2`);

  // 2) Simulated preview3d.js pre- and post-damping chase loop past the same tree edge
  let cam = null;
  const dampedPts = [];
  for (let i = 0; i <= 240; i++) {
    const z = 10 - 12 * (i * dt);
    const quad = { x: 0.5, y: 2, z: z - 8.5 };
    const vel = { x: 0, y: 0, z: -12 };
    const want = placeChaseCamera({
      pos: { x: -0.5, y: 5.2, z },
      quad,
      vel,
      groundAt,
      topAt: treeTop,
      clearM: 2.5,
      sideRadius: 3.5,
    });
    if (!cam) {
      cam = { ...want };
    } else {
      const f = dampFactor(6, dt);
      cam.x += (want.x - cam.x) * f;
      cam.y += (want.y - cam.y) * f;
      cam.z += (want.z - cam.z) * f;
      cam = placeChaseCamera({
        pos: cam,
        quad,
        vel,
        groundAt,
        topAt: treeTop,
        clearM: 2.5,
        sideRadius: 3.5,
      });
    }
    dampedPts.push({ ...cam });
  }

  let maxDampedAcc = 0;
  for (let i = 0; i < dampedPts.length; i++) {
    const p = dampedPts[i];
    const top = treeTop(p.x, p.z);
    assert.ok(!(top > 0 && p.y < top), `damped camera entered crown at step ${i}`);
    if (i >= 2) {
      const a = Math.hypot(
        dampedPts[i].x - 2 * dampedPts[i - 1].x + dampedPts[i - 2].x,
        dampedPts[i].y - 2 * dampedPts[i - 1].y + dampedPts[i - 2].y,
        dampedPts[i].z - 2 * dampedPts[i - 1].z + dampedPts[i - 2].z,
      ) / (dt * dt);
      if (a > maxDampedAcc) maxDampedAcc = a;
    }
  }
  assert.ok(maxDampedAcc < 600, `damped+guarded chase camera acceleration spiked to ${maxDampedAcc.toFixed(1)} m/s^2`);
});
