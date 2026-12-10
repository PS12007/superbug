import { Sim, MEGA_BANDS } from './sim.js';
import { Renderer } from './render.js';
import { Recorder } from './recorder.js';
import { Sound } from './audio.js';
const sound = new Sound();

import { resRGB, css } from './palette.js';
import { drawChart as renderChart, mullerHit } from './charts.js';
import { createLearn } from './learn.js';
let learn = null;
const Q = (id) => learn?.quest(id);
const tolOf = (res) => 0.5 * Math.pow(Math.sqrt(10), res);
const fmtX = (v) => v >= 100 ? `${Math.round(v)}×` : v >= 10 ? `${v.toFixed(0)}×` : `${v.toFixed(1)}×`;
const fmtN = (n) => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(1) + 'k' : n.toLocaleString();
const $ = (id) => document.getElementById(id);

// ---------- boot ----------
const canvas = $('gl'), overlay = $('overlay'), octx = overlay.getContext('2d');
let device, ctx, sim, renderer;

async function boot() {
  if (!navigator.gpu) throw new Error('navigator.gpu is not available in this browser.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter found.');
  device = await adapter.requestDevice({
    requiredLimits: { maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 256 * 1024 * 1024) },
  });
  device.lost.then((i) => console.warn('device lost', i));
  ctx = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const big = adapter.limits.maxStorageBufferBindingSize >= 32 * 1024 * 1024;
  sim = new Sim(device, { W: 1500, H: 500, maxCells: big ? 1 << 19 : 1 << 18 });
  renderer = new Renderer(device, ctx, format, sim);
  sim.onStats = onStats;
}

// ---------- camera ----------
const cam = { cx: 800, cy: 200, scale: 1, tx: 800, ty: 200, ts: 1 };
let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth; H = innerHeight;
  for (const c of [canvas, overlay]) { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); }
}
let rot = false, baseScale = 1; // portrait phones: the plate runs top-to-bottom
const toWorldDelta = (dx, dy) => (rot ? [dy / cam.scale, -dx / cam.scale] : [dx / cam.scale, dy / cam.scale]);
function fit(instant = false) {
  rot = H > W * 1.15 && W < 900;
  const mobile = W < 700;
  const top = mobile ? 200 : W < 900 ? 90 : 120, bottom = mobile ? 92 : 110, side = mobile || W < 900 ? 0 : 330;
  const availW = W - side - (mobile ? 24 : 40), availH = H - top - bottom;
  const s = rot ? Math.min(availW / sim.H, availH / sim.W) : Math.min(availW / sim.W, availH / sim.H);
  const offX = -side / 2, offY = (top - bottom) / 2; // where the plate centre should sit, in px from screen centre
  const q = rot ? [offY / s, -offX / s] : [offX / s, offY / s];
  baseScale = s;
  cam.ts = s; cam.tx = sim.W / 2 - q[0]; cam.ty = sim.H / 2 - q[1];
  if (instant) { cam.cx = cam.tx; cam.cy = cam.ty; cam.scale = cam.ts; }
}
const toWorld = (x, y) => { const d = toWorldDelta(x - W / 2, y - H / 2); return [cam.cx + d[0], cam.cy + d[1]]; };
const toScreen = (x, y) => {
  const q = [(x - cam.cx) * cam.scale, (y - cam.cy) * cam.scale];
  return rot ? [-q[1] + W / 2, q[0] + H / 2] : [q[0] + W / 2, q[1] + H / 2];
};

