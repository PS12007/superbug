// All WGSL for Superbug. Compute passes share one bind-group layout (see sim.js).

export const BIN = 5;        // spatial-hash bin size (world units; a cell is 1 unit wide)
export const CAP = 32;       // max cells remembered per bin
export const FIELD = 2;      // world units per nutrient/drug texel
export const MISC_HDR = 160; // misc[0..160): counters + stats (+ per-level centroids at 64..160)
export const EV_CAP = 16384; // lineage-birth events kept
export const LIN_CAP = 8192; // per-lineage population counters

// misc layout
export const M = {
  COUNT: 0, FREE: 1, LIN: 2, EV: 3, STEP: 4,
  ALIVE: 8, BIRTH: 9, DEATH: 10, GROWING: 11,
  RES0: 16, // 16 resistance levels: 16..31
  HIST: 32, // 32 x-buckets of population: 32..63
};

const HEADER = /* wgsl */`
const BIN: f32 = ${BIN}.0;
const CAP: u32 = ${CAP}u;
const FIELD: f32 = ${FIELD}.0;
const HDR: u32 = ${MISC_HDR}u;
const EV_CAP: u32 = ${EV_CAP}u;
const LIN_CAP: u32 = ${LIN_CAP}u;
fn linPopIdx(l: u32) -> u32 { return HDR + p.maxCells + EV_CAP * 4u + min(l, LIN_CAP - 1u); }
const PI: f32 = 3.14159265;

struct P {
  W: f32, H: f32, dt: f32, seed: u32,
  binsX: u32, binsY: u32, fW: u32, fH: u32,
  maxCells: u32, mu: f32, growth: f32, swim: f32,
  cost: f32, kN: f32, diff: f32, yieldK: f32,
  bx: f32, by: f32, br: f32, bmode: u32,
  bamt: f32, spawnN: u32, spawnRes: u32, kill: f32,
  divLen: f32, chemo: f32, tumble: f32, dDiff: f32,
  killCap: f32, pad0: f32, pad1: f32, pad2: f32,
};

struct Cell { pos: vec2f, ang: f32, len: f32, info: u32, lin: u32, fit: f32, grow: f32 };

@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read_write> cells: array<Cell>;
@group(0) @binding(2) var<storage, read_write> disp: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> grid: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> nut: array<f32>;
@group(0) @binding(5) var<storage, read_write> nutOut: array<f32>;
@group(0) @binding(6) var<storage, read_write> drug: array<f32>;
@group(0) @binding(7) var<storage, read_write> misc: array<atomic<u32>>;

fn nb() -> u32 { return p.binsX * p.binsY; }
fn consIdx(f: u32) -> u32 { return nb() * (CAP + 1u) + f; }
fn stateOf(c: Cell) -> u32 { return (c.info >> 8u) & 0xffu; }
fn resOf(c: Cell) -> u32 { return c.info & 0xffu; }

fn hash(x: u32) -> u32 {
  var v = x * 747796405u + 2891336453u;
  v = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (v >> 22u) ^ v;
}
fn rnd(s: ptr<function, u32>) -> f32 { *s = hash(*s); return f32(*s >> 8u) / 16777216.0; }

fn fieldIdx(q: vec2f) -> u32 {
  let f = clamp(q / FIELD, vec2f(0.0), vec2f(f32(p.fW) - 1.0, f32(p.fH) - 1.0));
  return u32(f.y) * p.fW + u32(f.x);
}
fn binXY(q: vec2f) -> vec2i {
  return vec2i(clamp(q / BIN, vec2f(0.0), vec2f(f32(p.binsX) - 1.0, f32(p.binsY) - 1.0)));
}
fn tolerance(res: u32) -> f32 { return 0.5 * pow(3.16227766, f32(res)); }

// pop a free cell slot (free-list first, then grow the high-water mark)
fn alloc() -> u32 {
  let old = atomicSub(&misc[1], 1u);
  if (old > 0u && old < 0x80000000u) { return atomicLoad(&misc[HDR + old - 1u]); }
  if (atomicLoad(&misc[0]) >= p.maxCells) { return 0xffffffffu; }
  let s = atomicAdd(&misc[0], 1u);
  if (s >= p.maxCells) { return 0xffffffffu; }
  return s;
}
fn freeSlot(i: u32) {
  let k = atomicAdd(&misc[1], 1u);
  atomicStore(&misc[HDR + k], i);
}
// res word packs the birthplace too: res (8 bits) | x (12 bits) | y (12 bits)
fn newLineage(parent: u32, res: u32, at: vec2f) -> u32 {
  let id = atomicAdd(&misc[2], 1u);
  let k = atomicAdd(&misc[3], 1u);
  if (k < EV_CAP) {
    let b = HDR + p.maxCells + k * 4u;
    atomicStore(&misc[b], id);
    atomicStore(&misc[b + 1u], parent);
    let q = vec2u(clamp(at, vec2f(0.0), vec2f(4095.0)));
    atomicStore(&misc[b + 2u], (res & 0xffu) | (q.x << 8u) | (q.y << 20u));
    atomicStore(&misc[b + 3u], atomicLoad(&misc[4]));
  }
  return id;
}
fn stepSeed(i: u32) -> u32 { return hash(i ^ hash((atomicLoad(&misc[4]) * 0x9E3779B9u) ^ p.seed)); }
`;

