/**
 * Measured features of a rendered signal (no model, no judgement): what the sweep shows next to each
 * candidate and what the pitch button reads. Plain arithmetic on the batch render, deterministic.
 */

import { pitchCorrelations } from './pitch-correlation.ts'

/** Pitch by autocorrelation: the first strong peak (≥ 80 % of the best, avoids an octave below), parabolic refinement. */
export function pitchAt(v: Float64Array, rate: number, a: number, n: number): { hz: number; clarity: number } | null {
  a = Math.max(0, Math.min(v.length - 2, a)); n = Math.min(n, v.length - a - 1)
  const maxLag = Math.min(Math.round(rate / 20), Math.floor(n / 2)), minLag = Math.max(2, Math.round(rate / 5000))
  if (maxLag <= minLag) return null
  let mean = 0; for (let i = a; i < a + n; i++) mean += v[i]!; mean /= Math.max(1, n)
  const ac = (L: number) => { let x = 0; for (let i = a; i + L < a + n; i++) x += (v[i]! - mean) * (v[i + L]! - mean); return x / (n - L) }
  const e0 = ac(0)
  if (!(e0 > 1e-12)) return null
  // The FFT only screens candidates. Resolve borderline comparisons directly,
  // and always recompute the three interpolation values in their original order.
  let L = -1
  if (Number.isInteger(n) && Number.isInteger(a) && n * (maxLag - minLag) >= 250_000 &&
      n + maxLag <= 262144 && Number.isFinite(e0)) {
    const vals = pitchCorrelations(v, a, n, mean, maxLag)
    let best = -Infinity
    for (let i = minLag; i <= maxLag; i++) best = Math.max(best, vals[i]!)
    const tol = 1e-8 * e0
    for (let i = minLag + 1; i <= maxLag; i++) {
      const x = vals[i]!, left = vals[i - 1]!, right = vals[i + 1] ?? -Infinity
      if (x < .8 * best - tol || x < left - tol || x < right - tol) continue
      if (x > .8 * best + tol && x > left + tol && x > right + tol) L = i
      break
    }
  }
  if (L < 0) {
    const vals: number[] = []; for (let i = minLag; i <= maxLag; i++) vals.push(ac(i))
    const best = Math.max(...vals)
    let k = vals.findIndex((x, i) => x >= 0.8 * best && i > 0 && x >= vals[i - 1]! && x >= (vals[i + 1] ?? -Infinity))
    if (k < 0) { k = vals.indexOf(best); if (k <= 0 || k >= vals.length - 1) return null }
    L = minLag + k
  }
  const y0 = ac(L - 1), y1 = ac(L), y2 = L < maxLag ? ac(L + 1) : y1, d = y0 - 2 * y1 + y2
  const lag = L + (d !== 0 ? (0.5 * (y0 - y2)) / d : 0)
  return { hz: rate / lag, clarity: y1 / e0 }
}

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export function noteOf(hz: number): { note: string; cents: number } {
  const midi = 69 + 12 * Math.log2(hz / 440), near = Math.round(midi)
  return { note: `${NOTE_NAMES[((near % 12) + 12) % 12]}${Math.floor(near / 12) - 1}`, cents: 100 * (midi - near) }
}

export interface SignalFeatures {
  rms_db: number // 20·log10(rms), −Infinity for silence (sent as null in JSON)
  peak: number
  mean: number
  /** zero crossings per second / 2 (≈ frequency for a simple tone; a rough brightness for noise) */
  crossings_hz: number
  /** for audio-rate signals with a clear period */
  pitch_hz: number | null
}