// ---------- experiments ----------
let bands = [];   // [{x0, x1, level}] for labels
const EXPERIMENTS = [
  {
    id: 'mega', name: 'MEGA-plate', desc: 'The 2016 Harvard experiment: nine stripes, 0× → 1000× the lethal dose → 0×. Bacteria start at both ends.',
    setup() {
      const n = MEGA_BANDS.length, bw = sim.W / n;
      bands = MEGA_BANDS.map((level, i) => ({ x0: i * bw, x1: (i + 1) * bw, level }));
      sim.reset({ drug: sim.drugFrom((x) => MEGA_BANDS[Math.min(n - 1, Math.floor(x / bw))]) });
      for (let y = 14; y < sim.H - 8; y += 22) { seed(8, y, 9, 70); seed(sim.W - 8, y, 9, 70); }
    },
  },
  {
    id: 'gradient', name: 'Smooth gradient', desc: 'Antibiotic rises smoothly from 0× to 1000× across the plate. Watch a staircase of mutants climb it.',
    setup() {
      bands = [];
      sim.reset({ drug: sim.drugFrom((x) => { const t = Math.max(0, (x - 120) / (sim.W - 160)); return t <= 0 ? 0 : Math.pow(10, t * 3.1) - 1; }) });
      for (let y = 14; y < sim.H - 8; y += 22) seed(8, y, 9, 70);
      gradLabels();
    },
  },
  {
    id: 'islands', name: 'Drug islands', desc: 'Scattered pools of strong antibiotic. Sensitive cells flow around them, resistant ones carve through.',
    setup() {
      bands = [];
      const rng = mulberry(7);
      const blobs = Array.from({ length: 26 }, () => ({ x: 160 + rng() * (sim.W - 220), y: 20 + rng() * (sim.H - 40), r: 25 + rng() * 55, v: [10, 30, 100, 1000][Math.floor(rng() * 4)] }));
      sim.reset({ drug: sim.drugFrom((x, y) => { let d = 0; for (const b of blobs) if ((x - b.x) ** 2 + (y - b.y) ** 2 < b.r * b.r) d = Math.max(d, b.v); return d; }) });
      for (let y = 14; y < sim.H - 8; y += 22) seed(8, y, 9, 70);
    },
  },
  {
    id: 'open', name: 'Open plate', desc: 'No antibiotic at all. One drop of bacteria in the middle. Watch the colony race outward as food runs out behind it.',
    setup() { bands = []; sim.reset({ food: 0.6 }); seed(sim.W / 2, sim.H / 2, 10, 300); },
  },
  {
    id: 'challenge', name: 'Challenge: contain it', desc: 'Four outbreaks, each harder than the last. A limited supply of antibiotic. Keep them off both ends of the plate for 20 days.',
    setup() { bands = []; sim.reset(); CH_LEVELS[chLevel].seed(); },
  },
  {
    id: 'course', name: 'Finish the course', desc: 'Two identical infections, one drug. The left one stops treatment early, the right one finishes. See which comes back, and how tough it is.',
    setup() { bands = []; sim.reset({ food: 1 }); course.setup(); },
    teardown() { course.teardown(); },
  },
  {
    id: 'blank', name: 'Blank plate', desc: 'Empty agar. Paint your own antibiotic maze, seed bacteria, and see if they escape.',
    setup() { bands = []; sim.reset(); },
  },
];
let gradMarks = [];
function gradLabels() {
  gradMarks = [1, 10, 100, 1000].map((lv) => ({ x: 120 + (Math.log10(lv + 1) / 3.1) * (sim.W - 160), level: lv }));
}
function mulberry(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function seed(x, y, r, n, res = 0) { sim.queue({ mode: 5, x, y, r, n, res }); }

let exp = EXPERIMENTS[0];
let hiLin = 0, events = [], evGen = 0, run = {};
let history = [], lastSample = 0, maxResSeen = 0, bandsReached = new Set(), lastDeaths = 0;
function startExperiment(e) {
  if (exp && exp !== e) exp.teardown?.();
  exp = e;
  gradMarks = [];
  e.setup();
  run = {}; storyKey = ''; history = []; events = []; evGen++; lastSample = 0; maxResSeen = 0; bandsReached = new Set(); toastsFired.clear();
  $('maxres').textContent = '—'; $('maxres').style.color = ''; $('maxresSub').textContent = 'normal bacteria';
  waves = []; sparks = []; if (sim.steps === 0) setTimeout(() => wave(sim.W / 2, sim.H / 2, [0.4, 0.9, 1], 0.9, 2.2), 60);
  closeInspect();
  renderExpMenu();
  startChallenge(e.id === 'challenge');
  syncURL();
}

// ---------- 'Finish the course': same infection, treatment stopped early vs finished ----------
// The drug kills slowly here (as real antibiotics do over days), so partly resistant cells linger
// for a while: stop early and they regrow; keep going and they die out too.
const course = {
  T0: 2, STOP_EARLY: 3.5, STOP_FULL: 9, END: 16, DOSE: 10, KILL: 0.02, CAP: 100,
  saved: null, lastL: -1, lastR: -1, status: [null, null], done: false,
  setup() {
    if (!this.saved) this.saved = { kill: sim.params.kill, killCap: sim.params.killCap };
    sim.params.kill = this.KILL; sim.params.killCap = this.CAP;
    this.lastL = this.lastR = -1; this.status = [null, null]; this.done = false;
    this.apply(0, 0);
    seed(sim.W * 0.25, sim.H / 2, 14, 400); seed(sim.W * 0.75, sim.H / 2, 14, 400);
    document.body.classList.add('coursing');
  },
  teardown() {
    if (this.saved) { Object.assign(sim.params, this.saved); this.saved = null; }
    document.body.classList.remove('coursing');
  },
  doseAt(d, stop) { return d >= this.T0 && d < stop ? this.DOSE : 0; },
  apply(L, R) {
    const d = sim.drugCPU, fW = sim.fW, mid = fW / 2;
    for (let y = 0; y < sim.fH; y++) for (let x = 0; x < fW; x++) d[y * fW + x] = Math.abs(x + 0.5 - mid) < 3 ? 1e9 : x < mid ? L : R;
    sim.device.queue.writeBuffer(sim.drug, 0, d);
    this.lastL = L; this.lastR = R;
  },
  tick(s) {
    const d = day();
    const L = this.doseAt(d, this.STOP_EARLY), R = this.doseAt(d, this.STOP_FULL);
    if (L !== this.lastL || R !== this.lastR) {
      this.apply(L, R);
      if (d >= this.T0 && d < this.T0 + 0.5 && !toastsFired.has('courseStart')) toast('Treatment starts: both sides get the <b>same</b> antibiotic dose', '#ff4a7a', 'courseStart');
      else if (L === 0 && R > 0 && !toastsFired.has('courseStop')) toast('Left side: <b>stopped early</b>, it looked cleared up. Right side keeps going.', '#ffb547', 'courseStop');
      else if (R === 0 && d > this.STOP_FULL - 0.5 && !toastsFired.has('courseFull')) toast('Right side: <b>course finished</b>', '#5ff2d5', 'courseFull');
    }
    // per side: population + toughest strain (cent = per-resistance, per-side counts)
    for (const side of [0, 1]) {
      let n = 0, top = -1;
      for (let r = 0; r < 16; r++) { const c = s.cent[r][side].n || 0; n += c; if (c >= 15) top = r; }
      this.status[side] = { n, top };
    }
    this.render(d);
    const [a, b] = this.status;
    if (d > this.STOP_EARLY + 0.5 && a.n > 3000 && !toastsFired.has('relapse')) {
      wave(sim.W * 0.25, sim.H / 2, [1, 0.4, 0.55], 0.9, 2.4);
      toast(`The left infection <b>came back</b>, and it is tougher: <b style="color:${css(Math.max(0, a.top))}">${fmtX(tolOf(Math.max(0, a.top)))}</b>. The weak ones died, the tough ones got all the food.`, '#ff6a8a', 'relapse');
    }
    if (d > this.STOP_FULL && b.n === 0 && !toastsFired.has('cleared')) {
      wave(sim.W * 0.75, sim.H / 2, [0.37, 0.95, 0.83], 0.9, 2.4);
      toast('The right side is <b>completely cleared</b>. Not one survivor left to evolve.', '#5ff2d5', 'cleared');
    }
    if (!this.done && d >= this.END) {
      this.done = true;
      const msg = a.n > 50 && b.n <= 50
        ? `Same bug, same drug. Stopping early let the toughest survivors (<b>${fmtX(tolOf(Math.max(0, a.top)))}</b>) take over. Finishing the course killed them too.`
        : a.n > 50 && b.n > 50 ? 'Both came back this time: a mutant tough enough for the dose appeared before treatment ended. Press R to run it again.'
        : 'Both sides cleared this time. Run it again (R): evolution is a game of chance.';
      toast(msg, '#c9ff6a', 'courseEnd');
      Q('course');
    }
  },
  // tags above each half of the plate
  tags() {
    const d = day();
    return [[0, this.STOP_EARLY, 'stopped early'], [1, this.STOP_FULL, 'finished the course']].map(([side, stop, name]) => ({
      x0: side * sim.W / 2 + 10, x1: (side + 1) * sim.W / 2 - 10, hot: this.doseAt(d, stop) > 0,
      text: this.doseAt(d, stop) > 0 ? `${name} · on antibiotic` : name,
    }));
  },
  render(d) {
    const pct = (x) => (x / this.END * 100).toFixed(1) + '%';
    for (const [side, stop] of [[0, this.STOP_EARLY], [1, this.STOP_FULL]]) {
      const st = this.status[side];
      const row = $(side ? 'cR' : 'cL');
      row.querySelector('.dose').style.left = pct(this.T0);
      row.querySelector('.dose').style.width = pct(stop - this.T0);
      row.querySelector('.head').style.left = pct(Math.min(d, this.END));
      let txt;
      if (!st) txt = '';
      else if (d < this.T0) txt = `infection growing · ${fmtN(st.n)}`;
      else if (st.n <= 50 && d >= stop) txt = '<b style="color:#5ff2d5">cleared ✓</b>';
      else if (d < stop) txt = `on treatment · ${fmtN(st.n)} left`;
      else txt = `<b style="color:#ff6a8a">came back</b> · ${fmtN(st.n)} · toughest <b style="color:${css(Math.max(0, st.top))}">${fmtX(tolOf(Math.max(0, st.top)))}</b>`;
      row.querySelector('.st').innerHTML = txt;
    }
  },
};

// ---------- challenge mode ----------
const CH = { days: 20 };
// real infections carry standing variation: each outbreak starts with a few partly-resistant cells
const outbreak = (x, y, n = 260, res = 2, k = 12) => {
  seed(x, y, 12, n);
  seed(x - 6, y + 4, 4, k, res); seed(x + 6, y - 4, 4, k, res);
};
const CH_LEVELS = [
  { name: 'Outbreak', budget: 100, mu: 0.004, brief: 'One outbreak in the middle of the plate.', seed: () => outbreak(sim.W / 2, sim.H / 2) },
  { name: 'Two fronts', budget: 80, mu: 0.004, brief: 'Two outbreaks, closer to the edges. Less antibiotic. Move fast.', seed: () => { outbreak(sim.W * 0.3, sim.H * 0.35, 160); outbreak(sim.W * 0.7, sim.H * 0.65, 160); } },
  { name: 'Pre-resistant', budget: 100, mu: 0.004, brief: 'This strain already shrugs off 50× doses. Anything weak just trains it.', seed: () => outbreak(sim.W / 2, sim.H / 2, 200, 4, 30) },
  { name: 'Super-spreader', budget: 60, mu: 0.006, swim: 10, brief: 'Fast swimmers, high mutation rate, and only 60% of the usual supply.', seed: () => outbreak(sim.W / 2, sim.H / 2, 220, 3, 16) },
];
let chLevel = 0;
let ch = null, saved = null;
const DOSE_COST = { 1: 1, 10: 2, 100: 4, 1000: 8 };
const bestKey = () => 'superbug.best.' + chLevel;
const readBest = () => { try { return JSON.parse(localStorage.getItem(bestKey()) || 'null'); } catch { return null; } };
function startChallenge(on) {
  document.body.classList.toggle('challenge', on);
  $('chEnd').classList.add('hidden');
  setPaused(false);
  if (saved) { Object.assign(sim.params, saved); saved = null; }
  const L = CH_LEVELS[chLevel];
  if (on) {
    saved = { mu: sim.params.mu, swim: sim.params.swim };
    sim.params.mu = Math.max(sim.params.mu, L.mu);
    if (L.swim) sim.params.swim = L.swim;
  }
  ch = on ? { left: L.budget, budget: L.budget, over: false, last: null } : null;
  if (on) {
    setTool('drug'); drugLevel = 100; setTool('drug');
    $('chLevel').textContent = `Level ${chLevel + 1} · ${L.name}`;
    toast(L.brief, '#ff4a7a');
  }
  updateChallenge();
}
function updateChallenge() {
  if (!ch) return;
  if (!ch.bestShown) {
    ch.bestShown = true;
    const best = readBest();
    $('chGoal').textContent = best ? `best: ${best.used.toFixed(0)}% used` : 'keep them off both ends';
  }
  $('chFill').style.width = Math.max(0, ch.left / 100 * 100) + '%';
  $('chLeft').textContent = Math.max(0, ch.left).toFixed(0) + '%';
  $('chDay').textContent = `Day ${Math.min(day(), CH.days).toFixed(1)} / ${CH.days}`;
}
function challengeCost(x, y) {
  // cost = painted area x dose weight; a fresh dab costs its full disc
  const r = brushR, last = ch.last;
  const area = last ? 2 * r * Math.min(Math.hypot(x - last[0], y - last[1]), 2 * r) : Math.PI * r * r * 0.5;
  ch.last = [x, y];
  return area * DOSE_COST[drugLevel] / 4000;
}
function endChallenge(won, why) {
  if (!ch || ch.over) return;
  ch.over = true; setPaused(true);
  if (won && chLevel === 0) Q('win');
  wave(sim.W / 2, sim.H / 2, won ? [0.37, 0.95, 0.83] : [1, 0.29, 0.48], 1.2, 2.5);
  const used = ch.budget - Math.max(0, ch.left);
  $('chTitle').textContent = won ? 'Contained.' : 'It escaped.';
  $('chTitle').style.color = won ? 'var(--cyan)' : 'var(--accent)';
  let top = 0; const s = sim.stats;
  if (s) for (let r = 15; r >= 0; r--) if (s.res[r] >= 25) { top = r; break; }
  $('chWhy').innerHTML = why;
  $('chStats').innerHTML = `<div><b>${day().toFixed(1)}</b><span>days</span></div><div><b>${used.toFixed(0)}%</b><span>antibiotic used</span></div><div><b style="color:${css(top)}">${fmtX(tolOf(top))}</b><span>top resistance</span></div>`;
  // personal best: contained with the least antibiotic
  let best = readBest();
  const isBest = won && (!best || used < best.used);
  if (isBest) { best = { used, day: +day().toFixed(1) }; try { localStorage.setItem(bestKey(), JSON.stringify(best)); } catch {} }
  $('chBest').innerHTML = isBest ? '<b>New personal best</b>' : best ? `Your best: contained using <b>${best.used.toFixed(0)}%</b>` : 'Contain it to set a personal best';
  $('chNext').classList.toggle('hidden', !won || chLevel >= CH_LEVELS.length - 1);
  $('chKicker').textContent = `Challenge · level ${chLevel + 1} of ${CH_LEVELS.length}`;
  ch.result = `Superbug level ${chLevel + 1} (${CH_LEVELS[chLevel].name}): ${won ? 'I contained' : 'I could not contain'} the superbug in ${day().toFixed(1)} days using ${used.toFixed(0)}% of my antibiotic. Resistance reached ${fmtX(tolOf(top))} the lethal dose.`;
  ch.card = {
    sub: `Challenge level ${chLevel + 1} · ${CH_LEVELS[chLevel].name} · day ${day().toFixed(1)} · ${used.toFixed(0)}% antibiotic used`,
    big: won ? 'CONTAINED' : 'ESCAPED', small: `resistance reached ${fmtX(tolOf(top))} the lethal dose`,
    color: won ? '#5ff2d5' : '#ff4a7a',
  };
  $('chEnd').classList.remove('hidden');
}
function checkChallenge(s) {
  if (!ch || ch.over) return;
  updateChallenge();
  if (s.hist[0] + s.hist[31] > 40) {
    let top = 0; for (let r = 15; r >= 0; r--) if (s.res[r] >= 25) { top = r; break; }
    endChallenge(false, top >= 1 ? `The bacteria reached the edge of the plate, carrying resistance up to <b>${fmtX(tolOf(top))}</b> the lethal dose. Weak or patchy doses kill the sensitive cells and leave the space to the resistant ones.` : 'The bacteria reached the edge of the plate. Build a wall they cannot cross, all the way from top to bottom.');
  } else if (s.alive === 0) endChallenge(true, 'Eradicated: not a single cell left. Strong, complete doses leave nothing to evolve.');
  else if (day() >= CH.days) endChallenge(true, `You held the outbreak for ${CH.days} days. In real life, this is why doctors say to finish the full course: a dose that is too weak or stops too early selects for resistance.`);
}

// ---------- UI construction ----------
const SPEEDS = [1, 2, 4, 8, 16];
let speed = 4, paused = false;
function seg(el, items, cur, on) {
  el.innerHTML = '';
  for (const it of items) {
    const b = document.createElement('button');
    b.textContent = it.label; if (it.tip) b.dataset.tip = it.tip;
    if (it.value === cur) b.classList.add('on');
    b.onclick = () => { [...el.children].forEach((c) => c.classList.remove('on')); b.classList.add('on'); on(it.value); };
    el.appendChild(b);
  }
}
seg($('speed'), SPEEDS.map((s) => ({ label: s + '×', value: s })), speed, (v) => { speed = v; });

let colorMode = 0;
seg($('colorMode'), [
  { label: 'Resistance', value: 0, tip: 'Colour = how much drug a cell tolerates' },
  { label: 'Lineage', value: 1, tip: 'Colour = family (each mutation starts a new one)' },
  { label: 'Growth', value: 2, tip: 'Colour = how fast each cell is growing' },
], 0, (v) => { colorMode = v; });

const ICONS = {
  look: '<path d="M5 3l14 8-6 1.5L10 19z"/>',
  drug: '<path d="M10.5 3.5l10 10a4.6 4.6 0 0 1-6.5 6.5l-10-10a4.6 4.6 0 0 1 6.5-6.5z"/><path d="M8.5 8.5l6.5 6.5"/>',
  wash: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/><path d="M9.5 15a2.5 2.5 0 0 0 2.5 2.5"/>',
  food: '<path d="M12 21c-4 0-7-2.5-7-6.5C5 9 9 6 12 3c3 3 7 6 7 11.5 0 4-3 6.5-7 6.5z"/><path d="M12 8v13"/>',
  seed: '<rect x="3" y="9" width="11" height="6" rx="3"/><rect x="11" y="4" width="10" height="5.5" rx="2.75" transform="rotate(20 16 6.75)"/><rect x="11" y="14.5" width="10" height="5.5" rx="2.75" transform="rotate(-20 16 17.25)"/>',
  cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"/>',
};
const TOOLS = [
  { id: 'look', name: 'Look · click a cell to trace its ancestry', key: '1' },
  { id: 'drug', name: 'Paint antibiotic', key: '2' },
  { id: 'wash', name: 'Wash antibiotic away', key: '3' },
  { id: 'food', name: 'Add food', key: '4' },
  { id: 'seed', name: 'Drop bacteria', key: '5' },
  { id: 'cut', name: 'Scalpel · wipe out cells', key: '6' },
];
let tool = 'look', drugLevel = 100, brushR = 30, seedRes = 0;
function buildTools() {
  const el = $('tools'); el.innerHTML = '';
  for (const t of TOOLS) {
    const b = document.createElement('button');
    b.className = 'icon' + (t.id === tool ? ' on' : '');
    b.dataset.tip = t.name; b.dataset.key = t.key;
    b.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[t.id]}</svg>`;
    b.onclick = () => setTool(t.id);
    el.appendChild(b);
  }
}
function setTool(id) {
  const refocus = document.activeElement?.closest?.('#tools') ? [...$('tools').children].indexOf(document.activeElement) : -1;
  tool = id; buildTools();
  if (refocus >= 0) $('tools').children[refocus]?.focus(); // rebuilding the buttons would drop keyboard focus
  const o = $('toolOpts');
  if (id === 'look') { o.classList.add('hidden'); canvas.style.cursor = 'grab'; return; }
  canvas.style.cursor = 'none';
  o.classList.remove('hidden');
  let h = '';
  if (id === 'drug') h += `<span class="lbl">Dose</span>` + [1, 10, 100, 1000].map((v) => `<button data-v="${v}" class="${v === drugLevel ? 'on' : ''}">${v}×</button>`).join('');
  if (id === 'seed') h += `<span class="lbl">Strain</span>` + [[0, 'wild'], [3, 'r3'], [6, 'r6']].map(([v, n]) => `<button data-r="${v}" class="${v === seedRes ? 'on' : ''}">${n}</button>`).join('');
  h += `<span class="lbl">Size</span><input type="range" min="6" max="90" value="${brushR}" id="brushR">`;
  o.innerHTML = h;
  o.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => { drugLevel = +b.dataset.v; setTool('drug'); });
  o.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => { seedRes = +b.dataset.r; setTool('seed'); });
  $('brushR').oninput = (e) => { brushR = +e.target.value; };
  placePop(o, $('tools'));
}
function placePop(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.max(10, Math.min(innerWidth - pop.offsetWidth - 10, r.left + r.width / 2 - pop.offsetWidth / 2)) + 'px';
}
buildTools();

function renderExpMenu() {
  const m = $('expMenu');
  m.innerHTML = EXPERIMENTS.map((e) => `<button class="exp ${e === exp ? 'on' : ''}" data-id="${e.id}"><b>${e.name}</b><span>${e.desc}</span></button>`).join('');
  m.querySelectorAll('.exp').forEach((b) => b.onclick = () => { m.classList.add('hidden'); startExperiment(EXPERIMENTS.find((e) => e.id === b.dataset.id)); setFollow(false); fit(); });
}
function togglePop(id, anchor) {
  for (const p of ['expMenu', 'tune', 'learnPop', 'lookPop']) if (p !== id) $(p).classList.add('hidden');
  const el = $(id); el.classList.toggle('hidden');
  if (!el.classList.contains('hidden')) placePop(el, anchor);
}
$('expBtn').onclick = (e) => { e.stopPropagation(); togglePop('expMenu', $('expBtn')); };
$('tuneBtn').onclick = (e) => { e.stopPropagation(); togglePop('tune', $('tuneBtn')); };
document.addEventListener('pointerdown', (e) => {
  for (const p of ['expMenu', 'tune', 'learnPop', 'lookPop']) if (!$(p).contains(e.target) && !e.target.closest('#expBtn,#tuneBtn,#explainBtn,#lookBtn')) $(p).classList.add('hidden');
});
$('reset').onclick = () => startExperiment(exp);
const soundUI = () => $('soundBtn').classList.toggle('muted', !sound.on);
$('soundBtn').onclick = () => { sound.start(); sound.setOn(!sound.on); soundUI(); };
soundUI();
addEventListener('pointerdown', () => sound.start(), { once: true });
const toggleAbout = () => { renderRuns(); $('about').classList.toggle('hidden'); };
$('aboutBtn').onclick = toggleAbout;
$('aboutClose').onclick = toggleAbout;
$('helpBtn').onclick = () => $('help').classList.toggle('hidden');
$('help').onclick = (e) => { if (e.target.id === 'help') $('help').classList.add('hidden'); };
$('chAgain').onclick = () => startExperiment(exp);
$('chSave').onclick = () => { if (ch?.card) snapReq = ch.card; };
$('chNext').onclick = () => { chLevel = Math.min(chLevel + 1, CH_LEVELS.length - 1); startExperiment(exp); };
$('chShare').onclick = async () => {
  const text = `${ch?.result ?? ''} Try it: ${location.origin + location.pathname}`;
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch { prompt('Copy this:', text); }
};
$('follow').onclick = () => setFollow(!follow);
$('lensBtn').onclick = () => setLens(!lensOn);
$('play').onclick = () => setPaused(!paused);
function setPaused(p) { paused = p; document.body.classList.toggle('paused', p); }

// settings sliders
function bindSlider(id, get, set, fmt) {
  const el = $(id), out = $(id + 'V');
  el.value = get(); out.textContent = fmt(get());
  el.oninput = () => { set(+el.value); out.textContent = fmt(get()); syncURL(); };
}

// ---------- shareable links: ?exp=gradient&mu=0.006&cost=0.2 ----------
const URL_KEYS = { mu: 'mu', cost: 'cost', swim: 'swim', food: 'yieldK' };
let urlDefaults = null;
function syncURL() {
  if (!urlDefaults) return;
  const q = new URLSearchParams();
  if (exp.id !== 'mega') q.set('exp', exp.id);
  if (look) q.set('look', LOOKS[look].id);
  if (exp.id === 'challenge') q.set('level', chLevel + 1);
  else for (const [k, p] of Object.entries(URL_KEYS)) {
    const v = sim.params[p];
    if (Math.abs(v - urlDefaults[p]) > 1e-9 * Math.max(1, Math.abs(v))) q.set(k, +(k === 'food' ? 0.4 / v : v).toPrecision(3));
  }
  const s = q.toString();
  window.history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
}
function applyURL() {
  const q = new URLSearchParams(location.search);
  let any = false;
  for (const [k, p] of Object.entries(URL_KEYS)) {
    const v = parseFloat(q.get(k));
    if (!Number.isFinite(v) || v <= 0) continue;
    sim.params[p] = k === 'food' ? 0.4 / Math.min(Math.max(v, 0.3), 2.5) : k === 'mu' ? Math.min(Math.max(v, 1e-5), 0.05) : Math.min(v, k === 'cost' ? 0.6 : 20);
    any = true;
  }
  const lk = LOOKS.findIndex((l) => l.id === q.get('look'));
  if (lk > 0) setLook(lk, true);
  const lv = parseInt(q.get('level'), 10);
  if (lv >= 1 && lv <= CH_LEVELS.length) chLevel = lv - 1;
  const e = EXPERIMENTS.find((x) => x.id === q.get('exp'));
  return { exp: e, any: any || !!e };
}
async function copyLink() {
  syncURL();
  try { await navigator.clipboard.writeText(location.href); toast('Link copied: anyone who opens it gets <b>this exact setup</b>', '#5ff2d5'); }
  catch { prompt('Copy this link:', location.href); }
}

// legend chips
function legend() {
  $('legend').innerHTML = [0, 1, 3, 5, 7].map((r) => `<i style="background:${css(r)}" title="tolerates ${fmtX(tolOf(r))}"></i>`).join('');
  $('introLegend').innerHTML = [[0, 'wild type'], [1, '1×'], [3, '10×'], [5, '100×'], [7, '1000×']].map(([r, n]) => `<div><i style="background:${css(r)}"></i>${n}</div>`).join('');
}
legend();

// ---------- toasts ----------
const toastsFired = new Set();
function toast(html, color = '#5ff2d5', key, onShow) {
  if (ch && key) return; // keep the plate clear during the challenge
  if (key) { if (toastsFired.has(key)) return; toastsFired.add(key); }
  const el = document.createElement('div');
  el.className = 'toast' + (onShow ? ' link' : '');
  el.innerHTML = `<i style="color:${color}"></i><span>${html}</span>${onShow ? '<b class="go">Show</b>' : ''}`;
  if (onShow) el.onclick = onShow;
  $('toasts').appendChild(el);
  while ($('toasts').children.length > (innerWidth < 700 ? 1 : 3)) $('toasts').firstChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, onShow ? 7000 : 5200);
}

// ---------- camera direction: follow the most resistant mutants ----------
let follow = false;
function hotspot(minR = 0) {
  const s = sim.stats; if (!s?.cent) return null;
  for (let r = 15; r >= minR; r--) {
    const [a, b] = s.cent[r];
    const c = (a.n >= b.n ? a : b);
    if (c.n >= 30) return { ...c, r };
  }
  return null;
}
function flyTo(x, y, zoom = 4) {
  cam.tx = x; cam.ty = y; cam.ts = Math.min(40, baseScale * zoom);
}
function showLevel(r) { return () => { const h = hotspot(r); if (h) { setFollow(false); flyTo(h.x, h.y, 5); } }; }
function setFollow(f) {
  follow = f; $('follow').classList.toggle('on', f);
  if (f) Q('follow');
  if (f) { const h = hotspot(); if (h) flyTo(h.x, h.y, 3.2); } else fit();
}

// ---------- run log: is evolution repeatable? ----------
function loadRuns() { try { return JSON.parse(localStorage.getItem('superbug.runs') || '[]'); } catch { return []; } }
function finishRun() {
  const runs = loadRuns();
  runs.push({ ...run, mu: sim.params.mu, cost: sim.params.cost, at: Date.now() });
  try { localStorage.setItem('superbug.runs', JSON.stringify(runs.slice(-30))); } catch {}
  toast(`Run complete: <b>1000×</b> reached on day ${run[1000]}. The real experiment took about 11.`, '#c25aff', 'runDone');
  renderRuns();
}
function renderRuns() {
  const runs = loadRuns();
  const el = $('runs');
  if (!runs.length) { el.innerHTML = '<p class="dimP">Finish a MEGA-plate run (reach the 1000× band) and it will be logged here, so you can see how repeatable evolution is.</p>'; return; }
  const max = Math.max(16, ...runs.map((r) => r[1000] || 0));
  const rows = runs.slice(-8).map((r, i) => {
    const marks = [1, 10, 100, 1000].map((lv) => r[lv] !== undefined ? `<i style="left:${r[lv] / max * 100}%;background:${css({ 1: 1, 10: 3, 100: 5, 1000: 7 }[lv])}" title="${lv}× on day ${r[lv]}"></i>` : '').join('');
    return `<div class="run"><span>#${runs.length - Math.min(8, runs.length) + i + 1}</span><div class="track">${marks}<b style="left:${11 / max * 100}%"></b></div><em>${r[1000]}d</em></div>`;
  }).join('');
  const days = runs.map((r) => r[1000]).filter(Boolean);
  const mean = days.reduce((a, b) => a + b, 0) / days.length;
  const sd = Math.sqrt(days.reduce((a, b) => a + (b - mean) ** 2, 0) / days.length);
  el.innerHTML = rows + `<p class="dimP">${days.length} run${days.length > 1 ? 's' : ''}: 1000× after <b>${mean.toFixed(1)} ± ${sd.toFixed(1)}</b> days. White tick = the real experiment (~11 days).</p>`;
}

