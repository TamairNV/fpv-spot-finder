// MapLibre 4.7 runs camera animations and other per-frame tasks in TaskQueue.run(), which sets
// _currentlyRunning and only clears it if every task returns. triggerRepaint() swallows anything a
// frame throws (`.catch(() => {})`), so one throwing task left the queue "running" forever: every
// later frame threw "already running" before painting and the map froze or stuttered, with nothing
// reported. Each task now catches its own error (reported), so the rest of the frame runs and the queue never jams.
export function guardRenderQueue(m, report = () => {}) {
  const q = m?._renderTaskQueue;
  if (!q || typeof q.add !== 'function' || typeof q.run !== 'function' || q.__guarded) return;
  q.__guarded = true;
  // Each task catches its own error, so the rest of the frame still runs and run() can finish.
  const add = q.add.bind(q);
  q.add = (callback) => add((timeStamp) => {
    try {
      callback(timeStamp);
    } catch (err) {
      console.error(err);
      report(err, 'map frame');
    }
  });
  // Belt and braces: if run() still throws, never leave the queue marked as running.
  const run = q.run.bind(q);
  q.run = (timeStamp) => {
    try {
      run(timeStamp);
    } finally {
      q._currentlyRunning = false;
      q._cleared = false;
    }
  };
}
