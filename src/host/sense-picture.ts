/**
 * The picture of a signal a person or a multimodal critic looks at (Session.sense): the waveform on top, a
 * log-frequency spectrogram below (audio), seconds marked along the bottom and 100 Hz / 1 kHz / 10 kHz along the
 * side, a fixed 80 dBFS span with explicit display gain. Text is drawn with a 3×5 pixel font (digits, k, H, z, s).
 */
import { spectrogram } from '../core/features.ts'
import { encodePng } from './png.ts'

const W = 800, WAVE = 90, SPEC = 300, AXIS = 14, H_AUDIO = WAVE + SPEC + AXIS, H_CTRL = WAVE * 2 + AXIS
const GLYPHS: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111', '4': '101101111001001',
  '5': '111100111001111', '6': '111100111101111', '7': '111001010010010', '8': '111101111101111', '9': '111101111001111',
  'e': '000111111100111', '+': '000010111010000', '.': '000000000000010', 'k': '100101110101101', 'H': '101101111101101', 'z': '000111010100111', 's': '000011010001110', '-': '000000111000000',
}
// a perceptual dark-to-bright scale (sampled from a magma-like ramp)
const RAMP = [[0, 0, 4], [28, 16, 68], [79, 18, 123], [129, 37, 129], [181, 54, 122], [229, 80, 100], [251, 135, 97], [254, 194, 135], [252, 253, 191]]
function colour(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x)), f = x - i
  return [0, 1, 2].map(j => Math.round(RAMP[i]![j]! + (RAMP[i + 1]![j]! - RAMP[i]![j]!) * f)) as [number, number, number]
}

export function sensePicture(v: Float64Array, rate: number, a: number, n: number, audio: boolean, gainDb = 0): { png: Uint8Array; lo_hz: number; hi_hz: number } {
  if (!Number.isFinite(gainDb) || gainDb < -60 || gainDb > 120) throw new RangeError('invalid display gain')
  const H = audio ? H_AUDIO : H_CTRL, px = new Uint8Array(W * H * 3).fill(12)
  const set = (x: number, y: number, c: [number, number, number]) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2] }
  const text = (s: string, x: number, y: number, c: [number, number, number]) => { for (const ch of s) { const g = GLYPHS[ch]; if (g) for (let k = 0; k < 15; k++) if (g[k] === '1') set(x + (k % 3), y + Math.floor(k / 3), c); x += 4 } }
  // waveform: min/max per column, scaled to the larger of the peak and 1e-6 (the scale is written top-left)
  const waveH = audio ? WAVE : WAVE * 2
  let pk = 0, lo = Infinity, hi = -Infinity
  for (let i = a; i < a + n; i++) { const x = v[i]!; pk = Math.max(pk, Math.abs(x)); lo = Math.min(lo, x); hi = Math.max(hi, x) }
  const sym = audio, top = sym ? Math.max(pk, 1e-6) : hi, bot = sym ? -Math.max(pk, 1e-6) : lo === hi ? lo - 1 : lo
  const yOf = (x: number) => Math.round((1 - (x - bot) / ((top - bot) || 1)) * (waveH - 3)) + 1
  for (let x = 0; x < W; x++) {
    const i0 = a + Math.floor((x / W) * n), i1 = Math.max(i0 + 1, a + Math.floor(((x + 1) / W) * n))
    let mn = Infinity, mx = -Infinity; for (let i = i0; i < i1; i++) { mn = Math.min(mn, v[i]!); mx = Math.max(mx, v[i]!) }
    for (let y = yOf(mx); y <= yOf(mn); y++) set(x, y, [140, 200, 255])
  }
  if (sym) for (let x = 0; x < W; x += 2) set(x, yOf(0), [60, 60, 60])
  const label = (sym ? pk : top).toPrecision(2)
  for (let y = 0; y < 9; y++) for (let x = 0; x < label.length * 4 + 3; x++) set(x, y, [12, 12, 12])
  text(label, 2, 2, [230, 230, 230])
  let lo_hz = 0, hi_hz = 0
  if (audio) {
    const sp = spectrogram(v, rate, a, n, W, SPEC)
    lo_hz = sp.lo_hz; hi_hz = sp.hi_hz
    for (let y = 0; y < SPEC; y++) for (let x = 0; x < W; x++) set(x, WAVE + y, colour((sp.db[y * W + x]! + gainDb + 80) / 80))
    for (const [f, label] of [[100, '100Hz'], [1000, '1kHz'], [10000, '10kHz']] as const) {
      if (f >= hi_hz) continue
      const y = WAVE + Math.round((1 - Math.log(f / lo_hz) / Math.log(hi_hz / lo_hz)) * SPEC)
      for (let x = 0; x < W; x += 3) set(x, y, [120, 120, 120])
      text(label, 2, y - 6, [230, 230, 230])
    }
  }
  // seconds along the bottom
  const t0 = a / rate, t1 = (a + n) / rate, span = t1 - t0
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60].find(s => span / s <= 10) ?? 60
  for (let t = Math.ceil(t0 / step - 1e-9) * step; t <= t1 + 1e-9; t += step) {
    const x = Math.round(((t - t0) / span) * (W - 1))
    for (let y = 0; y < H - AXIS; y += 4) set(x, y, [90, 90, 90])
    text(`${+t.toFixed(2)}s`, Math.min(W - 24, x + 2), H - AXIS + 4, [230, 230, 230])
  }
  return { png: encodePng(W, H, px), lo_hz, hi_hz }
}