// ---------- narrator (MEGA-plate only) ----------
let storyOff = false, storyKey = '';
$('storyClose').onclick = () => { storyOff = true; $('story').classList.add('hidden'); };
function narrate() {
  const el = $('story');
  if (storyOff || exp.id !== 'mega') { el.classList.add('hidden'); return; }
  const inv = (lv) => bands.some((b, i) => b.level === lv && bandsReached.has(i));
  const d = day().toFixed(1);
  let k, t;
  if (inv(1000)) { k = 'done'; t = `By day <b>${d}</b> the colony lives in <b>1000×</b> the dose that killed its ancestors. Nobody designed that: it came from random mutations plus a lot of death. Click a cell to trace how it got here.`; }
  else if (inv(100)) { k = '100'; t = `Inside the 100× band. One last wall: <b>1000×</b>. Fitness costs pile up with every mutation, so the front grows slower and slower. Watch for <b>compensatory</b> mutants that grow faster again.`; }
  else if (maxResSeen >= 5) { k = 'r5'; t = `A cell now tolerates <b>158×</b>, enough for the 100× band. Its descendants are about to pour in. Hit <b>Follow</b> to ride along.`; }
  else if (inv(10)) { k = '10'; t = `The 10× band has fallen. Notice that the most resistant cells are <b>at the front</b>, not behind it. Resistance only pays where the drug is, and that's where the food is too.`; }
  else if (inv(1)) { k = '1'; t = `They're through the first wall. Each 10× step takes <b>two</b> more mutations, each with a growth cost. The colony stalls at the 10× edge again, waiting.`; }
  else if (maxResSeen >= 1) { k = 'r1'; t = `A mutant appeared that survives the 1× dose. Its offspring will push into the band while everyone else dies there. Switch the colour to <b>Lineage</b> to see families.`; }
  else if ((sim.stats?.alive ?? 0) > 60000) { k = 'wall'; t = `The colony has hit the first antibiotic stripe and <b>stopped</b>. Every normal cell that swims in dies. Thousands divide at the edge every minute; each division is a lottery ticket for a mutation.`; }
  else { k = 'start'; t = `Bacteria start at both ends of a plate of agar. Ahead of them: stripes of antibiotic at <b>1×, 10×, 100×, 1000×</b> the lethal dose. They swim toward food and eat as they go.`; }
  if (k === storyKey) return;
  storyKey = k;
  el.style.top = Math.round($('stats').getBoundingClientRect().bottom + 12) + 'px';
  el.classList.remove('hidden'); el.classList.add('fade');
  setTimeout(() => { $('storyText').innerHTML = t; el.classList.remove('fade'); }, storyKey === k && $('storyText').innerHTML ? 350 : 0);
}