export const SIM = HEADER + /* wgsl */`
// ---- 1. clear bins + per-step stats ----
@compute @workgroup_size(256) fn clearBins(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i < nb()) { atomicStore(&grid[i], 0u); }
  if (i >= 8u && i < HDR) { atomicStore(&misc[i], 0u); }
  if (i < LIN_CAP) { atomicStore(&misc[linPopIdx(i)], 0u); }
}

// ---- 2. bin cells ----
@compute @workgroup_size(256) fn binCells(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i >= p.maxCells) { return; }
  let c = cells[i];
  if (stateOf(c) == 0u || stateOf(c) == 3u) { return; }
  let bxy = binXY(c.pos);
  let b = u32(bxy.y) * p.binsX + u32(bxy.x);
  let k = atomicAdd(&grid[b], 1u);
  if (k < CAP) { atomicStore(&grid[nb() + b * CAP + k], i); }
}

fn closest(p1: vec2f, q1: vec2f, p2: vec2f, q2: vec2f) -> vec4f {
  let d1 = q1 - p1; let d2 = q2 - p2; let r = p1 - p2;
  let a = max(dot(d1, d1), 1e-6); let e = max(dot(d2, d2), 1e-6);
  let f = dot(d2, r); let c = dot(d1, r); let b = dot(d1, d2);
  let den = a * e - b * b;
  var s = 0.0;
  if (den > 1e-6) { s = clamp((b * f - c * e) / den, 0.0, 1.0); }
  var t = (b * s + f) / e;
  if (t < 0.0) { t = 0.0; s = clamp(-c / a, 0.0, 1.0); }
  else if (t > 1.0) { t = 1.0; s = clamp((b - c) / a, 0.0, 1.0); }
  return vec4f(p1 + d1 * s, p2 + d2 * t);
}

// ---- 3. contact mechanics: rods push each other apart ----
@compute @workgroup_size(128) fn forces(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i >= p.maxCells) { return; }
  let c = cells[i];
  if (stateOf(c) == 0u || stateOf(c) == 3u) { return; }
  let ax = vec2f(cos(c.ang), sin(c.ang));
  let h = c.len * 0.5;
  let a0 = c.pos - ax * h; let a1 = c.pos + ax * h;
  var F = vec2f(0.0); var T = 0.0; var press = 0.0;
  let bxy = binXY(c.pos);
  let n0 = nb();
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      let x = bxy.x + ox; let y = bxy.y + oy;
      if (x < 0 || y < 0 || x >= i32(p.binsX) || y >= i32(p.binsY)) { continue; }
      let b = u32(y) * p.binsX + u32(x);
      let n = min(atomicLoad(&grid[b]), CAP);
      for (var k = 0u; k < n; k++) {
        let j = atomicLoad(&grid[n0 + b * CAP + k]);
        if (j == i) { continue; }
        let o = cells[j];
        let dc = o.pos - c.pos;
        let reach = h + o.len * 0.5 + 1.0;
        if (dot(dc, dc) > reach * reach) { continue; }
        let oa = vec2f(cos(o.ang), sin(o.ang)) * (o.len * 0.5);
        let cp = closest(a0, a1, o.pos - oa, o.pos + oa);
        let v = cp.xy - cp.zw;
        let dist = length(v);
        if (dist < 1.0) {
          let ov = 1.0 - dist;
          var nrm = vec2f(0.0);
          if (dist > 1e-4) { nrm = v / dist; }
          else { let r = f32(hash(i * 31u + j)) * 2.3283e-10 * 6.2831; nrm = vec2f(cos(r), sin(r)); }
          let f = nrm * ov;
          F += f;
          let rr = cp.xy - c.pos;
          T += rr.x * f.y - rr.y * f.x;
          press += ov;
        }
      }
    }
  }
  // plate walls act on both rod caps
  for (var e = 0; e < 2; e++) {
    var q = a0; if (e == 1) { q = a1; }
    var w = vec2f(0.0);
    w.x = max(0.5 - q.x, 0.0) - max(q.x - (p.W - 0.5), 0.0);
    w.y = max(0.5 - q.y, 0.0) - max(q.y - (p.H - 0.5), 0.0);
    F += w; let rr = q - c.pos; T += rr.x * w.y - rr.y * w.x;
    press += length(w);
  }
  disp[i] = vec4f(F, T, press);
}

// ---- 4. move, swim, grow, die ----
@compute @workgroup_size(256) fn life(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i >= p.maxCells) { return; }
  var c = cells[i];
  if (stateOf(c) == 0u) { return; }
  if (stateOf(c) == 3u) {
    // dying: flash and fade, then release the slot
    c.grow -= p.dt * 0.5;
    if (c.grow <= 0.0) { cells[i].info = 0u; freeSlot(i); return; }
    cells[i] = c;
    return;
  }
  var seed = stepSeed(i);
  let dd = disp[i];
  let ax = vec2f(cos(c.ang), sin(c.ang));
  let fi = fieldIdx(c.pos);
  let N = nut[fi];
  let res = resOf(c);
  let tol = tolerance(res);
  let D = drug[fi];
  let stress = D / tol;

  // run & tumble with chemotaxis up the nutrient gradient
  let crowd = 1.0 / (1.0 + dd.w * 2.5);
  let ahead = nut[fieldIdx(c.pos + ax * 4.0)];
  let behind = nut[fieldIdx(c.pos - ax * 4.0)];
  let bias = clamp((ahead - behind) * 12.0, -1.0, 1.0);
  if (dd.w < 0.4 && rnd(&seed) < p.tumble * p.dt * (1.0 - p.chemo * bias)) {
    c.ang += (rnd(&seed) - 0.5) * 4.0;
  }
  var mv = dd.xy * 0.55 + ax * (p.swim * crowd * p.dt);
  let ml = length(mv);
  if (ml > 0.45) { mv *= 0.45 / ml; }
  c.pos = clamp(c.pos + mv, vec2f(0.5), vec2f(p.W - 0.5, p.H - 0.5));
  c.ang += clamp(dd.z * 0.9 / (c.len * c.len * 0.35 + 1.0), -0.25, 0.25);

  // growth: Monod on nutrient x fitness x drug stress x contact inhibition
  let gr = p.growth * (N / (N + p.kN)) * c.fit * max(0.0, 1.0 - stress) / (1.0 + dd.w * 1.2);
  let dl = gr * p.dt * (c.len + 1.0) * 0.7;
  c.len += dl;
  c.grow = mix(c.grow, gr / p.growth, 0.15);
  atomicAdd(&grid[consIdx(fi)], u32(dl * p.yieldK * 10000.0));

  // drug kills cells above their tolerance
  // (a dose of 1e8+ is a sterile glass divider: instant death)
  if (D > 1e8 || (stress > 1.0 && rnd(&seed) < p.kill * p.dt * min(stress, p.killCap))) {
    c.info = res | (3u << 8u);
    c.grow = 1.0;
    cells[i] = c;
    atomicAdd(&misc[10], 1u);
    return;
  }
  if (c.len >= p.divLen) { c.info = res | (2u << 8u); }
  atomicAdd(&misc[8], 1u);
  atomicAdd(&misc[16u + min(res, 15u)], 1u);
  {
    let side = select(0u, 1u, c.pos.x > p.W * 0.5);
    let cb = 64u + (min(res, 15u) * 2u + side) * 3u;
    atomicAdd(&misc[cb], 1u);
    atomicAdd(&misc[cb + 1u], u32(c.pos.x));
    atomicAdd(&misc[cb + 2u], u32(c.pos.y));
  }
  if (gr > 0.05 * p.growth) { atomicAdd(&misc[11], 1u); }
  atomicAdd(&misc[32u + min(u32(c.pos.x / p.W * 32.0), 31u)], 1u);
  atomicAdd(&misc[linPopIdx(c.lin)], 1u);
  cells[i] = c;
}

// ---- 5. division with mutation ----
@compute @workgroup_size(256) fn divide(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i >= p.maxCells) { return; }
  var c = cells[i];
  if (stateOf(c) != 2u) { return; }
  let res = resOf(c);
  let slot = alloc();
  if (slot == 0xffffffffu) { c.info = res | (1u << 8u); c.len = p.divLen * 0.98; cells[i] = c; return; }
  var seed = stepSeed(i + 0x51ed27u);
  let ax = vec2f(cos(c.ang), sin(c.ang));
  let nl = max((c.len - 1.0) * 0.5, 0.3);
  let off = ax * ((nl + 1.0) * 0.5);
  var a = c; a.len = nl; a.pos = c.pos - off; a.info = res | (1u << 8u);
  a.ang = c.ang + PI + (rnd(&seed) - 0.5) * 0.1;           // daughters swim apart
  var b = c; b.len = nl; b.pos = c.pos + off; b.info = res | (1u << 8u);
  b.ang = c.ang + (rnd(&seed) - 0.5) * 0.1;
  let r = rnd(&seed);
  if (r < p.mu && res < 15u) {
    // resistance mutation: tolerance x3.16, growth cost, new lineage
    b.info = (res + 1u) | (1u << 8u);
    b.fit = c.fit * (1.0 - p.cost * (0.5 + rnd(&seed)));
    b.lin = newLineage(c.lin, res + 1u, b.pos);
  } else if (r < p.mu * 1.6) {
    // compensatory mutation: claws back some of the cost
    b.fit = min(1.0, c.fit * (1.0 + p.cost * 0.35));
  }
  cells[i] = a;
  cells[slot] = b;
  atomicAdd(&misc[9], 1u);
}

// ---- 6. fix up free-list underflow, advance step counter ----
@compute @workgroup_size(1) fn fixup() {
  let f = atomicLoad(&misc[1]);
  if (f >= 0x80000000u) { atomicStore(&misc[1], 0u); }
  atomicAdd(&misc[4], 1u);
}

// ---- 7. nutrient diffusion + consumption ----
@compute @workgroup_size(16, 16) fn field(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= p.fW || g.y >= p.fH) { return; }
  let x = g.x; let y = g.y; let i = y * p.fW + x;
  let l = select(i - 1u, i, x == 0u);
  let r = select(i + 1u, i, x == p.fW - 1u);
  let u = select(i - p.fW, i, y == 0u);
  let d = select(i + p.fW, i, y == p.fH - 1u);
  let c = nut[i];
  let lap = nut[l] + nut[r] + nut[u] + nut[d] - 4.0 * c;
  let cons = f32(atomicExchange(&grid[consIdx(i)], 0u)) / 10000.0;
  nutOut[i] = max(c + p.diff * lap - cons / (FIELD * FIELD), 0.0);
  if (p.dDiff > 0.0) {
    let dc = drug[i];
    let dl = drug[l] + drug[r] + drug[u] + drug[d] - 4.0 * dc;
    drug[i] = max(dc + p.dDiff * dl, 0.0);
  }
}

// ---- brushes (once per frame) ----
@compute @workgroup_size(16, 16) fn brushField(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= p.fW || g.y >= p.fH) { return; }
  let i = g.y * p.fW + g.x;
  let w = (vec2f(g.xy) + 0.5) * FIELD;
  let dist = distance(w, vec2f(p.bx, p.by));
  if (dist > p.br) { return; }
  let k = 1.0 - smoothstep(p.br * 0.6, p.br, dist);
  if (p.bmode == 1u) { drug[i] = max(drug[i], p.bamt * k); }                 // paint drug (level)
  else if (p.bmode == 2u) { drug[i] = drug[i] * (1.0 - 0.6 * k); }          // wash drug
  else if (p.bmode == 3u) { nut[i] = max(nut[i], k * p.bamt); }             // add food
}

@compute @workgroup_size(256) fn brushCells(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x;
  if (i >= p.maxCells) { return; }
  let c = cells[i];
  if (stateOf(c) == 0u || stateOf(c) == 3u) { return; }
  if (distance(c.pos, vec2f(p.bx, p.by)) < p.br) {
    cells[i].info = resOf(c) | (3u << 8u);
    cells[i].grow = 1.0;
    atomicAdd(&misc[10], 1u);
  }
}

@compute @workgroup_size(64) fn spawn(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= p.spawnN) { return; }
  let slot = alloc();
  if (slot == 0xffffffffu) { return; }
  var seed = hash((g.x * 7919u) ^ p.seed);
  let a = rnd(&seed) * 6.2831853;
  let rr = sqrt(rnd(&seed)) * p.br;
  var c: Cell;
  c.pos = clamp(vec2f(p.bx, p.by) + vec2f(cos(a), sin(a)) * rr, vec2f(1.0), vec2f(p.W - 1.0, p.H - 1.0));
  c.ang = rnd(&seed) * 6.2831853;
  c.len = 1.0 + rnd(&seed) * 1.8;
  c.info = p.spawnRes | (1u << 8u);
  c.lin = atomicLoad(&misc[5]);
  c.fit = 1.0;
  c.grow = 1.0;
  cells[slot] = c;
}

// lineage for a whole spawn batch (1 thread, runs before spawn)
@compute @workgroup_size(1) fn spawnLineage() {
  // stores the new lineage id in misc[5] for the CPU to read back (not required by spawn itself)
  atomicStore(&misc[5], newLineage(0u, p.spawnRes, vec2f(p.bx, p.by)));
}
`;

