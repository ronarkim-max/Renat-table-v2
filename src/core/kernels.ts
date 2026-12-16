/**
 * Native signal kernels — Table's own DSP / control primitives. Pure TypeScript (its one import is the math
 * module Faust programs link, itself plain data), so the very same code runs in the host (batch/offline render) and in the AudioWorklet (realtime), giving
 * one implementation and directly comparable output.
 *
 * Realtime contract: all memory is allocated in init(); process() and set() never allocate, block,
 * do I/O or call out. A kernel works at whatever rate its node runs (control or audio); `rate` is given
 * at init. Rate converters (to_audio / to_control) see both rates.
 */
import { fmathEnv } from './fmath.ts'
export interface RtKernel {
  /** allocate state for blocks of up to maxBlock output samples */
  init(params: Record<string, any>, seed: number, rate: number, maxBlock: number, inRate?: number): void
  /** live parameter change (update:"live"); must not allocate */
  set(id: string, v: any): void
  /** ins[k] is null when that input is unconnected; inN[k] = samples available on input k this block */
  process(ins: (Float64Array | null)[], inN: number[], outs: Float64Array[], n: number): void
  snapshot?(): Record<string, unknown>
  restore?(s: any): void
  reset?(): void
}

import { LAW_WASM } from './law-wasm.ts'
const TAU = 2 * Math.PI

/** PolyBLEP residual for band-limited saw/square at audio rate (cheap; exact enough for synthesis). */
export function blep(t: number, dt: number): number {
  if (t < dt) { const x = t / dt; return x + x - x * x - 1 }
  if (t > 1 - dt) { const x = (t - 1) / dt; return x * x + x + x + 1 }
  return 0
}

export class Oscillator implements RtKernel {
  p: any = {}
  phase = 0
  rate = 1
  // 0.1.3 dezipper: `amp` and `offset` go to a new value in a straight line over `smooth_s` (a ramp drawn in time
  // ranges arrives one control sample at a time: without this it is a staircase, heard as a buzz on fast swells)
  a = 0; o = 0; da = 0; dof = 0; left = 0
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.rate = rate; this.phase = p.phase; this.a = p.amp; this.o = p.offset; this.left = 0 }
  set(id: string, v: any) {
    this.p[id] = v
    if (id !== 'amp' && id !== 'offset') return
    const n = Math.max(0, Math.round(Number(this.p.smooth_s ?? 0) * this.rate))
    if (n < 1) { this.a = this.p.amp; this.o = this.p.offset; this.left = 0; return }
    this.left = n; this.da = (this.p.amp - this.a) / n; this.dof = (this.p.offset - this.o) / n
  }
  process(ins: (Float64Array | null)[], _inN: number[], outs: Float64Array[], n: number) {
    const fm = ins[0], pm = ins[1], out = outs[0]!
    const { freq, shape } = this.p
    const blepOn = this.p.bandlimit === true
    for (let i = 0; i < n; i++) {
      // phase_mod (cycles) shifts the waveform without changing the running phase: the pitch stays
      // (0.1.2; a feedback loop through freq_mod lowers the pitch, one through phase_mod does not)
      const ph = pm ? this.phase + pm[i]! : this.phase
      const x = ph - Math.floor(ph)
      const dt = Math.max(0, freq + (fm ? fm[i]! : 0)) / this.rate
      let w: number
      if (shape === 'sine') w = Math.sin(TAU * x)
      else if (shape === 'saw') w = 2 * x - 1 - (blepOn ? blep(x, dt) : 0)
      else if (shape === 'square') w = (x < 0.5 ? 1 : -1) + (blepOn ? blep(x, dt) - blep((x + 0.5) % 1, dt) : 0)
      else w = 1 - 4 * Math.abs(x - 0.5)
      if (this.left > 0) { this.left--; if (this.left === 0) { this.a = this.p.amp; this.o = this.p.offset } else { this.a += this.da; this.o += this.dof } }
      out[i] = this.o + this.a * w
      // wrap every sample: the same phase sequence whatever the block split (0.1.0 wrapped per block,
      // so a whole-timeline batch and 128-sample realtime blocks could disagree at exact integer phases)
      this.phase += dt
      if (this.phase >= 1) this.phase -= Math.floor(this.phase)
    }
  }
  snapshot() { return { phase: this.phase, a: this.a, o: this.o, da: this.da, dof: this.dof, left: this.left } }
  restore(s: any) {
    this.phase = Number(s.phase)
    // (a state captured before 0.1.3 has only the phase: the values stand where they are set)
    if (s.a === undefined) { this.a = this.p.amp; this.o = this.p.offset; this.left = 0; return }
    this.a = Number(s.a); this.o = Number(s.o); this.da = Number(s.da); this.dof = Number(s.dof); this.left = Number(s.left)
  }
  reset() { this.phase = this.p.phase; this.a = this.p.amp; this.o = this.p.offset; this.left = 0 }
}

/** Seeded noise: `smooth` (cosine-interpolated value noise at `rate` Hz) or `white` (per sample). */
export class Noise implements RtKernel {
  p: any = {}
  seed = 0
  t = 0
  rate = 1
  k = 0
  init(p: any, seed: number, rate: number) { this.p = { ...p }; this.seed = seed >>> 0; this.t = 0; this.k = 0; this.rate = rate }
  set(id: string, v: any) { this.p[id] = v }
  rand(k: number) {
    let a = (this.seed ^ Math.imul(k, 0x9e3779b1)) >>> 0
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 * 2 - 1
  }
  process(_i: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const out = outs[0]!
    if (this.p.kind === 'white') {
      for (let i = 0; i < n; i++) out[i] = this.p.amp * this.rand(this.k++)
      return
    }
    for (let i = 0; i < n; i++) {
      const k = Math.floor(this.t), f = this.t - k
      const u = (1 - Math.cos(Math.PI * f)) / 2
      out[i] = this.p.amp * (this.rand(k) * (1 - u) + this.rand(k + 1) * u)
      this.t += this.p.rate / this.rate
    }
  }
  snapshot() { return { t: this.t, k: this.k } }
  restore(s: any) { this.t = Number(s.t); this.k = Number(s.k ?? 0) }
  reset() { this.t = 0; this.k = 0 }
}

export class MathOp implements RtKernel {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const a = ins[0], b = ins[1], out = outs[0]!
    const { op, scale_a: sa } = this.p
    const bc = this.p.b
    for (let i = 0; i < n; i++) {
      const x = (a ? a[i]! : 0) * sa, y = b ? b[i]! : bc
      out[i] = op === 'add' ? x + y : op === 'sub' ? x - y : op === 'mul' ? x * y
        : op === 'div' ? (y === 0 ? 0 : x / y) : op === 'min' ? Math.min(x, y)
          : op === 'max' ? Math.max(x, y) : Math.pow(Math.abs(x), y) * Math.sign(x)
    }
  }
}

export class MapRange implements RtKernel {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], out = outs[0]!
    const { in_min, in_max, out_min, out_max, clamp, curve } = this.p
    const span = in_max - in_min || 1
    for (let i = 0; i < n; i++) {
      let u = ((x ? x[i]! : 0) - in_min) / span
      if (clamp) u = Math.min(1, Math.max(0, u))
      out[i] = out_min + Math.sign(u) * Math.pow(Math.abs(u), curve) * (out_max - out_min)
    }
  }
}

