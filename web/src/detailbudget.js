export function treeTriangleBudget({ coarse = false, screenWidth, deviceMemory, hardwareConcurrency } = {}) {
  if (!coarse && !(screenWidth > 0 && screenWidth <= 767)) return Infinity;
  const lowMemory = deviceMemory > 0 && deviceMemory <= 4;
  const fewCores = hardwareConcurrency > 0 && hardwareConcurrency <= 4;
  return lowMemory || fewCores ? 105_000 : 120_000;
}

// Start with every tree in the cheap meshes, then spend the remaining triangles on
// trees near the spot centre and tall trees. Fading submits a second copy of a crown.
export function allocateFullTrees(trees, budget, { fullCrowns, fullTrunk, cheapCrown, cheapTrunk, ghostSlots, lightGroups = 1 }) {
  const full = new Uint8Array(trees.length);
  const cheaper = cheapCrown + cheapTrunk;
  let cheapCount = trees.length;
  const lightSlots = ghostSlots * lightGroups;   // one see-through copy mesh per light crown shape
  let remaining = budget - cheaper * cheapCount - cheapCrown * Math.min(cheapCount, lightSlots);
  const ghostCounts = fullCrowns.map(() => 0);
  const priorities = trees.map(({ x, z, h }, i) => ({ i, score: Math.hypot(x, z) - 2 * h }));
  priorities.sort((a, b) => a.score - b.score || a.i - b.i);
  for (const { i } of priorities) {
    const { shape } = trees[i];
    const crown = fullCrowns[shape];
    let cost = crown + fullTrunk - cheaper;
    if (ghostCounts[shape] < ghostSlots) cost += crown;
    if (cheapCount <= lightSlots) cost -= cheapCrown;
    if (cost > remaining) continue;
    full[i] = 1;
    remaining -= cost;
    cheapCount--;
    ghostCounts[shape]++;
  }
  return full;
}

export class FrameBudget {
  cap = Infinity;
  last = null;
  samples = [];

  reset() {
    this.last = null;
    this.samples.length = 0;
  }

  // Frame duration is measured on requestAnimationFrame's clock. Sampling stops
  // over gaps and the cap only moves down, even when switching camera modes.
  sample(now, duration, pixelRatio) {
    if (pixelRatio <= 1 || !(duration > 0) || duration > 1000) {
      this.reset();
      return false;
    }
    if (this.last === null || now - this.last > Math.max(250, 2 * duration)) {
      this.reset();
      this.start = now - duration;
    }
    this.last = now;
    this.samples.push(duration);
    if (now - this.start < 2000) return false;
    this.samples.sort((a, b) => a - b);
    const middle = Math.floor(this.samples.length / 2);
    const median = (this.samples[middle] + this.samples[Math.floor((this.samples.length - 1) / 2)]) / 2;
    this.reset();
    if (median <= 40) return false;
    this.cap = Math.max(1, pixelRatio - 0.25);
    return true;
  }
}