// ---------- rendering ----------
const VIEW = /* wgsl */`
struct V {
  center: vec2f, screen: vec2f,
  scale: f32, time: f32, mode: u32, showField: u32,
  W: f32, H: f32, fW: u32, fH: u32,
  hiLin: u32, glow: f32, rot: f32, lensR: f32,
  origin: vec2f, lensOn: f32, look: f32,
};
@group(0) @binding(0) var<uniform> v: V;
fn toClip(w: vec2f) -> vec4f {
  var q = w - v.center;
  if (v.rot > 0.5) { q = vec2f(-q.y, q.x); }
  let s = (q * v.scale + v.origin - v.screen * 0.5) / (v.screen * 0.5);
  return vec4f(s.x, -s.y, 0.0, 1.0);
}
fn hsv(h: f32, s: f32, val: f32) -> vec3f {
  let k = vec3f(1.0, 2.0 / 3.0, 1.0 / 3.0);
  let q = abs(fract(vec3f(h) + k) * 6.0 - 3.0);
  return val * mix(vec3f(1.0), clamp(q - 1.0, vec3f(0.0), vec3f(1.0)), s);
}
fn h21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1, 0)), u.x), mix(h21(i + vec2f(0, 1)), h21(i + vec2f(1, 1)), u.x), u.y);
}
// resistance palette: wild-type ice -> teal -> lime -> amber -> hot pink -> violet
fn resColor(r: f32) -> vec3f {
  let t = clamp(r / 8.0, 0.0, 1.0);
  let c0 = vec3f(0.80, 0.93, 1.00);
  let c1 = vec3f(0.20, 0.95, 0.80);
  let c2 = vec3f(0.70, 1.00, 0.25);
  let c3 = vec3f(1.00, 0.72, 0.15);
  let c4 = vec3f(1.00, 0.28, 0.45);
  let c5 = vec3f(0.78, 0.35, 1.00);
  let s = t * 5.0;
  if (s < 1.0) { return mix(c0, c1, s); }
  if (s < 2.0) { return mix(c1, c2, s - 1.0); }
  if (s < 3.0) { return mix(c2, c3, s - 2.0); }
  if (s < 4.0) { return mix(c3, c4, s - 3.0); }
  return mix(c4, c5, s - 4.0);
}
`;

