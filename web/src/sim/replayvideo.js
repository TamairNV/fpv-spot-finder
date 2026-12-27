// "Save video" for a replay: the simulator's side of linevideo.js. Loaded when the button is pressed.
import { saveVideo, CREDIT } from '../linevideo.js';
import { CLIP_S } from './replay.js';
import { FPS, SITE, videoFileName } from '../videoplan.js';

/** The part of the film that goes in the video: from t, or the last half minute */
export function clip(t, length) {
  const from = Math.max(0, Math.min(t, length - CLIP_S)), secs = Math.min(CLIP_S, length - from);
  return { total: length, from, rate: 1, cut: secs < length - 0.05, frames: Math.max(1, Math.round(secs * FPS)) };
}

export function saveReplay(sim, replay, { wide, onClose }) {
  const { p } = sim, r = p.renderer, plan = clip(replay.t, replay.reel.length), wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const view = {
    wrap: p.wrap,
    get disposed() { return !sim.on || p.disposed; },
    satReady: () => Promise.resolve(),
    beginVideo(w, h) {
      if (p.vid || this.disposed) throw new Error('the 3D view is busy');
      const was = { ratio: r.getPixelRatio(), t: replay.t, playing: replay.playing, water: p.waterU?.uTime.value || 0, scale: sim.goggles.scale, exposure: sim.exposure };
      const v = p.vid = { water: was.water };          // the page leaves the canvas alone meanwhile
      v.done = new Promise((ok) => { v.finished = ok; });
      v.end = () => {
        if (p.vid !== v) return;
        p.vid = null; sim.filming = false; v.finished();
        if (!sim.on || p.disposed) return;
        sim.goggles.scale = was.scale; sim.exposure = was.exposure;
        r.setPixelRatio(was.ratio); p.resize();
        replay.seek(was.t); replay.toggle(was.playing);
      };
      try {
        sim.filming = true;
        sim.sound?.hush();
        sim.goggles.scale = 1;
        r.setPixelRatio(r.getContext().getContextAttributes()?.antialias || replay.camera === 'goggles' ? 1 : 1.5);
        r.setSize(w, h, false);
      } catch (e) { v.end(); throw e; }
      return v.end;
    },
    async videoFrame(t, dt, first) {
      if (first) { replay.seek(t); replay.playing = true; }
      replay.put(t);
      const [x, , z] = replay.quad.p, eye = sim.eyeOf(replay.quad.p), until = performance.now() + (first ? 12000 : 3000);
      sim.country?.update(eye);
      while (sim.country && !sim.country.allHere(x, z) && performance.now() < until) { await wait(12); if (!sim.on || !sim.filming) throw new Error('stopped'); sim.country.update(eye); }
      if (!sim.on || p.disposed) throw new Error('the 3D view stopped');
      sim.surroundings(p.vid.water + t, dt, eye);
      replay.draw(dt, (p.vid.water + t) * 1000);
      return p.canvas;
    },
  };
  const score = sim.styling && sim.style?.done ? `${sim.style.score} points · ` : '';
  const text = { title: p.spotName || p.spot?.title || 'FPV Spotter', sub: `${score}Flown in the simulator`, site: SITE, credit: CREDIT, strip: replay.camera === 'goggles' && sim.set.analog && wide ? 0.125 : 0 };
  return saveVideo(view, { plan, text, wide, note: plan.cut ? 'Half a minute of your flight.' : '', file: (mime) => videoFileName(text.title, 'simulator', mime), onClose });
}