/** Features over samples [a, a + n) of a signal at `rate` samples per second. */
export function signalFeatures(v: Float64Array, rate: number, a = 0, n = v.length, audio = true): SignalFeatures {
  a = Math.max(0, Math.min(v.length, a)); n = Math.max(0, Math.min(n, v.length - a))
  let s2 = 0, s1 = 0, pk = 0, zc = 0
  for (let i = a; i < a + n; i++) { const x = v[i]!; s2 += x * x; s1 += x; const ax = x < 0 ? -x : x; if (ax > pk) pk = ax }
  const mean = n ? s1 / n : 0
  for (let i = a + 1; i < a + n; i++) if ((v[i - 1]! - mean) * (v[i]! - mean) < 0) zc++
  const rms = n ? Math.sqrt(s2 / n) : 0
  // pitch on a short stretch in the middle (cost bounded: ~0.15 s)
  const m = Math.min(n, Math.round(0.15 * rate))
  const p = audio && m > 64 ? pitchAt(v, rate, a + Math.floor((n - m) / 2), m) : null
  return { rms_db: rms > 0 ? 20 * Math.log10(rms) : -Infinity, peak: pk, mean, crossings_hz: n > 1 ? (zc / 2) * (rate / n) : 0, pitch_hz: p && p.clarity > 0.5 ? p.hz : null }
}

/**
 * The strongest spectral peaks of samples [a, a + n) (Hann window, up to 8192 points, peak positions refined by
 * a parabola on the log magnitude), within 30 dB of the strongest, at least 3 bins apart, low to high. For a sound
 * whose partials are not harmonic (a bar, a bell, a struck pile) these say more than one pitch.
 */
export function partials(v: Float64Array, rate: number, a: number, n: number, count = 3): number[] {
  let N = 1; while (N * 2 <= Math.min(n, 8192)) N *= 2
  if (N < 256) return []
  const H = N >> 1, db = powerDb(v, a + Math.floor((n - N) / 2), N)
  const lo = Math.max(2, Math.ceil((20 * N) / rate))
  let top = -Infinity; for (let k = lo; k < H; k++) if (db[k]! > top) top = db[k]!
  const peaks: { k: number; db: number }[] = []
  for (let k = lo; k < H - 1; k++) if (db[k]! > db[k - 1]! && db[k]! >= db[k + 1]! && db[k]! > top - 30) peaks.push({ k, db: db[k]! })
  peaks.sort((x, y) => y.db - x.db)
  const kept: number[] = []
  for (const p of peaks) { if (kept.length >= count) break; if (kept.every(k => Math.abs(k - p.k) >= 3)) kept.push(p.k) }
  return kept.sort((x, y) => x - y).map(k => { const d = db[k - 1]! - 2 * db[k]! + db[k + 1]!; const off = d < 0 ? (0.5 * (db[k - 1]! - db[k + 1]!)) / d : 0; return ((k + off) * rate) / N })
}

/** Hann-windowed power spectrum (dB) of N samples from `st` (N a power of two): N/2 bins. */
export function powerDb(v: Float64Array, st: number, N: number): Float64Array {
  const re = new Float64Array(N), im = new Float64Array(N)
  for (let i = 0; i < N; i++) { const j = st + i; re[i] = (j >= 0 && j < v.length ? v[j]! : 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))) }
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { const t = re[i]!; re[i] = re[j]!; re[j] = t } }
  for (let len = 2; len <= N; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < N; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len >> 1; k++) {
        const u = i + k, w = u + (len >> 1), xr = re[w]! * cr - im[w]! * ci, xi = re[w]! * ci + im[w]! * cr
        re[w] = re[u]! - xr; im[w] = im[u]! - xi; re[u] = re[u]! + xr; im[u] = im[u]! + xi
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t
      }
    }
  }
  const H = N >> 1, db = new Float64Array(H)
  for (let k = 0; k < H; k++) db[k] = 10 * Math.log10(re[k]! * re[k]! + im[k]! * im[k]! + 1e-30)
  return db
}

/**
 * A spectrogram of samples [a, a + n): `cols` columns in time, `rows` rows on a log frequency axis from `lo` Hz to
 * the Nyquist frequency, values in dBFS (peak sinusoid, strongest bin per band). For a picture a person or a
 * multimodal critic can look at; the summary numbers (probe) do not replace it.
 */
