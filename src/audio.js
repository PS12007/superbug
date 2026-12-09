// Tiny synthesized soundscape (WebAudio, no assets).
export class Sound {
  constructor() {
    this.on = (localStorage.getItem('superbug.sound') ?? '1') === '1';
    this.ctx = null;
  }

  // must be called from a user gesture
  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const c = this.ctx = new AC();
    this.master = c.createGain(); this.master.gain.value = this.on ? 0.5 : 0;
    const comp = c.createDynamicsCompressor();
    this.master.connect(comp); comp.connect(c.destination);

    // reverb-ish tail: feedback delay
    this.verb = c.createGain(); this.verb.gain.value = 0.35;
    const d = c.createDelay(1); d.delayTime.value = 0.23;
    const fb = c.createGain(); fb.gain.value = 0.42;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
    this.verb.connect(d); d.connect(lp); lp.connect(fb); fb.connect(d); lp.connect(this.master);

    // ambient: two detuned low sines + filtered noise, swelling with colony growth
    this.amb = c.createGain(); this.amb.gain.value = 0.0; this.amb.connect(this.master);
    for (const f of [55, 82.4, 110.3]) {
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const g = c.createGain(); g.gain.value = f === 55 ? 0.35 : 0.14;
      const lfo = c.createOscillator(); lfo.frequency.value = 0.07 + f / 3000;
      const lg = c.createGain(); lg.gain.value = 0.08; lfo.connect(lg); lg.connect(g.gain); lfo.start();
      o.connect(g); g.connect(this.amb); o.start();
    }
    const n = c.createBufferSource();
    const buf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const ch = buf.getChannelData(0); let b = 0;
    for (let i = 0; i < ch.length; i++) { b = 0.985 * b + 0.015 * (Math.random() * 2 - 1); ch[i] = b * 6; }
    n.buffer = buf; n.loop = true;
    this.nf = c.createBiquadFilter(); this.nf.type = 'bandpass'; this.nf.frequency.value = 400; this.nf.Q.value = 0.7;
    const ng = c.createGain(); ng.gain.value = 0.25;
    n.connect(this.nf); this.nf.connect(ng); ng.connect(this.amb); n.start();
  }

  setOn(on) {
    this.on = on;
    localStorage.setItem('superbug.sound', on ? '1' : '0');
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.1);
  }

  // activity 0..1 (share of cells growing), running: sim not paused
  ambient(activity, running) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.amb.gain.setTargetAtTime(running ? 0.08 + 0.25 * activity : 0.03, t, 0.8);
    this.nf.frequency.setTargetAtTime(250 + 1400 * activity, t, 0.8);
  }

  // soft bell; level picks the pitch (higher resistance, higher note)
  bell(level = 1) {
    if (!this.ctx || !this.on) return;
    const c = this.ctx, t = c.currentTime;
    const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19];
    const f0 = 392 * Math.pow(2, scale[Math.min(level, 8)] / 12);
    for (const [mult, amp] of [[1, 0.22], [2.01, 0.07], [3.98, 0.03]]) {
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = f0 * mult;
      const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
      o.connect(g); g.connect(this.master); g.connect(this.verb); o.start(t); o.stop(t + 2.3);
    }
  }

  // breakthrough: low swell + chord
  swell() {
    if (!this.ctx || !this.on) return;
    const c = this.ctx, t = c.currentTime;
    for (const f of [98, 146.8, 196, 293.7]) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(200, t); lp.frequency.exponentialRampToValueAtTime(1800, t + 1.2); lp.frequency.exponentialRampToValueAtTime(300, t + 3.5);
      const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.9); g.gain.exponentialRampToValueAtTime(0.0001, t + 4);
      o.connect(lp); lp.connect(g); g.connect(this.master); g.connect(this.verb); o.start(t); o.stop(t + 4.1);
    }
  }
}
