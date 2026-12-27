// Browser verification for scene3d (desktop 1440x900 + phone 390x844, street + satellite,
// Hazards toggle, Watch line + occluder fading, Signal, Where to stand, spot without scene,
// dispose() geometry leak check, zero console errors).
// Usage: node web/test/scene-check.mjs [--shots /path/to/dir] [--dist /path/to/dist]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(WEB_DIR, 'public');

const args = process.argv.slice(2);
const argVal = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const DIST_DIR = argVal('--dist', '/home/tnv/apps/fpv-spotter-wt/r3d/scratch/C/dist');
const SHOTS_DIR = argVal('--shots', '/home/tnv/apps/fpv-spotter-wt/r3d/scratch/C');
const SCENES_DIR = argVal('--scenes', '');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const require = createRequire('/home/tnv/apps/fpv-spotter/web/test/');
let pw;
for (const p of ['playwright', 'playwright-core', '/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core', '/home/tnv/.npm/_npx/e41f203b7505f1fb/node_modules/playwright']) {
  try { pw = require(p); break; } catch { /* next */ }
}
if (!pw) throw new Error('Playwright not found');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.gpx': 'application/gpx+xml',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      // Prefer public/ for data/ and static assets, dist/ for built index.html & assets/
      const candidates = rel.startsWith('data/')
        ? [path.join(PUBLIC_DIR, rel)]
        : [path.join(DIST_DIR, rel), path.join(PUBLIC_DIR, rel)];
      let hit = null;
      // the made-up test scenes (pylons, every roof type), when given
      if (SCENES_DIR && rel.includes('/scene/')) candidates.splice(0, 9, path.join(SCENES_DIR, path.basename(rel)));
      for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) { hit = c; break; }
      }
      if (!hit) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(hit).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(hit).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({ server: srv, url: `http://127.0.0.1:${port}` });
    });
  });
}

let fails = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) fails++;
  console.log(cond ? 'ok  ' : 'FAIL', name, detail ? `— ${detail}` : '');
};

