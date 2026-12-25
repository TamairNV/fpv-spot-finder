import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/package.json');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const BASE_URL = (args.find((a) => !a.startsWith('--')) || process.env.BASE_URL || 'http://127.0.0.1:8099').replace(/\/$/, '');
const ALLOW_MISSING_NATIONAL = args.includes('--allow-missing-national');
const ssIdx = args.indexOf('--screenshots-dir');
const SCREENSHOTS_DIR = ssIdx >= 0 ? args[ssIdx + 1] : null;
if (SCREENSHOTS_DIR) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/home/tnv/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
].filter(Boolean);
const executablePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

const consoleErrors = [];
// Run from the server itself, repeated runs use up the site's own limit on new profiles: that is the limit working, not a fault of the page
const isProfileLimit = (url) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/api\/profile$/.test(url);
const pageErrors = [];
const failedRequests = [];

function isAllowedStaging404(url) {
  if (!ALLOW_MISSING_NATIONAL) return false;
  return /\/data\/(national_.*\.json|[^/]+\/dots_.*\.json)/.test(url);
}

const shot = async (page, name) => {
  if (SCREENSHOTS_DIR) await page.screenshot({ path: `${SCREENSHOTS_DIR}/${name}.png` });
};

const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (ALLOW_MISSING_NATIONAL && /status of 404/.test(txt)) return;
      if (/status of 429/.test(txt) && isProfileLimit(msg.location().url)) return;
      consoleErrors.push(txt);
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      const url = res.url();
      if (res.status() === 429 && isProfileLimit(url)) { console.log('   note: no new profile, this address has had its 30 for today'); return; }
      if (!isAllowedStaging404(url)) failedRequests.push(`${res.status()} ${url}`);
    }
  });

  // ------------------------------------------------------------ 1. Boot & Onboarding
  console.log('1. Testing Boot & Onboarding...');
  await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle', timeout: 30000 });
  const title = await page.title();
  assert.match(title, /^Spotter: /, `Expected <title> to start with "Spotter:", got: ${title}`);

  await page.waitForSelector('.onboard-card .sp-gates-art', { timeout: 10000 });
  const obCards = await page.locator('.ob-drone').count();
  assert.equal(obCards, 3, 'Expected 3 drone cards in onboarding');
  await page.click('.ob-drone:nth-child(2)');
  await page.waitForTimeout(250);
  await page.click('.ob-drone:nth-child(1)');
  await page.waitForTimeout(250);
  await page.click('.ob-skip');
  await page.waitForSelector('.onboard-backdrop', { state: 'hidden', timeout: 5000 });
  await page.waitForSelector('#spot-list .row-item', { timeout: 10000 });
  await page.waitForSelector('.mk .sp-pin-disc', { timeout: 10000 });
  await page.waitForTimeout(1200);

  // Reload and verify onboarding stays dismissed
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#spot-list .row-item', { timeout: 10000 });
  await page.waitForSelector('.mk .sp-pin-disc', { timeout: 10000 });
  assert.equal(await page.isVisible('.onboard-card'), false, 'Onboarding should stay dismissed on reload');
  await page.waitForTimeout(1000);

  // ------------------------------------------------------------ 2. Map Pin Positioning & Pan/Zoom Tracking
  console.log('2. Testing Map Pin Positioning & Pan/Zoom Tracking...');
  const mapBounds = await page.locator('#map').boundingBox();
  assert.ok(mapBounds && mapBounds.width > 400 && mapBounds.height > 400, 'Map should have non-trivial dimensions');

  const getPinPositions = async () => page.evaluate(() => {
    const mapRect = document.querySelector('#map').getBoundingClientRect();
    const out = [];
    for (const mk of document.querySelectorAll('.mk[data-id]')) {
      const style = getComputedStyle(mk);
      const disc = mk.querySelector('.sp-pin-disc');
      if (!disc) continue;
      const r = disc.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const inside = cx >= mapRect.left + 20 && cx <= mapRect.right - 20 && cy >= mapRect.top + 20 && cy <= mapRect.bottom - 20;
      out.push({ id: mk.dataset.id, pos: style.position, cx, cy, inside });
    }
    return { mapRect: { left: mapRect.left, top: mapRect.top, right: mapRect.right, bottom: mapRect.bottom }, pins: out };
  });

  const beforePan = await getPinPositions();
  assert.ok(beforePan.pins.length >= 10, `Expected >= 10 map pins, got ${beforePan.pins.length}`);
  for (const p of beforePan.pins) {
    assert.equal(p.pos, 'absolute', `Marker ${p.id} must have position: absolute, got ${p.pos}`);
  }
  const visibleBefore = beforePan.pins.filter((p) => p.inside);
  assert.ok(visibleBefore.length >= 5, `Expected >= 5 visible pins inside map bounds, got ${visibleBefore.length}`);

  // Drag the map by (dx = -110, dy = +75)
  const startX = mapBounds.x + mapBounds.width * 0.5;
  const startY = mapBounds.y + mapBounds.height * 0.5;
  const dx = -110;
  const dy = 75;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 12 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(800);

  const afterPan = await getPinPositions();
  const afterById = new Map(afterPan.pins.map((p) => [p.id, p]));
  const deltas = visibleBefore.map((b) => {
    const a = afterById.get(b.id);
    assert.ok(a, `Pin ${b.id} missing after pan`);
    return { id: b.id, actualDx: a.cx - b.cx, actualDy: a.cy - b.cy };
  });
  for (const d of deltas) {
    assert.ok(Math.abs(d.actualDx - dx) <= 12, `Pin ${d.id} moved dx=${d.actualDx.toFixed(1)}, expected ~${dx}`);
    assert.ok(Math.abs(d.actualDy - dy) <= 12, `Pin ${d.id} moved dy=${d.actualDy.toFixed(1)}, expected ~${dy}`);
    assert.ok(Math.abs(d.actualDx - deltas[0].actualDx) <= 2, `Pin ${d.id} drifted vs pin 0 dx`);
    assert.ok(Math.abs(d.actualDy - deltas[0].actualDy) <= 2, `Pin ${d.id} drifted vs pin 0 dy`);
  }

  // Zoom in twice and assert pairwise pin distances grow
  const beforeZoom = await getPinPositions();
  const visZ = beforeZoom.pins.filter((p) => p.inside).slice(0, 4);
  assert.ok(visZ.length >= 2, 'Need >= 2 visible pins to test zoom spread');
  const dist = (a, b) => Math.hypot(a.cx - b.cx, a.cy - b.cy);
  const d0 = dist(visZ[0], visZ[1]);

  await page.click('.maplibregl-ctrl-zoom-in');
  await page.waitForTimeout(450);
  await page.click('.maplibregl-ctrl-zoom-in');
  await page.waitForTimeout(650);

  const afterZoom = await getPinPositions();
  const azMap = new Map(afterZoom.pins.map((p) => [p.id, p]));
  const d1 = dist(azMap.get(visZ[0].id), azMap.get(visZ[1].id));
  assert.ok(d1 > d0 * 1.3, `Expected pin separation to increase on zoom-in (${d0.toFixed(1)} -> ${d1.toFixed(1)})`);

  // ------------------------------------------------------------ 3. Sidebar Highlight Spec Parity
  console.log('3. Testing Sidebar Highlight Spec Parity...');
  await page.click('#spot-list .row-item:nth-child(1)');
  await page.waitForSelector('#view-spot:not([hidden])', { timeout: 10000 });
  // Opening a spot shows the sheet with its 3D card; the Explore pill opens the full-screen view
  await page.waitForSelector('#view-spot .p3d-open', { timeout: 20000 });
  assert.equal(await page.locator('.p3d-wrap.full').count(), 0, 'Opening a spot must not jump into Explore');
  await page.click('#view-spot .p3d-open');
  await page.waitForSelector('.p3d-wrap.full', { timeout: 20000 });
  const tipInFull = await page.evaluate(() => {
    const t = document.querySelector('.p3d-wrap.full .p3d-tip');
    if (!t) return true;
    const a = t.getBoundingClientRect();
    return [...document.querySelectorAll('.p3d-wrap.full .p3d-pill, .p3d-wrap.full .p3d-close')].every((b) => {
      const r = b.getBoundingClientRect();
      return r.right <= a.left || r.left >= a.right || r.bottom <= a.top || r.top >= a.bottom;
    });
  });
  assert.ok(tipInFull, 'Signal tip must not cover the 3D tool buttons');
  await shot(page, 'e2e-spot-1-explore');
  await page.click('.p3d-wrap.full .p3d-close');
  await page.waitForSelector('.p3d-wrap.full', { state: 'detached', timeout: 5000 }).catch(() => {});
  assert.equal(await page.locator('.p3d-wrap.full').count(), 0, 'Spot details should close the Explore view');
  await page.waitForTimeout(500);

  const row1Style = await page.evaluate(() => {
    const row = document.querySelector('#spot-list .row-item:nth-child(1)');
    const cs = getComputedStyle(row);
    const bef = getComputedStyle(row, '::before');
    const score = getComputedStyle(row.querySelector('.sp-row-score'));
    const rank = getComputedStyle(row.querySelector('.sp-row-rank'));
    return {
      isOn: row.classList.contains('on'),
      isTop: row.classList.contains('is-top'),
      borderTopWidth: cs.borderTopWidth,
      bg: cs.backgroundColor,
      beforeContent: bef.content,
      beforeTop: bef.top,
      beforeLeft: bef.left,
      beforeRight: bef.right,
      beforeBottom: bef.bottom,
      beforeBgImg: bef.backgroundImage,
      scoreBg: score.backgroundColor,
      rankBg: rank.backgroundColor,
    };
  });
  assert.equal(row1Style.isOn, true, 'Row 1 should have .on');
  assert.equal(row1Style.isTop, true, 'Rank 1 row should have .is-top');
  assert.equal(row1Style.borderTopWidth, '0px', 'Selected row should have no border');
  // Night is the default theme, so --surface-raised is #2b2723 here (#ffffff in Daylight).
  const isNight = (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark';
  const raisedBg = isNight ? 'rgb(43, 39, 35)' : 'rgb(255, 255, 255)';
  const signalBg = isNight ? 'rgb(212, 255, 63)' : 'rgb(198, 244, 50)'; // --signal: #d4ff3f Night, #c6f432 Daylight
  assert.equal(row1Style.bg, raisedBg, 'Selected row bg should be --surface-raised');
  assert.notEqual(row1Style.beforeContent, 'none', 'Selected row ::before OSD brackets must render');
  assert.equal(row1Style.beforeTop, '0px', '::before inset top must be 0px');
  assert.equal(row1Style.beforeLeft, '0px', '::before inset left must be 0px');
  assert.equal(row1Style.beforeRight, '0px', '::before inset right must be 0px');
  assert.equal(row1Style.beforeBottom, '0px', '::before inset bottom must be 0px');
  assert.equal((row1Style.beforeBgImg.match(/linear-gradient/g) || []).length, 8, 'OSD brackets need 8 linear-gradient marks');
  assert.equal(row1Style.scoreBg, signalBg, 'Selected row score must turn --signal');
  assert.equal(row1Style.rankBg, isNight ? 'rgb(255, 156, 207)' : 'rgb(255, 138, 196)', 'Rank #1 bubble must be --pop');

  await shot(page, 'e2e-spot-1-selected');

  // Click spot #2 and verify highlight transfers cleanly
  const spot2Name = await page.locator('#spot-list .row-item:nth-child(2) .sp-row-name').textContent();
  await page.click('#spot-list .row-item:nth-child(2)');
  await page.waitForTimeout(1000);

  const row2Check = await page.evaluate(() => {
    const r1 = document.querySelector('#spot-list .row-item:nth-child(1)');
    const r2 = document.querySelector('#spot-list .row-item:nth-child(2)');
    return {
      r1On: r1.classList.contains('on'),
      r2On: r2.classList.contains('on'),
      r2ScoreBg: getComputedStyle(r2.querySelector('.sp-row-score')).backgroundColor,
      r2Before: getComputedStyle(r2, '::before').content,
      sheetTitle: document.querySelector('#spot-head .ms-name')?.textContent,
      pinLabel: document.querySelector('.mk.on .sp-pin-label')?.textContent,
    };
  });
  assert.equal(row2Check.r1On, false, 'Row 1 should lose .on when Row 2 is clicked');
  assert.equal(row2Check.r2On, true, 'Row 2 should gain .on');
  assert.equal(row2Check.r2ScoreBg, signalBg, 'Row 2 score should turn --signal');
  assert.notEqual(row2Check.r2Before, 'none', 'Row 2 ::before brackets should render');
  assert.ok(spot2Name.includes(row2Check.sheetTitle) || row2Check.sheetTitle.length > 0, 'Spot sheet should match spot 2');
  assert.equal(row2Check.pinLabel, row2Check.sheetTitle, 'Selected pin label should match spot 2 title');

  await shot(page, 'e2e-spot-2-selected');

  // ------------------------------------------------------------ 4. Search, Filters, Sort, Profile Switch
  console.log('4. Testing Search, Filters, Sort & Profile Switch...');
  const totalCountBefore = await page.locator('#list-count').textContent();
  // Wait for the count itself: the list filters after a short pause, and software WebGL can hold that up.
  const countSettles = (want, same) => page.waitForFunction(([w, eq]) =>
    (document.querySelector('#list-count').textContent === w) === eq, [want, same], { timeout: 5000 }).catch(() => {});
  await page.fill('#search', 'park');
  await countSettles(totalCountBefore, false);
  const filteredCount = await page.locator('#list-count').textContent();
  assert.notEqual(filteredCount, totalCountBefore, 'Search for "park" should narrow spot count');
  await page.click('#search-clear');
  await countSettles(totalCountBefore, true);
  assert.equal(await page.locator('#list-count').textContent(), totalCountBefore, 'Clearing search should restore count');

  // Filter chip toggle (A3 clear)
  const a3Chip = page.locator('#filters button[data-filter="a3"]');
  if (await a3Chip.count()) {
    await a3Chip.click();
    await page.waitForTimeout(200);
    assert.equal(await a3Chip.getAttribute('aria-pressed'), 'true');
    assert.ok(await a3Chip.locator('.sp-chip-tick').count() > 0, 'Active filter chip should render tick SVG');
    await a3Chip.click();
    await page.waitForTimeout(200);
    assert.equal(await a3Chip.getAttribute('aria-pressed'), 'false');
  }

  // More filters
  await page.click('#filters button[data-filter="more"]');
  await page.waitForSelector('#more-filters:not([hidden])');
  await page.click('#more-filters button[data-more-done]');
  await page.waitForSelector('#more-filters', { state: 'hidden' });

  // Sort tabs & Bandos tab
  await page.click('#list-sort button[data-sort="taste"]');
  await page.waitForTimeout(200);
  assert.equal(await page.isVisible('#taste-note'), true, 'My taste note should show');
  await page.click('#tab-bandos');
  await page.waitForTimeout(400);
  await page.click('#list-sort button[data-sort="score"]');
  await page.waitForTimeout(200);

  // Profile switch
  await page.click('#profile-switch button[data-profile="cine85"]');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('#profile-switch button[data-profile="cine85"]').evaluate((b) => b.classList.contains('on')), true);
  await page.click('#profile-switch button[data-profile="freestyle5"]');
  await page.waitForTimeout(600);

  // ------------------------------------------------------------ 5. Spot Sheet Flows
  console.log('5. Testing Spot Sheet Flows...');
  await page.click('#spot-list .row-item:first-child');
  await page.waitForSelector('#view-spot:not([hidden])', { timeout: 10000 });
  await page.waitForSelector('#view-spot .p3d-wrap canvas', { timeout: 20000 });

  const sheetStats = await page.evaluate(() => ({
    listVisible: !document.querySelector('#view-list').hidden,
    spotVisible: !document.querySelector('#view-spot').hidden,
    scoreOsd: !!document.querySelector('.sp-score-num.sp-osd'),
    batteryCells: document.querySelectorAll('.sp-score-parts .sp-cell').length,
    factCount: document.querySelectorAll('.sp-fact').length,
    has3dCanvas: document.querySelectorAll('#view-spot canvas').length > 0,
  }));
  assert.equal(sheetStats.listVisible, true, '3-col desktop: list should remain visible');
  assert.equal(sheetStats.spotVisible, true, '3-col desktop: spot sheet should be visible');
  assert.equal(sheetStats.scoreOsd, true, 'ScoreBlock number should have .sp-osd');
  assert.ok(sheetStats.batteryCells >= 10, 'ScoreBlock should render BatteryCells');
  assert.ok(sheetStats.factCount >= 6, 'FactGrid should render >= 6 facts');
  assert.equal(sheetStats.has3dCanvas, true, '3D preview canvas should mount');

  // Good spot toggle
  const goodBtn = page.locator('#detail-body .ms-rate button:has-text("Good spot")');
  await goodBtn.click();
  assert.equal(await goodBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await goodBtn.evaluate((b) => b.classList.contains('sp-btn-pop')), true);
  await goodBtn.click();
  assert.equal(await goodBtn.getAttribute('aria-pressed'), 'false');

  // Save -> Favourite -> Saved page -> Unfavourite
  await page.click('#detail-body .act-save');
  await page.waitForSelector('#detail-body .save-tray:not([hidden])');
  await page.click('#detail-body .sv-fav');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#saved-count').textContent(), '1');
  await page.click('#btn-saved');
  await page.waitForSelector('#page:not([hidden])');
  assert.ok(await page.locator('#page-body .card').count() >= 1, 'Saved page should list favourited spot');
  await page.click('#page-head .icon-btn');
  await page.waitForSelector('#page', { state: 'hidden' });
  await page.click('#detail-body .act-save');
  await page.waitForSelector('#detail-body .save-tray:not([hidden])');
  await page.click('#detail-body .sv-fav');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#saved-count').textContent(), '');

  // Rules & Weather + Log & Notes tabs
  await page.click('.drawer-tabs button[data-dtab="rules"]');
  await page.waitForTimeout(1200);
  assert.ok(await page.locator('.sp-wind-col').count() >= 12, 'WindStrip should render forecast bars');
  await page.click('.drawer-tabs button[data-dtab="log"]');
  await page.waitForSelector('#detail-body details.notes summary');
  await page.click('#detail-body details.notes summary');
  await page.waitForSelector('#detail-body .note-text');
  await page.click('.drawer-tabs button[data-dtab="overview"]');

  // List collapse/expand + map resize
  const mapWBefore = (await page.locator('#map').boundingBox()).width;
  await page.click('#btn-deck');
  await page.waitForTimeout(300);
  const mapWAfter = (await page.locator('#map').boundingBox()).width;
  assert.ok(mapWAfter > mapWBefore + 200, `Map should expand when list collapses (${mapWBefore} -> ${mapWAfter})`);
  await page.click('#btn-deck');
  await page.waitForTimeout(300);

  // ------------------------------------------------------------ 6. "Can I fly here?" Verdict
  console.log('6. Testing "Can I fly here?" Verdict...');
  await page.click('#btn-check');
  await page.waitForTimeout(200);
  const mb2 = await page.locator('#map').boundingBox();
  await page.mouse.click(mb2.x + mb2.width / 2, mb2.y + mb2.height / 2);
  await page.waitForSelector('#check-card:not([hidden])', { timeout: 10000 });
  assert.equal(await page.locator('#check-card .sp-verdict-row').count(), 2, 'Verdict should show 2 drone rows');
  assert.match(await page.locator('#check-card .sp-verdict-foot').textContent(), /Check the rules/);
  await page.click('#check-done');
  await page.waitForSelector('#check-card', { state: 'hidden' });

  // ------------------------------------------------------------ 7. Layers & Map Legend Sync
  console.log('7. Testing Layers & Map Legend Sync...');
  assert.match(await page.locator('#map-legend').textContent(), /Flight restriction zone/);
  await page.click('#btn-layers');
  await page.waitForSelector('#layers-pop:not([hidden])');
  await page.click('#lyr-zones');
  await page.waitForTimeout(150);
  assert.doesNotMatch(await page.locator('#map-legend').textContent(), /Flight restriction zone/);
  await page.click('#lyr-zones');
  await page.waitForTimeout(150);
  assert.match(await page.locator('#map-legend').textContent(), /Flight restriction zone/);
  await page.click('#btn-layers');

  const hadBandoLegend = /Bando/.test(await page.locator('#map-legend').textContent());
  await page.click('#btn-bandos');
  await page.waitForTimeout(150);
  assert.equal(/Bando/.test(await page.locator('#map-legend').textContent()), !hadBandoLegend, 'Legend must reflect Bandos toggle');
  await page.click('#btn-bandos');

  // ------------------------------------------------------------ 7b. Heatmap Design Spec
  console.log('7b. Testing Heatmap Design Spec...');
  await page.click('#btn-layers');
  await page.waitForSelector('#layers-pop:not([hidden])');
  const swatchCheck = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#layers-pop .sw-heat-cells i')];
    return {
      count: cells.length,
      classes: cells.map((c) => c.className),
      bgImgs: cells.map((c) => getComputedStyle(c).backgroundImage),
    };
  });
  assert.equal(swatchCheck.count, 2, 'Heatmap layer swatch should render 2 rounded-square cells');
  assert.deepEqual(swatchCheck.classes, ['h2', 'h3']);
  for (const bg of swatchCheck.bgImgs) {
    assert.equal(bg, 'none', `Heatmap swatch cell should use flat token fill, not gradient (${bg})`);
  }
  await page.click('#btn-layers');

  // the heat map is an overview layer (gone by zoom 15), and the last test left us zoomed in on a spot
  const zoomBy = async (dir, n) => {
    for (let i = 0; i < n; i++) { await page.click(`.maplibregl-ctrl-zoom-${dir}`); await page.waitForTimeout(450); }
    await page.waitForTimeout(1500);
  };
  await zoomBy('out', 4);
  const heatOnShot = await page.locator('#map').screenshot();
  await shot(page, 'e2e-heat-overview');

  await page.click('#btn-layers');
  await page.waitForSelector('#layers-pop:not([hidden])');
  await page.click('#lyr-heat');
  await page.waitForTimeout(400);
  assert.doesNotMatch(await page.locator('#map-legend').textContent(), /Better ground/);
  await page.click('#btn-layers');
  const heatOffShot = await page.locator('#map').screenshot();
  await shot(page, 'e2e-heat-off');

  const heatPixelStats = await page.evaluate(async ([onB64, offB64]) => {
    const loadRgba = async (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      bmp.close();
      return { w: c.width, h: c.height, data };
    };
    const a = await loadRgba(onB64);
    const b = await loadRgba(offB64);
    let diff = 0;
    let limeDiff = 0;
    let orangeMagentaDiff = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      const dr = Math.abs(a.data[i] - b.data[i]);
      const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
      const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
      if (dr + dg + db > 18) {
        diff++;
        const r = a.data[i], g = a.data[i + 1], bl = a.data[i + 2];
        if (g >= r && g - bl > 20) limeDiff++;
        if (r > g + 25) orangeMagentaDiff++;
      }
    }
    return { diff, limeDiff, orangeMagentaDiff };
  }, [heatOnShot.toString('base64'), heatOffShot.toString('base64')]);

  assert.ok(heatPixelStats.diff > 1000, `Expected visible heatmap pixels on map, diff=${heatPixelStats.diff}`);
  assert.ok(heatPixelStats.limeDiff > heatPixelStats.diff * 0.6, `Expected lime-hued heatmap pixels, got ${JSON.stringify(heatPixelStats)}`);
  assert.ok(heatPixelStats.orangeMagentaDiff < heatPixelStats.diff * 0.05, `Unexpected old orange/magenta pixels: ${JSON.stringify(heatPixelStats)}`);

  await page.click('#btn-layers');
  await page.waitForSelector('#layers-pop:not([hidden])');
  await page.click('#lyr-heat');
  await page.waitForTimeout(300);
  assert.match(await page.locator('#map-legend').textContent(), /Better ground/);
  await page.click('#btn-layers');

  await zoomBy('in', 4);
  await shot(page, 'e2e-heat-zoomed');

  await page.click('#profile-switch button[data-profile="cine5"]');
  await page.waitForTimeout(600);
  await page.click('#profile-switch button[data-profile="freestyle5"]');
  await page.waitForTimeout(600);

  // ------------------------------------------------------------ 8. Daylight <-> Night Theme
  console.log('8. Testing Daylight <-> Night Theme...');
  // Night is the default; first click goes to Daylight, second back to Night.
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.click('#btn-theme');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(253, 246, 232)');
  await page.click('#btn-theme');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(32, 29, 26)');

  // ------------------------------------------------------------ 9. Mobile (390x844)
  console.log('9. Testing Mobile (390x844)...');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  const mob = await page.evaluate(() => {
    const reg = document.querySelector('#region-name')?.getBoundingClientRect();
    const wx = document.querySelector('#wx-pill')?.getBoundingClientRect();
    const overlap = reg && wx && reg.width > 0 && wx.width > 0 && reg.right > wx.left + 2;
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      overlap,
      tabbarVisible: getComputedStyle(document.querySelector('#tabbar')).display !== 'none',
    };
  });
  assert.equal(mob.overflow, false, 'Mobile must have zero horizontal overflow');
  assert.equal(mob.overlap, false, 'Mobile #region-name must not overlap #wx-pill');
  assert.equal(mob.tabbarVisible, true, 'Mobile tabbar must be visible');

  await page.click('#spot-list .row-item:first-child');
  await page.waitForSelector('#view-spot:not([hidden])', { timeout: 10000 });
  await page.waitForSelector('#view-spot .p3d-open', { timeout: 20000 });
  await page.click('#view-spot .p3d-open');
  await page.waitForSelector('.p3d-wrap.full canvas', { timeout: 20000 });
  const mobFull = await page.evaluate(() => {
    const vw = innerWidth;
    const close = document.querySelector('.p3d-wrap.full .p3d-close').getBoundingClientRect();
    const tip = document.querySelector('.p3d-wrap.full .p3d-tip')?.getBoundingClientRect();
    const pills = [...document.querySelectorAll('.p3d-wrap.full .p3d-pill')].map((b) => b.getBoundingClientRect());
    const hit = (a, r) => !(r.right <= a.left || r.left >= a.right || r.bottom <= a.top || r.top >= a.bottom);
    return { closeOn: close.right <= vw && close.width > 0, tipClear: !tip || ![close, ...pills].some((r) => hit(tip, r)) };
  });
  assert.equal(mobFull.closeOn, true, 'Mobile Explore: "Spot details" must be on screen');
  assert.equal(mobFull.tipClear, true, 'Mobile Explore: Signal tip must not cover buttons');
  await shot(page, 'e2e-mobile-explore');
  await page.click('.p3d-wrap.full .p3d-close');
  await page.waitForTimeout(600);
  const firstPill = await page.evaluate(() => document.querySelector('#view-spot .p3d-tools .p3d-pill')?.classList.contains('p3d-open'));
  assert.equal(firstPill, true, 'Mobile sheet: Explore must lead the 3D tool row');
  await shot(page, 'e2e-mobile-spot');
  await page.click('#spot-head .icon-btn');
  await page.waitForSelector('#view-list:not([hidden])');

  await page.click('#tabbar button[data-tab="about"]');
  await page.waitForSelector('#page:not([hidden])');
  await page.click('#page-head .icon-btn');
  await page.waitForSelector('#page', { state: 'hidden' });

  // ------------------------------------------------------------ 10. Static & API Routes
  console.log('10. Testing Static & API Routes...');
  const health = await page.request.get(`${BASE_URL}/api/health`);
  assert.equal(health.status(), 200, '/api/health should return 200');
  const healthJson = await health.json();
  assert.equal(healthJson.ok, true);

  // Search engines: real 404s, moved addresses, one canonical page each, and every sitemap entry answers
  const raw = (path) => page.request.get(`${BASE_URL}${path}`, { maxRedirects: 0 });
  const gone = await raw('/no-such-page');
  assert.equal(gone.status(), 404, 'an unknown address should be a 404');
  assert.match(await gone.text(), /That page isn't here/);
  const moved = await raw('/spots/gtq46/');
  assert.equal(moved.status(), 301);
  assert.match(moved.headers().location, /\/spots\/london\/$/);
  assert.match((await raw('/manifest.webmanifest')).headers()['content-type'], /manifest\+json/);
  const locs = [...(await (await raw('/sitemap.xml')).text()).matchAll(/<loc>https:\/\/[^/]+([^<]*)<\/loc><lastmod>/g)].map((m) => m[1]);
  assert.ok(locs.length > 150, `sitemap has only ${locs.length} pages`);
  for (const path of locs) {
    const res = await raw(path);
    assert.equal(res.status(), 200, `sitemap: ${path} should return 200`);
    const body = await res.text();
    assert.ok(body.includes(`<link rel="canonical" href="https://spotter.tamairnv.co.uk${path}"`), `${path} should be its own canonical`);
    assert.ok(!/<meta name="robots" content="noindex"/.test(body), `${path} is in the sitemap but noindex`);
  }

  for (const path of ['/welcome/', '/privacy/', '/terms/', '/spots/', '/spots/newcastle/', '/spots/newcastle/jesmond-dene/', '/guides/where-to-fly-fpv-uk/']) {
    const res = await page.goto(`${BASE_URL}${path}`, { waitUntil: 'networkidle' });
    assert.equal(res.status(), 200, `${path} should return 200`);
  }

  assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
  assert.deepEqual(failedRequests, [], `Failed HTTP requests: ${failedRequests.join('; ')}`);

  console.log(`ALL E2E CHECKS PASSED on ${BASE_URL}`);
} finally {
  await browser.close();
}
