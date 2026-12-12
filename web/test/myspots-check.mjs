// Browser check for the My spots page (myspots.js) against a faked API (fakeapi.mjs), desktop + phone.
// node web/test/myspots-check.mjs [base url]   (default http://127.0.0.1:5197)
import { createRequire } from 'node:module';
import { FakeApi, signedIn, readySpots } from './fakeapi.mjs';
import { encodeLine } from '../src/lineedit.js';
const require = createRequire('/home/tnv/apps/fpv-spotter/web/test/');
let pw;
for (const p of ['playwright', 'playwright-core', '/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core']) { try { pw = require(p); break; } catch { /* next */ } }
const B = process.argv[2] || 'http://127.0.0.1:5197';
const O = (process.env.SHOTS || '/tmp/claude-1000/s/631496783314/scratchpad/shots') + '/myspots-';
const b = await pw.chromium.launch({ executablePath: '/home/tnv/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
let fails = 0;
const ok = (n, c, x = '') => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', n, x); };
const VP = { desk: { width: 1180, height: 720 }, phone: { width: 390, height: 844 } };

// a saved listed spot, a saved built spot and one line of your own, set before the page loads
const LINE = { v: 2, style: 'custom', takeoff: [0, 0], moves: [['point', 0, 0, 40, 30, 0, 4], ['point', 0, 0, 90, -20, 0, 6], ['point', 0, 0, 20, -60, 0, 3]] };
const CODE = encodeLine(LINE, [-1.718659, 54.934125]);
const SEED = `
  localStorage.setItem('fpvspots:newcastle:saved', JSON.stringify({
    'freestyle5/500-262': { t: Date.now() - 5000, title: 'A listed spot', list: 'want', fav: false },
    'freestyle5/b5': { t: Date.now(), title: 'Built test spot', ll: [-1.718659, 54.934125], list: 'want', fav: false } }));
  localStorage.setItem('fpvspots:durham:saved', JSON.stringify({
    'freestyle5/201-253': { t: Date.now() - 9000, title: 'Near River Browney (west)', ll: [-1.648826, 54.798698], list: 'want', fav: false } }));
  localStorage.setItem('fpvspots:mylines', JSON.stringify([{ p: 'freestyle5', c: ${JSON.stringify(CODE)}, t: Date.now() }]));
`;
if (!CODE) throw new Error('line did not encode');

async function session(n, api, extra = '') {
  const c = await b.newContext({ viewport: VP[n], hasTouch: n === 'phone', isMobile: n === 'phone' });
  const p = await c.newPage();
  p.E = [];
  p.on('pageerror', (e) => p.E.push('PAGE ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) p.E.push('CON ' + m.text()); });
  p.on('dialog', (d) => d.accept());
  await api.attach(p);
  await p.addInitScript(signedIn());
  if (extra) await p.addInitScript({ content: extra });
  return { c, p };
}

for (const n of ['desk', 'phone']) {
  // full page: built (one ready, one building, one failed), saved, lines
  {
    const api = new FakeApi();
    api.build({ id: 'b5', status: 'ready', step: 4, ahead: 0, name: 'Near Lockhaugh', spots: readySpots('500-262', 'b5') });
    api.build({ id: 'b6', status: 'building', step: 1, ahead: 0, name: 'Near Jesmond Dene' });
    api.build({ id: 'b7', status: 'failed', step: 2, ahead: 0, name: 'Near the coast', error: 'no data' });
    const { c, p } = await session(n, api, SEED);
    try {
      await p.goto(`${B}/?region=newcastle#me`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('.my-page .ms-card', { timeout: 60000 });
      ok(`${n}: #me goes to #/me`, p.url().endsWith('#/me'), p.url());
      const heads = await p.locator('.my-page h2').allInnerTexts();
      ok(`${n}: Built, Saved and My lines sections`, /Built/.test(heads[0]) && /Saved/.test(heads[1]) && /My lines/.test(heads[2]), heads.join(' | '));
      const cred = await p.locator('.ms-credits').innerText();
      ok(`${n}: builds left and the Pro preview note`, /5 of 10 builds left/.test(cred) && /Pro preview, free during launch/.test(cred), cred.replace(/\n/g, ' / '));
      ok(`${n}: three build cards`, (await p.locator('.ms-card').count()) === 3);
      ok(`${n}: a running build shows live progress`, /(Reading|Finding|Checking|Scoring|Planning)[^\n]*\u2026/.test(await p.locator(".ms-card.s-building").innerText()));
      ok(`${n}: a failed build says so`, /Didn.t work/.test(await p.locator('.ms-card.s-failed').innerText()));
      // the running build moves on by itself
      await p.waitForSelector('.ms-card[data-build="b6"].s-ready', { timeout: 20000 });
      ok(`${n}: live progress reaches ready`, true);
      const saved = await p.locator('.my-page .cards').nth(1).innerText();
      ok(`${n}: my line is listed with a sketch`, (await p.locator('.ms-line .ms-sketch svg').count()) === 1, await p.locator('.ms-line').innerText().catch(() => ''));
      // pictures: the painted height map for a listed spot, the model for a built one, in every region
      await p.waitForFunction(() => document.querySelectorAll('.my-page .ms-region').length === 2
        && [...document.querySelectorAll('.my-page .ms-saved-wrap img, .my-page h3.ms-region ~ .cards img')].length >= 3, null, { timeout: 20000 }).catch(() => {});
      const regions = await p.locator('.my-page h3.ms-region').allInnerTexts();
      ok(`${n}: saved spots of every region, labelled by region`, regions.length === 2 && /newcastle/i.test(regions.join()) && /durham/i.test(regions.join()), regions.join(' | '));
      await p.waitForFunction(() => [...document.querySelectorAll('.my-page h3.ms-region ~ .cards .cimg img')].filter((i) => i.classList.contains('ready')).length >= 3, null, { timeout: 20000 }).catch(() => {});
      const pics = await p.evaluate(() => [...document.querySelectorAll('.my-page h3.ms-region ~ .cards .card')].map((c) => {
        const img = c.querySelector('.cimg img');
        return `${c.querySelector('.ctitle')?.textContent}:${img ? (img.classList.contains('ready') ? 'painted' : img.classList.contains('ms-sat') ? 'sat' : 'none') : 'icon'}`;
      }));
      ok(`${n}: saved cards show real pictures (no black boxes)`, pics.length === 3 && pics.every((x) => /painted$/.test(x)), pics.join(' | '));
      ok(`${n}: saved has the listed and the built spot`, /Built test spot/.test(saved) && /Built/.test(saved), saved.replace(/\n/g, ' / ').slice(0, 200));
      if (n === 'desk') {
        await p.screenshot({ path: O + n + '.png', fullPage: false });
        await p.locator('.my-page h3.ms-region', { hasText: /durham/i }).scrollIntoViewIfNeeded();
        await p.screenshot({ path: O + n + '-saved.png', fullPage: false });
      }
      // delete with confirm
      await p.locator('.ms-card[data-build="b7"] .ms-mini.bad').click();
      await p.waitForFunction(() => !document.querySelector('.ms-card[data-build="b7"]'), null, { timeout: 10000 });
      ok(`${n}: delete asks, then removes the card`, !api.builds.has('b7'));
      // a spot in another region opens by switching region
      if (n === 'desk') {
        await p.locator('.my-page .card', { hasText: 'Near River Browney (west)' }).click();
        await p.waitForURL(/region=durham#freestyle5\.201-253/, { timeout: 20000 });
        await p.waitForSelector('#view-spot:not([hidden])', { timeout: 60000 });
        ok(`${n}: another region's spot opens there`, /Browney/.test(await p.locator('#view-spot').innerText()));
        await p.goto(`${B}/?region=newcastle#/me`);
        await p.waitForSelector('.my-page .ms-card[data-build="b5"]', { timeout: 60000 });
      }
      // open a built spot from its card
      await p.locator('.ms-card[data-build="b5"] .ms-open').click();
      await p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 30000 });
      ok(`${n}: a built card opens the spot`, /#freestyle5\.b5$/.test(p.url()), p.url());
      ok(`${n}: no errors (My spots)`, !p.E.length, p.E.join(' ; '));
    } catch (e) { fails++; console.log('FAILED', n, 'page', e.message.slice(0, 400)); await p.screenshot({ path: O + n + '-fail.png' }); }
    await c.close();
  }
  // empty states, and the way in from the header / account page
  {
    const api = new FakeApi();
    const { c, p } = await session(n, api);
    try {
      await p.goto(`${B}/?region=newcastle`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#spot-list .row-item', { timeout: 60000 });
      if (n === 'desk') {
        await p.waitForSelector('#btn-me', { timeout: 20000 });
        await p.locator('#btn-me').click();
      } else {
        await p.goto(`${B}/?region=newcastle#/account`);
        await p.waitForSelector('.srv-me', { timeout: 30000 });
        await p.locator('.srv-me').click();
      }
      await p.waitForSelector('.my-page .ms-empty', { timeout: 30000 });
      const t = await p.locator('.my-page').innerText();
      ok(`${n}: empty Built says how to build`, /Tap anywhere on the map to build your first spot/.test(t));
      ok(`${n}: empty Saved and My lines explain themselves`, /Nothing saved yet/.test(t) && /No lines of your own yet/.test(t));
      await p.locator('.ms-empty .btn').click();
      await p.waitForFunction(() => !location.hash.startsWith('#/me'), null, { timeout: 10000 });
      ok(`${n}: Go to the map leaves the page`, true);
      ok(`${n}: no errors (empty)`, !p.E.length, p.E.join(' ; '));
    } catch (e) { fails++; console.log('FAILED', n, 'empty', e.message.slice(0, 400)); await p.screenshot({ path: O + n + '-fail2.png' }); }
    await c.close();
  }
}
await b.close();
console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
