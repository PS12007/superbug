// Lineage charts for the stats panel: a stacked resistance area chart and a Muller plot.
import { resRGB, css } from './palette.js';

let chart, cctx, layout = null;

// What lineage is under (x, y) in chart pixels? Deepest band wins (children sit inside parents).
export function mullerHit(x, y) {
  if (!layout) return null;
  const { order, lo, hi, n, w, h, ev } = layout;
  const i = Math.max(0, Math.min(n - 1, Math.round((x / w) * (n - 1))));
  const f = 1 - y / h;
  let hit = null;
  for (const id of order) if (f >= lo.get(id)[i] && f <= hi.get(id)[i]) hit = id;
  if (hit === null) return null;
  return { id: hit, i, share: hi.get(hit)[i] - lo.get(hit)[i], res: hit === 0 ? 0 : ev.get(hit).res };
}
// s = { history, events, hiLin, mode, dpr }
export function drawChart(el, s) {
  if (chart !== el) { chart = el; cctx = el.getContext('2d'); }
  const { history, events, hiLin, dpr: DPR } = s;
  const w = chart.clientWidth, h = chart.clientHeight;
  if (chart.width !== w * DPR) { chart.width = w * DPR; chart.height = h * DPR; }
  cctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  cctx.clearRect(0, 0, w, h);
  if (history.length < 2) return;
  layout = null;
  if (s.mode === 'muller') drawMuller(w, h, history, events, hiLin); else drawStack(w, h, history);
  cctx.strokeStyle = 'rgba(255,255,255,.08)';
  cctx.beginPath(); cctx.moveTo(0, h - 0.5); cctx.lineTo(w, h - 0.5); cctx.stroke();
}

function drawStack(w, h, history) {
  let max = 1;
  for (const p of history) max = Math.max(max, p.res.reduce((a, b) => a + b, 0));
  const n = history.length;
  const X = (i) => (i / (n - 1)) * w;
  const Y = (v) => h - (v / max) * (h - 4);
  const acc = new Array(n).fill(0);
  for (let r = 0; r < 10; r++) {
    const lo = acc.slice();
    for (let i = 0; i < n; i++) acc[i] += history[i].res[r];
    if (!history.some((p) => p.res[r] > 0)) continue;
    cctx.beginPath();
    for (let i = 0; i < n; i++) cctx.lineTo(X(i), Y(acc[i]));
    for (let i = n - 1; i >= 0; i--) cctx.lineTo(X(i), Y(lo[i]));
    cctx.closePath();
    cctx.fillStyle = css(r, 0.85);
    cctx.fill();
  }
}

// Muller plot: each mutant lineage is drawn nested inside the lineage it arose from,
// its thickness = its share of the population over time.
function drawMuller(w, h, history, events, hiLin) {
  const ev = new Map(events.map((e) => [e.id, e]));
  const canon = (id) => { const e = ev.get(id); return !e || e.parent === 0 ? 0 : id; };
  const peak = new Map();
  for (const s of history) for (const [id, c] of s.pops) {
    const k = canon(id), f = c / s.total;
    if (k && f > (peak.get(k) || 0)) peak.set(k, f);
  }
  const visible = (id) => id === 0 || (peak.get(id) || 0) >= 0.004;
  const memo = new Map();
  const up = (id) => {
    if (memo.has(id)) return memo.get(id);
    let k = canon(id), g = 0;
    while (k !== 0 && !visible(k) && g++ < 64) k = canon(ev.get(k).parent);
    memo.set(id, k); return k;
  };
  const kids = new Map([[0, []]]);
  for (const id of peak.keys()) if (visible(id)) kids.set(id, kids.get(id) || []);
  for (const id of kids.keys()) if (id !== 0) { const p = up(ev.get(id).parent); (kids.get(p) || kids.get(0)).push(id); }
  for (const c of kids.values()) c.sort((a, b) => a - b);
  const n = history.length, X = (i) => (i / (n - 1)) * w;
  const lo = new Map(), hi = new Map();
  for (const id of kids.keys()) { lo.set(id, new Float32Array(n)); hi.set(id, new Float32Array(n)); }
  history.forEach((s, i) => {
    const own = new Map();
    for (const [id, c] of s.pops) { const k = up(id); own.set(k, (own.get(k) || 0) + c); }
    const tot = new Map();
    const sum = (id) => { let t = own.get(id) || 0; for (const c of kids.get(id)) t += sum(c); tot.set(id, t); return t; };
    const T = sum(0) || 1;
    const lay = (id, a) => {
      lo.get(id)[i] = a; hi.get(id)[i] = a + tot.get(id);
      let y = a + (own.get(id) || 0) / 2;
      for (const c of kids.get(id)) { lay(c, y); y += tot.get(c); }
    };
    lay(0, 0);
    for (const id of kids.keys()) { lo.get(id)[i] /= T; hi.get(id)[i] /= T; }
  });
  const order = [];
  layout = { order, lo, hi, n, w, h, ev };
  const draw = (id) => {
    order.push(id);
    const a = lo.get(id), b = hi.get(id);
    const res = id === 0 ? 0 : ev.get(id).res;
    cctx.beginPath();
    for (let i = 0; i < n; i++) cctx.lineTo(X(i), h - b[i] * h);
    for (let i = n - 1; i >= 0; i--) cctx.lineTo(X(i), h - a[i] * h);
    cctx.closePath();
    const [r, g, bl] = resRGB(res);
    const j = id === 0 ? 1 : 0.78 + ((id * 2654435761) >>> 0) % 1000 / 1000 * 0.3;
    cctx.fillStyle = `rgba(${Math.min(255, r * j) | 0},${Math.min(255, g * j) | 0},${Math.min(255, bl * j) | 0},${id === 0 ? 0.22 : 0.92})`;
    cctx.fill();
    if (id !== 0) { cctx.strokeStyle = 'rgba(5,8,12,.55)'; cctx.lineWidth = 0.6; cctx.stroke(); }
    if (hiLin && up(hiLin) === id && id !== 0) { cctx.strokeStyle = '#fff'; cctx.lineWidth = 1.4; cctx.stroke(); }
    for (const c of kids.get(id)) draw(c);
  };
  draw(0);
}

