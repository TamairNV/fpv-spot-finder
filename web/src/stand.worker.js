// Where to stand, off the page's thread: post { id, grid, stations, settings, legal } and get back
// { id, progress, cells } as it goes, then { id, done, cells, picks }. See standfind.js.
import { runStandJob } from './standfind.js';

self.onmessage = ({ data }) => {
  const { id, ...job } = data;
  try {
    runStandJob(job, (msg) => self.postMessage({ id, ...msg }, msg.done ? [msg.cells.buffer] : []));
  } catch (e) {
    self.postMessage({ id, done: true, error: String(e?.message || e), picks: [] });
  }
};