export function spectrogram(v: Float64Array, rate: number, a: number, n: number, cols: number, rows: number, lo = 30): { db: Float32Array; cols: number; rows: number; lo_hz: number; hi_hz: number } {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(n) || a < 0 || n < 1 || a + n > v.length)
    throw new RangeError('invalid spectrogram interval')
  // The FFT may use padding but never context from outside the selected take.
  const selected = v.subarray(a, a + n)
  const N = rate >= 16000 ? 2048 : 256, H = N >> 1, hi = rate / 2, out = new Float32Array(cols * rows).fill(-240)
  // powerDb uses a symmetric Hann. A bin-centred, unit-peak cosine has
  // magnitude sum(window)/2 at its positive-frequency bin (excluding DC/Nyquist).
  const reference = 20 * Math.log10((N - 1) / 4)
  const edge = (r: number) => lo * Math.pow(hi / lo, r / rows)
  const bands = Array.from({ length: rows }, (_, r) => {
    const k0 = Math.max(1, Math.floor((edge(r) / hi) * H))
    return { k0, k1: Math.min(H - 1, Math.max(k0, Math.ceil((edge(r + 1) / hi) * H))) }
  })
  for (let x = 0; x < cols; x++) {
    const centre = Math.floor(((x + 0.5) / cols) * n)
    const db = powerDb(selected, centre - (N >> 1), N)
    for (let r = 0; r < rows; r++) {
      const { k0, k1 } = bands[r]!
      let m = -Infinity
      for (let k = k0; k <= k1; k++) if (db[k]! > m) m = db[k]!
      out[(rows - 1 - r) * cols + x] = Math.max(-240, m - reference)
    }
  }
  return { db: out, cols, rows, lo_hz: lo, hi_hz: hi }
}

/** min/max per bucket, for a small picture of a signal. */
export function preview(v: Float64Array, a: number, n: number, points: number): { lo: number[]; hi: number[] } {
  const lo: number[] = [], hi: number[] = []
  const pts = Math.max(1, Math.min(points, n))
  for (let b = 0; b < pts; b++) {
    const i0 = a + Math.floor((b * n) / pts), i1 = Math.max(i0 + 1, a + Math.floor(((b + 1) * n) / pts))
    let l = Infinity, h = -Infinity
    for (let i = i0; i < i1 && i < v.length; i++) { const x = v[i]!; if (x < l) l = x; if (x > h) h = x }
    lo.push(l === Infinity ? 0 : l); hi.push(h === -Infinity ? 0 : h)
  }
  return { lo, hi }
}

export interface MeshFeatures { vertices: number; faces: number; size: [number, number, number]; area: number }
/** Measured features of a mesh: counts, bounding-box size and surface area (triangles; polygons fanned). */
export function meshFeatures(m: { vertices: number[][]; faces: number[][] }): MeshFeatures {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (const p of m.vertices) for (let k = 0; k < 3; k++) { const x = p[k] ?? 0; if (x < lo[k]!) lo[k] = x; if (x > hi[k]!) hi[k] = x }
  let area = 0
  for (const f of m.faces) for (let i = 1; i + 1 < f.length; i++) {
    const a = m.vertices[f[0]!]!, b = m.vertices[f[i]!]!, c = m.vertices[f[i + 1]!]!
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!]
    area += 0.5 * Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!)
  }
  const size = (m.vertices.length ? [0, 1, 2].map(k => hi[k]! - lo[k]!) : [0, 0, 0]) as [number, number, number]
  return { vertices: m.vertices.length, faces: m.faces.length, size, area }
}
/** A small picture of a mesh: up to `max` vertices seen from a fixed angle (x, y in the picture plane). */
export function meshPreview(m: { vertices: number[][] }, max = 400): { points: [number, number][] } {
  const step = Math.max(1, Math.ceil(m.vertices.length / max)), yaw = 0.6, pitch = 0.5
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch)
  const points: [number, number][] = []
  for (let i = 0; i < m.vertices.length; i += step) {
    const [x = 0, y = 0, z = 0] = m.vertices[i]!
    const X = cy * x + sy * z, Z = -sy * x + cy * z
    points.push([X, cp * y - sp * Z])
  }
  return { points }
}
