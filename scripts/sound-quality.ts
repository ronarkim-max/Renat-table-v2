/**
 * Objective measures of a work's speaker output (no listening): loudness (ITU-R BS.1770 K-weighting, gated
 * integrated LUFS), sample peak and true peak (4× oversampled, dBTP), samples at or over full scale, DC offset,
 * left/right correlation, and the share of 400 ms blocks below -70 LUFS (silence). Measures, not judgements:
 * a person still listens.
 *   node scripts/sound-quality.ts <work dir> [<work dir> ...]
 */
import { Session } from '../src/host/session.ts'

/** K-weighting (BS.1770-4): the high shelf and the high pass, as biquads for any rate (bilinear, pre-warped). */
function kWeight(x: Float64Array, fs: number): Float64Array {
  const stage = (y: Float64Array, b: number[], a: number[]) => {
    const o = new Float64Array(y.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0
    for (let i = 0; i < y.length; i++) { const v = b[0]! * y[i]! + b[1]! * x1 + b[2]! * x2 - a[1]! * y1 - a[2]! * y2; x2 = x1; x1 = y[i]!; y2 = y1; y1 = v; o[i] = v }
    return o
  }
  // shelf: f0 1681.97 Hz, gain 3.99984 dB, Q 0.70717; high pass: f0 38.1355 Hz, Q 0.50033 (the standard's analog prototypes)
  const shelf = (() => {
    const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196
    const K = Math.tan((Math.PI * f0) / fs), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416)
    const a0 = 1 + K / Q + K * K
    return { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] }
  })()
  const hp = (() => {
    const f0 = 38.13547087602444, Q = 0.5003270373238773, K = Math.tan((Math.PI * f0) / fs), a0 = 1 + K / Q + K * K
    return { b: [1, -2, 1], a: [1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] }
  })()
  return stage(stage(x, shelf.b, shelf.a), hp.b, hp.a)
}

function measure(L: Float64Array, R: Float64Array, fs: number) {
  const kl = kWeight(L, fs), kr = kWeight(R, fs)
  // 400 ms blocks, 75 % overlap; absolute gate -70 LUFS, relative gate -10 LU
  const blk = Math.round(0.4 * fs), hop = Math.round(0.1 * fs), z: number[] = []
  for (let s = 0; s + blk <= L.length; s += hop) { let e = 0; for (let i = s; i < s + blk; i++) e += kl[i]! ** 2 + kr[i]! ** 2; z.push(e / blk) }
  const lufs = (m: number) => -0.691 + 10 * Math.log10(m)
  const abs = z.filter(m => lufs(m) > -70)
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)
  const rel = lufs(mean(abs)) - 10, gated = abs.filter(m => lufs(m) > rel)
  let peak = 0, over = 0, dcl = 0, dcr = 0, sl = 0, sr = 0, slr = 0
  for (let i = 0; i < L.length; i++) {
    const a = Math.abs(L[i]!), b = Math.abs(R[i]!); peak = Math.max(peak, a, b); if (a >= 1) over++; if (b >= 1) over++
    dcl += L[i]!; dcr += R[i]!; sl += L[i]! ** 2; sr += R[i]! ** 2; slr += L[i]! * R[i]!
  }
  // true peak: 4× oversampling with a windowed sinc (48 taps per phase)
  let tp = peak
  const taps = 48, ph = 4
  for (const x of [L, R]) for (let i = taps; i < x.length - taps; i++) for (let p = 1; p < ph; p++) {
    let v = 0; const f = p / ph
    for (let k = -taps / 2 + 1; k <= taps / 2; k++) { const t = k - f, w = 0.5 + 0.5 * Math.cos((Math.PI * t) / (taps / 2)); v += x[i + k]! * (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * w }
    if (Math.abs(v) > tp) tp = Math.abs(v)
  }
  const db = (v: number) => (v > 0 ? +(20 * Math.log10(v)).toFixed(2) : null)
  return {
    seconds: +(L.length / fs).toFixed(2),
    integrated_lufs: gated.length ? +lufs(mean(gated)).toFixed(2) : null,
    silent_blocks: z.length ? +(1 - abs.length / z.length).toFixed(3) : 1,
    sample_peak_dbfs: db(peak), true_peak_dbtp: db(tp), samples_at_or_over_full_scale: over,
    dc_offset: [+(dcl / L.length).toExponential(2), +(dcr / R.length).toExponential(2)],
    lr_correlation: sl > 0 && sr > 0 ? +(slr / Math.sqrt(sl * sr)).toFixed(3) : null,
  }
}

const out: Record<string, unknown> = {}
if (process.argv[2] === '--self-test') {
  // BS.1770: a 1 kHz sine at -20 dBFS peak in both channels reads -20 LUFS (±0.1); its true peak is its peak
  const fs = 48000, x = Float64Array.from({ length: fs * 3 }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / fs))
  const m = measure(x, x, fs)
  console.log(JSON.stringify(m)); process.exit(Math.abs(m.integrated_lufs! + 20) < 0.1 && Math.abs(m.true_peak_dbtp! + 20) < 0.05 ? 0 : 1)
}
for (const dir of process.argv.slice(2)) {
  const s = Session.open(dir)
  try { const a = await s.audio(); out[dir] = measure(a.left, a.right, a.rate) } catch (e) { out[dir] = { error: (e as Error).message } } finally { s.close() }
}
console.log(JSON.stringify(out, null, 1))