/** Leaky integrator y' = gain·x − leak·y (stateful). */
export class Integrator implements RtKernel {
  p: any = {}
  y = 0
  dt = 1
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.y = p.initial; this.dt = 1 / rate }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], out = outs[0]!
    for (let i = 0; i < n; i++) {
      this.y += (this.p.gain * (x ? x[i]! : 0) - this.p.leak * this.y) * this.dt
      out[i] = this.y
    }
  }
  snapshot() { return { y: this.y } }
  restore(s: any) { this.y = Number(s.y) }
  reset() { this.y = this.p.initial }
}

/** RBJ biquad (Audio EQ Cookbook). Coefficients recomputed on set; cutoff input modulates per sample when connected. */
export class Biquad implements RtKernel {
  p: any = {}
  rate = 48000
  b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0
  x1 = 0; x2 = 0; y1 = 0; y2 = 0
  lastF = -1
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.rate = rate; this.coef(p.freq) }
  set(id: string, v: any) { this.p[id] = v; this.coef(this.p.freq) }
  coef(f0: number) {
    const { type, q } = this.p
    const f = Math.min(Math.max(f0, 1e-3), this.rate * 0.499)
    this.lastF = f0
    const w = TAU * f / this.rate, cw = Math.cos(w), sw = Math.sin(w)
    const A = Math.pow(10, this.p.gain_db / 40), al = sw / (2 * Math.max(q, 1e-4))
    let b0, b1, b2, a0, a1, a2
    switch (type) {
      case 'highpass': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break
      case 'bandpass': b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break
      case 'notch': b0 = 1; b1 = -2 * cw; b2 = 1; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; break
      case 'peak': b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; break
      case 'lowshelf': { const s = 2 * Math.sqrt(A) * al
        b0 = A * ((A + 1) - (A - 1) * cw + s); b1 = 2 * A * ((A - 1) - (A + 1) * cw); b2 = A * ((A + 1) - (A - 1) * cw - s)
        a0 = (A + 1) + (A - 1) * cw + s; a1 = -2 * ((A - 1) + (A + 1) * cw); a2 = (A + 1) + (A - 1) * cw - s; break }
      case 'highshelf': { const s = 2 * Math.sqrt(A) * al
        b0 = A * ((A + 1) + (A - 1) * cw + s); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - s)
        a0 = (A + 1) - (A - 1) * cw + s; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - s; break }
      default: b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0
  }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], fm = ins[1], out = outs[0]!
    for (let i = 0; i < n; i++) {
      if (fm) { const f = this.p.freq * Math.pow(2, fm[i]!); if (f !== this.lastF) this.coef(f) }
      const xi = x ? x[i]! : 0
      const y = this.b0 * xi + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
      this.x2 = this.x1; this.x1 = xi; this.y2 = this.y1; this.y1 = y
      out[i] = y
    }
  }
  snapshot() { return { s: [this.x1, this.x2, this.y1, this.y2] } }
  restore(st: any) { [this.x1, this.x2, this.y1, this.y2] = st.s.map(Number) }
  reset() { this.x1 = this.x2 = this.y1 = this.y2 = 0 }
}

/** Fractional delay line with internal feedback and dry/wet mix; buffer sized once from max_delay_s. */
export class Delay implements RtKernel {
  p: any = {}
  buf = new Float64Array(1)
  w = 0
  rate = 1
  init(p: any, _s: number, rate: number) {
    this.p = { ...p }; this.rate = rate
    this.buf = new Float64Array(Math.max(4, Math.ceil(p.max_delay_s * rate) + 4)); this.w = 0
  }
  set(id: string, v: any) { if (id !== 'max_delay_s') this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], tm = ins[1], out = outs[0]!, L = this.buf.length
    const { feedback, mix } = this.p
    const maxD = L - 3
    for (let i = 0; i < n; i++) {
      const d = Math.min(maxD, Math.max(1, (this.p.delay_s + (tm ? tm[i]! : 0)) * this.rate))
      let r = this.w - d
      while (r < 0) r += L
      const k = Math.floor(r), f = r - k
      const a = this.buf[k]!, b = this.buf[(k + 1) % L]!
      const wet = a + (b - a) * f
      const xi = x ? x[i]! : 0
      this.buf[this.w] = xi + feedback * wet
      this.w = (this.w + 1) % L
      out[i] = (1 - mix) * xi + mix * wet
    }
  }
  snapshot() { return { w: this.w, buf: Array.from(this.buf) } }
  restore(s: any) { if (s.buf.length === this.buf.length) { this.buf.set(s.buf); this.w = s.w } }
  reset() { this.buf.fill(0); this.w = 0 }
}

/** ADSR envelope driven by a gate input (> 0.5 = on). */
export class Adsr implements RtKernel {
  p: any = {}
  v = 0
  stage = 0 // 0 idle/release, 1 attack, 2 decay/sustain
  gate = false
  dt = 1
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.v = 0; this.stage = 0; this.gate = false; this.dt = 1 / rate }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const g = ins[0], out = outs[0]!
    const { attack_s: a, decay_s: d, sustain: s, release_s: r } = this.p
    for (let i = 0; i < n; i++) {
      const on = g ? g[i]! > 0.5 : false
      if (on && !this.gate) this.stage = 1
      if (!on && this.gate) this.stage = 0
      this.gate = on
      if (this.stage === 1) { this.v += this.dt / Math.max(a, 1e-6); if (this.v >= 1) { this.v = 1; this.stage = 2 } }
      else if (this.stage === 2) { this.v += (s - this.v) * Math.min(1, this.dt / Math.max(d, 1e-6) * 5) }
      else this.v -= this.v * Math.min(1, this.dt / Math.max(r, 1e-6) * 5)
      out[i] = this.v
    }
  }
  snapshot() { return { v: this.v, stage: this.stage, gate: this.gate } }
  restore(s: any) { this.v = Number(s.v); this.stage = Number(s.stage); this.gate = Boolean(s.gate) }
  reset() { this.v = 0; this.stage = 0; this.gate = false }
}

/** Waveshaper: soft (tanh), hard clip or fold, with drive and output level. */
export class Shaper implements RtKernel {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], out = outs[0]!
    const { mode, drive, level } = this.p
    for (let i = 0; i < n; i++) {
      const u = (x ? x[i]! : 0) * drive
      let y: number
      if (mode === 'hard') y = Math.max(-1, Math.min(1, u))
      else if (mode === 'fold') { const t = (u + 1) / 4; y = 4 * Math.abs(t - Math.floor(t + 0.5)) - 1 }
      else y = Math.tanh(u)
      out[i] = level * y
    }
  }
}

/** One-pole lag (slew limiter by time constant). */
export class Slew implements RtKernel {
  p: any = {}
  y = 0
  dt = 1
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.y = 0; this.dt = 1 / rate }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], out = outs[0]!
    // 0.1.1: a separate time for falling (fall_s > 0), e.g. a ducking gain that drops fast and recovers slowly
    const k = 1 - Math.exp(-this.dt / Math.max(this.p.time_s, 1e-9))
    const kf = this.p.fall_s > 0 ? 1 - Math.exp(-this.dt / Math.max(this.p.fall_s, 1e-9)) : k
    for (let i = 0; i < n; i++) { const v = x ? x[i]! : 0; this.y += (v - this.y) * (v < this.y ? kf : k); out[i] = this.y }
  }
  snapshot() { return { y: this.y } }
  restore(s: any) { this.y = Number(s.y) }
  reset() { this.y = 0 }
}