// ---------- stats ----------
const day = () => (sim.steps * sim.params.dt) / 24;
function onStats(s) {
  $('pop').textContent = fmtN(s.alive) + ' cells';
  $('sAlive').textContent = fmtN(s.alive);
  $('sGrow').textContent = fmtN(s.growing);
  $('sLin').textContent = fmtN(s.lineages);
  $('sDeath').textContent = fmtN(s.deaths);
  // highest resistance with a real foothold (>= 25 cells)
  let top = -1;
  for (let r = 15; r >= 0; r--) if (s.res[r] >= 25) { top = r; break; }
  if (top >= 0) {
    $('maxres').textContent = fmtX(tolOf(top));
    $('maxres').style.color = css(top);
    $('maxresSub').textContent = top === 0 ? 'normal bacteria · die at 1×' : `${fmtX(tolOf(top))} the dose that kills normal bacteria`;
    if (top > maxResSeen) {
      for (let r = maxResSeen + 1; r <= top; r++) {
        const band = { 1: 1, 3: 10, 5: 100, 7: 1000 }[r];
        if (band && !toastsFired.has('res' + r)) { sound.bell(r); const h = hotspot(r); if (h) wave(h.x, h.y, resRGB(r).map((c) => c / 255), 0.55 + r * 0.04, 1.8); }
        if (r >= 1) Q('mutant');
        if (band) toast(`First mutant that can survive the <b>${band}×</b> band <small>day ${day().toFixed(1)}</small>`, css(r), 'res' + r, showLevel(r));
      }
      maxResSeen = top;
    }
  }
  if (follow) {
    const h = hotspot();
    if (h) { const k = 0.25; cam.tx += (h.x - cam.tx) * k; cam.ty += (h.y - cam.ty) * k; }
  }
  // band breakthroughs (MEGA): a band counts as conquered when it holds a real population
  if (bands.length) {
    const bw = sim.W / 32;
    bands.forEach((b, i) => {
      if (!b.level || bandsReached.has(i)) return;
      let n = 0;
      s.hist.forEach((c, k) => { const x = (k + 0.5) * bw; if (x > b.x0 && x < b.x1) n += c; });
      if (n > 1500) {
        bandsReached.add(i);
        if (exp.id === 'mega' && run[b.level] === undefined) {
          run[b.level] = +day().toFixed(1);
          if (b.level === 1000) finishRun();
        }
        if (!toastsFired.has('band' + b.level)) { sound.swell(); wave((b.x0 + b.x1) / 2, sim.H / 2, [1, 0.35, 0.55], 1.1, 2.6); }
        if (b.level === 1000) Q('band1000');
        if (!toastsFired.has('band' + b.level)) toast(`Breakthrough: the colony has invaded the <b>${b.level}×</b> band <small>day ${day().toFixed(1)}</small>`, '#ff4a7a', 'band' + b.level, showLevel(0));
      }
    });
  }
  narrate();
  learn?.onStats(s);
  placeQuests();
  checkChallenge(s);
  if (exp.id === 'course') course.tick(s);
  sound.ambient(Math.min(1, (s.growing / Math.max(1, s.alive)) * 4), !paused);
  if (sim.steps - lastSample >= 24) {
    lastSample = sim.steps;
    const pops = new Map();
    const top = Math.min(s.linPop.length, s.lineages + 2);
    for (let id = 0; id < top; id++) if (s.linPop[id]) pops.set(id, s.linPop[id]);
    history.push({ step: sim.steps, res: s.res.slice(0, 10), pops, total: Math.max(1, s.alive) });
    if (history.length > 360) history = history.filter((_, i) => i % 2 === 0);
    syncEvents().then(drawChart);
  }
}

