// Run async jobs a few at a time. A job whose signal aborts while it waits is never started (resolves null).
export function jobQueue(limit, run) {
  const queue = [];
  let active = 0;
  const next = () => {
    while (active < limit && queue.length) {
      const { job, signal, resolve, reject } = queue.shift();
      if (signal?.aborted) { resolve(null); continue; }
      active++;
      Promise.resolve().then(() => run(job)).then(resolve, reject).finally(() => { active--; next(); });
    }
  };
  return (job, signal) => new Promise((resolve, reject) => {
    queue.push({ job, signal, resolve, reject });
    next();
  });
}