/**
 * Control → audio on the shared timeline: audio sample A sits at control position c = A·cr/ar and takes
 * the ramp from control sample ⌊c⌋−1 to ⌊c⌋ (one control period of latency, causal, chunk-independent).
 */
export class ToAudio implements RtKernel {
  ar = 48000
  cr = 100
  ai = 0 // absolute audio samples produced
  cBase = 0 // control samples consumed before this call
  last = 0 // value of control sample cBase-1
  before = 0 // value of control sample cBase-2
  init(_p: any, _s: number, rate: number, _mb: number, inRate?: number) { this.ar = rate; this.cr = inRate ?? 100; this.ai = 0; this.cBase = 0; this.last = 0; this.before = 0 }
  set() {}
  process(ins: (Float64Array | null)[], inN: number[], outs: Float64Array[], n: number) {
    const x = ins[0], m = x ? inN[0] ?? 0 : 0, out = outs[0]!
    const at = (k: number) => (k < this.cBase ? (k === this.cBase - 1 ? this.last : this.before) : k - this.cBase < m ? x![k - this.cBase]! : (m ? x![m - 1]! : this.last))
    for (let i = 0; i < n; i++) {
      const c = ((this.ai + i) * this.cr) / this.ar
      const k = Math.floor(c), f = c - k
      const a = k - 1 < 0 ? 0 : at(k - 1), b = at(k)
      out[i] = k === 0 ? b * f : a + (b - a) * f
    }
    this.ai += n
    if (m) { this.before = m >= 2 ? x![m - 2]! : this.last; this.last = x![m - 1]!; this.cBase += m }
  }
  snapshot() { return { ai: this.ai, cBase: this.cBase, last: this.last, before: this.before } }
  restore(s: any) { this.ai = Number(s.ai); this.cBase = Number(s.cBase); this.last = Number(s.last); this.before = Number(s.before ?? s.last) }
  reset() { this.ai = 0; this.cBase = 0; this.last = 0; this.before = 0 }
}

/**
 * Audio → control on the shared timeline: control sample k summarises the audio samples A with
 * (k−1)·ar/cr ≤ A < k·ar/cr (mean, peak or RMS). Partial windows carry over between calls.
 */
export class ToControl implements RtKernel {
  p: any = {}
  ar = 48000
  cr = 100
  k = 0 // next control index
  ai = 0 // absolute index of the next unread audio sample
  acc = 0; peak = 0; cnt = 0
  held = 0
  init(p: any, _s: number, rate: number, _mb: number, inRate?: number) { this.p = { ...p }; this.cr = rate; this.ar = inRate ?? 48000; this.k = 0; this.ai = 0; this.acc = 0; this.peak = 0; this.cnt = 0; this.held = 0 }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], inN: number[], outs: Float64Array[], n: number) {
    const x = ins[0], m = x ? inN[0] ?? 0 : 0, out = outs[0]!, mode = this.p.mode
    let j = 0
    for (let i = 0; i < n; i++, this.k++) {
      const end = Math.ceil((this.k * this.ar) / this.cr) // audio samples strictly before control time k
      while (this.ai < end && j < m) {
        const v = x![j++]!
        this.acc += mode === 'rms' ? v * v : v
        if (Math.abs(v) > this.peak) this.peak = Math.abs(v)
        this.cnt++; this.ai++
      }
      if (this.cnt > 0) this.held = mode === 'peak' ? this.peak : mode === 'rms' ? Math.sqrt(this.acc / this.cnt) : this.acc / this.cnt
      out[i] = this.held
      this.acc = 0; this.peak = 0; this.cnt = 0
    }
    // audio beyond the last control boundary starts the next window
    while (j < m) {
      const v = x![j++]!
      this.acc += mode === 'rms' ? v * v : v
      if (Math.abs(v) > this.peak) this.peak = Math.abs(v)
      this.cnt++; this.ai++
    }
  }
  snapshot() { return { k: this.k, ai: this.ai, acc: this.acc, peak: this.peak, cnt: this.cnt, held: this.held } }
  restore(s: any) { Object.assign(this, { k: +s.k, ai: +s.ai, acc: +s.acc, peak: +s.peak, cnt: +s.cnt, held: +s.held }) }
  reset() { this.k = 0; this.ai = 0; this.acc = 0; this.peak = 0; this.cnt = 0; this.held = 0 }
}

/**
 * Random events: a gate and a value. Unclocked it fires on average `rate_hz` times a second (independent
 * of the sample rate); with `clock` connected each rising edge fires with `probability`. A fire closer
 * than `min_gap_s` to the previous one is dropped. The gate stays on for `length_s` (at least one sample;
 * a fire while it is on extends it). On each fire the value is drawn uniformly in [lo, hi], or from the
 * `values` list when it is not empty, and held until the next fire. Randomness comes from the node seed
 * and the sample index only, so any block size gives the same result. The list is read at init.
 */
export class Chance implements RtKernel {
  p: any = {}
  seed = 0
  rate = 1
  list = new Float64Array(0)
  k = 0
  since = 1e15
  left = 0
  prev = 0
  val = 0
  init(p: any, seed: number, rate: number) {
    this.p = { ...p }; this.seed = seed >>> 0; this.rate = rate
    const vals = String(p.values ?? '').split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite)
    this.list = Float64Array.from(vals)
    this.k = 0; this.since = 1e15; this.left = 0; this.prev = 0
    this.val = this.list.length ? this.list[0]! : p.lo
  }
  set(id: string, v: any) { this.p[id] = v }
  u(k: number) {
    let a = (this.seed ^ Math.imul(k, 0x9e3779b1)) >>> 0
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  process(ins: (Float64Array | null)[], inN: number[], outs: Float64Array[], n: number) {
    const clk = ins[0], nc = clk ? inN[0] ?? 0 : 0, gate = outs[0]!, value = outs[1]!
    const p = this.p, perSample = p.rate_hz / this.rate, gap = p.min_gap_s * this.rate
    const len = Math.max(1, Math.round(p.length_s * this.rate)), L = this.list.length
    for (let i = 0; i < n; i++) {
      const k = this.k++
      let fire: boolean
      if (clk) { const c = i < nc ? clk[i]! : 0; fire = c > 0.5 && this.prev <= 0.5 && this.u(2 * k) < p.probability; this.prev = c }
      else fire = this.u(2 * k) < perSample
      this.since++
      if (fire && this.since >= gap) {
        this.since = 0; this.left = len
        const r = this.u(2 * k + 1)
        this.val = L ? this.list[Math.min(L - 1, Math.floor(r * L))]! : p.lo + r * (p.hi - p.lo)
      }
      gate[i] = this.left > 0 ? 1 : 0
      if (this.left > 0) this.left--
      value[i] = this.val
    }
  }
  snapshot() { return { k: this.k, since: this.since, left: this.left, prev: this.prev, val: this.val } }
  restore(s: any) { this.k = Number(s.k); this.since = Number(s.since); this.left = Number(s.left); this.prev = Number(s.prev); this.val = Number(s.val) }
  reset() { this.k = 0; this.since = 1e15; this.left = 0; this.prev = 0; this.val = this.list.length ? this.list[0]! : this.p.lo }
}