// lineage-birth events stream in from the GPU log
let syncing = null;
function syncEvents() {
  const nEv = sim.stats?.events ?? 0;
  if (syncing || nEv <= events.length) return syncing || Promise.resolve();
  const from = events.length, gen = evGen;
  syncing = sim.readEvents(from, nEv).then((ev) => {
    if (gen === evGen && events.length === from) { events = events.concat(ev); sparkle(ev); }
    syncing = null;
  });
  return syncing;
}

let chartMode = 'muller';
document.querySelectorAll('#chartTabs button').forEach((b) => b.onclick = () => {
  chartMode = b.dataset.c;
  document.querySelectorAll('#chartTabs button').forEach((x) => x.classList.toggle('on', x === b));
  drawChart();
});

const drawChart = () => renderChart($('chart'), { history, events, hiLin, mode: chartMode, dpr: DPR });

// ---------- inspector ----------
function closeInspect() { $('inspect').classList.add('hidden'); hiLin = 0; drawChart(); }
// a lineage plus every lineage descended from it
function cladeOf(id) {
  const kids = new Map();
  for (const e of events) { if (!kids.has(e.parent)) kids.set(e.parent, []); kids.get(e.parent).push(e.id); }
  const out = [id], stack = [id];
  while (stack.length) for (const k of kids.get(stack.pop()) || []) { out.push(k); stack.push(k); }
  return out;
}
function focusClade(id) {
  hiLin = id;
  const clade = cladeOf(id);
  renderer.setHighlight(clade);
  const pop = sim.stats?.linPop;
  const alive = pop ? clade.reduce((a, k) => a + (k < pop.length ? pop[k] : 0), 0) : 0;
  $('iClade').innerHTML = `Family of #${id}: <b>${clade.length}</b> lineage${clade.length > 1 ? 's' : ''} · <b>${fmtN(alive)}</b> cells alive`;
  $('iAnc').querySelectorAll('li').forEach((li) => li.classList.toggle('on', +li.dataset.id === id));
  drawChart();
}
$('inspClose').onclick = closeInspect;
async function inspectAt(wx, wy) {
  const buf = await sim.readCells();
  const f = new Float32Array(buf), u = new Uint32Array(buf);
  let best = -1, bd = 16;
  for (let i = 0; i < f.length / 8; i++) {
    if (((u[i * 8 + 4] >> 8) & 255) === 0) continue;
    const d = (f[i * 8] - wx) ** 2 + (f[i * 8 + 1] - wy) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  if (best < 0) { closeInspect(); return; }
  const res = u[best * 8 + 4] & 255, lin = u[best * 8 + 5], fit = f[best * 8 + 6], len = f[best * 8 + 3];
  await syncEvents(); await syncEvents();
  showLineage(lin, res, { fit, len });
  wave(f[best * 8], f[best * 8 + 1], resRGB(res).map((c) => c / 255), 0.12, 1.0);
  Q('inspect');
}
// open the inspector on a lineage; cell = the clicked cell's own traits, if there is one
function showLineage(lin, res, cell) {
  const byId = new Map(events.map((e) => [e.id, e]));
  $('iTitle').textContent = `Lineage #${lin}`;
  $('iTitle').style.color = css(res);
  $('iTol').textContent = fmtX(tolOf(res)) + ' MIC';
  $('iFit').textContent = cell ? Math.round(cell.fit * 100) + '%' : '—';
  $('iLen').textContent = cell ? (cell.len + 1).toFixed(1) + ' µm' : '—';
  const chain = [];
  let cur = byId.get(lin), guard = 0;
  while (cur && cur.parent !== 0 && guard++ < 40) { chain.push(cur); cur = byId.get(cur.parent); }
  const dayOf = (st) => (st * sim.params.dt / 24).toFixed(1);
  const rows = chain.map((e) => `<li data-id="${e.id}"><i style="background:${css(e.res)}"></i>mutant #${e.id} · ${fmtX(tolOf(e.res))}<span>day ${dayOf(e.step)}</span></li>`);
  rows.push(`<li data-id="${cur ? cur.id : 0}"><i style="background:${css(0)}"></i>founder${cur ? ' #' + cur.id : ''} · wild type<span>day ${cur ? dayOf(cur.step) : '0'}</span></li>`);
  const born = byId.get(lin);
  $('iBorn').classList.toggle('hidden', !born || !born.parent);
  $('iBorn').onclick = () => { if (!born) return; setFollow(false); flyTo(born.x, born.y, 8); setTimeout(() => wave(born.x, born.y, resRGB(born.res).map((c) => c / 255), 0.2, 1.4), 500); toast(`Lineage #${lin} began here on day ${dayOf(born.step)}: one cell, one lucky mutation.`, css(born.res)); };
  $('iGen').textContent = chain.length ? `${chain.length} resistance mutation${chain.length > 1 ? 's' : ''} from the founder` : 'unmutated founder strain';
  drawChart();
  $('iAnc').innerHTML = rows.join('');
  $('iAnc').querySelectorAll('li').forEach((li) => li.onclick = () => { if (+li.dataset.id) focusClade(+li.dataset.id); });
  focusClade(lin);
  $('inspect').classList.remove('hidden');
}

// hover the Muller plot to identify a lineage; click to light up its family on the plate
{
  const ch = $('chart'), tip = $('chartTip');
  const at = (e) => { const r = ch.getBoundingClientRect(); return chartMode === 'muller' ? mullerHit(e.clientX - r.left, e.clientY - r.top) : null; };
  ch.addEventListener('pointermove', (e) => {
    const hit = at(e);
    if (!hit) { tip.classList.add('hidden'); ch.style.cursor = ''; return; }
    const d = (history[hit.i].step * sim.params.dt / 24).toFixed(1);
    tip.innerHTML = hit.id === 0
      ? `<b>Wild type</b> · ${Math.round(hit.share * 100)}% <span>day ${d}</span>`
      : `<i style="background:${css(hit.res)}"></i><b>#${hit.id}</b> · ${fmtX(tolOf(hit.res))} · ${hit.share < 0.01 ? '<1' : Math.round(hit.share * 100)}% <span>day ${d}</span>`;
    const r = ch.getBoundingClientRect();
    tip.classList.remove('hidden');
    tip.style.left = Math.max(0, Math.min(e.clientX - r.left - tip.offsetWidth / 2, r.width - tip.offsetWidth)) + 'px';
    ch.style.cursor = hit.id ? 'pointer' : '';
  });
  ch.addEventListener('pointerleave', () => tip.classList.add('hidden'));
  ch.addEventListener('click', (e) => { const hit = at(e); if (hit?.id) showLineage(hit.id, hit.res, null); });
}

// ---------- input ----------
let drag = null, pointer = { x: -1, y: -1, in: false }, painting = false;
const touches = new Map();
let pinch = null;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  touches.set(e.pointerId, [e.clientX, e.clientY]);
  pointer = { x: e.clientX, y: e.clientY, in: true };
  if (touches.size === 2) {
    // second finger: switch to pinch-zoom, cancel any paint / pan
    painting = false; drag = null;
    const [p1, p2] = [...touches.values()];
    const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    pinch = { d: Math.hypot(p1[0] - p2[0], p1[1] - p2[1]), s: cam.ts, w: toWorld(...mid) };
    return;
  }
  const pan = tool === 'look' || e.button !== 0;
  drag = { x: e.clientX, y: e.clientY, cx: cam.tx, cy: cam.ty, moved: 0, pan };
  if (pan) canvas.style.cursor = 'grabbing';
  else { painting = true; paint(); }
});
canvas.addEventListener('pointermove', (e) => {
  pointer = { x: e.clientX, y: e.clientY, in: true };
  if (touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY]);
  if (pinch && touches.size === 2) {
    const [p1, p2] = [...touches.values()];
    const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const ns = Math.min(Math.max(pinch.s * Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) / pinch.d, 0.15), 40);
    cam.ts = cam.scale = ns;
    const d = toWorldDelta(mid[0] - W / 2, mid[1] - H / 2);
    cam.tx = cam.cx = pinch.w[0] - d[0]; cam.ty = cam.cy = pinch.w[1] - d[1];
    return;
  }
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
  if (drag.pan && drag.moved > 6 && follow) { follow = false; $('follow').classList.remove('on'); }
  if (drag.pan) { const d = toWorldDelta(dx, dy); cam.tx = drag.cx - d[0]; cam.ty = drag.cy - d[1]; cam.cx = cam.tx; cam.cy = cam.ty; }
});
const endPointer = (e) => {
  touches.delete(e.pointerId);
  if (ch) ch.last = null;
  if (pinch) { if (touches.size === 0) pinch = null; drag = null; painting = false; return; }
  if (e.type === 'pointerup' && drag && drag.pan && drag.moved < 6 && tool === 'look' && e.button === 0) inspectAt(...toWorld(e.clientX, e.clientY));
  drag = null; painting = false;
  if (e.pointerType !== 'mouse') pointer.in = false;
  canvas.style.cursor = tool === 'look' ? 'grab' : 'none';
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') pointer.in = false; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const k = Math.exp(-e.deltaY * 0.0015);
  if (follow && k < 1 && cam.ts * k < baseScale * 1.2) setFollow(false);
  const [wx, wy] = toWorld(e.clientX, e.clientY);
  const ns = Math.min(Math.max(cam.ts * k, 0.15), 40);
  cam.ts = ns;
  const d = rot ? [(e.clientY - H / 2) / ns, -(e.clientX - W / 2) / ns] : [(e.clientX - W / 2) / ns, (e.clientY - H / 2) / ns];
  cam.tx = wx - d[0]; cam.ty = wy - d[1];
}, { passive: false });
let lastPaint = 0;
// keep a CPU copy of the drug field in step with the GPU brush (the labels read it)
function mirrorDrug(x, y, r, amt) {
  const F = 2, d = sim.drugCPU;
  for (let fy = Math.max(0, Math.floor((y - r) / F)); fy <= Math.min(sim.fH - 1, Math.ceil((y + r) / F)); fy++)
    for (let fx = Math.max(0, Math.floor((x - r) / F)); fx <= Math.min(sim.fW - 1, Math.ceil((x + r) / F)); fx++) {
      const dist = Math.hypot((fx + 0.5) * F - x, (fy + 0.5) * F - y);
      if (dist > r) continue;
      const t = Math.min(1, Math.max(0, (dist - r * 0.6) / (r * 0.4))), k = 1 - t * t * (3 - 2 * t);
      const i = fy * sim.fW + fx;
      d[i] = amt < 0 ? d[i] * (1 - 0.6 * k) : Math.max(d[i], amt * k);
    }
}
function paint() {
  if (!painting || !pointer.in) return;
  const [x, y] = toWorld(pointer.x, pointer.y);
  if (ch) {
    if (ch.over) return;
    if (tool !== 'drug') { painting = false; toast('Only antibiotic is allowed in the challenge', '#ff4a7a'); return; }
    if (ch.left <= 0) { painting = false; toast('Out of antibiotic', '#ff4a7a'); return; }
    ch.left -= challengeCost(x, y);
    updateChallenge();
  }
  if (tool === 'drug') { sim.queue({ mode: 1, x, y, r: brushR, amt: drugLevel }); mirrorDrug(x, y, brushR, drugLevel); Q('paint'); }
  else if (tool === 'wash') { sim.queue({ mode: 2, x, y, r: brushR }); mirrorDrug(x, y, brushR, -1); }
  else if (tool === 'food') sim.queue({ mode: 3, x, y, r: brushR, amt: 1.2 });
  else if (tool === 'cut') sim.queue({ mode: 4, x, y, r: brushR * 0.5 });
  else if (tool === 'seed') { const now = performance.now(); if (now - lastPaint > 120) { lastPaint = now; seed(x, y, brushR * 0.4, Math.round(brushR * 2), seedRes); wave(x, y, resRGB(seedRes).map((c) => c / 255), brushR * 0.012, 0.9); } }
}

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  // keyboard users: Space/Enter activate the focused button instead of pausing
  if (e.target.tagName === 'BUTTON' && (e.code === 'Space' || e.key === 'Enter')) return;
  if (e.code === 'Space') { e.preventDefault(); setPaused(!paused); }
  else if (e.key >= '1' && e.key <= '6') setTool(TOOLS[+e.key - 1].id);
  else if (e.key === 'r' || e.key === 'R') startExperiment(exp);
  else if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('zen');
  else if (e.key === 'f' || e.key === 'F') { setFollow(false); fit(); }
  else if (e.key === 't' || e.key === 'T') setFollow(!follow);
  else if (e.key === 'i' || e.key === 'I') toggleAbout();
  else if (e.key === 'z' || e.key === 'Z') setLens(!lensOn);
  else if (e.key === 'm' || e.key === 'M') { sound.start(); sound.setOn(!sound.on); soundUI(); }
  else if (e.key === 'p' || e.key === 'P') snapReq = true;
  else if (e.key === 'v' || e.key === 'V') toggleRec();
  else if (e.key === '?' || e.key === '/') $('help').classList.toggle('hidden');
  else if (e.key === 'e' || e.key === 'E') learn?.setLabels(!learn.labels);
  else if (e.key === 'c' || e.key === 'C') learn?.setCine(!learn.cine);
  else if (e.key === 'g' || e.key === 'G') learn?.startTour();
  else if (e.key === 'l' || e.key === 'L') setLook(look + (e.shiftKey ? -1 : 1));
  else if (e.key === 'ArrowRight' && learn?.touring) $('tNext').click();
  else if (e.key === 'ArrowLeft' && learn?.touring) $('tBack').click();
  else if (e.key === 'Escape') {
    if (learn?.touring) { learn.endTour(); return; }
    if (learn?.cine) { learn.setCine(false); return; }
    closeInspect(); setTool('look'); $('help').classList.add('hidden');
  }
});
addEventListener('resize', () => { if (!sim) return; resize(); fit(); });

