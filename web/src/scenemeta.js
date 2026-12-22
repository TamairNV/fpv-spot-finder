const scene3dByBase = new Map();

export function scene3dFromMeta(base, meta) {
  const enabled = Boolean(meta?.sources?.scene3d);
  if (base) scene3dByBase.set(base, enabled);
  return enabled;
}

export async function resolveScene3d(base, meta) {
  if (meta != null) return scene3dFromMeta(base, meta);
  if (!base) return false;
  if (!scene3dByBase.has(base)) {
    const loaded = await fetch(`${base}/meta.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!scene3dByBase.has(base) && loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      return scene3dFromMeta(base, loaded);
    }
  }
  return scene3dByBase.get(base) ?? false;
}