/** Mixer: up to eight inputs, each with its own gain (g1..g8), summed, times a master gain. Missing inputs are silent. */
const MIX_GAINS = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8']
export class Mix implements RtKernel {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const out = outs[0]!, master = this.p.gain
    out.fill(0, 0, n)
    for (let k = 0; k < 8; k++) {
      const x = ins[k]
      if (!x) continue
      const g = this.p[MIX_GAINS[k]!] * master
      if (g === 0) continue
      for (let i = 0; i < n; i++) out[i]! += x[i]! * g
    }
  }
}

/**
 * Pan (space): a mono signal placed between left and right, and at a distance. Position x = pos (+ the
 * `pos` input), −1 left … 1 right, equal-power (cos/sin of (x + 1)·π/4); distance d = dist (+ input) in m,
 * level 1/max(1, d). No smoothing: a jumping position steps (smooth it upstream, e.g. slew).
 */
export class Pan implements RtKernel {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], pi = ins[1], di = ins[2], L = outs[0]!, R = outs[1]!, pos = this.p.pos, dist = this.p.dist
    for (let i = 0; i < n; i++) {
      const v = x ? x[i]! : 0
      const q = Math.min(1, Math.max(-1, pos + (pi ? pi[i]! : 0))), d = Math.max(1, dist + (di ? di[i]! : 0))
      const th = (q + 1) * (Math.PI / 4), g = v / d
      L[i] = g * Math.cos(th); R[i] = g * Math.sin(th)
    }
  }
}

/**
 * A sound at a point in 3D (metres, right-handed z-up, the listener at the origin facing +y: the same space
 * a mesh view draws in). Everything heard is where the source was when the sound left it (retarded time
 * τ = d(t − τ)/c, three fixed-point steps on a distance history): arrival, so a moving source is heard at
 * f·c/(c + v) (Doppler as physics gives it, not the moving-listener approximation); level 1/d beyond 1 m;
 * left–right (equal power on x / horizontal distance, from a direction history).
 * The position glides (two one-pole stages, glide_s each: critically damped): a source has mass, and a
 * position stepped by automation or a control signal would otherwise click or warble as the travel time jumps. Lines are sized once from max_dist_m;
 * nothing is allocated in process().
 * 0.1.1: a room — walls at x = ±room_w/2, y = ±room_d/2, z = ±room_h/2 around the listener (0 = no walls on
 * that axis). Each wall adds the source's mirror image (first reflections), heard from its own direction at its
 * own distance and time, scaled by 1 − absorb. Reflections use the distance now (the travel line is shared).
 * 0.1.2: `head` 1 = a head between the ears instead of the pan (Brown & Duda's spherical head: per ear a one-pole
 * one-zero shadow filter whose treble follows the angle to that ear, and the time around the head, Woodworth),
 * for headphones. Radius 8.75 cm. The ear direction is the source's direction now; reflections keep the pan.
 * 0.1.3: `tail` > 0 = the room's diffuse tail at that level: 8 delay lines (lengths from the room's mean free
 * path 4V/S, fixed at start) in a Householder feedback network, each line losing what the room's walls absorb
 * so the tail dies in Sabine's time RT60 = 0.161 V / (S · absorb). Needs all three room sizes.
 */
