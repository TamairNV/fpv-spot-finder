// A fake Spotter API for browser checks of Build a spot / My spots / shared builds (Playwright page.route),
// following the contract in docs/superpowers/specs/2026-12-12-stand-build-myspots-design.md. One fake per
// browser context; `api.mode` picks what POST /api/builds answers.
import fs from 'node:fs';

const DATA = new URL('../public/data/newcastle/', import.meta.url).pathname;
const STEPS = ['Reading the laser scan', 'Finding trees, walls and gaps', 'Checking the rules', 'Scoring it', 'Planning a line'];
const NEWCASTLE = { key: 'newcastle', name: 'Newcastle', bbox_lonlat: [-1.924, 54.798, -1.295, 55.159] };

// A ready build made from a listed spot's published data (so the sheet and 3D have real content).
export function readySpots(listedId = '500-262', id = 'b1', score = null) {
  const spots = {};
  for (const drone of ['freestyle5', 'cine5', 'cine85']) {
    const geo = JSON.parse(fs.readFileSync(`${DATA}spots_${drone}.geojson`));
    const f = geo.features.find((g) => g.properties.id === listedId) || geo.features[0];
    const det = JSON.parse(fs.readFileSync(`${DATA}spot_details_${drone}.json`))[f.properties.id] || {};
    const { lines, line, ...detail } = det;
    const feature = JSON.parse(JSON.stringify(f));
    const { preview } = feature.properties;
    delete feature.properties.preview;
    delete feature.properties.rank;
    Object.assign(feature.properties, { id, built: true, listed: false, rank: null, built_notes: score != null && score < 45 ? ['Mostly water, little room to fly'] : [], title: 'Built test spot', ...(score != null ? { score } : {}) });
    spots[drone] = {
      feature, detail,
      model: { preview: { ...preview, file: `api/builds/${id}/preview.png?t=sec${id}` }, lines: lines || (line ? [line] : []), line: line || lines?.[0] || null, _file: preview.file },
    };
  }
  return spots;
}

export class FakeApi {
  constructor({ features = ['accounts', 'builds'], credits = 5, regions = [NEWCASTLE], user = null } = {}) {
    this.features = features;
    this.credits = credits;
    this.regions = regions;
    this.user = user;
    this.mode = 'ok';
    this.builds = new Map();
    this.shares = new Map();   // token -> build id
    this.calls = [];
    this.feedback = [];
    this.next = 1;
  }

  build(over = {}) {
    const id = over.id || `b${this.next++}`;
    const b = { id, status: 'queued', step: 0, steps: STEPS, ahead: 1, lat: 54.99, lon: -1.6, region: 'newcastle', name: 'Near Jesmond Dene', created: Date.now(), done: null, error: null, share: null, ...over };
    this.builds.set(id, b);
    return b;
  }

  // advance a build one tick (called on each GET while it's in flight)
  advance(b) {
    if (b.status === 'queued') {
      if (b.ahead > 0) b.ahead--;
      else { b.status = 'building'; b.step = 0; }
    } else if (b.status === 'building') {
      if (b.step < 4) b.step++;
      else if (b.failAt) { b.status = 'failed'; b.error = 'The laser scan for this square is missing.'; }
      else { b.status = 'ready'; b.done = Date.now(); b.spots = readySpots(b.from || '500-262', b.id, b.score ?? null); }
    }
  }

  view(b, shared = false) {
    const v = { ...b };
    delete v.from; delete v.failAt; delete v.score;
    if (shared) {
      // a shared build's model images come from the shared address, like the real API's
      const spots = JSON.parse(JSON.stringify(v.spots || {}));
      for (const part of Object.values(spots)) if (part.model?.preview) part.model.preview.file = `api/shared/${b.share}/preview.png`;
      return { ...v, spots, shared: true, by: this.user || null };
    }
    return v;
  }

  async attach(page) {
    const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: body == null ? '' : JSON.stringify(body) });
    await page.route('**/api/**', async (route) => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname.replace(/^.*\/api\//, ''), method = req.method();
      this.calls.push(`${method} ${path}`);
      if (path === 'health') return json(route, 200, { ok: true, features: this.features });
      if (path === 'profile' && method === 'POST') return json(route, 200, { key: 'test-key' });
      if (path === 'sync') return json(route, 200, { rev: 1, items: [] });
      if (path === 'feedback' && method === 'POST') { this.feedback.push(req.postDataJSON()); return json(route, 200, { ok: true }); }
      if (path === 'builds' && method === 'GET') {
        return json(route, 200, { credits: { left: this.credits, cap: 10, daily: 2, next_in_s: this.credits >= 10 ? null : 5 * 3600 + 720 }, regions: this.regions, builds: [...this.builds.values()].reverse().map((b) => this.view(b)) });
      }
      if (path === 'builds' && method === 'POST') {
        const { lat, lon } = req.postDataJSON();
        this.lastPost = req.postDataJSON();
        if (this.mode === '409') return json(route, 409, { existing: { region: 'newcastle', id: '500-262', drone: 'freestyle5' } });
        if (this.mode === '402' || this.credits <= 0) return json(route, 402, { error: 'no credits', next_in_s: 5 * 3600 + 720 });
        if (this.mode === '422') return json(route, 422, { error: 'outside', regions: this.regions });
        const running = [...this.builds.values()].find((b) => b.status === 'queued' || b.status === 'building');
        if (running) return json(route, 429, { error: 'one at a time', build: this.view(running) });
        this.credits--;
        const b = this.build({ lat, lon, ...(this.nextBuild || {}) });
        return json(route, 201, this.view(b));
      }
      let m = path.match(/^builds\/(b\d+)(\/preview\.png|\/share)?$/);
      if (m) {
        const b = this.builds.get(m[1]);
        if (!b) return json(route, 404, { detail: 'not found' });
        if (m[2] === '/preview.png') return route.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(DATA + b.spots.freestyle5.model._file) });
        if (m[2] === '/share') {
          if (method === 'DELETE') { this.shares.delete(b.share); b.share = null; return route.fulfill({ status: 204 }); }
          if (b.status !== 'ready') return json(route, 409, { error: 'not ready' });
          b.share ||= `t${b.id}x${Math.random().toString(36).slice(2, 8)}`;
          this.shares.set(b.share, b.id);
          return json(route, 200, { token: b.share, url: `/s/b/${b.share}` });
        }
        if (method === 'DELETE') { this.builds.delete(b.id); this.shares.delete(b.share); return route.fulfill({ status: 204 }); }
        if (!this.frozen) this.advance(b);
        return json(route, 200, this.view(b));
      }
      m = path.match(/^shared\/([\w-]+)(\/preview\.png)?$/);
      if (m) {
        const b = this.builds.get(this.shares.get(m[1]) || this.sharedFrom?.get(m[1]));
        if (!b || b.status !== 'ready') return json(route, 404, { detail: 'not shared' });
        if (m[2]) return route.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(DATA + b.spots.freestyle5.model._file) });
        return json(route, 200, this.view(b, true));
      }
      return json(route, 404, { detail: 'not here' });
    });
  }
}

// an init script (string, so nothing depends on closures) that signs the page in
export const signedIn = (user = 'Tester') => ({ content: `
  localStorage.setItem('fpvspots:onboarded', 'true');
  localStorage.setItem('fpvspots:server-key', JSON.stringify('test-key'));
  localStorage.setItem('fpvspots:account', JSON.stringify(${JSON.stringify(user)}));
` });
