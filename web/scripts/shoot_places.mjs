// Pictures for the place pages: the spot's own 3D model, without the controls.
// node shoot_places.mjs <site base url> <list.json: [{slug, url}]> <out dir>   (PNG, then pack_place_images.py)
// Needs a Chrome with a real GPU on --remote-debugging-port=9334, and playwright (PLAYWRIGHT=<dir with package.json>).
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
const require = createRequire(process.env.PLAYWRIGHT);
const { chromium } = require('playwright');
const [, , base, list, out] = process.argv;
mkdirSync(out, { recursive: true });
const b = await chromium.connectOverCDP('http://127.0.0.1:9334');
const ctx = await b.newContext({ viewport: { width: 1200, height: 675 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
await ctx.addInitScript(() => { try { localStorage.setItem('fpvspots:onboarded', 'true'); localStorage.setItem('fpvspots:tip-signal', '9'); } catch {} });
await ctx.clock.setFixedTime(new Date('2026-06-21T09:15:00Z')); // the model is lit by the real sun: shoot in daylight
for (const { slug, url } of JSON.parse(readFileSync(list, 'utf8'))) {
  const file = `${out}/${slug}.png`;
  if (existsSync(file)) continue;
  const p = await ctx.newPage();
  try {
    await p.goto(base + url);
    await p.waitForSelector('.p3d-open', { timeout: 30000 });
    await p.click('.p3d-open');
    await p.waitForFunction(() => document.querySelector('.p3d-wrap.full canvas') && !/Loading/.test(document.querySelector('.p3d-tag')?.textContent || ''), null, { timeout: 40000 });
    await p.addStyleTag({ content: '.p3d-wrap.full .p3d-stage > *:not(.p3d), .p3d-wrap.full > *:not(.p3d-stage), .p3d-tip, .nudge, #toast { visibility: hidden !important; opacity: 0 !important }' });
    await p.mouse.move(600, 340);
    for (let i = 0; i < 3; i++) await p.mouse.wheel(0, -240);
    await p.waitForTimeout(2600);
    await p.screenshot({ path: file });
    console.log('ok', slug);
  } catch (e) { console.log('FAILED', slug, e.message.split('\n')[0]); }
  await p.close();
}
process.exit(0);
