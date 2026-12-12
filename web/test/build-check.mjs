// Browser check for Build a spot (builds.js, buildui.js) against a faked API (fakeapi.mjs), desktop + phone.
// node web/test/build-check.mjs [base url]   (default http://127.0.0.1:5197)
import { createRequire } from 'node:module';
import { FakeApi, signedIn, readySpots } from './fakeapi.mjs';
const require = createRequire('/home/tnv/apps/fpv-spotter/web/test/');
let pw;
for (const p of ['playwright', 'playwright-core', '/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core']) { try { pw = require(p); break; } catch { /* next */ } }
const B = process.argv[2] || 'http://127.0.0.1:5197';
const O = (process.env.SHOTS || '/tmp/claude-1000/s/631496783314/scratchpad/shots') + '/build-';
const b = await pw.chromium.launch({ executablePath: '/home/tnv/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
let fails = 0;
const ok = (n, c, x = '') => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', n, x); };
const VP = { desk: { width: 1180, height: 720 }, phone: { width: 390, height: 844 } };
const TAPS = { desk: [[930, 180], [1050, 420], [820, 560], [1100, 250], [880, 330]], phone: [[200, 300], [300, 350], [90, 330], [250, 250], [140, 390]] };

async function session(n, api, init = signedIn()) {
  const c = await b.newContext({ viewport: VP[n], hasTouch: n === 'phone', isMobile: n === 'phone' });
  const p = await c.newPage();
  p.E = [];
  p.on('pageerror', (e) => p.E.push('PAGE ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) p.E.push('CON ' + m.text()); });
  await api.attach(p);
  await p.addInitScript(init);
  await p.goto(`${B}/?region=newcastle`, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#spot-list .row-item', { timeout: 60000 });
  await p.waitForFunction(() => document.querySelector('.maplibregl-canvas'), null, { timeout: 60000 });
  await p.waitForTimeout(2500);
  return { c, p };
}

// tap somewhere on the map that isn't a spot; returns the chip's text
async function tapEmpty(p, n) {
  for (const [x, y] of TAPS[n]) {
    await p.mouse.click(x, y);
    await p.waitForTimeout(1200);
    if (await p.locator('.bd-chip').count()) {
      await p.waitForFunction(() => !document.querySelector('.bd-chip-wait'), null, { timeout: 15000 }).catch(() => {});
      return (await p.locator('.bd-chip').innerText()).replace(/\n/g, ' / ');
    }
    if (await p.locator('#view-spot:not([hidden])').count()) { await p.keyboard.press('Escape'); await p.mouse.click(x, y); await p.waitForTimeout(600); }
  }
  return null;
}

for (const n of process.env.ONLY === 'a4' ? [] : ['desk', 'phone']) {
  // signed out (accounts on): sign in first
  {
    const api = new FakeApi();
    const { c, p } = await session(n, api, () => localStorage.setItem('fpvspots:onboarded', 'true'));
    try {
      const t = await tapEmpty(p, n);
      ok(`${n}: signed out says sign in`, /Sign in to build spots/.test(t || ''), t);
      ok(`${n}: no errors (signed out)`, !p.E.length, p.E.join(' ; '));
    } catch (e) { fails++; console.log('FAILED', n, 'signed out', e.message.slice(0, 300)); }
    await c.close();
  }
  // outside the processed regions
  {
    const api = new FakeApi({ regions: [{ key: 'durham', name: 'Durham', bbox_lonlat: [-1.7, 54.6, -1.5, 54.7] }] });
    const { c, p } = await session(n, api);
    try {
      const t = await tapEmpty(p, n);
      ok(`${n}: outside says Not scanned yet`, /Not scanned yet/.test(t || ''), t);
      await p.locator('.bd-chip-tell').click();
      await p.waitForTimeout(500);
      ok(`${n}: tell-me posts feedback kind area`, api.feedback.some((f) => f.kind === 'area' && Number.isFinite(f.lat) && Number.isFinite(f.lon)), JSON.stringify(api.feedback));
    } catch (e) { fails++; console.log('FAILED', n, 'outside', e.message.slice(0, 300)); }
    await c.close();
  }
  // 409 and 402
  {
    const api = new FakeApi();
    const { c, p } = await session(n, api);
    try {
      let t = await tapEmpty(p, n);
      ok(`${n}: chip offers a build with credits left`, /Build a spot here · 5 left/.test(t || ''), t);
      ok(`${n}: chip says Pro preview`, /Pro preview, free during launch/.test(t || ''));
      if (n === 'desk') await p.screenshot({ path: O + n + '-chip.png' });
      api.mode = '409';
      await p.locator('.bd-chip-go').click();
      await p.waitForSelector('#view-spot:not([hidden])', { timeout: 20000 });
      await p.waitForTimeout(800);
      ok(`${n}: 409 opens the listed spot`, /500-262/.test(p.url()), p.url());
      await p.keyboard.press('Escape');
      await p.locator('#spot-head .icon-btn').first().click().catch(() => {});
      await p.waitForTimeout(800);
      api.mode = '402';
      t = await tapEmpty(p, n);
      await p.locator('.bd-chip-go').click();
      await p.waitForTimeout(800);
      t = await p.locator('.bd-chip').innerText();
      ok(`${n}: 402 says when more arrive`, /No builds left\. 2 more arrive in 5 h 12 min/.test(t), t.replace(/\n/g, ' / '));
      ok(`${n}: no errors (409/402)`, !p.E.length, p.E.join(' ; '));
    } catch (e) { fails++; console.log('FAILED', n, '409/402', e.message.slice(0, 300)); await p.screenshot({ path: O + n + '-fail1.png' }); }
    await c.close();
  }
  // an instant build (warm server): still walks through every step
  {
    const api = new FakeApi();
    const { c, p } = await session(n, api);
    try {
      api.nextBuild = { ahead: 0, status: 'building', step: 4 };
      await tapEmpty(p, n);
      await p.locator('.bd-chip-go').click();
      await p.waitForSelector('.bd-card', { timeout: 10000 });
      const t0 = Date.now();
      const seen = new Set();
      while (Date.now() - t0 < 6000 && !(await p.locator('.bd-card[data-status="ready"]').count())) {
        const k = await p.locator('.bd-step.now .bd-step-t').allInnerTexts();
        k.forEach((x) => seen.add(x));
        await p.waitForTimeout(150);
      }
      ok(`${n}: an instant build still shows each step`, seen.size >= 4 && Date.now() - t0 >= 2400, `${seen.size} steps, ${Date.now() - t0} ms`);
    } catch (e) { fails++; console.log('FAILED', n, 'instant', e.message.slice(0, 300)); }
    await c.close();
  }
  // the whole build, and closing the card stops polling
  {
    const api = new FakeApi();
    const { c, p } = await session(n, api);
    try {
      await p.evaluate(() => {
        window.__seen = { rising: false, playing: false };
        new MutationObserver(() => {
          const w = document.querySelector('.p3d-wrap');
          if (w?.classList.contains('rising')) window.__seen.rising = true;
          if (w?.classList.contains('playing')) window.__seen.playing = true;
        }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
      });
      await tapEmpty(p, n);
      api.nextBuild = { ahead: 2 };
      await p.locator('.bd-chip-go').click();
      await p.waitForSelector('.bd-card', { timeout: 10000 });
      await p.waitForTimeout(300);
      const q = await p.locator('.bd-queue').innerText();
      ok(`${n}: queue position while waiting`, /ahead of yours/.test(q), q);
      const labels = await p.locator('.bd-step-t').allInnerTexts();
      ok(`${n}: the five steps`, labels.join('|') === 'Reading the laser scan|Finding trees, walls and gaps|Checking the rules|Scoring it|Planning a line', labels.join('|'));
      // close mid-way: polling stops
      await p.waitForFunction(() => document.querySelector('.bd-card')?.dataset.status === 'building', null, { timeout: 15000 });
      await p.waitForTimeout(400);
      const lit = await p.locator('.bd-step.done').count(), now = await p.locator('.bd-step.now').count();
      ok(`${n}: steps light up as it goes`, now === 1, `done ${lit}, now ${now}`);
      await p.screenshot({ path: O + n + '-card.png' });
      await p.locator('.bd-x').click();
      const before = api.calls.filter((x) => /^GET builds\/b/.test(x)).length;
      await p.waitForTimeout(4000);
      const after = api.calls.filter((x) => /^GET builds\/b/.test(x)).length;
      ok(`${n}: closing the card stops polling`, after === before && !(await p.locator('.bd-card').count()), `${before} -> ${after}`);
      // open it again (as My spots would) and let it finish
      // the chip's 429 path reopens the running build's card
      await tapEmpty(p, n);
      await p.locator('.bd-chip-go').click();
      await p.waitForSelector('.bd-card', { timeout: 10000 });
      ok(`${n}: a second build while one runs reopens the first`, (await p.locator('.bd-place').innerText()).length > 0);
      ok(`${n}: POST sends the drone`, api.lastPost?.drone === 'freestyle5', JSON.stringify(api.lastPost));
      const t0 = Date.now();
      await p.waitForSelector('.bd-card[data-status="ready"]', { timeout: 30000 });
      ok(`${n}: steps are not skipped (>= 2.5 s to ready)`, Date.now() - t0 >= 2400, `${Date.now() - t0} ms`);
      ok(`${n}: ready`, /Your spot is ready/.test(await p.locator('.bd-title').innerText()));
      await p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 20000 });
      await p.waitForFunction(() => window.__seen.rising, null, { timeout: 60000 });
      ok(`${n}: the 3D rises out of the ground`, true);
      if (n === 'desk') { await p.waitForTimeout(450); await p.screenshot({ path: O + n + '-rise.png' }); }
      ok(`${n}: score with battery cells, Built by you`, /Built by you/.test(await p.locator('.sp-score').innerText()) && (await p.locator('.sp-score-built .sp-cell').count()) > 0);
      await p.waitForFunction(() => window.__seen.playing, null, { timeout: 60000 });
      ok(`${n}: the line flies once by itself`, true);
      await p.waitForTimeout(1500);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(400);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(600);
      ok(`${n}: then the ordinary spot sheet`, /#freestyle5\.b\d+/.test(p.url()) && await p.locator('#view-spot:not([hidden]) .sp-score').count() === 1, p.url());
      if (n === 'desk') await p.screenshot({ path: O + n + '-sheet.png' });
      ok(`${n}: no errors (build)`, !p.E.length, p.E.join(' ; '));
    } catch (e) { fails++; console.log('FAILED', n, 'build', e.message.slice(0, 400)); await p.screenshot({ path: O + n + '-fail2.png' }); }
    await c.close();
  }
}

// built spots on the map and in the list (task A4)
for (const n of ['desk', 'phone']) {
  const api = new FakeApi();
  api.build({ id: 'b5', status: 'ready', step: 4, ahead: 0, spots: readySpots('500-262', 'b5') });
  const { c, p } = await session(n, api);
  try {
    await p.waitForSelector('.mk-built', { timeout: 20000, state: 'attached' });
    ok(`${n}: your build has its own pin`, (await p.locator('.mk-built').count()) === 1);
    const rows = await p.locator('#spot-list .row-item').evaluateAll((r) => r.slice(0, 3).map((x) => [x.classList.contains('built-row'), x.querySelector('.sp-row-rank')?.textContent || '']));
    ok(`${n}: listed first as Built by you, not numbered; the ranking still starts at 1`, rows[0][0] && rows[0][1] === '' && rows[1][1] === '1', JSON.stringify(rows));
    if (n === 'desk') await p.locator('.mk-built .sp-pin').click();
    else await p.locator('#spot-list .built-row').click();
    await p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 20000 });
    ok(`${n}: opens from the ${n === 'desk' ? 'pin' : 'list'}`, /#freestyle5\.b5$/.test(p.url()), p.url());
    await p.locator('#view-spot .act-save').first().click();
    await p.waitForTimeout(300);
    await p.locator('#view-spot .sv-want').first().click();
    await p.waitForTimeout(500);
    const saved = await p.evaluate(() => Object.keys(localStorage).filter((k) => /saved/.test(k)).map((k) => localStorage.getItem(k)).join(' '));
    ok(`${n}: can be saved as freestyle5/b5`, /"freestyle5\/b5"/.test(saved), saved.slice(0, 160));
    await p.goto(`${B}/?region=newcastle#freestyle5.b5`);
    await p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 60000 });
    ok(`${n}: opens cold from #freestyle5.b5`, /Built by you/.test(await p.locator('#view-spot .sp-score').innerText()));
    if (n === 'desk') await p.screenshot({ path: O + n + '-pin.png' });
    ok(`${n}: no errors (built spots)`, !p.E.length, p.E.join(' ; '));
  } catch (e) { fails++; console.log('FAILED', n, 'A4', e.message.slice(0, 400)); await p.screenshot({ path: O + n + '-fail4.png' }); }
  await c.close();
}
await b.close();
console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