// ---------- microscope lens ----------
let lensOn = false;
const LENS_R = 130, LENS_ZOOM = 6;
function lensView() {
  if (!lensOn || !pointer.in) return null;
  const [cx, cy] = toWorld(pointer.x, pointer.y);
  return { cx, cy, zoom: LENS_ZOOM, x: pointer.x * DPR, y: pointer.y * DPR, r: LENS_R * DPR };
}
function setLens(on) { lensOn = on; $('lensBtn').classList.toggle('on', on); if (on) Q('lens'); }

// ---------- overlay: band labels, brush ----------
function drawOverlay() {
  octx.setTransform(DPR, 0, 0, DPR, 0, 0);
  octx.clearRect(0, 0, W, H);
  octx.font = '500 11px "JetBrains Mono", monospace';
  octx.textAlign = 'center'; octx.textBaseline = 'middle';
  const off = (px) => -px / cam.scale; // world-y just outside the plate's top edge
  const lab = (x0, x1, text, hot) => {
    const [tx, ty] = toScreen((x0 + x1) / 2, off(rot ? 26 : 16));
    if (tx < -50 || tx > W + 50 || ty < 64 || ty > H + 50) return; // never under the top UI
    octx.fillStyle = hot ? 'rgba(255,120,160,.9)' : 'rgba(180,200,215,.55)';
    octx.save(); octx.translate(tx, ty); octx.fillText(text, 0, 0); octx.restore();
    const [ax, ay] = toScreen(x0 + 3 / cam.scale, off(6.5)), [bx, by] = toScreen(x1 - 3 / cam.scale, off(6.5));
    octx.strokeStyle = 'rgba(160,200,230,.18)';
    octx.beginPath(); octx.moveTo(ax, ay); octx.lineTo(bx, by); octx.stroke();
  };
  if (exp.id === 'course') {
    for (const t of course.tags()) lab(t.x0, t.x1, t.text, t.hot);
    // a cleared half gets a big quiet stamp so the empty agar reads as a result, not a bug
    const d = day();
    course.status.forEach((st, side) => {
      const stop = side ? course.STOP_FULL : course.STOP_EARLY;
      if (!st || d < stop || st.n > 50) return;
      const [x, y] = toScreen(sim.W * (side ? 0.75 : 0.25), sim.H / 2);
      octx.save();
      octx.font = `700 ${Math.round(Math.min(56, 18 * cam.scale / baseScale + 22))}px "Space Grotesk", sans-serif`;
      octx.fillStyle = 'rgba(95,242,213,.55)'; octx.shadowColor = 'rgba(95,242,213,.6)'; octx.shadowBlur = 24;
      octx.fillText('cleared ✓', x, y);
      octx.font = '500 13px "Space Grotesk", sans-serif'; octx.shadowBlur = 0; octx.fillStyle = 'rgba(180,200,215,.6)';
      octx.fillText('not one survivor left to evolve', x, y + 40);
      octx.restore();
    });
  }
  for (const b of bands) lab(b.x0, b.x1, b.level ? `${b.level}×` : rot ? '0×' : 'no drug', b.level >= 100);
  for (const g of gradMarks) {
    const [tx, ty] = toScreen(g.x, off(rot ? 26 : 16));
    if (ty < 64) continue;
    octx.fillStyle = 'rgba(255,120,160,.75)'; octx.fillText(`${g.level}×`, tx, ty);
    const [ax, ay] = toScreen(g.x, off(3)), [bx, by] = toScreen(g.x, off(8));
    octx.strokeStyle = 'rgba(255,120,160,.75)'; octx.beginPath(); octx.moveTo(ax, ay); octx.lineTo(bx, by); octx.stroke();
  }
  drawSparks(performance.now());
  learn?.drawLabels(octx, H < 700 ? 150 : 110);
  if (lensOn && pointer.in && !learn?.cine) {
    octx.save();
    octx.beginPath(); octx.arc(pointer.x, pointer.y, LENS_R, 0, Math.PI * 2);
    octx.lineWidth = 2; octx.strokeStyle = 'rgba(220,235,245,.55)'; octx.stroke();
    octx.beginPath(); octx.arc(pointer.x, pointer.y, LENS_R + 5, 0, Math.PI * 2);
    octx.lineWidth = 8; octx.strokeStyle = 'rgba(5,7,10,.55)'; octx.stroke();
    octx.font = '500 11px "JetBrains Mono", monospace'; octx.fillStyle = 'rgba(220,235,245,.7)';
    octx.fillText(`×${LENS_ZOOM}`, pointer.x + LENS_R * 0.72, pointer.y + LENS_R * 0.8);
    octx.restore();
  }
  if (tool !== 'look' && pointer.in) {
    const r = (tool === 'cut' ? brushR * 0.5 : tool === 'seed' ? brushR * 0.4 : brushR) * cam.scale;
    octx.strokeStyle = tool === 'drug' ? 'rgba(255,74,122,.9)' : tool === 'food' ? 'rgba(255,210,120,.9)' : tool === 'cut' ? 'rgba(255,255,255,.9)' : 'rgba(95,242,213,.9)';
    octx.lineWidth = 1.5;
    octx.setLineDash(tool === 'wash' ? [4, 4] : []);
    octx.beginPath(); octx.arc(pointer.x, pointer.y, Math.max(r, 4), 0, Math.PI * 2); octx.stroke();
    octx.setLineDash([]);
    octx.beginPath(); octx.arc(pointer.x, pointer.y, 1.5, 0, Math.PI * 2); octx.fillStyle = octx.strokeStyle; octx.fill();
  }
}

