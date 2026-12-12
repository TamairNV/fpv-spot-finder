// Browser check for sharing a built spot (/s/b/<token> -> /?b=<token>) against a faked API, desktop + phone.
// Owner shares, a signed-out viewer opens it in another browser context, saves it, reopens it from My
// spots, and sees a clear message once the owner stops sharing.
// node web/test/share-check.mjs [base url]   (default http://127.0.0.1:5197)
import { createRequire } from 'node:module';
import { FakeApi, signedIn, readySpots } from './fakeapi.mjs';
const require = createRequire('/home/tnv/apps/fpv-spotter/web/test/');
let pw;
for (const p of ['playwright', 'playwright-core', '/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core']) { try { pw = require(p); break; } catch { /* next */ } }
const B = process.argv[2] || 'http://127.0.0.1:5197';
const O = (process.env.SHOTS || '/tmp/claude-1000/s/631496783314/scratchpad/shots') + '/share-';
const b = await pw.chromium.launch({ executablePath: '/home/tnv/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
let fails = 0;
const ok = (n, c, x = '') => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', n, x); };
const VP = { desk: { width: 1180, height: 720 }, phone: { width: 390, height: 844 } };

async function ctx(n, api, init) {
  const c = await b.newContext({ viewport: VP[n], hasTouch: n === 'phone', isMobile: n === 'phone', permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await c.newPage();
  p.E = [];
  p.on('pageerror', (e) => p.E.push('PAGE ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) p.E.push('CON ' + m.text()); });
  p.on('dialog', (d) => d.accept());
  await p.addInitScript({ content: 'try { delete Navigator.prototype.share; } catch {}' });   // copy the link, don't open a share sheet
  await api.attach(p);
  await p.addInitScript(init);
  return { c, p };
}

for (const n of ['desk', 'phone']) {
  const api = new FakeApi({ user: 'Tamair' });
  const spots = readySpots('500-262', 'b5');
  spots.cine5.feature.properties.score = 99;   // the viewer should land on the best drone
  api.build({ id: 'b5', status: 'ready', step: 4, ahead: 0, name: 'Near Lockhaugh', spots });
  const A = await ctx(n, api, signedIn('Tamair'));
  const V = await ctx(n, api, { content: "localStorage.setItem('fpvspots:onboarded', 'true')" });
  let link = '';
  try {
    // owner: Share on their own built spot makes a link
    await A.p.goto(`${B}/?region=newcastle#freestyle5.b5`, { waitUntil: 'domcontentloaded' });
    await A.p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 60000 });
    await A.p.locator('#view-spot .actions-util .act-mini', { hasText: 'Share' }).click();
    await A.p.waitForFunction(() => /Copied/.test(document.querySelector('#view-spot .actions-util')?.innerText || ''), null, { timeout: 10000 });
    link = await A.p.evaluate(() => navigator.clipboard.readText());
    const token = api.builds.get('b5').share;
    ok(`${n}: Share makes a /s/b/ link`, token && link.endsWith(`/s/b/${token}`), link);
    // My spots shows it as shared
    await A.p.goto(`${B}/?region=newcastle#/me`);
    await A.p.waitForSelector('.ms-card[data-build="b5"]', { timeout: 30000 });
    const card = await A.p.locator('.ms-card[data-build="b5"]').innerText();
    ok(`${n}: My spots says Shared, with Stop sharing`, /Shared/.test(card) && /Stop sharing/.test(card), card.replace(/\n/g, ' / '));

    // viewer, signed out, in another browser: the server page sends them to /?b=<token>
    await V.p.goto(`${B}/?b=${token}`, { waitUntil: 'domcontentloaded' });
    await V.p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 60000 });
    const score = await V.p.locator('#view-spot .sp-score').innerText();
    ok(`${n}: viewer sees who built it`, /Built by Tamair on Spotter/.test(score), score.replace(/\n/g, ' / '));
    ok(`${n}: opens on the best drone`, new RegExp(`#cine5\\.s${token}$`).test(V.p.url()), V.p.url());
    const sheet = await V.p.locator('#view-spot').innerText();
    ok(`${n}: no delete for a viewer`, !/Delete/.test(sheet));
    ok(`${n}: a clear Build your own spot`, await V.p.locator('#view-spot .built-cta button').count() === 1);
    if (n === 'desk') await V.p.screenshot({ path: O + n + '-viewer.png' });
    // save it
    await V.p.locator('#view-spot .act-save').first().click();
    await V.p.waitForTimeout(300);
    await V.p.locator('#view-spot .sv-want').first().click();
    await V.p.waitForTimeout(400);
    const saved = await V.p.evaluate(() => localStorage.getItem('fpvspots:newcastle:saved') || '');
    ok(`${n}: viewer can save it`, saved.includes(`"cine5/s${token}"`), saved.slice(0, 160));
    // Build your own: signed out -> sign in
    await V.p.locator('#view-spot .built-cta button').click();
    await V.p.waitForFunction(() => location.hash.startsWith('#/account') || document.querySelector('.srv-modal, #account-modal, .auth-modal'), null, { timeout: 10000 });
    ok(`${n}: Build your own spot asks a signed-out viewer to sign in`, true);
    // reopen from My spots
    await V.p.goto(`${B}/?region=newcastle#/me`);
    await V.p.waitForSelector('.my-page .card', { timeout: 30000 });
    await V.p.locator('.my-page .card', { hasText: 'Built test spot' }).first().click();
    await V.p.waitForSelector('#view-spot:not([hidden]) .sp-score-built', { timeout: 30000 });
    ok(`${n}: reopens from the viewer's My spots`, /Built by Tamair/.test(await V.p.locator('#view-spot .sp-score').innerText()));

    // owner stops sharing; the link now says so
    await A.p.locator('.ms-card[data-build="b5"] .ms-mini', { hasText: 'Stop sharing' }).click();
    await A.p.waitForFunction(() => !/Stop sharing/.test(document.querySelector('.ms-card[data-build="b5"]')?.innerText || 'Stop sharing'), null, { timeout: 10000 });
    ok(`${n}: Stop sharing works`, !api.shares.has(token) && !api.builds.get('b5').share);
    await V.p.goto(`${B}/?b=${token}`, { waitUntil: 'domcontentloaded' });
    await V.p.waitForFunction(() => /no longer shared/i.test(document.body.innerText), null, { timeout: 30000 });
    ok(`${n}: a stopped link says This spot is no longer shared`, true);
    ok(`${n}: no errors (owner)`, !A.p.E.length, A.p.E.join(' ; '));
    ok(`${n}: no errors (viewer)`, !V.p.E.length, V.p.E.join(' ; '));
  } catch (e) {
    fails++; console.log('FAILED', n, e.message.slice(0, 400));
    await A.p.screenshot({ path: O + n + '-fail-owner.png' }); await V.p.screenshot({ path: O + n + '-fail-viewer.png' });
  }
  await A.c.close(); await V.c.close();
}
await b.close();
console.log(fails ? fails + ' FAILED' : 'ALL PASS');
process.exit(fails ? 1 : 0);
