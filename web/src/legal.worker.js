// Draws the no-fly overlay's tiles off the page's thread: on the page they froze it for 0.3-1 s at a time.
import { paintTile } from './legaldraw.js';

self.onmessage = async ({ data: { id, job } }) => {
  let bmp = null;
  try { bmp = await paintTile(job); } catch { /* an empty tile */ }
  self.postMessage({ id, bmp }, bmp ? [bmp] : []);
};