// ---------- capture ----------
// a 16:9 crop around the plate (device pixels), leaving room at the bottom for the caption
function plateCrop() {
  const pts = [toScreen(0, 0), toScreen(sim.W, sim.H)];
  let x0 = Math.min(pts[0][0], pts[1][0]), x1 = Math.max(pts[0][0], pts[1][0]);
  let y0 = Math.min(pts[0][1], pts[1][1]), y1 = Math.max(pts[0][1], pts[1][1]);
  const pw = x1 - x0 + 80, ph = y1 - y0 + 220;
  let w = Math.max(pw, ph * 16 / 9), h = w * 9 / 16;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2 + 40;
  w = Math.min(w, W); h = Math.min(h, H);
  const left = Math.max(0, Math.min(W - w, cx - w / 2)), top = Math.max(0, Math.min(H - h, cy - h / 2));
  return [left * DPR, top * DPR, w * DPR, h * DPR];
}
const recorder = new Recorder(canvas, overlay);
function caption() {
  const s = sim.stats;
  let top = 0;
  if (s) for (let r = 15; r >= 0; r--) if (s.res[r] >= 25) { top = r; break; }
  return {
    sub: `${exp.name} · day ${day().toFixed(1)} · ${fmtN(s?.alive ?? 0)} bacteria evolving on the GPU`,
    big: fmtX(tolOf(top)), small: 'highest antibiotic resistance', color: css(top),
  };
}
let snapReq = false;
$('snap').onclick = () => { snapReq = true; };
function toggleRec() {
  if (recorder.active) { recorder.stop(); return; }
  if (!recorder.start(30, () => { $('rec').classList.remove('on'); toast('Clip saved', '#5ff2d5'); })) { toast('Recording is not supported in this browser', '#ff4a7a'); return; }
  $('rec').classList.add('on');
}
$('rec').onclick = toggleRec;

// ---------- mutation sparks: every new mutant flashes where it was born ----------
let sparks = [];
function sparkle(ev) {
  if (!$('showSparks').checked || reduceMotion.matches) return;
  const now = performance.now();
  for (const e of ev) {
    if (!e.parent) continue; // seeded strains, not mutations
    sparks.push({ x: e.x + 0.5, y: e.y + 0.5, res: e.res, t0: now + Math.random() * 450 });
  }
  if (sparks.length > 240) sparks = sparks.slice(-240);
}
function drawSparks(now) {
  if (!sparks.length) return;
  sparks = sparks.filter((s) => now - s.t0 < 1100);
  octx.save();
  octx.globalCompositeOperation = 'lighter';
  for (const s of sparks) {
    const a = (now - s.t0) / 1100;
    if (a < 0) continue;
    const [x, y] = toScreen(s.x, s.y);
    if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
    const k = Math.min(3, Math.max(0.7, cam.scale / baseScale * 0.6));
    const fade = (1 - a) * (1 - a);
    const col = resRGB(s.res);
    // expanding ring
    octx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${0.8 * fade})`;
    octx.lineWidth = 1.4;
    octx.beginPath(); octx.arc(x, y, (3 + a * 16) * k, 0, Math.PI * 2); octx.stroke();
    // four-point star
    const r = (5 + 9 * Math.sin(Math.min(a * 6, Math.PI))) * k * (1 - a * 0.5);
    const g = octx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,255,255,${0.95 * fade})`);
    g.addColorStop(0.25, `rgba(${col[0]},${col[1]},${col[2]},${0.7 * fade})`);
    g.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
    octx.fillStyle = g;
    octx.beginPath();
    for (let i = 0; i < 8; i++) {
      const ang = i * Math.PI / 4 + a * 1.2, rr = i % 2 ? r * 0.22 : r;
      octx.lineTo(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr);
    }
    octx.closePath(); octx.fill();
  }
  octx.restore();
}

