// Headless WebGPU smoke test: serves the app, drives a real browser, checks the science + UI.
//   npm install && npm test
// Set BROWSER=/path/to/chrome-or-edge if auto-detection fails.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const f = p.endsWith(path.sep) ? path.join(p, 'index.html') : p;
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(0);
const url = `http://localhost:${server.address().port}/?go`;

const candidates = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].filter(Boolean);
const executablePath = candidates.find((p) => fs.existsSync(p));
if (!executablePath) { console.error('No Chrome/Edge found; set BROWSER=...'); process.exit(2); }

const browser = await puppeteer.launch({
  executablePath, headless: 'new',
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--window-size=1600,900'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' || /WGSL|Invalid/.test(m.text())) errors.push(m.text()); });

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = () => page.evaluate(() => window.superbug.sim.stats);

try {
  await page.goto(url, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => window.superbug?.sim, { timeout: 15000 });

  // 1. MEGA-plate runs, grows, mutates
  await sleep(8000);
  let s = await stats();
  check('colony grows', s.alive > 50000, `${s.alive} cells`);
  check('resistance evolves', s.res[1] > 0, `level-1 mutants: ${s.res[1]}`);
  check('lineages are logged', s.lineages > 10, `${s.lineages} lineages`);
  const fps = await page.evaluate(() => new Promise((r) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t < 1000) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); }));
  check('frame rate', fps >= 30, `${fps} fps`);

  // 2. inspector: click the busiest part of the plate
  await page.evaluate(() => { const c = window.superbug.cam; c.ts = 3; c.tx = 120; c.ty = 250; });
  await sleep(1200);
  await page.mouse.click(800, 450);
  await sleep(2000);
  const insp = await page.evaluate(() => !document.getElementById('inspect').classList.contains('hidden') && document.getElementById('iTitle').textContent);
  check('inspector traces a cell', !!insp, insp || 'did not open');

  // 3. beginner layer: live labels find things to point at; the tour walks every step; cinematic toggles
  const notes = await page.evaluate(() => window.superbug.learn.notes().map((n) => n.kind));
  check('labels find points of interest', notes.length >= 2, notes.join(', '));
  const steps = await page.evaluate(async () => {
    const sb = window.superbug; sb.learn.startTour(); let n = 1;
    while (sb.learn.touring && n < 20) { document.getElementById('tNext').click(); n++; await new Promise((r) => setTimeout(r, 50)); }
    return n;
  });
  check('guided tour runs to the end', steps >= 8 && steps < 20, `${steps - 1} steps`);
  const cine = await page.evaluate(async () => {
    const sb = window.superbug; sb.learn.setCine(true); await new Promise((r) => setTimeout(r, 800));
    const on = document.body.classList.contains('cine') && document.getElementById('cineCap').classList.contains('show');
    sb.learn.setCine(false); return on && !document.body.classList.contains('cine');
  });
  check('cinematic mode toggles with a caption', cine);

  // every look renders (shader errors are caught by the final check)
  const looks = await page.evaluate(async () => {
    const sb = window.superbug; let n = 0;
    for (let i = 0; i < 6; i++) { sb.setLook(i, true); await new Promise((r) => setTimeout(r, 400)); n++; }
    sb.setLook(0, true); return n;
  });
  check('all six looks render', looks === 6);

  // mutation birthplaces are logged on the GPU and land inside the plate
  const born = await page.evaluate(async () => {
    const sb = window.superbug, ev = await sb.sim.readEvents(0, Math.min(sb.sim.stats.events, 400));
    const muts = ev.filter((e) => e.parent);
    return { n: muts.length, ok: muts.every((e) => e.x >= 0 && e.x <= sb.sim.W && e.y >= 0 && e.y <= sb.sim.H && e.res >= 1 && e.res < 16) };
  });
  check('mutation birthplaces are logged', born.n > 10 && born.ok, `${born.n} mutants`);

  // 4. finish the course: stopping early relapses, finishing clears
  await page.evaluate(() => { const sb = window.superbug; sb.startExperiment(sb.EXPERIMENTS.find((e) => e.id === 'course')); document.querySelectorAll('#speed button')[4].click(); });
  await page.waitForFunction(() => window.superbug.sim.steps * window.superbug.sim.params.dt / 24 > 12, { timeout: 120000 });
  await sleep(500);
  const side = await page.evaluate(() => [0, 1].map((k) => window.superbug.sim.stats.cent.reduce((a, c) => a + (c[k].n || 0), 0)));
  check('course: stopped early comes back, full course clears', side[0] > 1000 && side[1] <= 50, `left ${side[0]} · right ${side[1]}`);
  await page.evaluate(() => document.querySelectorAll('#speed button')[2].click());

  // 5. challenge: two thin 1000x walls should contain level 1
  await page.evaluate(() => { const sb = window.superbug; sb.setLevel(0); sb.startExperiment(sb.EXPERIMENTS.find((e) => e.id === 'challenge')); sb.fit?.(); });
  await sleep(600);
  await page.evaluate(() => { document.querySelector('#toolOpts [data-v="1000"]').click(); const b = document.getElementById('brushR'); b.value = 10; b.oninput({ target: b }); });
  for (const wx of [550, 950]) {
    const [sx, y0, y1] = await page.evaluate((wx) => { const c = window.superbug.cam; const Y = (y) => (y - c.cy) * c.scale + innerHeight / 2; return [(wx - c.cx) * c.scale + innerWidth / 2, Y(0), Y(500)]; }, wx);
    await page.mouse.move(sx, y1 + 5); await page.mouse.down();
    for (let i = 0; i <= 30; i++) { await page.mouse.move(sx, y1 + 5 - (y1 - y0 + 10) * i / 30); await sleep(20); }
    await page.mouse.up();
  }
  await page.evaluate(() => document.querySelectorAll('#speed button')[4].click());
  await page.waitForFunction(() => !document.getElementById('chEnd').classList.contains('hidden'), { timeout: 180000 });
  const title = await page.evaluate(() => document.getElementById('chTitle').textContent);
  check('challenge: 1000x walls contain the outbreak', title.startsWith('Contained'), title);

  check('no page / shader errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('test harness', false, e.message);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