export class Place implements RtKernel {
  p: any = {}
  buf = new Float64Array(1)
  dh = new Float64Array(1)
  qh = new Float64Array(1)
  w = 0
  rate = 1
  sx = 0
  sy = 0
  sz = 0
  ux = 0
  uy = 0
  uz = 0
  primed = 0
  hl = [0, 0] // the head filters' memory, left: x1, y1
  hr = [0, 0]
  pn = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] // the ear filters (0.1.6): left notch x1 x2 y1 y2, right the same, low-passes
  fb = new Float64Array(0) // the tail's 8 lines, one after another
  fw = [0, 0, 0, 0, 0, 0, 0, 0] // their write positions
  flen = [0, 0, 0, 0, 0, 0, 0, 0]
  fv = new Float64Array(8)
  fg = new Float64Array(8) // each line's loss per pass, for this block (the room's values do not change inside one)
  init(p: any, _s: number, rate: number) {
    this.p = { ...p }; this.rate = rate
    // 0.1.5: the travel line also reaches the farthest first reflection (a mirror image is up to a room size
    // beyond the source on each axis); before, a large room's reflections were cut to max_dist_m
    const room = (p.room_w > 0 ? p.room_w : 0) + (p.room_d > 0 ? p.room_d : 0) + (p.room_h > 0 ? p.room_h : 0)
    const B = Math.max(4, Math.ceil(((p.max_dist_m + room) / p.speed_ms) * rate) + 4)
    this.buf = new Float64Array(B); this.dh = new Float64Array(B); this.qh = new Float64Array(B); this.w = 0; this.primed = 0
    const W = p.room_w, D = p.room_d, Hh = p.room_h
    if (W > 0 && D > 0 && Hh > 0) {
      const mfp = (4 * W * D * Hh) / (2 * (W * D + W * Hh + D * Hh)), F = [0.73, 0.81, 0.89, 0.97, 1.03, 1.11, 1.19, 1.27]
      this.flen = F.map(f => Math.max(2, Math.round((mfp * f * rate) / p.speed_ms)))
      this.fb = new Float64Array(this.flen.reduce((a, b) => a + b, 0)); this.fw = [0, 0, 0, 0, 0, 0, 0, 0]
    }
  }
  set(id: string, v: any) { if (id !== 'max_dist_m' && id !== 'speed_ms') this.p[id] = v }
  /** a line read `tau` samples before the sample just written (linear) */
  private at(a: Float64Array, tau: number): number {
    const B = a.length
    let r = this.w - tau
    if (r < 0) r += B // −1e-14 + B can round to B: wrap the index too
    const kf = Math.floor(r), f = r - kf, k = kf >= B ? kf - B : kf, u = a[k]!, v = a[(k + 1) % B]!
    return u + (v - u) * f
  }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], xi = ins[1], yi = ins[2], zi = ins[3], L = outs[0]!, R = outs[1]!, B = this.buf.length
    const k0 = this.rate / this.p.speed_ms, maxD = B - 3, gl = this.p.glide_s > 0 ? Math.exp(-1 / (this.p.glide_s * this.rate)) : 0
    if (this.p.tail > 0 && this.fb.length) {
      const Wb = this.p.room_w, Db = this.p.room_d, Hb = this.p.room_h, V = Wb * Db * Hb, S = 2 * (Wb * Db + Wb * Hb + Db * Hb), rt = (0.161 * V) / (S * Math.max(0.01, this.p.absorb))
      for (let j = 0; j < 8; j++) this.fg[j] = Math.pow(10, (-3 * this.flen[j]!) / (this.rate * rt))
    }
    for (let i = 0; i < n; i++) {
      const tx = this.p.x + (xi ? xi[i]! : 0), ty = this.p.y + (yi ? yi[i]! : 0), tz = this.p.z + (zi ? zi[i]! : 0)
      if (this.primed) {
        this.ux = tx + (this.ux - tx) * gl; this.uy = ty + (this.uy - ty) * gl; this.uz = tz + (this.uz - tz) * gl
        this.sx = this.ux + (this.sx - this.ux) * gl; this.sy = this.uy + (this.sy - this.uy) * gl; this.sz = this.uz + (this.sz - this.uz) * gl
      } else { this.ux = this.sx = tx; this.uy = this.sy = ty; this.uz = this.sz = tz }
      const px = this.sx, py = this.sy, pz = this.sz
      const h = Math.sqrt(px * px + py * py), d = Math.sqrt(h * h + pz * pz)
      const q = h > 0 ? px / h : 0
      if (!this.primed) { this.dh.fill(d); this.qh.fill(q); this.primed = 1 } // it was there before the piece began
      this.buf[this.w] = x ? x[i]! : 0
      this.dh[this.w] = d
      this.qh[this.w] = q
      let tau = Math.min(maxD, d * k0)
      for (let it = 0; it < 3; it++) tau = Math.min(maxD, this.at(this.dh, tau) * k0)
      const g = this.at(this.buf, tau) / Math.max(1, tau / k0), th = (this.at(this.qh, tau) + 1) * (Math.PI / 4)
      let l = g * Math.cos(th), r = g * Math.sin(th)
      if (this.p.head > 0) {
        const cx = d > 0 ? px / d : 0, A = 0.0875, beta = (2 * this.p.speed_ms) / A, K = 2 * this.rate, att = 1 / Math.max(1, tau / k0)
        for (let e = 0; e < 2; e++) {
          const c = Math.min(1, Math.max(-1, e ? cx : -cx)), th2 = Math.acos(c)
          const itd = (A / this.p.speed_ms) * (th2 < Math.PI / 2 ? 1 - c : 1 + th2 - Math.PI / 2)
          const xe = att * this.at(this.buf, Math.min(maxD, tau + itd * this.rate)), al = 1.05 + 0.95 * Math.cos(1.2 * th2)
          const den = 1 + K / beta, b0 = (1 + (al * K) / beta) / den, b1 = (1 - (al * K) / beta) / den, a1 = (1 - K / beta) / den
          const m = e ? this.hr : this.hl, y = b0 * xe + b1 * m[0]! - a1 * m[1]!
          m[0] = xe; m[1] = y
          if (e) r = y; else l = y
        }
      }
      if (this.p.pinna > 0) {
        // the outer ear (0.1.6): a notch rising with the height, and a duller sound from behind, on the direct sound
        const el = Math.atan2(pz, h), f = Math.min(0.45 * this.rate, 8000 + 2800 * Math.sin(el)), w0 = (2 * Math.PI * f) / this.rate
        const cw = Math.cos(w0), al = Math.sin(w0) / 4, a0 = 1 + al, pn = this.pn, amt = this.p.pinna
        const back = d > 0 ? Math.max(0, -py / d) * amt : 0, cl = Math.exp((-2 * Math.PI * 4000) / this.rate)
        for (let e = 0; e < 2; e++) {
          const o = e * 4, xv = e ? r : l
          const y = (xv - 2 * cw * pn[o]! + pn[o + 1]! + 2 * cw * pn[o + 2]! - (1 - al) * pn[o + 3]!) / a0
          pn[o + 1] = pn[o]!; pn[o] = xv; pn[o + 3] = pn[o + 2]!; pn[o + 2] = y
          const v = xv + amt * (y - xv)
          pn[8 + e] = (1 - cl) * v + cl * pn[8 + e]!
          const out = v + back * (pn[8 + e]! - v)
          if (e) r = out; else l = out
        }
      }
      const W = this.p.room_w, D = this.p.room_d, Hh = this.p.room_h, keep = 1 - this.p.absorb
      if (W > 0 || D > 0 || Hh > 0) for (let m = 0; m < 6; m++) {
        const ax = m >> 1, size = ax === 0 ? W : ax === 1 ? D : Hh
        if (!(size > 0)) continue
        const sg = m & 1 ? -1 : 1, ix = ax === 0 ? sg * size - px : px, iy = ax === 1 ? sg * size - py : py, iz = ax === 2 ? sg * size - pz : pz
        const ih = Math.sqrt(ix * ix + iy * iy), id = Math.sqrt(ih * ih + iz * iz)
        const gm = keep * this.at(this.buf, Math.min(maxD, id * k0)) / Math.max(1, id), tm = ((ih > 0 ? ix / ih : 0) + 1) * (Math.PI / 4)
        l += gm * Math.cos(tm); r += gm * Math.sin(tm)
      }
      if (this.p.tail > 0 && this.fb.length) {
        // the diffuse tail: read each line's end, mix (Householder), feed back with the walls' loss plus the sound now
        const v = this.fv
        let sum = 0, off = 0
        for (let j = 0; j < 8; j++) { const n = this.flen[j]!; v[j] = this.fb[off + this.fw[j]!]! * this.fg[j]!; sum += v[j]!; off += n }
        const inp = this.p.tail * this.at(this.buf, tau) / Math.max(1, tau / k0)
        let tl = 0, tr = 0
        off = 0
        for (let j = 0; j < 8; j++) {
          const n = this.flen[j]!, y = v[j]! - sum / 4
          if (j & 1) tr += v[j]!; else tl += v[j]!
          this.fb[off + this.fw[j]!] = y + inp
          this.fw[j] = (this.fw[j]! + 1) % n; off += n
        }
        l += tl * 0.25; r += tr * 0.25
      }
      this.w = (this.w + 1) % B
      L[i] = l; R[i] = r
    }
  }
  snapshot() { return { w: this.w, buf: Array.from(this.buf), dh: Array.from(this.dh), qh: Array.from(this.qh), sx: this.sx, sy: this.sy, sz: this.sz, ux: this.ux, uy: this.uy, uz: this.uz, primed: this.primed, hl: [...this.hl], hr: [...this.hr], pn: [...this.pn], fb: Array.from(this.fb), fw: [...this.fw] } }
  restore(s: any) { if (s.buf.length === this.buf.length) { this.buf.set(s.buf); this.dh.set(s.dh); this.qh.set(s.qh); this.w = s.w; this.sx = s.sx; this.sy = s.sy; this.sz = s.sz; this.ux = s.ux; this.uy = s.uy; this.uz = s.uz; this.primed = s.primed; this.hl = [...(s.hl ?? [0, 0])]; this.hr = [...(s.hr ?? [0, 0])]; this.pn = s.pn?.length === 10 ? [...s.pn] : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; if (s.fb?.length === this.fb.length) { this.fb.set(s.fb); this.fw = [...s.fw] } } }
  reset() { this.buf.fill(0); this.dh.fill(0); this.qh.fill(0); this.hl = [0, 0]; this.hr = [0, 0]; this.pn = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; this.fb.fill(0); this.fw = [0, 0, 0, 0, 0, 0, 0, 0]; this.w = 0; this.primed = 0 }
}

/**
 * Step sequencer: a list of values (`values`, e.g. "55 65.4 73.4 -"; "-" is a rest that keeps the last
 * value with the gate off) advanced one step on each rising edge of `clock`; `reset` (rising edge) goes
 * back to the first step. Outputs the current value as a signal and a gate that follows the clock
 * while the step is not a rest. Before the first clock edge it is on step 0 with the gate off.
 * The list is read at init (a restart-class parameter): process() allocates nothing.
 */
