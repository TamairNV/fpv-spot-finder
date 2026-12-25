// What you stand on at a quay or a railway platform: its paving, exactly where it is drawn. The ground model under it slopes into the river.
const CELL = 8;

/** br: parts as the page has them (metres). The paving as triangles, nine numbers each; null without any */
export function quayTops(br) {
  const out = [];
  for (const { k, v, f } of br || []) {
    if (k !== 'quay' && k !== 'platform' && k !== 'edge') continue;
    for (let t = 0; t < f.length; t += 3) {
      const [a, b, c] = [f[t] * 3, f[t + 1] * 3, f[t + 2] * 3];
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      const ny = uz * wx - ux * wz, len = Math.hypot(uy * wz - uz * wy, ny, ux * wy - uy * wx);
      if (Math.abs(ny) > 0.6 * len && len > 1e-6) out.push(v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1], v[c + 2]);
    }
  }
  return out.length ? Float32Array.from(out) : null;
}

/** (x, z) -> height of the paving there, -Infinity beside it */
export function quayFloor(tris) {
  if (!tris?.length) return () => -Infinity;
  const at = new Map(), key = (i, j) => i * 4096 + j;
  for (let t = 0; t < tris.length; t += 9) {
    const [x0, x1] = [Math.min(tris[t], tris[t + 3], tris[t + 6]), Math.max(tris[t], tris[t + 3], tris[t + 6])];
    const [z0, z1] = [Math.min(tris[t + 2], tris[t + 5], tris[t + 8]), Math.max(tris[t + 2], tris[t + 5], tris[t + 8])];
    for (let i = Math.floor(z0 / CELL); i <= Math.floor(z1 / CELL); i++) for (let j = Math.floor(x0 / CELL); j <= Math.floor(x1 / CELL); j++) { const k = key(i, j); if (at.has(k)) at.get(k).push(t); else at.set(k, [t]); }
  }
  return (x, z) => {
    let best = -Infinity;
    for (const t of at.get(key(Math.floor(z / CELL), Math.floor(x / CELL))) || []) {
      const ax = tris[t], az = tris[t + 2], bx = tris[t + 3] - ax, bz = tris[t + 5] - az, cx = tris[t + 6] - ax, cz = tris[t + 8] - az, d = bx * cz - bz * cx;
      if (Math.abs(d) < 1e-9) continue;
      const px = x - ax, pz = z - az, u = (px * cz - pz * cx) / d, w = (bx * pz - bz * px) / d;
      if (u < -1e-4 || w < -1e-4 || u + w > 1.0001) continue;
      best = Math.max(best, tris[t + 1] + u * (tris[t + 4] - tris[t + 1]) + w * (tris[t + 7] - tris[t + 1]));
    }
    return best;
  };
}