// ---------- looks: the same simulation, rendered six different ways ----------
const LOOKS = [
  { id: 'neon', name: 'Neon', desc: 'glowing, the default' },
  { id: 'fluorescence', name: 'Fluorescence', desc: 'through a microscope eyepiece' },
  { id: 'lab', name: 'Lab', desc: 'stained cells, bright-field' },
  { id: 'relief', name: '3D relief', desc: 'colonies as a landscape' },
  { id: 'thermal', name: 'Thermal', desc: 'heat camera' },
  { id: 'motion', name: 'Motion', desc: 'only what moves glows' },
];
let look = 0;
function setLook(i, quiet) {
  look = (i + LOOKS.length) % LOOKS.length;
  for (let k = 0; k < LOOKS.length; k++) document.body.classList.toggle('look' + k, k === look);
  document.body.classList.toggle('scope', look === 1 || look === 2);
  $('lookName').textContent = LOOKS[look].name;
  $('looks').querySelectorAll('.lk').forEach((b) => b.classList.toggle('on', +b.dataset.l === look));
  if (!quiet) { toast(`Look: <b>${LOOKS[look].name}</b> · ${LOOKS[look].desc}`, '#5ff2d5'); Q('look'); }
  syncURL();
}
$('looks').innerHTML = LOOKS.map((l, i) => `<button class="lk" data-l="${i}"><i></i><b>${l.name}</b><span>${l.desc}</span></button>`).join('');
$('looks').querySelectorAll('.lk').forEach((b) => b.onclick = () => setLook(+b.dataset.l));
$('lookBtn').onclick = (e) => { e.stopPropagation(); togglePop('lookPop', $('lookBtn')); };
function scaleBar() {
  if (look !== 1 && look !== 2) return;
  const pxPerUm = cam.scale;
  const um = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((u) => u * pxPerUm >= 70) || 500;
  $('sbBar').style.width = Math.round(um * pxPerUm) + 'px';
  $('sbTxt').textContent = `${um} µm`;
}

// ---------- shockwaves ----------
let waves = [];
// world position, rgb 0..1, radius as a fraction of screen height, duration (s)
function wave(x, y, col, r = 0.5, dur = 1.8) {
  if (reduceMotion.matches) return;
  waves.push({ x, y, col, r, dur, t0: performance.now() });
  if (waves.length > 6) waves.shift();
}
function liveWaves(now) {
  waves = waves.filter((w) => now - w.t0 < w.dur * 1000);
  return waves.map((w) => {
    const [sx, sy] = toScreen(w.x, w.y);
    return { x: sx * DPR, y: sy * DPR, age: (now - w.t0) / (w.dur * 1000), r: w.r * H * DPR, col: w.col };
  });
}
// the checklist sits under whichever right-hand panel is lowest
function placeQuests() {
  const st = $('story'), base = !st.classList.contains('hidden') && getComputedStyle(st).display !== 'none' ? st : $('stats');
  $('quests').style.top = Math.round(base.getBoundingClientRect().bottom + 12) + 'px';
}

// ---------- main loop ----------
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const perf = { t: 0, frames: 0, steps: 0 };
let t0 = performance.now(), running = false, frameMs = 16, effSteps = 4, lastAdapt = 0;
function loop(now) {
  const dt = Math.min((now - t0) / 1000, 0.1); t0 = now;
  const k = reduceMotion.matches ? 1 : 1 - Math.exp(-dt * 10);
  cam.cx += (cam.tx - cam.cx) * k; cam.cy += (cam.ty - cam.cy) * k; cam.scale *= Math.exp((Math.log(cam.ts) - Math.log(cam.scale)) * k);
  paint();
  // adaptive throttle: never let the sim drag the frame rate below ~40 fps
  frameMs = frameMs * 0.9 + dt * 1000 * 0.1;
  if (effSteps > speed) effSteps = speed;
  if (frameMs > 25 && effSteps > 1 && now - lastAdapt > 250) { effSteps = Math.max(1, Math.floor(effSteps * 0.75)); lastAdapt = now; }
  else if (frameMs < 19 && effSteps < speed && now - lastAdapt > 400) { effSteps++; lastAdapt = now; }
  $('clock').classList.toggle('limited', effSteps < speed && !paused);
  sim.frame(running && !paused ? effSteps : 0);
  $('day').textContent = `Day ${day().toFixed(1)}`;
  // live perf numbers for the "how it works" drawer
  perf.frames++; perf.steps += running && !paused ? effSteps : 0;
  if (now - perf.t > 1000) {
    if (!$('about').classList.contains('hidden')) {
      const sec = (now - perf.t) / 1000, sps = perf.steps / sec;
      $('pSteps').textContent = sps.toFixed(0);
      $('pCells').textContent = fmtN(Math.round(sps * (sim.stats?.alive ?? 0)));
      $('pFps').textContent = (perf.frames / sec).toFixed(0);
    }
    perf.t = now; perf.frames = 0; perf.steps = 0;
  }
  learn?.updateCine(now);
  learn?.updateTour();
  renderer.draw({ cx: cam.cx, cy: cam.cy, w: W * DPR, h: H * DPR, scale: cam.scale * DPR, time: now / 1000, mode: colorMode, showField: $('showField').checked, hiLin, rot, lens: learn?.cine ? null : lensView(), waves: liveWaves(now), shimmer: !reduceMotion.matches, look });
  scaleBar();
  drawOverlay();
  if (recorder.active) { recorder.frame(caption()); $('recT').textContent = `${Math.floor(recorder.elapsed)}s / 30s`; }
  if (snapReq) { recorder.snapshot(snapReq === true ? caption() : snapReq, snapReq === true ? null : plateCrop()); snapReq = false; }
  requestAnimationFrame(loop);
}

function a11y() {
  document.querySelectorAll('button[data-tip]:not([aria-label])').forEach((b) => b.setAttribute('aria-label', b.dataset.tip));
  document.querySelectorAll('button[title]:not([aria-label])').forEach((b) => b.setAttribute('aria-label', b.title));
}
new MutationObserver(a11y).observe(document.body, { childList: true, subtree: true });
a11y();

(async () => {
  try { await boot(); }
  catch (err) {
    $('intro').classList.add('hidden'); $('nogpu').classList.remove('hidden');
    $('gpuErr').textContent = String(err.message || err);
    return;
  }
  resize(); fit(true);
  learn = createLearn({ sim, cam, toScreen, flyTo, fit: () => fit(), hotspot, day, exp: () => exp, toast, setFollow, W: () => W, H: () => H,
    setColorMode: (m) => { colorMode = m; [...$('colorMode').children].forEach((b, i) => b.classList.toggle('on', i === m)); },
    startExp: (id) => { startExperiment(EXPERIMENTS.find((e) => e.id === id)); setFollow(false); fit(); } });
  $('explainBtn').onclick = (e) => { e.stopPropagation(); togglePop('learnPop', $('explainBtn')); };
  $('cineBtn').onclick = () => learn.setCine(!learn.cine);
  const DEF = { ...sim.params };
  $('tuneReset').onclick = () => {
    for (const k of ['mu', 'cost', 'swim', 'yieldK']) sim.params[k] = DEF[k];
    for (const id of ['mu', 'cost', 'swim', 'yield']) { const el = $(id); el.value = { mu: Math.log10(DEF.mu), cost: DEF.cost, swim: DEF.swim, yield: 0.4 / DEF.yieldK }[id]; el.oninput(); }
    for (const k of ['mu', 'cost', 'swim', 'yieldK']) sim.params[k] = DEF[k]; // exact values, not slider-rounded
    syncURL();
  };
  bindSlider('mu', () => Math.log10(sim.params.mu), (v) => { sim.params.mu = Math.pow(10, v); }, (v) => `1 in ${fmtN(Math.round(Math.pow(10, -v)))}`);
  bindSlider('cost', () => sim.params.cost, (v) => { sim.params.cost = v; }, (v) => `${Math.round(v * 100)}% slower`);
  bindSlider('swim', () => sim.params.swim, (v) => { sim.params.swim = v; }, (v) => v.toFixed(1));
  bindSlider('yield', () => 0.4 / sim.params.yieldK, (v) => { sim.params.yieldK = 0.4 / v; }, (v) => `${Math.round(v * 100)}%`);
  const skipIntro = new URLSearchParams(location.search).has('go'); // read before syncURL rewrites the address
  urlDefaults = { ...sim.params };
  const shared = applyURL();
  const exact = { ...sim.params };
  for (const id of ['mu', 'cost', 'swim', 'yield']) { const el = $(id), p = exact[id === 'yield' ? 'yieldK' : id]; el.value = id === 'mu' ? Math.log10(p) : id === 'yield' ? 0.4 / p : p; el.oninput(); }
  Object.assign(sim.params, exact); // sliders round; keep the linked values exact
  startExperiment(shared.exp || EXPERIMENTS[0]);
  running = true; // simulate behind the intro card so the plate is alive
  requestAnimationFrame(loop);
  const go = () => { $('intro').classList.add('gone'); setTimeout(() => $('intro').classList.add('hidden'), 600); };
  $('start').onclick = () => {
    go();
    if (!learn.toured) setTimeout(() => toast('New here? Take the <b>1-minute tour</b>', '#5ff2d5', 'tourOffer', () => learn.startTour()), 1500);
  };
  $('startTour').onclick = () => { go(); setTimeout(() => learn.startTour(), 400); };
  $('startCh').onclick = () => { chLevel = 0; go(); startExperiment(EXPERIMENTS.find((e) => e.id === 'challenge')); };
  if (skipIntro || shared.any) go();
  $('copyLink').onclick = copyLink;
  window.superbug = { learn, wave, setLook, setLevel: (l) => { chLevel = l; }, sim, cam, startExperiment, EXPERIMENTS, setTool, setPaused, fit, get speed() { return speed; }, set speed(v) { speed = v; } };
})();