export class Steps implements RtKernel {
  p: any = {}
  vals = new Float64Array(1)
  on = new Uint8Array(1)
  len = 1
  idx = -1
  prev = 0
  prevR = 0
  init(p: any) {
    this.p = { ...p }
    const tokens = String(p.values ?? '').split(/[\s,]+/).filter(Boolean)
    const vals: number[] = [], on: number[] = []
    let last = NaN
    for (const t of tokens) {
      const v = Number(t)
      if (t === '-' || t === '_' || !Number.isFinite(v)) { vals.push(last); on.push(0) } else { vals.push(v); on.push(1); if (Number.isNaN(last)) for (let i = 0; i < vals.length; i++) if (Number.isNaN(vals[i]!)) vals[i] = v; last = v }
    }
    if (!vals.length) { vals.push(0); on.push(0) }
    for (let i = 0; i < vals.length; i++) if (Number.isNaN(vals[i]!)) vals[i] = 0
    this.vals = Float64Array.from(vals); this.on = Uint8Array.from(on); this.len = vals.length
    this.idx = -1; this.prev = 0; this.prevR = 0
  }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], inN: number[], outs: Float64Array[], n: number) {
    const clk = ins[0], rst = ins[1], out = outs[0]!, gate = outs[1]!
    const nc = clk ? inN[0] ?? 0 : 0, nr = rst ? inN[1] ?? 0 : 0
    if (this.idx >= this.len) this.idx %= this.len // a shorter list adopted mid-playback keeps going, wrapped
    for (let i = 0; i < n; i++) {
      const c = i < nc ? clk![i]! : 0, r = i < nr ? rst![i]! : 0
      if (r > 0.5 && this.prevR <= 0.5) this.idx = -1
      if (c > 0.5 && this.prev <= 0.5) this.idx = (this.idx + 1) % this.len
      this.prev = c; this.prevR = r
      const k = this.idx < 0 ? 0 : this.idx
      out[i] = this.vals[k]!
      gate[i] = this.idx >= 0 && c > 0.5 && this.on[k] ? 1 : 0
    }
  }
  snapshot() { return { idx: this.idx, prev: this.prev, prevR: this.prevR } }
  restore(s: any) { this.idx = Number(s.idx); this.prev = Number(s.prev); this.prevR = Number(s.prevR ?? 0) }
  reset() { this.idx = -1; this.prev = 0; this.prevR = 0 }
}

/** Device output: passes left/right through with a gain; the realtime driver routes these to the speakers. */
export class AudioOut implements RtKernel {
  p: any = {}
  init(p: any) { this.p = { ...p } }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const l = ins[0], r = ins[1] ?? ins[0], g = this.p.mute ? 0 : this.p.gain
    const L = outs[0]!, R = outs[1]!
    for (let i = 0; i < n; i++) { L[i] = (l ? l[i]! : 0) * g; R[i] = (r ? r[i]! : 0) * g }
  }
}

// ---------------------------------------------------------------- Faust

/** A Faust program compiled to WebAssembly (by the host with the Faust compiler, @grame/faustwasm), keyed by
 *  faustKey(code). The same bytes run in the host and in the AudioWorklet; WebAssembly's float arithmetic is
 *  deterministic, so both give the same samples. */
export interface FaustCompiled { bytes: Uint8Array; meta: { size: number; inputs: number; outputs: number; controls: { index: number; address: string; init: number; min: number; max: number; button: boolean }[] }; module?: WebAssembly.Module }
export const FAUST: Map<string, FaustCompiled> = new Map()
/** why a program did not compile, by key */
export const FAUST_ERRORS: Map<string, string> = new Map()
let faustCompiler: ((code: string) => Promise<FaustCompiled>) | null = null
/** The host gives the compiler (core has none: it runs in the AudioWorklet too). */
export function setFaustCompiler(f: (code: string) => Promise<FaustCompiled>): void { faustCompiler = f }
/** Compile a program once (outside any realtime callback); a failure is kept as the node's error. */
export async function ensureFaust(code: string): Promise<void> {
  const key = faustKey(code)
  if (FAUST.has(key) || FAUST_ERRORS.has(key)) return
  if (!faustCompiler) { FAUST_ERRORS.set(key, 'no Faust compiler in this host'); return }
  try { FAUST.set(key, await faustCompiler(code)) } catch (e) { FAUST_ERRORS.set(key, String((e as Error).message ?? e).slice(0, 2000)) }
}
/** FNV-1a 64 of the program text (a cache key, not a security hash) */
export function faustKey(code: string): string {
  let h = 0xcbf29ce484222325n
  for (let i = 0; i < code.length; i++) { h ^= BigInt(code.charCodeAt(i)); h = (h * 0x100000001b3n) & 0xffffffffffffffffn }
  return 'f' + h.toString(16).padStart(16, '0')
}
/** The Faust controls of a meta JSON (sliders, number boxes, buttons, checkboxes), in address order. */
export function faustControls(meta: any): FaustCompiled['meta']['controls'] {
  const out: FaustCompiled['meta']['controls'] = []
  const walk = (items: any[]) => { for (const it of items ?? []) { if (it.items) walk(it.items); else if (typeof it.index === 'number' && /slider|nentry|button|checkbox/.test(it.type)) out.push({ index: it.index, address: it.address, init: it.init ?? 0, min: it.min ?? 0, max: it.max ?? 1, button: it.type === 'button' || it.type === 'checkbox' }) } }
  walk(meta.ui)
  return out.sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0))
}

const FAUST_SUB = 32 // controls are read on a fixed grid of 32 samples counted from the start (block size does not matter)
/**
 * A Faust program as a node: in1, in2 (audio) into its inputs, k1..k4 (control) onto its first four controls in
 * address order (a button/checkbox is on above 0.5), its first two outputs to out1, out2. The DSP state is the
 * module's memory below `size`, so a snapshot restores it exactly.
 */
