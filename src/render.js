import { BG, CELLS, POST } from './shaders.js';

const HDR = 'rgba16float';
const LEVELS = 5;

export class Renderer {
  constructor(device, ctx, format, sim) {
    this.device = device; this.ctx = ctx; this.sim = sim; this.format = format;
    this.vbuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.vbuf2 = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); // lens view
    this.vdata = new ArrayBuffer(80);
    this.vf = new Float32Array(this.vdata); this.vu = new Uint32Array(this.vdata);
    this.bloom = 0.9;

    const bgMod = device.createShaderModule({ code: BG, label: 'bg' });
    this.bgPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: bgMod, entryPoint: 'vs' },
      fragment: { module: bgMod, entryPoint: 'fs', targets: [{ format: HDR }] },
      primitive: { topology: 'triangle-list' },
    });
    const cMod = device.createShaderModule({ code: CELLS, label: 'cells' });
    const over = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    this.cellPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: cMod, entryPoint: 'vs' },
      fragment: { module: cMod, entryPoint: 'fs', targets: [{ format: HDR, blend: over }] },
      primitive: { topology: 'triangle-list' },
    });
    const bgg = (vb) => [0, 1].map((k) => device.createBindGroup({
      layout: this.bgPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: vb } },
        { binding: 1, resource: { buffer: sim.nut[k] } },
        { binding: 2, resource: { buffer: sim.drug } },
      ],
    }));
    this.bgGroups = bgg(this.vbuf);
    this.bgGroups2 = bgg(this.vbuf2);
    // bitset of highlighted lineages (a clicked lineage + all its descendants)
    this.hiBuf = device.createBuffer({ size: 1024, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const cg = (vb) => device.createBindGroup({
      layout: this.cellPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: vb } },
        { binding: 1, resource: { buffer: sim.cells } },
        { binding: 2, resource: { buffer: this.hiBuf } },
      ],
    });
    this.cellGroup = cg(this.vbuf);
    this.cellGroup2 = cg(this.vbuf2);

    // ---- bloom (dual-filter down/up chain) + composite ----
    const pMod = device.createShaderModule({ code: POST, label: 'post' });
    this.postLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      ],
    });
    // the composite pass also reads the shockwave uniform
    this.compLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.waveBuf = device.createBuffer({ size: 208, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.waveData = new Float32Array(52);
    const pl = device.createPipelineLayout({ bindGroupLayouts: [this.postLayout] });
    const plC = device.createPipelineLayout({ bindGroupLayouts: [this.compLayout] });
    const mkPost = (entryPoint, fmt, blend) => device.createRenderPipeline({
      layout: entryPoint === 'composite' ? plC : pl,
      vertex: { module: pMod, entryPoint: 'vs' },
      fragment: { module: pMod, entryPoint, targets: [{ format: fmt, blend }] },
      primitive: { topology: 'triangle-list' },
    });
    const add = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
    this.downPipe = mkPost('down', HDR);
    this.upPipe = mkPost('up', HDR, add);
    this.compPipe = mkPost('composite', format);
    this.trailPipe = mkPost('trail', HDR);
    this.trailK = 0; this.trailFresh = true;
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.compBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.size = [0, 0];
  }

  setHighlight(ids) {
    const bits = new Uint32Array(256);
    for (const id of ids) if (id < 8192) bits[id >> 5] |= 1 << (id & 31);
    this.device.queue.writeBuffer(this.hiBuf, 0, bits);
  }

  targets(w, h) {
    if (this.size[0] === w && this.size[1] === h) return;
    this.size = [w, h];
    const dev = this.device;
    this.scene?.destroy(); this.mips?.forEach((t) => t.destroy()); this.trail?.forEach((t) => t.destroy());
    const U = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.scene = dev.createTexture({ size: [w, h], format: HDR, usage: U });
    this.mips = [];
    for (let i = 1; i <= LEVELS; i++) this.mips.push(dev.createTexture({ size: [Math.max(1, w >> i), Math.max(1, h >> i)], format: HDR, usage: U }));
    const ub = (a) => { const b = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); dev.queue.writeBuffer(b, 0, new Float32Array(a)); return b; };
    const group = (src, buf, extra) => dev.createBindGroup({
      layout: this.postLayout,
      entries: [
        { binding: 0, resource: src.createView() },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: buf } },
        { binding: 3, resource: (extra || src).createView() },
      ],
    });
    this.downGroups = []; this.upGroups = [];
    for (let i = 0; i < LEVELS; i++) {
      const src = i === 0 ? this.scene : this.mips[i - 1];
      this.downGroups.push(group(src, ub([0.5 / src.width, 0.5 / src.height, i === 0 ? 1 : 0, 0])));
    }
    for (let i = LEVELS - 2; i >= 0; i--) {
      const src = this.mips[i + 1];
      this.upGroups.push({ target: this.mips[i], group: group(src, ub([0.5 / src.width, 0.5 / src.height, 0, 0])) });
    }
    const comp = (src) => dev.createBindGroup({
      layout: this.compLayout,
      entries: [
        { binding: 0, resource: src.createView() },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.compBuf } },
        { binding: 3, resource: this.mips[0].createView() },
        { binding: 4, resource: { buffer: this.waveBuf } },
      ],
    });
    this.compGroup = comp(this.scene);
    // long exposure: ping-pong memory of past frames
    this.trail = [0, 1].map(() => dev.createTexture({ size: [w, h], format: HDR, usage: U }));
    this.trailBuf = dev.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.trailGroups = [0, 1].map((k) => group(this.scene, this.trailBuf, this.trail[1 - k]));
    this.compTrail = [0, 1].map((k) => comp(this.trail[k]));
    this.trailFresh = true;
  }

  draw(view) {
    const f = this.vf, u = this.vu, s = this.sim, dev = this.device;
    this.targets(view.w, view.h);
    f[0] = view.cx; f[1] = view.cy; f[2] = view.w; f[3] = view.h;
    f[4] = view.scale; f[5] = view.time; u[6] = view.mode; u[7] = view.showField ? 1 : 0;
    f[8] = s.W; f[9] = s.H; u[10] = s.fW; u[11] = s.fH;
    u[12] = view.hiLin || 0; f[13] = view.shimmer === false ? 0 : 1; f[14] = view.rot ? 1 : 0; f[15] = 0;
    const look = view.look || 0;
    f[16] = view.w / 2; f[17] = view.h / 2; f[18] = 0; f[19] = look;
    dev.queue.writeBuffer(this.vbuf, 0, this.vdata);
    const L = view.lens;
    if (L) {
      f[0] = L.cx; f[1] = L.cy; f[4] = view.scale * L.zoom;
      f[15] = L.r; f[16] = L.x; f[17] = L.y; f[18] = 1;
      dev.queue.writeBuffer(this.vbuf2, 0, this.vdata);
    }
    const bloom = [this.bloom, 1.35, 0, 0.7, 0.9, this.bloom][look] ?? this.bloom;
    dev.queue.writeBuffer(this.compBuf, 0, new Float32Array([bloom, view.time, look, 0]));
    // shockwaves arrive in screen px; the shader wants uv + an aspect ratio
    const wd = this.waveData; wd.fill(0);
    (view.waves || []).slice(0, 6).forEach((wa, k) => {
      wd.set([wa.x / view.w, wa.y / view.h, wa.age, wa.r / view.h], k * 4);
      wd.set([...wa.col, 0], 24 + k * 4);
    });
    wd[48] = view.w / view.h; wd[49] = view.fringe ?? 1;
    dev.queue.writeBuffer(this.waveBuf, 0, wd);
    const enc = dev.createCommandEncoder();
    let pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.scene.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    pass.setPipeline(this.bgPipe);
    pass.setBindGroup(0, this.bgGroups[s.parity]);
    pass.draw(3);
    const n = Math.min(s.stats?.count ?? s.maxCells, s.maxCells);
    if (n > 0) {
      pass.setPipeline(this.cellPipe);
      pass.setBindGroup(0, this.cellGroup);
      pass.draw(6, Math.min(s.maxCells, Math.ceil(n * 1.1) + 8192));
    }
    if (L) {
      pass.setPipeline(this.bgPipe); pass.setBindGroup(0, this.bgGroups2[s.parity]); pass.draw(3);
      if (n > 0) { pass.setPipeline(this.cellPipe); pass.setBindGroup(0, this.cellGroup2); pass.draw(6, Math.min(s.maxCells, Math.ceil(n * 1.1) + 8192)); }
    }
    pass.end();
    const blit = (pipe, group, target, load = 'clear') => {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: target.createView ? target.createView() : target, loadOp: load, storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      p.setPipeline(pipe); p.setBindGroup(0, group); p.draw(3); p.end();
    };
    for (let i = 0; i < LEVELS; i++) blit(this.downPipe, this.downGroups[i], this.mips[i]);
    for (const u2 of this.upGroups) blit(this.upPipe, u2.group, u2.target, 'load');
    let cg = this.compGroup;
    if (look === 5) {
      const k = this.trailK;
      dev.queue.writeBuffer(this.trailBuf, 0, new Float32Array([this.trailFresh ? 0 : 0.93, this.trailFresh ? 1 : 0, 0, 0]));
      blit(this.trailPipe, this.trailGroups[k], this.trail[k]);
      cg = this.compTrail[k]; this.trailK ^= 1; this.trailFresh = false;
    } else this.trailFresh = true;
    blit(this.compPipe, cg, this.ctx.getCurrentTexture().createView());
    dev.queue.submit([enc.finish()]);
  }
}