const { server, url: BASE } = await startStaticServer();
const browser = await pw.chromium.launch({
  executablePath: '/home/tnv/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});

async function newPage(ctx, url) {
  const page = await ctx.newPage();
  page.errs = [];
  page.bad404 = [];
  page.sceneReqs = [];
  page.on('pageerror', (e) => page.errs.push(`PAGE ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const t = m.text();
      if (!/Failed to load resource: the server responded with a status of 404/.test(t)) page.errs.push(`CON ${t}`);
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      const u = res.url();
      // Static server doesn't serve MapLibre vector tiles missing at high zoom or optional national/dots files
      const allowedStatic = /\/(tiles|api)\/|national_.*\.json|dots_.*\.json|favicon\.ico/.test(u);
      if (!allowedStatic) page.bad404.push(`${res.status()} ${u}`);
    }
  });
  page.on('request', (req) => {
    if (req.url().includes('/scene/')) page.sceneReqs.push(req.url());
  });
  await page.addInitScript(() => localStorage.setItem('fpvspots:onboarded', 'true'));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
}

async function openFull3D(page) {
  await page.waitForSelector('#view-spot .p3d-open', { timeout: 60000 });
  await page.waitForFunction(() => {
    const w = document.querySelector('#view-spot .p3d-wrap');
    return w?._p3d && !w._p3d.building && w._p3d.scene;
  }, { timeout: 60000 });
  await page.waitForTimeout(800);
  await page.locator('#view-spot .p3d-open').first().click();
  await page.waitForSelector('.p3d-wrap.full', { timeout: 15000 });
  await page.waitForTimeout(1200);
}

async function waitForSat(page, timeoutMs = 15000) {
  const loaded = await page.waitForFunction(() => Boolean(document.querySelector('.p3d-wrap.full')?._p3d?.sat), { timeout: timeoutMs }).then(() => true).catch(() => false);
  return loaded;
}

async function setSat(page, on) {
  await page.evaluate((want) => {
    const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
    if (p3d && p3d.sat && p3d.satMode !== want) p3d.setSatMode(want);
  }, on);
  await page.waitForTimeout(1000);
}

async function setCameraAboveGround(page, [px, ph, pz], [tx, th, tz]) {
  await page.evaluate(([p, t]) => {
    const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
    if (!p3d) return;
    p3d.camera.position.set(p[0], p3d.groundAt(p[0], p[2]) + p[1], p[2]);
    p3d.controls.target.set(t[0], p3d.groundAt(t[0], t[2]) + t[1], t[2]);
    p3d.controls.update();
    p3d.renderer.render(p3d.scene, p3d.camera);
  }, [[px, ph, pz], [tx, th, tz]]);
  await page.waitForTimeout(500);
}

async function setDaylightNoon(page) {
  await page.evaluate(() => {
    const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
    if (!p3d) return;
    // Set bright midday sun so buildings/roofs/windows are clearly visible in screenshots
    const juneNoon = new Date(2026, 5, 21, 12, 30, 0);
    p3d.setTime(juneNoon);
    p3d.renderer.render(p3d.scene, p3d.camera);
  });
  await page.waitForTimeout(400);
}

try {
  // ---------------- 1. Desktop 1440x900: Spot 440-264 (full scene + Watch line + Signal + Where to stand + dispose)
  console.log('\n--- 1. Desktop 1440x900: 440-264 ---');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await newPage(ctx, `${BASE}/?region=newcastle#freestyle5.440-264`);
    await openFull3D(page);
    await setDaylightNoon(page);

    const state = await page.evaluate(() => {
      const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
      window.__sharedCanvas = p3d?.canvas;
      return {
        hasScene: Boolean(p3d?.sceneData),
        bCount: p3d?.sceneData?.b?.length || 0,
        hasPower: Boolean(p3d?.sceneMeshes?.hasPower),
        hasSigGrid: Boolean(p3d?.sigGrid),
        sigRes: p3d?.sigGrid?.res,
        trees: p3d?.treeData?.length || 0,
        geomsOpen: p3d?.renderer?.info?.memory?.geometries || 0,
        hazBtnText: document.querySelector('.p3d-haz-btn')?.innerText?.trim() || '',
        hazPressed: document.querySelector('.p3d-haz-btn')?.getAttribute('aria-pressed'),
        hazTagText: document.querySelector('.p3d-haz-tag')?.innerText?.trim() || '',
      };
    });
    ok('440-264 loaded scene3d', state.hasScene && state.bCount > 0, JSON.stringify(state));
    ok('440-264 built 1m signal grid', state.hasSigGrid && state.sigRes === 1, `res=${state.sigRes}`);
    ok('Hazards button shown and ON by default', state.hazBtnText === 'Hazards' && state.hazPressed === 'true');
    ok('"Power lines here" tag shown', state.hazTagText === 'Power lines here', state.hazTagText);

    // Street mode overview
    await waitForSat(page, 12000);
    await setSat(page, false);
    await setDaylightNoon(page);
    await page.screenshot({ path: path.join(SHOTS_DIR, '440-desk-street.png') });

    // Close-up street view showing gables, courtyard, metal shed, pylons, walls, fences, hedges
    await setCameraAboveGround(page, [112, 42, 78], [15, 5, -5]);
    await page.screenshot({ path: path.join(SHOTS_DIR, '440-desk-closeup.png') });

    // Close-up specifically on gable end & windows + flat parapet + metal ribs
    await setCameraAboveGround(page, [4, 16, 68], [8, 5, 42]);
    await page.screenshot({ path: path.join(SHOTS_DIR, '440-desk-gable.png') });

    // Toggle Hazards OFF -> natural colours, never hidden
    await page.locator('.p3d-haz-btn').click();
    await page.waitForTimeout(500);
    const hazOff = await page.evaluate(() => ({
      pressed: document.querySelector('.p3d-haz-btn')?.getAttribute('aria-pressed'),
      hazardsOn: document.querySelector('.p3d-wrap.full')?._p3d?.hazardsOn,
    }));
    ok('Hazards toggles OFF cleanly', hazOff.pressed === 'false' && hazOff.hazardsOn === false);
    await setCameraAboveGround(page, [112, 42, 78], [15, 5, -5]);
    await page.screenshot({ path: path.join(SHOTS_DIR, '440-desk-haz-off.png') });
    await page.locator('.p3d-haz-btn').click();
    await page.waitForTimeout(400);

    // Satellite mode (if Esri loaded)
    const satOk = await waitForSat(page, 6000);
    if (satOk) {
      await setSat(page, true);
      await setDaylightNoon(page);
      const satShared = await page.evaluate(() => {
        const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
        return {
          satMode: p3d.satMode,
          sameTexture: p3d.sceneMeshes?.roofMesh?.material?.map === p3d.terrainMat?.map && Boolean(p3d.terrainMat?.map),
        };
      });
      ok('Satellite mode shares terrain texture on roofs (no copy)', satShared.satMode && satShared.sameTexture, JSON.stringify(satShared));
      await setCameraAboveGround(page, [155, 160, 200], [0, 5, 0]);
      await page.screenshot({ path: path.join(SHOTS_DIR, '440-desk-sat.png') });
      await setCameraAboveGround(page, [112, 42, 78], [15, 5, -5]);
      await page.screenshot({ path: path.join(SHOTS_DIR, '440-desk-sat-closeup.png') });
    } else {
      console.log('NOTE: Esri satellite tiles did not load (offline/slow), skipping sat screenshot assertion');
    }

    // Building occluder fade check: ray through a building centroid triggers ghost mesh fade!
    const fadeCheck = await page.evaluate(() => {
      const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
      const b0 = p3d.sceneData.b[0];
      const r = b0.w[0];
      let sx = 0, sz = 0;
      const m = r.length / 3;
      for (let i = 0; i < r.length; i += 3) { sx += r[i]; sz += r[i + 1]; }
      const cx = sx / m, cz = sz / m;
      const midY = (b0.base + b0.eave) * 0.5;
      const cam = { x: cx - 25, y: midY, z: cz };
      const quad = { x: cx + 25, y: midY, z: cz };
      const hit1 = p3d.sceneMeshes.updateBuildingFades(cam, quad, 0.12, 0.05);
      const ghostOn = Boolean(p3d.sceneMeshes.roofGhostMesh?.visible && p3d.sceneMeshes.wallGhostMesh?.visible);
      p3d.resetOccluders();
      const ghostOff = !p3d.sceneMeshes.roofGhostMesh?.visible && !p3d.sceneMeshes.wallGhostMesh?.visible;
      return { hit1, ghostOn, ghostOff };
    });
    ok('Merged building occluder fades and resets cleanly', fadeCheck.hit1 && fadeCheck.ghostOn && fadeCheck.ghostOff, JSON.stringify(fadeCheck));

    // Watch line
    await page.locator('.hero-play').click();
    await page.waitForSelector('.p3d-scrub:not([hidden])', { timeout: 15000 });
    await page.waitForTimeout(1200);
    const playOk = await page.evaluate(() => Boolean(document.querySelector('.p3d-wrap.full')?._p3d?.play));
    ok('Watch line runs smoothly with scene3d', playOk);
    await page.locator('.hero-play').click();
    await page.waitForTimeout(400);

    // Signal planner
    await page.locator('.p3d-tools button', { hasText: 'Signal' }).click();
    await page.waitForSelector('.p3d-signal:not([hidden])', { timeout: 10000 });
    await page.waitForTimeout(900);
    const sigOk = await page.evaluate(() => Boolean(document.querySelector('.p3d-wrap.full')?._p3d?.signalOn));
    ok('Signal planner runs with scene3d signalGrid', sigOk);
    await page.locator('.p3d-tools button', { hasText: 'Signal' }).click();
    await page.waitForTimeout(300);

    // Where to stand
    await page.locator('.p3d-stand-btn').click();
    await page.waitForSelector('.p3d-st', { timeout: 10000 });
    await page.waitForSelector('.p3d-st-pin', { timeout: 60000, state: 'attached' });
    const pinCnt = await page.locator('.p3d-st-pin').count();
    ok('Where to stand finds picks with scene3d', pinCnt >= 1 && pinCnt <= 3, `pins=${pinCnt}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // Dispose check: close fullscreen & return to list -> Preview3D.dispose() -> geometries back to 0!
    await page.locator('.p3d-close').click();
    await page.waitForTimeout(400);
    await page.locator('#spot-head .icon-btn').first().click();
    await page.waitForTimeout(600);
    const memAfter = await page.evaluate(() => ({
      geometries: window.__sharedCanvas?._renderer?.info?.memory?.geometries ?? -1,
      textures: window.__sharedCanvas?._renderer?.info?.memory?.textures ?? -1,
    }));
    ok('dispose() leaves zero geometries', memAfter.geometries === 0, `open=${state.geomsOpen} after=${JSON.stringify(memAfter)}`);
    ok('440-264 zero console/page/404 errors', page.errs.length === 0 && page.bad404.length === 0, [...page.errs, ...page.bad404].join(' ; '));
    await ctx.close();
  }

  // ---------------- 2. Desktop 1440x900: Spot 578-86 (Marley tile factory ruin)
  console.log('\n--- 2. Desktop 1440x900: 578-86 (ruin) ---');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await newPage(ctx, `${BASE}/?region=newcastle#freestyle5.578-86`);
    await openFull3D(page);
    await waitForSat(page, 12000);
    await setSat(page, false);
    await setDaylightNoon(page);
    await page.screenshot({ path: path.join(SHOTS_DIR, '578-desk-street.png') });
    await setCameraAboveGround(page, [65, 36, 48], [6, 5, -10]);
    await page.screenshot({ path: path.join(SHOTS_DIR, '578-desk-closeup.png') });
    if (await waitForSat(page, 4000)) {
      await setSat(page, true);
      await setDaylightNoon(page);
      await setCameraAboveGround(page, [145, 130, 175], [0, 5, 0]);
      await page.screenshot({ path: path.join(SHOTS_DIR, '578-desk-sat.png') });
    }
    ok('578-86 zero console/page/404 errors', page.errs.length === 0 && page.bad404.length === 0, [...page.errs, ...page.bad404].join(' ; '));
    await ctx.close();
  }

  // ---------------- 3. Phone 390x844: Spot 440-264 (street + satellite)
  console.log('\n--- 3. Phone 390x844: 440-264 ---');
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await newPage(ctx, `${BASE}/?region=newcastle#freestyle5.440-264`);
    await openFull3D(page);
    await waitForSat(page, 12000);
    await setSat(page, false);
    await setDaylightNoon(page);
    const mob = await page.evaluate(() => {
      const tag = document.querySelector('.p3d-tag')?.getBoundingClientRect();
      const haz = document.querySelector('.p3d-haz-tag')?.getBoundingClientRect();
      const tip = document.querySelector('.p3d-tip')?.getBoundingClientRect();
      const ov = (a, b) => a && b && !(a.bottom <= b.top + 1 || a.top >= b.bottom - 1 || a.right <= b.left + 1 || a.left >= b.right - 1);
      return { hasHazBtn: Boolean(document.querySelector('.p3d-haz-btn')), hasHazTag: Boolean(haz), overlapTag: ov(haz, tag), overlapTip: ov(haz, tip) };
    });
    ok('Phone UI: Hazards button & tag visible without overlapping tag or tip', mob.hasHazBtn && mob.hasHazTag && !mob.overlapTag && !mob.overlapTip, JSON.stringify(mob));
    await page.screenshot({ path: path.join(SHOTS_DIR, '440-phone-street.png') });
    if (await waitForSat(page, 4000)) {
      await setSat(page, true);
      await setDaylightNoon(page);
      await page.screenshot({ path: path.join(SHOTS_DIR, '440-phone-sat.png') });
    }
    ok('Phone 440-264 zero console/page/404 errors', page.errs.length === 0 && page.bad404.length === 0, [...page.errs, ...page.bad404].join(' ; '));
    await ctx.close();
  }

  // ---------------- 4. Spot WITHOUT scene3d (region durham -> unchanged old way, zero scene requests)
  console.log('\n--- 4. Spot without scene3d (durham 307-335) ---');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await newPage(ctx, `${BASE}/?region=durham#freestyle5.307-335`);
    await openFull3D(page);
    await setDaylightNoon(page);
    const oldWay = await page.evaluate(() => {
      const p3d = document.querySelector('.p3d-wrap.full')?._p3d;
      window.__sharedCanvas = p3d?.canvas;
      return {
        sceneData: p3d?.sceneData,
        sigGrid: p3d?.sigGrid,
        hasHazBtn: Boolean(document.querySelector('.p3d-haz-btn')),
        hasHazTag: Boolean(document.querySelector('.p3d-haz-tag')),
        hasTerrain: Boolean(p3d?.terrainMesh),
        hasBoxes: Boolean(p3d?.boxInst),
      };
    });
    ok('Region without sources.scene3d skips fetch and builds old way',
      oldWay.sceneData === null && oldWay.sigGrid === null && !oldWay.hasHazBtn && !oldWay.hasHazTag && oldWay.hasTerrain && page.sceneReqs.length === 0,
      JSON.stringify({ ...oldWay, sceneReqs: page.sceneReqs.length }));
    await page.screenshot({ path: path.join(SHOTS_DIR, 'noscene-desk.png') });

    // Dispose check on non-scene spot too
    await page.locator('.p3d-close').click();
    await page.waitForTimeout(300);
    await page.locator('#spot-head .icon-btn').first().click();
    await page.waitForTimeout(500);
    const gAfter = await page.evaluate(() => window.__sharedCanvas?._renderer?.info?.memory?.geometries ?? -1);
    ok('Non-scene spot dispose() leaves zero geometries', gAfter === 0, `after=${gAfter}`);
    ok('Non-scene spot zero console/page/scene errors', page.errs.length === 0 && page.sceneReqs.length === 0, page.errs.join(' ; '));
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL SCENE CHECKS PASSED');
process.exit(fails ? 1 : 0);