export class Faust implements RtKernel {
  private ex: any = null; private mem: Uint8Array | null = null; private f32: Float32Array | null = null
  private meta: FaustCompiled['meta'] | null = null; private ptrs = 0; private bufs: number[] = []; private nIn = 0; private nOut = 0
  t = 0; private err = ''; private ar = 48000; private cr = 100
  // control inputs arrive at their own rate in pieces: how many each has given, and its last value
  cBase = [0, 0, 0, 0]; cLast = [0, 0, 0, 0]
  /** the program's memory below its size: its whole DSP state (a view: copying into it sets the state) */
  dsp: Uint8Array | null = null
  init(p: Record<string, any>, _seed: number, rate: number, _mb: number, inRate?: number): void {
    this.ar = rate; this.cr = inRate ?? 100; this.cBase = [0, 0, 0, 0]; this.cLast = [0, 0, 0, 0]
    const key = faustKey(String(p.code ?? '')), c = FAUST.get(key)
    if (!c) { this.err = FAUST_ERRORS.get(key) ?? 'Faust program not compiled yet'; return }
    c.module ??= new WebAssembly.Module(c.bytes as BufferSource)
    const inst = new WebAssembly.Instance(c.module, { env: fmathEnv() })
    this.ex = inst.exports; this.meta = c.meta
    this.nIn = c.meta.inputs; this.nOut = c.meta.outputs
    // after the DSP: the channel pointer arrays, then one FAUST_SUB-sample buffer per channel
    const base = (c.meta.size + 15) & ~15, chans = this.nIn + this.nOut, need = base + 8 * chans + 4 * FAUST_SUB * chans + 16
    const memory = this.ex.memory as WebAssembly.Memory
    if (memory.buffer.byteLength < need) memory.grow(Math.ceil((need - memory.buffer.byteLength) / 65536))
    this.mem = new Uint8Array(memory.buffer); this.f32 = new Float32Array(memory.buffer)
    this.dsp = this.mem.subarray(0, c.meta.size)
    this.ptrs = base
    const dv = new DataView(memory.buffer)
    this.bufs = []
    for (let k = 0; k < chans; k++) { const b = base + 8 * chans + 4 * FAUST_SUB * k; this.bufs.push(b); dv.setInt32(base + 4 * k, b, true) }
    this.ex.init(0, Math.round(rate))
    this.t = 0
  }
  set(): void {}
  process(ins: (Float64Array | null)[], _inN: number[], outs: Float64Array[], n: number): void {
    if (!this.ex) { for (const o of outs) o.fill(0, 0, n); return }
    const f = this.f32!, ctl = this.meta!.controls
    let i = 0
    while (i < n) {
      const m = Math.min(n - i, FAUST_SUB - (this.t % FAUST_SUB))
      // each control is the control sample at this absolute time (as ToAudio reads it), on a 32-sample grid
      if (this.t % FAUST_SUB === 0) for (let k = 0; k < 4 && k < ctl.length; k++) {
        const x = ins[2 + k], xn = _inN[2 + k] ?? 0
        if (!x) continue
        const at = Math.floor((this.t * this.cr) / this.ar) - this.cBase[k]!
        const v = at < 0 ? this.cLast[k]! : xn > 0 ? x[Math.min(xn - 1, at)]! : this.cLast[k]!
        this.ex.setParamValue(0, ctl[k]!.index, ctl[k]!.button ? (v > 0.5 ? 1 : 0) : v)
      }
      for (let c = 0; c < this.nIn; c++) { const x = c < 2 ? ins[c] : null, o = this.bufs[c]! >> 2; for (let j = 0; j < m; j++) f[o + j] = x ? x[i + j]! : 0 }
      this.ex.compute(0, m, this.ptrs, this.ptrs + 4 * this.nIn)
      for (let c = 0; c < 2; c++) { const out = outs[c]!; if (c < this.nOut) { const o = this.bufs[this.nIn + c]! >> 2; for (let j = 0; j < m; j++) out[i + j] = f[o + j]! } else out.fill(0, i, i + m) }
      i += m; this.t += m
    }
    for (let k = 0; k < 4; k++) { const x = ins[2 + k], xn = _inN[2 + k] ?? 0; if (x && xn > 0) { this.cLast[k] = x[xn - 1]!; this.cBase[k]! += xn } }
  }
  snapshot(): Record<string, unknown> { return { t: this.t, cBase: [...this.cBase], cLast: [...this.cLast], dsp: this.dsp ? Array.from(this.dsp) : null } }
  restore(s: any): void {
    this.t = Number(s?.t ?? 0); if (Array.isArray(s?.cBase)) this.cBase = s.cBase.map(Number); if (Array.isArray(s?.cLast)) this.cLast = s.cLast.map(Number)
    if (this.dsp && (Array.isArray(s?.dsp) || s?.dsp instanceof Uint8Array) && s.dsp.length === this.dsp.length) this.dsp.set(s.dsp)
  }
  reset(): void { if (this.ex) this.ex.instanceClear(0); this.t = 0; this.cBase = [0, 0, 0, 0]; this.cLast = [0, 0, 0, 0] }
  error(): string { return this.err }
}

/**
 * A law over signals (V2-IMPL-77): renat-ir's run_law — the batch engine's own Rust code, as WebAssembly
 * (rust/renat-law, src/core/law-wasm.ts) — over s1..s4 once per sample, its own state r; out = r.x, aux = r.y. The
 * same bits as the batch render. One module per realm; each node compiles its law once (init), runs blocks after.
 * No allocation in process: buffers are taken at init and the evaluator warmed there.
 */
type LawExports = { memory: WebAssembly.Memory; law_alloc(n: number): number; law_compile(p: number, len: number): number; law_error_len(): number; law_error_ptr(): number; law_free(h: number): void; law_run(h: number, s: number, n: number, k0: number, rate: number, r: number, out: number): number }
let lawMod: LawExports | null = null
function lawExports(): LawExports {
  if (lawMod) return lawMod
  const b64 = LAW_WASM, A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', v = new Uint8Array(128)
  for (let i = 0; i < 64; i++) v[A.charCodeAt(i)] = i
  const s = b64.replace(/=+$/, ''), bytes = new Uint8Array((s.length * 3) >> 2)
  for (let i = 0, o = 0; i < s.length; i += 4) {
    const n = (v[s.charCodeAt(i)]! << 18) | (v[s.charCodeAt(i + 1)]! << 12) | ((v[s.charCodeAt(i + 2)] ?? 0) << 6) | (v[s.charCodeAt(i + 3)] ?? 0)
    bytes[o++] = n >> 16; if (o < bytes.length) bytes[o++] = (n >> 8) & 255; if (o < bytes.length) bytes[o++] = n & 255
  }
  lawMod = new WebAssembly.Instance(new WebAssembly.Module(bytes as BufferSource), {}).exports as unknown as LawExports
  return lawMod
}
export class Law implements RtKernel {
  private h = -1; private err = ''
  private r0 = [0, 0, 0]; k = 0; private rate = 48000
  private cap = 0; private sp = 0; private rp = 0; private op = 0
  private buf: ArrayBuffer | null = null; private S = new Float32Array(0); private R = new Float32Array(0); private O = new Float32Array(0)
  init(p: Record<string, any>, _seed: number, rate: number, maxBlock: number) {
    const L = lawExports(), src = new TextEncoder().encode(String(p['law'] ?? ''))
    this.rate = rate; this.r0 = [Number(p['r0x'] ?? 0), Number(p['r0y'] ?? 0), Number(p['r0z'] ?? 0)]
    const sp = L.law_alloc(Math.max(1, src.length)); new Uint8Array(L.memory.buffer, sp, src.length).set(src)
    this.h = L.law_compile(sp, src.length)
    if (this.h < 0) this.err = 'law ' + new TextDecoder().decode(new Uint8Array(L.memory.buffer, L.law_error_ptr(), L.law_error_len()))
    this.cap = Math.max(1, maxBlock)
    this.sp = L.law_alloc(16 * this.cap); this.op = L.law_alloc(8 * this.cap); this.rp = L.law_alloc(12)
    this.views()
    if (this.h >= 0) { this.S.fill(0); this.R.set(this.r0); L.law_run(this.h, this.sp, 1, 0, this.rate, this.rp, this.op); this.views() } // warm (its scratch grows once here)
    this.R.set(this.r0)
  }
  private views() {
    const L = lawExports()
    if (this.buf === L.memory.buffer) return
    this.buf = L.memory.buffer
    this.S = new Float32Array(this.buf, this.sp, 4 * this.cap); this.O = new Float32Array(this.buf, this.op, 2 * this.cap); this.R = new Float32Array(this.buf, this.rp, 3)
  }
  set(_id: string, _v: any) {}
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const a = outs[0]!, b = outs[1]!
    if (this.h < 0 || n > this.cap) { a.fill(0, 0, n); b.fill(0, 0, n); this.k += n; return }
    this.views()
    const S = this.S
    for (let j = 0; j < 4; j++) { const x = ins[j]; for (let i = 0; i < n; i++) S[4 * i + j] = x ? x[i]! : 0 }
    lawExports().law_run(this.h, this.sp, n, this.k, this.rate, this.rp, this.op)
    this.views()
    const O = this.O
    for (let i = 0; i < n; i++) { a[i] = O[2 * i]!; b[i] = O[2 * i + 1]! }
    this.k += n
  }
  /** the state as a field (a plan swap copies it by name, as the Rust kernel's `r`) */
  get r(): number[] { this.views(); return Array.from(this.R) }
  set r(v: number[]) { this.views(); for (let j = 0; j < 3; j++) this.R[j] = Number(v?.[j] ?? 0) }
  snapshot() { return { r: this.r, k: this.k } }
  restore(s: any) { this.views(); const r = Array.isArray(s?.r) ? s.r : this.r0; for (let j = 0; j < 3; j++) this.R[j] = Number(r[j] ?? 0); this.k = Number(s?.k ?? 0) }
  reset() { this.views(); this.R.set(this.r0); this.k = 0 }
  error(): string { return this.err }
}