export const BG = VIEW + /* wgsl */`
@group(0) @binding(1) var<storage, read> nut: array<f32>;
@group(0) @binding(2) var<storage, read> drug: array<f32>;

struct O { @builtin(position) pos: vec4f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> O {
  var o: O;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}
fn fsamp(w: vec2f) -> vec2f {
  let f = clamp(w / ${FIELD}.0 - 0.5, vec2f(0.0), vec2f(f32(v.fW) - 1.001, f32(v.fH) - 1.001));
  let i0 = vec2u(f); let t = fract(f);
  let a = i0.y * v.fW + i0.x;
  let n = mix(mix(nut[a], nut[a + 1u], t.x), mix(nut[a + v.fW], nut[a + v.fW + 1u], t.x), t.y);
  let d = mix(mix(drug[a], drug[a + 1u], t.x), mix(drug[a + v.fW], drug[a + v.fW + 1u], t.x), t.y);
  return vec2f(n, d);
}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  if (v.lensOn > 0.5 && distance(fc.xy, v.origin) > v.lensR) { discard; }
  var dq = (fc.xy - v.origin) / v.scale;
  if (v.rot > 0.5) { dq = vec2f(dq.y, -dq.x); }
  let w = v.center + dq;
  let px = 1.0 / v.scale;
  // rounded plate
  let hs = vec2f(v.W, v.H) * 0.5;
  let q = abs(w - hs) - hs + 6.0;
  let sd = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - 6.0;
  let outside = vec3f(0.018, 0.022, 0.03);
  // soft shadow/glow around the plate
  let halo = exp(-max(sd, 0.0) / 40.0) * 0.06;
  var col = outside + vec3f(0.06, 0.09, 0.12) * halo;
  if (sd < 0.0) {
    let s = fsamp(w);
    let glass = s.y > 1e8;
    let lv = min(log2(1.0 + s.y) / log2(1001.0), 1.0);      // 0..1 for 0..1000x
    var agar = vec3f(0.028, 0.034, 0.045);
    // depleted agar darkens, fresh agar has a faint sheen
    agar *= 0.75 + 0.35 * clamp(s.x, 0.0, 1.0);
    if (v.showField == 1u) {
      let dc = mix(vec3f(0.07, 0.025, 0.06), vec3f(0.26, 0.03, 0.11), lv);
      agar = mix(agar, dc, smoothstep(0.0, 0.05, lv) * (0.45 + 0.4 * lv));
      // the drug looks alive: slow, flowing caustic shimmer, brighter where it is stronger
      if (v.glow > 0.5) {
        let t = v.time;
        let f1 = vnoise(w * 0.045 + vec2f(t * 0.11, t * 0.07));
        let f2 = vnoise(w * 0.09 - vec2f(t * 0.05, -t * 0.13) + f1 * 2.0);
        let caus = pow(1.0 - abs(f2 * 2.0 - 1.0), 6.0);
        agar += mix(vec3f(0.10, 0.02, 0.08), vec3f(0.28, 0.05, 0.16), lv) * caus * smoothstep(0.0, 0.08, lv) * (0.25 + 0.5 * lv);
      }
      // thin hairline where the dose changes
      // on a log scale, so smooth gradients don't light up; only real dose steps do
      let e = log2(1.0 + fsamp(w + vec2f(px * 1.5, 0.0)).y) - log2(1.0 + fsamp(w - vec2f(px * 1.5, 0.0)).y);
      let e2 = log2(1.0 + fsamp(w + vec2f(0.0, px * 1.5)).y) - log2(1.0 + fsamp(w - vec2f(0.0, px * 1.5)).y);
      let edge = smoothstep(0.35, 0.9, abs(e) + abs(e2));
      agar += vec3f(0.30, 0.12, 0.20) * edge * 0.35;
    }
    if (glass) { agar = vec3f(0.16, 0.22, 0.28) + vec3f(0.2, 0.3, 0.4) * pow(vnoise(w * vec2f(0.05, 0.4) + vec2f(0.0, v.time * 0.2)), 3.0); }
    if (v.look == 1.0) {
      // fluorescence: black field, the drug only a faint blue haze
      agar = vec3f(0.003, 0.004, 0.008) + vec3f(0.01, 0.02, 0.06) * lv * f32(v.showField);
      if (glass) { agar = vec3f(0.03, 0.05, 0.08); }
    } else if (v.look == 2.0) {
      // bright-field: cream agar, darker where eaten, rose where the drug is
      agar = vec3f(0.80, 0.74, 0.60) * (0.88 + 0.12 * clamp(s.x, 0.0, 1.0));
      if (v.showField == 1u) { agar = mix(agar, vec3f(0.86, 0.62, 0.66), smoothstep(0.0, 0.05, lv) * (0.25 + 0.45 * lv)); }
      agar *= 0.97 + 0.06 * vnoise(w * 0.08);
      if (glass) { agar = vec3f(0.92, 0.95, 0.97); }
    } else if (v.look == 4.0) {
      agar = vec3f(0.01) + vec3f(0.015) * lv * f32(v.showField);
    }
    // fine agar grain
    let gr = fract(sin(dot(floor(w * 2.0), vec2f(12.9898, 78.233))) * 43758.5453);
    agar += (gr - 0.5) * select(0.006, 0.025, v.look == 2.0);
    // rim light
    let rim = smoothstep(-px * 2.0, 0.0, sd) * 0.6 + exp(sd / 3.0) * 0.08;
    col = agar + vec3f(0.35, 0.55, 0.7) * rim * select(0.5, 0.15, v.look == 1.0 || v.look == 2.0);
  } else {
    col += vec3f(0.25, 0.4, 0.5) * smoothstep(px * 1.5, 0.0, sd) * 0.4;
  }
  return vec4f(col, 1.0);
}
`;

