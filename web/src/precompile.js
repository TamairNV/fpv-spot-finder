// Builds the shaders of something new before it's first drawn, without holding up the picture. three's own compileAsync asks
// after materials that may have been thrown away meanwhile, and falls over inside a timer where nobody can catch it.
// `alive`: is it still wanted. Resolves to that.
export async function precompile(renderer, what, camera, scene, alive = () => true, target = null) {
  if (!alive()) return false;
  const was = renderer.getRenderTarget();
  let jobs;
  try { renderer.setRenderTarget(target); jobs = renderer.compile(what, camera, scene); } finally { renderer.setRenderTarget(was); }
  const until = performance.now() + 6000;
  while (jobs.size && performance.now() < until) {
    await new Promise((ok) => setTimeout(ok, 15));
    if (!alive()) return false;
    for (const m of jobs) { const g = renderer.properties.get(m).currentProgram; if (!g || g.isReady()) jobs.delete(m); }
  }
  return alive();
}
