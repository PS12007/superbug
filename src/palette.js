// Resistance colour ramp (mirrors resColor() in shaders.js)
const STOPS = [[0.80, 0.93, 1.00], [0.20, 0.95, 0.80], [0.70, 1.00, 0.25], [1.00, 0.72, 0.15], [1.00, 0.28, 0.45], [0.78, 0.35, 1.00]];
export function resRGB(r) {
  const s = Math.min(Math.max(r / 8, 0), 1) * 5;
  const i = Math.min(Math.floor(s), 4), t = s - i;
  const a = STOPS[i], b = STOPS[i + 1];
  return a.map((v, k) => Math.round((v + (b[k] - v) * t) * 255));
}
export const css = (r, a = 1) => { const [x, y, z] = resRGB(r); return `rgba(${x},${y},${z},${a})`; };