export const CELLS = VIEW + /* wgsl */`
struct Cell { pos: vec2f, ang: f32, len: f32, info: u32, lin: u32, fit: f32, grow: f32 };
@group(0) @binding(1) var<storage, read> cells: array<Cell>;
@group(0) @binding(2) var<storage, read> hi: array<u32>;

struct O {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) @interpolate(flat) h: f32,
  @location(2) @interpolate(flat) col: vec3f,
  @location(3) @interpolate(flat) pxw: f32,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> O {
  var o: O;
  let c = cells[ii];
  if (((c.info >> 8u) & 0xffu) == 0u) { o.pos = vec4f(9.0, 9.0, 9.0, 1.0); return o; }
  let corner = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[vi];
  let px = 1.0 / v.scale;
  let pad = max(px * 1.0, 0.0);
  let h = c.len * 0.5;
  let ext = vec2f(h + 0.5 + pad, 0.5 + pad);
  let l = corner * ext;
  let ax = vec2f(cos(c.ang), sin(c.ang));
  let w = c.pos + ax * l.x + vec2f(-ax.y, ax.x) * l.y;
  o.pos = toClip(w);
  o.local = l;
  o.h = h;
  o.pxw = px;
  let res = f32(c.info & 0xffu);
  var base = resColor(res);
  if (v.mode == 1u) {
    let hh = f32((c.lin * 2654435761u) >> 8u) / 16777216.0;
    base = hsv(hh, 0.65, 1.0);
  } else if (v.mode == 2u) {
    base = mix(vec3f(0.25, 0.3, 0.9), vec3f(1.0, 0.95, 0.6), clamp(c.grow, 0.0, 1.0));
  }
  // growing cells glow; starving interior dims
  // growing cells blaze (HDR -> bloom); the starving interior settles to a dim glow
  let gro = smoothstep(0.02, 0.7, c.grow);
  var col = mix(vec3f(dot(base, vec3f(0.33))), base, 0.7 + 0.3 * gro) * (mix(0.27, 0.42, smoothstep(3.0, 0.9, v.scale)) + 0.5 * gro + 1.6 * gro * gro);
  if (v.mode == 1u) { col = base * (0.32 + 0.4 * gro + 1.3 * gro * gro); }
  if (v.hiLin != 0u) {
    let inClade = c.lin < 8192u && ((hi[c.lin >> 5u] >> (c.lin & 31u)) & 1u) == 1u;
    if (c.lin == v.hiLin) { col = max(base * 1.7, col * 2.2); }
    else if (inClade) { col = max(base * 1.0, col * 1.6); }
    else { col *= 0.12; }
  }
  if (v.look == 1.0) {
    // fluorescent proteins: saturated, self-lit
    let sat = base * base;
    col = sat * (0.35 + 0.6 * gro + 2.2 * gro * gro) * 1.4;
  } else if (v.look == 2.0) {
    // Gram stain under a bright-field microscope: dark violet rods, tinted by resistance
    col = mix(vec3f(0.28, 0.10, 0.40), base * 0.45, 0.35) * (0.9 - 0.25 * gro);
  } else if (v.look == 4.0) {
    col = vec3f(0.18 + 0.5 * gro + 0.9 * gro * gro);
  }
  if (((c.info >> 8u) & 0xffu) == 3u) {
    // dying cell: hot flash fading to ember
    let k = clamp(c.grow, 0.0, 1.0);
    col = mix(vec3f(0.35, 0.04, 0.06), vec3f(2.4, 0.55, 0.45), k * k) * k;
    if (v.look == 2.0) { col = mix(vec3f(0.55, 0.42, 0.30), vec3f(0.5, 0.08, 0.06), k); }
  }
  o.col = col;
  return o;
}
@fragment fn fs(i: O) -> @location(0) vec4f {
  if (v.lensOn > 0.5 && distance(i.pos.xy, v.origin) > v.lensR) { discard; }
  let qx = max(abs(i.local.x) - i.h, 0.0);
  let d = length(vec2f(qx, i.local.y)) - 0.5;
  let aa = max(i.pxw, 0.02);
  let a = clamp(0.5 - d / aa, 0.0, 1.0);
  if (a <= 0.0) { discard; }
  // fake 3d: brighter along the spine
  let rim = clamp(1.0 - length(vec2f(qx, i.local.y)) / 0.5, 0.0, 1.0);
  let shade = mix(0.55, 1.15, sqrt(rim));
  // when zoomed out cells are sub-pixel; keep them luminous
  let far = smoothstep(2.5, 0.6, 1.0 / i.pxw);
  let alpha = a * mix(1.0, 0.85, far);
  let c = i.col * mix(shade, 1.0, far);
  return vec4f(c * alpha, alpha);
}
`;

