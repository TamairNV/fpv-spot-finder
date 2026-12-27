// Browser check for Where to stand (standui.js), desktop + phone, software WebGL.
// node web/test/stand-check.mjs [base url]   (default http://127.0.0.1:5197, a Vite dev server with region data)
import { createRequire } from 'node:module';
const require = createRequire('/home/tnv/apps/fpv-spotter/web/test/');
let pw;
for (const p of ['playwright', 'playwright-core', '/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core']) { try { pw = require(p); break; } catch { /* next */ } }
const B = process.argv[2] || 'http://127.0.0.1:5197';
const O = (process.env.SHOTS || '/tmp/claude-1000/s/631496783314/scratchpad/shots') + '/stand-';
const LINE_SPOT = process.env.LINE_SPOT || '500-262', NO_LINE_SPOT = process.env.NO_LINE_SPOT || '307-642';
const LABELS = /^(Best signal|Sees the whole line|Best view of the line|Best view|Nearest the path)( · (Best signal|Sees the whole line|Best view|Nearest the path))*$/;
const b = await pw.chromium.launch({ executablePath: '/home/tnv/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
let fails = 0;
const ok = (n, c, x = '') => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', n, x); };
const open = async (c, url) => {
  const p = await c.newPage();
  p.E = [];
  p.on('pageerror', (e) => p.E.push('PAGE ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) p.E.push('CON ' + m.text()); });
  await p.addInitScript(() => localStorage.setItem('fpvspots:onboarded', 'true'));
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  return p;
};
const full = async (p) => {
  await p.waitForSelector('#view-spot .p3d-open', { timeout: 60000 });
  await p.waitForTimeout(1500);
  await p.locator('#view-spot .p3d-open').first().click();
  await p.waitForSelector('.p3d-wrap.full');
  await p.waitForTimeout(800);
};

for (const [n, vp] of [['desk', { width: 1180, height: 720 }], ['phone', { width: 390, height: 844 }]]) {
  const c = await b.newContext({ viewport: vp, hasTouch: n === 'phone', isMobile: n === 'phone' });
  const p = await open(c, `${B}/?region=newcastle#freestyle5.${LINE_SPOT}`);
  try {
    await full(p);
    const btn = p.locator('.p3d-stand-btn');
    ok('button says Where to stand', (await btn.innerText()).trim() === 'Where to stand', await btn.innerText());
    if (n === 'desk' && process.env.SLOW) {
      const cdp = await c.newCDPSession(p);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.SLOW) });
    }
    await btn.click();
    await p.waitForSelector('.p3d-st');
    await p.waitForTimeout(n === 'desk' ? 650 : 500);
    const hud0 = await p.locator('.p3d-st-hud').innerText();
    ok('scan readout while it sweeps', /scanning[\s\S]*places scored/i.test(hud0), hud0.replace(/\n/g, ' '));
    await p.screenshot({ path: O + n + '-scan.png' });
    await p.waitForSelector('.p3d-st-pin', { timeout: 60000, state: 'attached' });
    await p.waitForTimeout(900);
    const hud = (await p.locator('.p3d-st-hud').innerText()).replace(/\n/g, ' ');
    console.log('   ', n, 'hud:', hud);
    const labels = await p.locator('.p3d-st-pin .p3d-st-lbl').allInnerTexts();
    ok('1-3 pins with the right labels', labels.length >= 1 && labels.length <= 3 && labels.every((l) => LABELS.test(l.trim())), labels.join(' | '));
    const card = await p.locator('.p3d-st').innerText();
    ok('card says check you\'re allowed', /Check you[’']re allowed to stand here/.test(card));
    ok('card has the three numbers', /% strong signal/.test(card) && /of the line in sight/.test(card) && /Pro preview, free during launch/.test(card), card.replace(/\n/g, ' / ').slice(0, 220));
    await p.screenshot({ path: O + n + '-pins.png' });
    const vis = await p.evaluate(() => [...document.querySelectorAll('.p3d-st-pin .p3d-st-head')].map((h) => { const r = h.getBoundingClientRect(); const card = document.querySelector('.p3d-st').getBoundingClientRect(); return r.x > -5 && r.right < innerWidth + 5 && r.y > 0 && r.bottom < card.top + 5; }));
    ok('pins sit in view above the card', vis.every(Boolean), JSON.stringify(vis));
    if (labels.length > 1) {
      const msg0 = await p.locator('.p3d-st-msg').innerText();
      await p.locator('.p3d-st-pin').nth(1).locator('.p3d-st-head').click({ force: true });
      await p.waitForTimeout(700);
      ok('tap a pin selects it', await p.locator('.p3d-st-pin').nth(1).evaluate((e) => e.classList.contains('on')) && (await p.locator('.p3d-st-tab.on').innerText()).trim() === labels[1].trim());
      ok('card follows the pin', (await p.locator('.p3d-st-msg').innerText()) !== msg0 || labels.length === 1);
    }
    const pilot = await p.evaluate(() => document.querySelector('.p3d-st-pin.on')?.getAttribute('aria-label'));
    ok('pilot moved there (selected pin)', !!pilot, pilot);
    await p.locator('.p3d-st button', { hasText: /^Stand here$/ }).click();
    await p.waitForTimeout(500);
    ok('Stand here moves the take-off', /Take-off moved/.test(await p.locator('.p3d-st').innerText()));
    const mine = await p.evaluate(() => JSON.parse(localStorage.getItem('fpvspots:mylines') || '[]').length);
    ok('kept as your line', mine >= 1, mine);
    await p.screenshot({ path: O + n + '-here.png' });
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    ok('Escape closes it', !(await p.locator('.p3d-st').count()) && (await p.locator('.p3d-wrap.full').count()) === 1);
    ok('no errors', !p.E.length, p.E.join(' ; '));
    await p.reload();
    await p.waitForSelector('#view-spot .p3d-line-sum', { timeout: 60000 });
    await p.waitForTimeout(1000);
    ok('your take-off survives a reload', /Mine/.test(await p.locator('#view-spot .p3d-line-row').innerText()), (await p.locator('#view-spot .p3d-line-row').innerText()).replace(/\n/g, ' '));
  } catch (e) {
    fails++;
    console.log('FAILED', n, e.message.slice(0, 400));
    await p.screenshot({ path: O + n + '-fail.png' });
  }
  await c.close();
}

{
  const c = await b.newContext({ viewport: { width: 1180, height: 720 } });
  const p = await open(c, `${B}/?region=newcastle#freestyle5.${NO_LINE_SPOT}`);
  try {
    await full(p);
    const btn = p.locator('.p3d-stand-btn');
    ok('no line: button says Draw a line first', (await btn.innerText()).trim() === 'Draw a line first', await btn.innerText());
    await btn.click();
    await p.waitForSelector('.p3d-ed', { timeout: 5000 });
    ok('and opens the line editor', true);
    ok('no errors (no line)', !p.E.length, p.E.join(' ; '));
  } catch (e) {
    fails++;
    console.log('FAILED no-line', e.message.slice(0, 300));
    await p.screenshot({ path: O + 'noline-fail.png' });
  }
  await c.close();
}
await b.close();
console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
