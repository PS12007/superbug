import { BG, CELLS } from './shaders.js';

export class Renderer {
  constructor(device, ctx, format, sim) {
    this.device = device; this.ctx = ctx; this.sim = sim;
    this.vbuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.vdata = new ArrayBuffer(64);
    this.vf = new Float32Array(this.vdata); this.vu = new Uint32Array(this.vdata);

    const bgMod = device.createShaderModule({ code: BG, label: 'bg' });
    this.bgPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: bgMod, entryPoint: 'vs' },
      fragment: { module: bgMod, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const cMod = device.createShaderModule({ code: CELLS, label: 'cells' });
    this.cellPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: cMod, entryPoint: 'vs' },
      fragment: {
        module: cMod, entryPoint: 'fs',
        targets: [{ format, blend: {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        } }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.bgGroups = [0, 1].map((k) => device.createBindGroup({
      layout: this.bgPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.vbuf } },
        { binding: 1, resource: { buffer: sim.nut[k] } },
        { binding: 2, resource: { buffer: sim.drug } },
      ],
    }));
    this.cellGroup = device.createBindGroup({
      layout: this.cellPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.vbuf } },
        { binding: 1, resource: { buffer: sim.cells } },
      ],
    });
  }

  draw(view) {
    const f = this.vf, u = this.vu, s = this.sim;
    f[0] = view.cx; f[1] = view.cy; f[2] = view.w; f[3] = view.h;
    f[4] = view.scale; f[5] = view.time; u[6] = view.mode; u[7] = view.showField ? 1 : 0;
    f[8] = s.W; f[9] = s.H; u[10] = s.fW; u[11] = s.fH;
    u[12] = view.hiLin || 0; f[13] = 1; f[14] = 0; f[15] = 0;
    this.device.queue.writeBuffer(this.vbuf, 0, this.vdata);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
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
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
