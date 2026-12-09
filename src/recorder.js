// Records the plate (WebGPU canvas + label overlay + a caption) to a video file.
export class Recorder {
  constructor(gl, overlay) {
    this.gl = gl; this.overlay = overlay;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.active = false;
  }

  start(maxSeconds = 30, onStop) {
    const w = this.gl.width, h = this.gl.height;
    const s = Math.min(1, 1920 / w);
    this.canvas.width = Math.round(w * s / 2) * 2; this.canvas.height = Math.round(h * s / 2) * 2;
    const types = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    this.mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!this.mime) return false;
    const stream = this.canvas.captureStream(60);
    this.rec = new MediaRecorder(stream, { mimeType: this.mime, videoBitsPerSecond: 16e6 });
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.onstop = () => {
      const blob = new Blob(this.chunks, { type: this.mime });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `superbug-${Date.now()}.${this.mime.includes('mp4') ? 'mp4' : 'webm'}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      onStop?.();
    };
    this.rec.start(250);
    this.active = true;
    this.t0 = performance.now();
    this.max = maxSeconds * 1000;
    return true;
  }

  stop() { if (this.active) { this.active = false; this.rec.stop(); } }
  get elapsed() { return (performance.now() - this.t0) / 1000; }

  // call right after the WebGPU frame was rendered
  frame(caption) {
    if (!this.active) return;
    if (performance.now() - this.t0 > this.max) { this.stop(); return; }
    const c = this.ctx, w = this.canvas.width, h = this.canvas.height;
    c.drawImage(this.gl, 0, 0, w, h);
    c.drawImage(this.overlay, 0, 0, w, h);
    drawCaption(c, w, h, caption);
  }

  // single still frame -> PNG
  snapshot(caption, crop) {
    const cv = document.createElement('canvas');
    const [sx, sy, sw, sh] = crop || [0, 0, this.gl.width, this.gl.height];
    cv.width = Math.round(sw); cv.height = Math.round(sh);
    const c = cv.getContext('2d');
    c.fillStyle = '#05070a'; c.fillRect(0, 0, cv.width, cv.height);
    c.drawImage(this.gl, sx, sy, sw, sh, 0, 0, sw, sh); c.drawImage(this.overlay, sx, sy, sw, sh, 0, 0, sw, sh);
    drawCaption(c, cv.width, cv.height, caption);
    cv.toBlob((b) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = `superbug-${Date.now()}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });
  }
}

function drawCaption(c, w, h, cap) {
  const k = h / 1080;
  c.save();
  const g = c.createLinearGradient(0, h - 200 * k, 0, h);
  g.addColorStop(0, 'rgba(5,7,10,0)'); g.addColorStop(1, 'rgba(5,7,10,.85)');
  c.fillStyle = g; c.fillRect(0, h - 200 * k, w, 200 * k);
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#dce8f2';
  c.font = `700 ${34 * k}px "Space Grotesk", sans-serif`;
  c.letterSpacing = `${10 * k}px`;
  c.fillText('SUPERBUG', 48 * k, h - 74 * k);
  c.letterSpacing = '0px';
  c.font = `400 ${19 * k}px "Space Grotesk", sans-serif`;
  c.fillStyle = '#8b9aa7';
  c.fillText(cap.sub, 48 * k, h - 44 * k);
  c.textAlign = 'right';
  c.font = `700 ${54 * k}px "JetBrains Mono", monospace`;
  c.fillStyle = cap.color;
  c.fillText(cap.big, w - 48 * k, h - 64 * k);
  c.font = `500 ${18 * k}px "JetBrains Mono", monospace`;
  c.fillStyle = '#8b9aa7';
  c.fillText(cap.small, w - 48 * k, h - 38 * k);
  c.restore();
}