export const POST = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> pu: vec4f;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;
// composite only: up to 6 shockwaves {x, y (uv), age 0..1, radius (uv of height)} + colours
struct Waves { pos: array<vec4f, 6>, col: array<vec4f, 6>, aspect: vec4f };
@group(0) @binding(4) var<uniform> wv: Waves;

struct O { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> O {
  var o: O;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
fn pre(c: vec3f) -> vec3f {
  let l = max(c.r, max(c.g, c.b));
  let k = max(l - 0.55, 0.0);
  return c * (k * k / (k + 0.25)) / max(l, 1e-4);
}
fn tap(uv: vec2f) -> vec3f {
  let c = textureSampleLevel(src, smp, uv, 0.0).rgb;
  if (pu.z > 0.5) { return pre(c); }
  return c;
}
@fragment fn down(i: O) -> @location(0) vec4f {
  let h = pu.xy;
  var s = tap(i.uv) * 4.0;
  s += tap(i.uv - h) + tap(i.uv + h) + tap(i.uv + vec2f(h.x, -h.y)) + tap(i.uv - vec2f(h.x, -h.y));
  return vec4f(s / 8.0, 1.0);
}
@fragment fn up(i: O) -> @location(0) vec4f {
  let h = pu.xy;
  var s = tap(i.uv + vec2f(-h.x * 2.0, 0.0)) + tap(i.uv + vec2f(h.x * 2.0, 0.0));
  s += tap(i.uv + vec2f(0.0, h.y * 2.0)) + tap(i.uv + vec2f(0.0, -h.y * 2.0));
  s += (tap(i.uv + vec2f(-h.x, h.y)) + tap(i.uv + vec2f(h.x, h.y)) + tap(i.uv + vec2f(h.x, -h.y)) + tap(i.uv + vec2f(-h.x, -h.y))) * 2.0;
  return vec4f(s / 12.0, 1.0);
}
fn hgt(uv: vec2f) -> f32 {
  let w = vec3f(0.3, 0.5, 0.2);
  let px = 1.0 / vec2f(textureDimensions(src));
  var h = dot(textureSampleLevel(src, smp, uv, 0.0).rgb, w) * 2.0;
  h += dot(textureSampleLevel(src, smp, uv + px * vec2f(1.5, 0.5), 0.0).rgb, w);
  h += dot(textureSampleLevel(src, smp, uv - px * vec2f(1.5, 0.5), 0.0).rgb, w);
  h += dot(textureSampleLevel(src, smp, uv + px * vec2f(-0.5, 1.5), 0.0).rgb, w);
  h += dot(textureSampleLevel(src, smp, uv - px * vec2f(-0.5, 1.5), 0.0).rgb, w);
  h += dot(textureSampleLevel(bloomTex, smp, uv, 0.0).rgb, w) * 3.0;
  return sqrt(max(h, 0.0) / 9.0);
}
fn inferno(t: f32) -> vec3f {
  let c0 = vec3f(0.0002, 0.0016, -0.0194); let c1 = vec3f(0.1065, 0.5639, 3.9327);
  let c2 = vec3f(11.6024, -3.9728, -15.9423); let c3 = vec3f(-41.7039, 17.4363, 44.3541);
  let c4 = vec3f(77.1629, -33.4023, -81.8073); let c5 = vec3f(-71.3194, 32.6260, 73.2095);
  let c6 = vec3f(25.1311, -12.2426, -23.0703);
  let x = clamp(t, 0.0, 1.0);
  return max(c0 + x * (c1 + x * (c2 + x * (c3 + x * (c4 + x * (c5 + x * c6))))), vec3f(0.0));
}
// motion: glow only where brightness changed since the last frame, with fading trails.
// alpha carries last frame's brightness so the next frame can compare.
@fragment fn trail(i: O) -> @location(0) vec4f {
  let now = textureSampleLevel(src, smp, i.uv, 0.0).rgb;
  let old = textureSampleLevel(bloomTex, smp, i.uv, 0.0);
  let l = dot(now, vec3f(0.3, 0.5, 0.2));
  let m = select(clamp((abs(l - old.a) - 0.015) * 7.0, 0.0, 1.0), 0.0, pu.y > 0.5);
  let mot = max(now * m * 1.7, old.rgb * pu.x);
  return vec4f(mot, l);
}
@fragment fn composite(i: O) -> @location(0) vec4f {
  // shockwaves: a ring that bends the image like a lens and glows in the new mutant's colour
  var uv = i.uv;
  var ring = vec3f(0.0);
  let asp = vec2f(wv.aspect.x, 1.0);
  for (var k = 0; k < 6; k++) {
    let w = wv.pos[k];
    if (w.z <= 0.0 || w.z >= 1.0) { continue; }
    let d = (i.uv - w.xy) * asp;
    let r = length(d);
    let R = w.w * (1.0 - pow(1.0 - w.z, 3.0));
    let width = 0.012 + 0.03 * w.z;
    let x = (r - R) / width;
    let band = exp(-x * x);
    let fade = 1.0 - w.z;
    uv -= normalize(d + 1e-6) / asp * band * 0.012 * fade;
    ring += wv.col[k].rgb * band * fade * fade * 1.1 + wv.col[k].rgb * exp(-r / max(R, 1e-3) * 3.0) * fade * fade * fade * 0.25;
  }
  // a whisper of chromatic fringing toward the corners
  let cd = (uv - 0.5) * wv.aspect.y * select(1.0, 0.0, pu.z == 2.0);
  let c = vec3f(textureSampleLevel(src, smp, uv + cd * 0.004, 0.0).r, textureSampleLevel(src, smp, uv, 0.0).g, textureSampleLevel(src, smp, uv - cd * 0.004, 0.0).b);
  let b = textureSampleLevel(bloomTex, smp, uv, 0.0).rgb;
  let look = pu.z;
  var col = c + b * pu.x + ring;
  if (look == 5.0) { col = c * 1.2 + b * 0.18 + ring; }
  if (look == 3.0) {
    // relief: treat brightness as height, light it from the top-left
    let px = 1.0 / vec2f(textureDimensions(src));
    let e = px * 2.5;
    let hx = hgt(uv + vec2f(e.x, 0.0)) - hgt(uv - vec2f(e.x, 0.0));
    let hy = hgt(uv + vec2f(0.0, e.y)) - hgt(uv - vec2f(0.0, e.y));
    let n = normalize(vec3f(-hx * 22.0, -hy * 22.0, 1.0));
    let L = normalize(vec3f(-0.55, -0.6, 0.6));
    let dif = max(dot(n, L), 0.0);
    let spec = pow(max(dot(reflect(-L, n), vec3f(0.0, 0.0, 1.0)), 0.0), 24.0);
    col = col * (0.2 + 1.25 * dif) + vec3f(0.9, 0.95, 1.0) * spec * 0.6 + b * 0.2;
  } else if (look == 4.0) {
    // thermal camera: brightness + glow mapped onto an inferno-style ramp
    let lum = dot(c + b * 2.0, vec3f(0.3, 0.5, 0.2));
    col = inferno(1.0 - exp(-lum * 2.6)) * 1.1 + ring;
  }
  // gentle filmic shoulder
  if (look != 2.0) { col = col / (1.0 + col * 0.18) * 1.12; }
  let d = distance(i.uv, vec2f(0.5));
  if (look == 1.0) {
    // round eyepiece of a fluorescence microscope
    let q = (i.uv - 0.5) * vec2f(wv.aspect.x, 1.0);
    let rr = length(q) / (0.5 * max(wv.aspect.x, 1.0) * 0.98);
    col *= smoothstep(1.0, 0.94, rr);
    col += vec3f(0.15, 0.35, 0.5) * exp(-pow((rr - 0.985) * 60.0, 2.0)) * 0.5;
  } else if (look == 2.0) {
    col *= 1.0 - smoothstep(0.5, 1.0, d) * 0.35;
  } else {
    col *= 1.0 - smoothstep(0.45, 0.95, d) * 0.55;
  }
  let n = fract(sin(dot(i.pos.xy + pu.y * 61.0, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += n * 0.012;
  return vec4f(max(col, vec3f(0.0)), 1.0);
}
`;
