import { SIM, BIN, CAP, FIELD, MISC_HDR, EV_CAP, LIN_CAP, M } from './shaders.js';

export const DEFAULTS = {
  dt: 0.05, mu: 0.0015, growth: 1.0, swim: 6.0, cost: 0.10, kN: 0.15,
  diff: 0.2, yieldK: 0.4, kill: 2.0, divLen: 3.4, chemo: 0.85, tumble: 1.2, dDiff: 0, killCap: 6,
};

// MEGA-plate band levels (multiples of the wild-type MIC), outside -> centre -> outside
export const MEGA_BANDS = [0, 1, 10, 100, 1000, 100, 10, 1, 0];

export class Sim {
  constructor(device, { W = 1600, H = 400, maxCells = 1 << 19 } = {}) {
    this.device = device;
    this.W = W; this.H = H; this.maxCells = maxCells;
    this.binsX = Math.ceil(W / BIN); this.binsY = Math.ceil(H / BIN);
    this.fW = Math.ceil(W / FIELD); this.fH = Math.ceil(H / FIELD);
    this.nb = this.binsX * this.binsY; this.nf = this.fW * this.fH;
    this.params = { ...DEFAULTS };
    this.seed = (Math.random() * 2 ** 32) >>> 0;
    this.parity = 0;
    this.steps = 0;
    this.stats = null;
    this.pendingRead = false;
    this.ops = [];

    const S = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC;
    const mk = (size, usage, label) => device.createBuffer({ size, usage, label });
    this.pbuf = mk(128, GPUBufferUsage.UNIFORM | CD, 'params');
    this.cells = mk(maxCells * 32, S | CD | CS, 'cells');
    this.disp = mk(maxCells * 16, S, 'disp');
    this.grid = mk((this.nb * (CAP + 1) + this.nf) * 4, S | CD, 'grid');
    this.nut = [mk(this.nf * 4, S | CD, 'nutA'), mk(this.nf * 4, S | CD, 'nutB')];
    this.drug = mk(this.nf * 4, S | CD | CS, 'drug');
    this.linPopOff = MISC_HDR + maxCells + EV_CAP * 4;
    this.miscWords = this.linPopOff + LIN_CAP;
    this.misc = mk(this.miscWords * 4, S | CD | CS, 'misc');
    this.staging = mk((MISC_HDR + LIN_CAP) * 4, GPUBufferUsage.MAP_READ | CD, 'staging');

    const entries = [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }];
    for (let b = 1; b <= 7; b++) entries.push({ binding: b, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } });
    this.layout = device.createBindGroupLayout({ entries });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    const mod = device.createShaderModule({ code: SIM, label: 'sim' });
    this.mod = mod;
    const pipe = (entryPoint) => device.createComputePipeline({ layout: pl, compute: { module: mod, entryPoint } });
    this.p = {};
    for (const e of ['clearBins', 'binCells', 'forces', 'life', 'divide', 'fixup', 'field', 'brushField', 'brushCells', 'spawn', 'spawnLineage']) this.p[e] = pipe(e);

    this.bg = [0, 1].map((k) => device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.pbuf } },
        { binding: 1, resource: { buffer: this.cells } },
        { binding: 2, resource: { buffer: this.disp } },
        { binding: 3, resource: { buffer: this.grid } },
        { binding: 4, resource: { buffer: this.nut[k] } },
        { binding: 5, resource: { buffer: this.nut[1 - k] } },
        { binding: 6, resource: { buffer: this.drug } },
        { binding: 7, resource: { buffer: this.misc } },
      ],
    }));
    this.pdata = new ArrayBuffer(128);
    this.pf = new Float32Array(this.pdata);
    this.pu = new Uint32Array(this.pdata);
    this.drugCPU = new Float32Array(this.nf);
  }

  get nutBuffer() { return this.nut[this.parity]; }

  writeParams(brush = {}) {
    const f = this.pf, u = this.pu, q = this.params;
    f[0] = this.W; f[1] = this.H; f[2] = q.dt; u[3] = this.seed;
    u[4] = this.binsX; u[5] = this.binsY; u[6] = this.fW; u[7] = this.fH;
    u[8] = this.maxCells; f[9] = q.mu; f[10] = q.growth; f[11] = q.swim;
    f[12] = q.cost; f[13] = q.kN; f[14] = q.diff; f[15] = q.yieldK;
    f[16] = brush.x ?? 0; f[17] = brush.y ?? 0; f[18] = brush.r ?? 0; u[19] = brush.mode ?? 0;
    f[20] = brush.amt ?? 0; u[21] = brush.n ?? 0; u[22] = brush.res ?? 0; f[23] = q.kill;
    f[24] = q.divLen; f[25] = q.chemo; f[26] = q.tumble; f[27] = q.dDiff;
    f[28] = q.killCap;
    this.device.queue.writeBuffer(this.pbuf, 0, this.pdata);
  }

  // ---- setup ----
  reset({ drug = null, food = 1 } = {}) {
    const q = this.device.queue;
    const enc = this.device.createCommandEncoder();
    enc.clearBuffer(this.cells); enc.clearBuffer(this.misc); enc.clearBuffer(this.grid);
    q.submit([enc.finish()]);
    const lin0 = new Uint32Array([1]);
    q.writeBuffer(this.misc, M.LIN * 4, lin0); // lineage ids start at 1 (0 = none)
    const n = new Float32Array(this.nf).fill(food);
    q.writeBuffer(this.nut[0], 0, n); q.writeBuffer(this.nut[1], 0, n);
    this.drugCPU = drug || new Float32Array(this.nf);
    q.writeBuffer(this.drug, 0, this.drugCPU);
    this.parity = 0; this.steps = 0; this.stats = null; this.ops = [];
    this.gen = (this.gen || 0) + 1;
    this.seed = (Math.random() * 2 ** 32) >>> 0;
  }

  // drug field from a function of world (x, y) -> level
  drugFrom(fn) {
    const d = new Float32Array(this.nf);
    for (let y = 0; y < this.fH; y++) for (let x = 0; x < this.fW; x++) d[y * this.fW + x] = fn((x + 0.5) * FIELD, (y + 0.5) * FIELD);
    return d;
  }

  queue(op) { this.ops.push(op); }

  // ---- per frame ----
  frame(steps) {
    const dev = this.device;
    const op = this.ops.shift();
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    this.writeParams(op || {});
    const enc = dev.createCommandEncoder();
    const pass = enc.beginComputePass();
    const wg = (n, s = 256) => Math.ceil(n / s);
    if (op) {
      pass.setBindGroup(0, this.bg[this.parity]);
      if (op.mode === 1 || op.mode === 2 || op.mode === 3) {
        pass.setPipeline(this.p.brushField); pass.dispatchWorkgroups(wg(this.fW, 16), wg(this.fH, 16));
      } else if (op.mode === 4) {
        pass.setPipeline(this.p.brushCells); pass.dispatchWorkgroups(wg(this.maxCells));
      } else if (op.mode === 5) {
        pass.setPipeline(this.p.spawnLineage); pass.dispatchWorkgroups(1);
        pass.setPipeline(this.p.spawn); pass.dispatchWorkgroups(wg(op.n, 64));
      }
      pass.setPipeline(this.p.fixup); pass.dispatchWorkgroups(1);
    }
    for (let s = 0; s < steps; s++) {
      pass.setBindGroup(0, this.bg[this.parity]);
      pass.setPipeline(this.p.clearBins); pass.dispatchWorkgroups(wg(Math.max(this.nb, LIN_CAP)));
      pass.setPipeline(this.p.binCells); pass.dispatchWorkgroups(wg(this.maxCells));
      pass.setPipeline(this.p.forces); pass.dispatchWorkgroups(wg(this.maxCells, 128));
      pass.setPipeline(this.p.life); pass.dispatchWorkgroups(wg(this.maxCells));
      pass.setPipeline(this.p.divide); pass.dispatchWorkgroups(wg(this.maxCells));
      pass.setPipeline(this.p.fixup); pass.dispatchWorkgroups(1);
      pass.setPipeline(this.p.field); pass.dispatchWorkgroups(wg(this.fW, 16), wg(this.fH, 16));
      this.parity ^= 1;
    }
    pass.end();
    this.steps += steps;
    let read = false;
    if (!this.pendingRead && steps > 0) {
      enc.copyBufferToBuffer(this.misc, 0, this.staging, 0, MISC_HDR * 4);
      enc.copyBufferToBuffer(this.misc, this.linPopOff * 4, this.staging, MISC_HDR * 4, LIN_CAP * 4);
      read = true;
    }
    dev.queue.submit([enc.finish()]);
    if (read) {
      this.pendingRead = true;
      const at = this.steps, gen = this.gen;
      this.staging.mapAsync(GPUMapMode.READ).then(() => {
        const a = new Uint32Array(this.staging.getMappedRange().slice(0));
        this.staging.unmap();
        this.pendingRead = false;
        if (gen !== this.gen) return; // stale: from before a reset
        this.stats = {
          step: at,
          count: a[M.COUNT], lineages: a[M.LIN] - 1, events: a[M.EV],
          alive: a[M.ALIVE], births: a[M.BIRTH], deaths: a[M.DEATH], growing: a[M.GROWING],
          hist: Array.from(a.subarray(M.HIST, M.HIST + 32)),
          linPop: a.subarray(MISC_HDR, MISC_HDR + LIN_CAP),
          res: Array.from(a.subarray(M.RES0, M.RES0 + 16)),
          cent: Array.from({ length: 16 }, (_, r) => [0, 1].map((sd) => {
            const b = 64 + (r * 2 + sd) * 3, n = a[b];
            return n ? { n, x: a[b + 1] / n, y: a[b + 2] / n } : { n: 0 };
          })),
        };
        this.onStats?.(this.stats);
      }).catch(() => { this.pendingRead = false; });
    }
  }

  // read the lineage-birth event log [{id, parent, res, step, x, y}]
  async readEvents(from, to) {
    to = Math.min(to, EV_CAP);
    if (to <= from) return [];
    const bytes = (to - from) * 16;
    const st = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.misc, (MISC_HDR + this.maxCells + from * 4) * 4, st, 0, bytes);
    this.device.queue.submit([enc.finish()]);
    await st.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(st.getMappedRange().slice(0));
    st.destroy();
    const out = [];
    for (let k = 0; k < a.length; k += 4) out.push({ id: a[k], parent: a[k + 1], res: a[k + 2] & 255, x: (a[k + 2] >>> 8) & 4095, y: a[k + 2] >>> 20, step: a[k + 3] });
    return out;
  }

  // read one cell nearest to a world point (for the inspector) — scans a small window on the CPU
  async readCells() {
    const n = Math.min(this.stats?.count ?? this.maxCells, this.maxCells);
    if (!n) return new Float32Array(0);
    const st = this.device.createBuffer({ size: n * 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.cells, 0, st, 0, n * 32);
    this.device.queue.submit([enc.finish()]);
    await st.mapAsync(GPUMapMode.READ);
    const buf = st.getMappedRange().slice(0);
    st.destroy();
    return buf;
  }
}