/** in-place complex radix-2 FFT (n a power of two); inverse when inv (unscaled) */
function cfft(re: Float64Array, im: Float64Array, inv: boolean): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    while (j & bit) { j ^= bit; bit >>= 1 }
    j ^= bit
    if (i < j) { let t = re[i]!; re[i] = re[j]!; re[j] = t; t = im[i]!; im[i] = im[j]!; im[j] = t }
  }
  // twiddles by half-angle steps from exact values (+, ×, ÷, √ are correctly rounded everywhere): the Rust twin
  // gets the same bits, where cos/sin of two libraries may differ in the last place
  let c = -1, sn = 0
  for (let len = 2; len <= n; len <<= 1) {
    if (len === 4) { c = 0; sn = 1 } else if (len > 4) { const c2 = Math.sqrt((1 + c) / 2); sn = sn / (2 * c2); c = c2 }
    const wr = c, wi = inv ? sn : -sn
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len >> 1; k++) {
        const a = i + k, b = a + (len >> 1)
        const xr = re[b]! * cr - im[b]! * ci, xi = re[b]! * ci + im[b]! * cr
        re[b] = re[a]! - xr; im[b] = im[a]! - xi; re[a] = re[a]! + xr; im[a] = im[a]! + xi
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t
      }
    }
  }
}

/**
 * Convolution in the audio thread (V2-IMPL-96): `in` convolved with an impulse response that arrives on the `ir`
 * input — the first `length_s` of it, captured as it comes (a module computes the response, this node plays it).
 * Uniformly partitioned overlap-save, partitions of B = 128 samples: a fixed latency of B samples (declared, so
 * Table aligns it), constant work per block whatever the response's length. Partition k of the response is ready by
 * block k, which is the first block that needs it: exact from the start.
 */
export class Convolve implements RtKernel {
  static readonly B = 128
  p: any = {}
  L = 0; P = 0
  ir = new Float64Array(0); irN = 0
  Hr: Float64Array[] = []; Hi: Float64Array[] = []; ready = 0
  Xr: Float64Array[] = []; Xi: Float64Array[] = []; head = 0; blocks = 0
  inBuf = new Float64Array(2 * Convolve.B); fill = 0
  out = new Float64Array(Convolve.B); dry = new Float64Array(Convolve.B); outPos = 0
  wr = new Float64Array(2 * Convolve.B); wi = new Float64Array(2 * Convolve.B); ar = new Float64Array(2 * Convolve.B); ai = new Float64Array(2 * Convolve.B)
  init(p: any, _s: number, rate: number) {
    this.p = { ...p }
    const B = Convolve.B
    this.L = Math.max(B, Math.min(Math.round(4 * rate), Math.round(Number(p.length_s) * rate)))
    this.P = Math.ceil(this.L / B)
    this.ir = new Float64Array(this.P * B); this.irN = 0; this.ready = 0
    this.Hr = Array.from({ length: this.P }, () => new Float64Array(2 * B)); this.Hi = Array.from({ length: this.P }, () => new Float64Array(2 * B))
    this.Xr = Array.from({ length: this.P }, () => new Float64Array(2 * B)); this.Xi = Array.from({ length: this.P }, () => new Float64Array(2 * B))
    this.reset()
  }
  set(id: string, v: any) { if (id === 'mix' || id === 'gain') this.p[id] = v }
  private partition(k: number) {
    const B = Convolve.B, hr = this.Hr[k]!, hi = this.Hi[k]!
    hr.fill(0); hi.fill(0)
    for (let i = 0; i < B; i++) hr[i] = this.ir[k * B + i]!
    cfft(hr, hi, false)
  }
  private block() {
    const B = Convolve.B, N = 2 * B
    // the newest frame: the last 2B input samples
    this.head = (this.head + this.P - 1) % this.P
    const xr = this.Xr[this.head]!, xi = this.Xi[this.head]!
    xr.set(this.inBuf); xi.fill(0)
    cfft(xr, xi, false)
    const ar = this.ar, ai = this.ai
    ar.fill(0); ai.fill(0)
    const use = Math.min(this.ready, this.blocks + 1)
    for (let k = 0; k < use; k++) {
      const f = (this.head + k) % this.P, X_r = this.Xr[f]!, X_i = this.Xi[f]!, H_r = this.Hr[k]!, H_i = this.Hi[k]!
      for (let j = 0; j < N; j++) { ar[j] = ar[j]! + X_r[j]! * H_r[j]! - X_i[j]! * H_i[j]!; ai[j] = ai[j]! + X_r[j]! * H_i[j]! + X_i[j]! * H_r[j]! }
    }
    cfft(ar, ai, true)
    for (let i = 0; i < B; i++) { this.out[i] = ar[B + i]! / N; this.dry[i] = this.inBuf[B + i]! }
    this.inBuf.copyWithin(0, B); this.fill = 0; this.blocks++
  }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], h = ins[1], y = outs[0]!, B = Convolve.B
    const mix = Number(this.p.mix), gain = Number(this.p.gain)
    for (let i = 0; i < n; i++) {
      if (this.irN < this.ir.length) {
        this.ir[this.irN] = this.irN < this.L && h ? h[i]! : 0
        this.irN++
        if (this.irN % B === 0) this.partition((this.irN / B) - 1), this.ready = this.irN / B
      }
      y[i] = (1 - mix) * this.dry[this.outPos]! + mix * gain * this.out[this.outPos]!
      this.inBuf[B + this.fill] = x ? x[i]! : 0
      this.fill++; this.outPos++
      if (this.fill === B) { this.block(); this.outPos = 0 }
    }
  }
  reset() {
    for (const a of this.Xr) a.fill(0)
    for (const a of this.Xi) a.fill(0)
    this.inBuf.fill(0); this.out.fill(0); this.dry.fill(0); this.fill = 0; this.outPos = 0; this.head = 0; this.blocks = 0
    this.irN = 0; this.ready = 0; this.ir.fill(0)
  }
}

export const KERNELS: Record<string, new () => RtKernel> = {
  AudioOut, Oscillator, Noise, MathOp, MapRange, Integrator, Biquad, Delay, Convolve, Adsr, Shaper, Slew, ToAudio, ToControl, Steps, Mix, Chance, Pan, Place, Faust, Law,
}
