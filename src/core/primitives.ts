/**
 * Native primitives — the "Primitives" layer that runs in-process with no worker, no IPC and no
 * external program. Each is an ordinary LCE-01 module (runtime "native"): the same manifest, ports,
 * parameters and lifecycle as an AI-generated module, so the editor, engine, undo and UI generation
 * have exactly one path. The pinned source is the kernel class text itself (source.files[0].sha256 is
 * the sha256 of that text), so a project pin breaks if — and only if — that kernel's code changes.
 *
 * Kept deliberately small: these are composable building blocks, not genre features.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { canonical } from './jcs.ts'
import type { Manifest, ParamSpec, PortSpec } from './types.ts'
import { KERNELS, type RtKernel } from './kernels.ts'
import * as K from './kernels.ts'
import { ARCHIVE, archivedKernelKey } from './primitives-archive/index.ts'

export type Value = Float64Array | number[] | Record<string, unknown> | unknown
export interface Instance {
  init(params: Record<string, unknown>, seed: number): unknown
  step(inputs: Record<string, any>, n: number, rate_hz: number): Record<string, Value>
  snapshot?(): unknown
  restore?(state: any): unknown
  reset?(): unknown
  health?(): unknown
  dispose?(): unknown
}
type Ctor = new () => Instance

const sig = (id: string, direction: 'in' | 'out', unit = '1', extra: Partial<PortSpec> = {}): PortSpec => ({
  id, direction, type: 'signal', unit, time_domain: 'control', rate_hz: null, timestamp: 'sample-index',
  latency_s: 0, buffering: 'block', ...extra,
})
const num = (id: string, def: number, range: [number | null, number | null], unit = '1', update: 'live' | 'rebuild' = 'live'): ParamSpec =>
  ({ id, type: 'number', default: def, range, unit, update, modulatable: true, smoothing_s: 0 })

/** Batch adapter: an RtKernel seen through the LCE-01 lifecycle (init/step/snapshot/restore). */
export class KernelInstance implements Instance {
  private k: RtKernel | null = null
  private params: Record<string, unknown> = {}
  private seed = 0
  private pending: unknown = null
  private rate = 0
  readonly ctor: new () => RtKernel
  readonly ins: string[]
  readonly outs: string[]
  readonly inRate: ((outRate: number) => number) | undefined

  constructor(ctor: new () => RtKernel, ins: string[], outs: string[], inRate?: (outRate: number) => number) {
    this.ctor = ctor
    this.ins = ins
    this.outs = outs
    this.inRate = inRate
  }

  init(params: Record<string, unknown>, seed: number) {
    this.params = params; this.seed = seed; this.k = null; this.pending = null
    return { ready: true }
  }
  private kernel(rate: number, n: number): RtKernel {
    if (!this.k || this.rate !== rate) {
      this.k = new this.ctor()
      this.k.init(this.params, this.seed, rate, Math.max(1, n), this.inRate?.(rate))
      const bad = (this.k as { error?(): string }).error?.()
      if (bad) { this.k = null; throw new Error(bad) }
      this.rate = rate
      if (this.pending !== null) { this.k.restore?.(this.pending); this.pending = null }
    }
    return this.k
  }
  step(inputs: Record<string, any>, n: number, rate_hz: number) {
    if (!(rate_hz > 0)) throw new Error('rate_hz required')
    const k = this.kernel(rate_hz, n)
    const ins = this.ins.map(id => { const v = inputs[id]; return v === undefined ? null : v instanceof Float64Array ? v : Float64Array.from(v) })
    const inN = ins.map(v => (v ? v.length : 0))
    const outs = this.outs.map(() => new Float64Array(n))
    k.process(ins, inN, outs, n)
    return Object.fromEntries(this.outs.map((id, i) => [id, outs[i]!]))
  }
  /** The kernel itself, for a caller that steps it many times with its own buffers (a feedback loop in the batch engine). */
  direct(rate_hz: number, maxBlock: number): RtKernel { return this.kernel(rate_hz, maxBlock) }
  snapshot() { return this.k?.snapshot?.() ?? null }
  /** live parameter change between steps (time-range overrides); before the first step it sets the init value */
  setParam(id: string, v: unknown) { if (this.k) this.k.set(id, v); else this.params = { ...this.params, [id]: v } }
  restore(s: any) { if (this.k) this.k.restore?.(s); else this.pending = s; return { restored: true } }
  reset() { this.k?.reset?.(); return { reset: true } }
}

/**
 * Shape from a field: the surface where `field` (a number expression of p, the same language as a view's
 * shape and solid; negative inside) is zero, polygonized by the Rust engine (rust/renat-ir polygon.rs:
 * marching tetrahedra, shared vertices, outward faces) inside the cube ±size on res³ cells. The engine hands
 * the mesh in as `__mesh` (computed once per parameter set); the topology is the expression's to decide.
 */
class FieldMesh implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step() { return { mesh: this.p.__mesh ?? { vertices: [], faces: [] } } }
}

/** A rectangular sheet (cloth, a membrane, a sail): width × length metres, cells × cells squares split in two. */
class Sheet implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step() {
    const { width, length, cells, height, upright } = this.p
    const nx = Math.max(1, Math.round(cells)), ny = Math.max(1, Math.round(cells * length / Math.max(1e-6, width)))
    const vertices: number[][] = [], faces: number[][] = []
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const u = (i / nx - 0.5) * width, v = (j / ny - 0.5) * length
      // flat at `height`, or upright (a curtain): standing in x–z, its top edge at `height`
      vertices.push(upright ? [u, 0, height - (j / ny) * length] : [u, v, height])
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1
      faces.push([a, b, d], [a, d, c])
    }
    return { mesh: { vertices, faces } }
  }
}

class SweepTube implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step(inputs: any) {
    const { segments: seg, sides, radius, turns, height, tube, depth } = this.p
    const prof: ArrayLike<number> | undefined = inputs.profile
    const sample = (u: number) => {
      if (!prof || prof.length === 0) return 0
      const x = u * (prof.length - 1), k = Math.floor(x), f = x - k
      const a = prof[k]!, b = prof[Math.min(prof.length - 1, k + 1)]!
      return a + (b - a) * f
    }
    const vertices: number[][] = []
    const faces: number[][] = []
    for (let i = 0; i < seg; i++) {
      const u = seg === 1 ? 0 : i / (seg - 1)
      const th = 2 * Math.PI * turns * u
      const c = [radius * Math.cos(th), radius * Math.sin(th), height * u]
      const t = [-radius * Math.sin(th) * 2 * Math.PI * turns, radius * Math.cos(th) * 2 * Math.PI * turns, height]
      const tl = Math.hypot(t[0]!, t[1]!, t[2]!) || 1
      const T = t.map(v => v / tl)
      let N = [-Math.cos(th), -Math.sin(th), 0]
      if (radius === 0) N = [1, 0, 0]
      const B = [T[1]! * N[2]! - T[2]! * N[1]!, T[2]! * N[0]! - T[0]! * N[2]!, T[0]! * N[1]! - T[1]! * N[0]!]
      const r = Math.max(0, tube * (1 + depth * sample(u)))
      for (let j = 0; j < sides; j++) {
        const a = 2 * Math.PI * j / sides
        vertices.push([0, 1, 2].map(d => c[d]! + r * (Math.cos(a) * N[d]! + Math.sin(a) * B[d]!)))
      }
    }
    for (let i = 0; i < seg - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const a0 = i * sides + j, a1 = i * sides + (j + 1) % sides
        // With B = T × N, the ring tangent crossed with the path tangent
        // points outwards. Positive normal displacement must expand the tube.
        faces.push([a0, a1, a0 + sides], [a1, a1 + sides, a0 + sides])
      }
    }
    return { mesh: { vertices, faces } }
  }
}

/**
 * How a mesh is shown over time: each view control is its parameter plus whatever signal is connected
 * (turn in turns, scale as a factor, swell along normals as a fraction of the mesh size, hue 0..1).
 * The batch run passes the mesh through and emits the resolved controls on the timeline, so playback
 * without sound shows the same thing; during realtime playback the workspace reads the same inputs
 * from the audio thread (rtplan taps) and draws on the GPU every frame.
 */
class MeshView implements Instance {
  p: any = {}
  init(params: any) { this.p = params; this.made = null; return { ready: true } }
  /**
   * 0.1.35: one world of things. A view's own form and every view joined to it (`with1`..`with4`, each another
   * mesh_view's `thing`, itself perhaps a world) are one mesh, in that order; `parts` says which vertices and faces
   * are whose: `at` is the path of `with` numbers from this view ([] its own form, [2, 1]: with2's with1). Each part
   * keeps its own view's material, surface laws, motion and bodies (the workspace and the engine read them from
   * that node), and they all move in one physical world. No other view joined: the form as it is (no `parts`).
   */
  private made: { key: unknown[]; mesh: any } | null = null
  /** this view as a thing for another world: its world, and how its own form moves (when it is alone) */
  private thingMade: { key: unknown; mesh: any } | null = null
  private thing(inputs: any): any {
    const w = this.world(inputs)
    if (Array.isArray(w.parts)) return w
    const had = this.thingMade; if (had && had.key === w) return had.mesh
    const mesh = { vertices: w.vertices, faces: w.faces, body: this.body() }
    this.thingMade = { key: w, mesh }
    return mesh
  }
  /** how this view's own form moves, for a world it is in (0.1.36: a soft form's matter too) */
  private body() {
    const p = this.p
    return { bodies: String(p.bodies ?? 'points'), motion: String(p.motion ?? ''), bounce: Number(p.bounce ?? 0.5), friction: Number(p.friction ?? 0),
      ...(String(p.sound ?? '').trim() ? { sound: String(p.sound).trim(), resonance: Number(p.resonance ?? 1), sound_gain: Number(p.sound_gain ?? 1) } : {}),
      ...(p.bodies === 'soft' ? { pin: String(p.pin ?? ''), stretch: Number(p.stretch ?? 0), limp: Number(p.limp ?? 0.5), pressure: Number(p.pressure ?? 0) } : {}) }
  }
  private world(inputs: any): any {
    const own = inputs.mesh ?? { vertices: [], faces: [] }
    const withs = [1, 2, 3, 4].map(k => inputs[`with${k}`] as any)
    // how this view's own form moves, for the world it is in (its own static values: what the engine needs)
    const body = this.body()
    if (withs.every(w => !w)) return own
    const key = [own, ...withs]
    if (this.made && this.made.key.every((x, i) => x === key[i])) return this.made.mesh
    const vertices: number[][] = [...own.vertices], faces: number[][] = [...own.faces]
    const parts: { at: number[]; from: number; count: number; faces_from: number; faces_count: number; body?: typeof body }[] = [{ at: [], from: 0, count: own.vertices.length, faces_from: 0, faces_count: own.faces.length, body }]
    withs.forEach((w, i) => {
      if (!w?.vertices?.length) return
      const v0 = vertices.length, f0 = faces.length
      for (const v of w.vertices) vertices.push(v)
      for (const f of w.faces) faces.push(f.map((j: number) => j + v0))
      const sub = Array.isArray(w.parts) ? w.parts : [{ at: [], from: 0, count: w.vertices.length, faces_from: 0, faces_count: w.faces.length, body: w.body }]
      for (const q of sub) parts.push({ at: [i + 1, ...q.at], from: q.from + v0, count: q.count, faces_from: q.faces_from + f0, faces_count: q.faces_count, body: q.body })
    })
    const mesh = { vertices, faces, parts }
    this.made = { key, mesh }
    return mesh
  }
  /** 0.1.4: a view control over the timeline (time ranges, ramps): the engine sets it before each piece */
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(inputs: any, n: number) {
    const ctl = (id: string) => {
      const base = Number(this.p[id]), x: ArrayLike<number> | undefined = inputs[id], o = new Float64Array(n)
      for (let i = 0; i < n; i++) o[i] = base + (x && i < x.length ? x[i]! : 0)
      return o
    }
    // 0.1.1: `shape` (a field expression, drawn by the GPU) and its four live values s1..s4
    // 0.1.18: the sun as signals, both ways: inputs add to it (an envelope, an LFO moves the light), outputs give it
    // to the rest of the work (a sound follows the light); daylight = the sun's direct light, as the studio's key light
    const el = ctl('sun_elevation'), az = ctl('sun_azimuth'), day = new Float64Array(n)
    for (let i = 0; i < n; i++) day[i] = Math.max(0, Math.min(1, Math.sin((el[i]! * Math.PI) / 180) * 3))
    return { shown: this.world(inputs), thing: this.thing(inputs), turn_now: ctl('turn'), scale_now: ctl('scale'), swell_now: ctl('swell'), hue_now: ctl('hue'), s1_now: ctl('s1'), s2_now: ctl('s2'), s3_now: ctl('s3'), s4_now: ctl('s4'),
      sun_elevation_now: el, sun_azimuth_now: az, daylight_now: day }
  }
}

/** Points under a force field, without drawing them (the engine adds hits/impact/centre from the Rust physics):
 *  the physics of mesh_view as a part of its own, for sound from a form's motion with or without a view. */
class PointsMotion implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(inputs: any, n: number) {
    const ctl = (id: string) => { const base = Number(this.p[id]), x: ArrayLike<number> | undefined = inputs[id], o = new Float64Array(n); for (let i = 0; i < n; i++) o[i] = base + (x && i < x.length ? x[i]! : 0); return o }
    return { s1_now: ctl('s1'), s2_now: ctl('s2'), s3_now: ctl('s3'), s4_now: ctl('s4') }
  }
}

/** A recorded take (sensor → work): stored samples, read back at their own rate. The engine hands the
 *  data in as `__data` (f32, from <work>/assets/<asset>.f32), so the work file holds only the hash. */
class Take implements Instance {
  p: any = {}
  d: Float32Array = new Float32Array(0)
  k = 0
  init(params: any) { this.p = params; this.d = params.__data instanceof Float32Array ? params.__data : new Float32Array(0); this.k = 0; return { ready: true } }
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(_inputs: any, n: number, rate_hz: number) {
    const o = new Float64Array(n), d = this.d, g = Number(this.p.gain), r = Number(this.p.rate_hz), off = Number(this.p.offset_s)
    // 0.1.1 trim: skip `start_s` into the recording, play `length_s` of it (0 = to its end)
    const skip = Number(this.p.start_s ?? 0) * r, len = Number(this.p.length_s ?? 0) * r
    const end = len > 0 ? Math.min(d.length, skip + len) : d.length
    for (let i = 0; i < n; i++) {
      const x = ((this.k + i) / rate_hz - off) * r + skip, j = Math.floor(x)
      if (x < skip || j < 0 || j >= end) continue
      const a = d[j]!, b = j + 1 < end ? d[j + 1]! : 0
      o[i] = g * (a + (b - a) * (x - j))
    }
    this.k += n
    return { out: o }
  }
  snapshot() { return { k: this.k } }
  restore(s: any) { this.k = Number(s?.k ?? 0); return { restored: true } }
  reset() { this.k = 0; return { reset: true } }
}

/** Mutable Instruments' voices (V2-IMPL-57): rendered by the Rust engine (renat-mi) over the whole piece; this
 * class only holds the place (the engine fills the outputs, capability dsp.native) */
class NativeVoice implements Instance {
  init() { return { ready: true } }
  setParam() {}
  step(_inputs: any, n: number) { return { out: new Float64Array(n), aux: new Float64Array(n) } }
}
/** (the Rust plan's kernels are named by these: renat-dsp kernels.rs MacroVoice / RingsVoice, block by block) */
class MacroVoice extends NativeVoice {}
class RingsVoice extends NativeVoice {}
class SpectralField extends NativeVoice {}
class TimeLens extends NativeVoice {}

/** a world's sounds (mesh_view `sounds`: rate, left, right), played from the start of the piece */
class WorldSound implements Instance {
  p: any = {}
  k = 0
  init(params: any) { this.p = params; this.k = 0; return { ready: true } }
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(inputs: any, n: number, rate_hz: number) {
    const l = new Float64Array(n), r = new Float64Array(n), w = inputs.sounds, g = Number(this.p.gain ?? 1)
    if (w && w.left && w.right) {
      const sr = Number(w.rate), a: ArrayLike<number> = w.left, b: ArrayLike<number> = w.right
      for (let i = 0; i < n; i++) {
        const x = ((this.k + i) / rate_hz) * sr, j = Math.floor(x), f = x - j
        if (j + 1 >= a.length) break
        l[i] = g * (a[j]! + (a[j + 1]! - a[j]!) * f); r[i] = g * (b[j]! + (b[j + 1]! - b[j]!) * f)
      }
    }
    this.k += n
    return { left: l, right: r }
  }
  snapshot() { return { k: this.k } }
  restore(s: any) { this.k = Number(s?.k ?? 0); return { restored: true } }
  reset() { this.k = 0; return { reset: true } }
}

// ------------------------------------------------------------------ manifests
interface Def {
  name: string
  title: string
  /** Instance class (batch-only, e.g. geometry) or the name of a realtime kernel in kernels.ts */
  kernel: Ctor | string
  capabilities: string[]
  ports: PortSpec[]
  parameters: ParamSpec[]
  stateful: boolean
  state_schema?: Record<string, string>
}

const ENUM = (id: string, def: string, choices: string[]): ParamSpec => ({ id, type: 'enum', default: def, choices, update: 'live', modulatable: false })
/** Signal primitives may run at control or audio rate: the node chooses (NodeDoc.domain). */
const POLY = 'signal.domain-polymorphic'
const audio = (id: string, d: 'in' | 'out', unit = '1', extra: Partial<PortSpec> = {}) => sig(id, d, unit, { time_domain: 'audio', ...extra })

const DEFS: Def[] = [
  {
    name: 'oscillator', title: 'Oscillator', kernel: 'Oscillator', capabilities: ['signal.generate', 'signal.periodic', POLY], stateful: true,
    state_schema: { phase: 'cycles', a: '1', o: '1', da: '1', dof: '1', left: 'samples' },
    ports: [sig('freq_mod', 'in', 'Hz', { optional: true }), sig('phase_mod', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [
      num('freq', 0.5, [0, 20000], 'Hz'), num('amp', 1, [null, null]), num('offset', 0, [null, null]),
      num('phase', 0, [0, 1], '1', 'rebuild'), ENUM('shape', 'sine', ['sine', 'triangle', 'saw', 'square']),
      { id: 'bandlimit', type: 'boolean', default: false, update: 'live', modulatable: false },
      // 0.1.3: amp and offset changes go in a straight line over this long (0: at once, as before 0.1.3)
      num('smooth_s', 0.005, [0, 1], 's'),
    ],
  },
  {
    name: 'noise', title: 'Noise', kernel: 'Noise', capabilities: ['signal.generate', 'signal.random', POLY], stateful: true,
    state_schema: { t: 'cells', k: 'samples' },
    ports: [sig('out', 'out')],
    parameters: [num('rate', 2, [0, 20000], 'Hz'), num('amp', 1, [null, null]), ENUM('kind', 'smooth', ['smooth', 'white'])],
  },
  {
    name: 'math', title: 'Math', kernel: 'MathOp', capabilities: ['signal.combine', POLY], stateful: false,
    ports: [sig('a', 'in', '1', { optional: true }), sig('b', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [ENUM('op', 'mul', ['add', 'sub', 'mul', 'div', 'min', 'max', 'pow']), num('scale_a', 1, [null, null]), num('b', 1, [null, null])],
  },
  {
    // V2-IMPL-77: a law over signals — the language of forms, colours and motions, once per sample of the node's
    // domain, with a state r of its own (r[n] = law(p = (s1,s2,s3), s = (s1..s4), t, r[n−1])): nonlinear maps, memory,
    // hysteresis, oscillators, gesture → sound rules learned from a demonstration. out = r.x, aux = r.y. The batch
    // engine and the audio thread run one implementation (renat-ir, natively and as WebAssembly).
    name: 'law', title: 'Law (signals)', kernel: 'Law', capabilities: ['signal.law', 'signal.state', POLY], stateful: true,
    state_schema: { r: 'state (3)', k: 'steps' },
    ports: [sig('s1', 'in', '1', { optional: true }), sig('s2', 'in', '1', { optional: true }), sig('s3', 'in', '1', { optional: true }), sig('s4', 'in', '1', { optional: true }), sig('out', 'out'), sig('aux', 'out')],
    parameters: [{ id: 'law', type: 'string', default: 'vec3(s1, 0.0, 0.0)', update: 'rebuild', modulatable: false },
      num('r0x', 0, [null, null], '1', 'rebuild'), num('r0y', 0, [null, null], '1', 'rebuild'), num('r0z', 0, [null, null], '1', 'rebuild')],
  },
  {
    name: 'map_range', title: 'Map range', kernel: 'MapRange', capabilities: ['signal.map', POLY], stateful: false,
    ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [
      num('in_min', -1, [null, null]), num('in_max', 1, [null, null]), num('out_min', 0, [null, null]), num('out_max', 1, [null, null]),
      num('curve', 1, [0.01, 100]), { id: 'clamp', type: 'boolean', default: true, update: 'live', modulatable: false },
    ],
  },
  {
    name: 'integrator', title: 'Leaky integrator', kernel: 'Integrator', capabilities: ['signal.state', 'signal.integrate', POLY], stateful: true,
    state_schema: { y: 'output units' },
    ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [num('gain', 1, [null, null]), num('leak', 0.5, [0, 1e6], 'Hz'), num('initial', 0, [null, null], '1', 'rebuild')],
  },
  {
    name: 'filter', title: 'Filter (biquad)', kernel: 'Biquad', capabilities: ['signal.filter', 'dsp.biquad', POLY], stateful: true,
    state_schema: { s: 'x1,x2,y1,y2' },
    ports: [sig('in', 'in', '1', { optional: true }), sig('cutoff_mod', 'in', 'octave', { optional: true }), sig('out', 'out')],
    parameters: [
      ENUM('type', 'lowpass', ['lowpass', 'highpass', 'bandpass', 'notch', 'peak', 'lowshelf', 'highshelf']),
      num('freq', 1000, [0.001, 24000], 'Hz'), num('q', 0.7071, [0.01, 100]), num('gain_db', 0, [-48, 48], 'dB'),
    ],
  },
  {
    name: 'delay', title: 'Delay', kernel: 'Delay', capabilities: ['signal.delay', 'dsp.echo', POLY], stateful: true,
    state_schema: { w: 'write index', buf: 'samples' },
    ports: [sig('in', 'in', '1', { optional: true }), sig('time_mod', 'in', 's', { optional: true }), sig('out', 'out')],
    parameters: [num('delay_s', 0.25, [0, 60], 's'), num('max_delay_s', 2, [0.001, 60], 's', 'rebuild'), num('feedback', 0.4, [-0.999, 0.999]), num('mix', 0.5, [0, 1])],
  },
  {
    // V2-IMPL-96: a response computed elsewhere (a module, a recording) played in the audio thread: `ir`'s first
    // length_s is the response; partitioned FFT, 128 samples of latency (aligned by Table)
    name: 'convolve', title: 'Convolve (impulse response)', kernel: 'Convolve', capabilities: ['signal.process', 'dsp.convolution'], stateful: true,
    state_schema: { ir: 'response captured so far', frames: 'input spectra' },
    ports: [audio('in', 'in', '1', { optional: true }), audio('ir', 'in', '1', { optional: true }), audio('out', 'out')],
    parameters: [num('length_s', 1, [0.01, 4], 's', 'rebuild'), num('mix', 1, [0, 1]), num('gain', 1, [0, 4])],
  },
  {
    name: 'envelope', title: 'Envelope (ADSR)', kernel: 'Adsr', capabilities: ['signal.envelope', POLY], stateful: true,
    state_schema: { v: 'level', stage: 'stage', gate: 'gate' },
    ports: [sig('gate', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [num('attack_s', 0.01, [0, 60], 's'), num('decay_s', 0.2, [0, 60], 's'), num('sustain', 0.6, [0, 1]), num('release_s', 0.5, [0, 60], 's')],
  },
  {
    name: 'shaper', title: 'Waveshaper', kernel: 'Shaper', capabilities: ['signal.nonlinear', POLY], stateful: false,
    ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [ENUM('mode', 'soft', ['soft', 'hard', 'fold']), num('drive', 1, [0, 1000]), num('level', 1, [null, null])],
  },
  {
    name: 'slew', title: 'Slew / lag', kernel: 'Slew', capabilities: ['signal.smooth', POLY], stateful: true,
    state_schema: { y: 'output units' },
    ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [num('time_s', 0.05, [0, 60], 's'), num('fall_s', 0, [0, 60], 's')],
  },
  {
    name: 'to_audio', title: 'Control → audio', kernel: 'ToAudio', capabilities: ['signal.rate-convert'], stateful: true,
    ports: [sig('in', 'in', '1', { optional: true }), audio('out', 'out')],
    parameters: [],
  },
  {
    name: 'to_control', title: 'Audio → control', kernel: 'ToControl', capabilities: ['signal.rate-convert', 'signal.analyse'], stateful: false,
    ports: [audio('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [ENUM('mode', 'rms', ['rms', 'peak', 'mean'])],
  },
  {
    name: 'audio_out', title: 'Audio out', kernel: 'AudioOut', capabilities: ['io.audio-output'], stateful: false,
    ports: [audio('left', 'in', '1', { optional: true }), audio('right', 'in', '1', { optional: true }), audio('out_left', 'out'), audio('out_right', 'out')],
    parameters: [num('gain', 0.5, [0, 4]), { id: 'mute', type: 'boolean', default: false, update: 'live', modulatable: false }],
  },
  {
    name: 'field_mesh', title: 'Shape from a field', kernel: FieldMesh, capabilities: ['geometry.mesh', 'geometry.field'], stateful: false,
    ports: [{ id: 'mesh', direction: 'out', type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole' }],
    parameters: [
      { id: 'field', type: 'string', default: 'length(p) - 1', update: 'rebuild', modulatable: false },
      num('size', 1.5, [0.001, 1000], 'm', 'rebuild'), { id: 'res', type: 'integer', default: 32, range: [2, 128], update: 'rebuild', modulatable: false },
      // 0.1.2: a field that reads t is drawn at the playhead's time by a view without a motion (its topology
      // changes over the piece); the mesh output itself (motion, collisions, the batch) is the form at t = 0
      // 0.1.1: s1..s4 the field reads (values to turn by hand: the form, and its topology, follow)
      ...[1, 2, 3, 4].map(k => num(`s${k}`, 0, [null, null], '1', 'rebuild')),
      // 0.1.3: each vertex moved onto the surface itself (two Newton steps along the field's gradient): a surface cut
      // from a grid lies off a curved one by up to a cell, which shows as rings and fluting where light grazes
      { id: 'snap', type: 'boolean', default: true, update: 'rebuild', modulatable: false },
      // 0.1.4: made lighter within this many metres (meshoptimizer, in the engine): most of a marching-cubes mesh lies
      // on smooth stretches; the physics, the view and the film all take the lighter form. 0 = as cut
      num('simplify', 0, [0, 0.1], 'm', 'rebuild'),
    ],
  },
  {
    // 0.1.0: a sheet to make soft (mesh_view bodies: soft) — cloth, a membrane, a sail, a curtain
    name: 'sheet', title: 'Sheet', kernel: Sheet, capabilities: ['geometry.mesh'], stateful: false,
    ports: [{ id: 'mesh', direction: 'out', type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole' }],
    parameters: [
      num('width', 1, [0.01, 100], 'm'), num('length', 1, [0.01, 100], 'm'),
      { id: 'cells', type: 'integer', default: 24, range: [1, 120], update: 'live', modulatable: false },
      num('height', 1, [-1000, 1000], 'm'),
      { id: 'upright', type: 'boolean', default: false, update: 'live', modulatable: false },
    ],
  },
  {
    name: 'sweep_tube', title: 'Sweep tube', kernel: SweepTube, capabilities: ['geometry.mesh', 'geometry.sweep', 'map.time-to-form'], stateful: false,
    ports: [
      { ...sig('profile', 'in', '1', { optional: true }), time_domain: 'static', buffering: 'whole' },
      { id: 'mesh', direction: 'out', type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole' },
    ],
    parameters: [
      { id: 'segments', type: 'integer', default: 160, range: [2, 4000], update: 'live', modulatable: false },
      { id: 'sides', type: 'integer', default: 10, range: [3, 64], update: 'live', modulatable: false },
      num('radius', 1, [0, 1000], 'm'), num('turns', 3, [0, 1000]), num('height', 2, [-1000, 1000], 'm'),
      num('tube', 0.15, [0, 100], 'm'), num('depth', 0.8, [-10, 10]),
    ],
  },
  {
    name: 'mix', title: 'Mixer', kernel: 'Mix', capabilities: ['signal.combine', 'signal.mix', POLY], stateful: false,
    ports: [...[1, 2, 3, 4, 5, 6, 7, 8].map(k => sig(`in${k}`, 'in', '1', { optional: true })), sig('out', 'out')],
    parameters: [...[1, 2, 3, 4, 5, 6, 7, 8].map(k => num(`g${k}`, 1, [-4, 4])), num('gain', 1, [0, 4])],
  },
  {
    // space: where a sound is (left–right, distance), the same position a view can draw
    name: 'pan', title: 'Pan (position, distance)', kernel: 'Pan', capabilities: ['signal.space', 'signal.pan', POLY], stateful: false,
    ports: [sig('in', 'in', '1', { optional: true }), sig('pos', 'in', '1', { optional: true }), sig('dist', 'in', 'm', { optional: true }), sig('left', 'out'), sig('right', 'out')],
    parameters: [num('pos', 0, [-1, 1]), num('dist', 1, [0, 1000], 'm')],
  },
  {
    // space in 3D: the same point a mesh view draws at; direction, distance level and arrival time (Doppler)
    name: 'place', title: 'Place (3D position)', kernel: 'Place', capabilities: ['signal.space', 'signal.pan', POLY], stateful: true,
    state_schema: { w: 'write index of the travel line', buf: 'the travel line (sound on its way)', dh: 'distance history (for the time the sound left)', qh: 'direction history', sx: 'gliding x', sy: 'gliding y', sz: 'gliding z', ux: 'first glide stage x', uy: 'first glide stage y', uz: 'first glide stage z', hl: 'left head filter (x1, y1)', hr: 'right head filter (x1, y1)', pn: 'the ear filters (left notch x1, x2, y1, y2; right the same; left and right low-pass)', fb: 'the tail lines', fw: 'their write positions', primed: '1 after the first sample' },
    ports: [sig('in', 'in', '1', { optional: true }), sig('x', 'in', 'm', { optional: true }), sig('y', 'in', 'm', { optional: true }), sig('z', 'in', 'm', { optional: true }), sig('left', 'out'), sig('right', 'out')],
    parameters: [num('x', 0, [-1000, 1000], 'm'), num('y', 1, [-1000, 1000], 'm'), num('z', 0, [-1000, 1000], 'm'),
      num('glide_s', 0.005, [0, 10], 's'), num('speed_ms', 343, [1, 1e6], 'm/s', 'rebuild'), num('max_dist_m', 100, [0, 10000], 'm', 'rebuild'),
      // 0.1.1: a room around the listener (first reflections from its walls; 0 = no walls on that axis)
      num('room_w', 0, [0, 1000], 'm'), num('room_d', 0, [0, 1000], 'm'), num('room_h', 0, [0, 1000], 'm'), num('absorb', 0.3, [0, 1]),
      // 0.1.2: 1 = a head between the ears (shadow and time around it; for headphones) instead of the pan
      { id: 'head', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.3: the room's diffuse tail at this level (0 = none; needs all three room sizes; dies in Sabine's time)
      num('tail', 0, [0, 4]),
      // 0.1.6: the outer ear's cues on the direct sound, this much (0 = none): a notch that rises with the source's
      // height (about 6 kHz below, 8 kHz level, 10.8 kHz above) and a duller sound from behind
      { id: 'pinna', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 }],
  },
  {
    // the physics of mesh_view as a part of its own (independent review 2026-12-10, A1): a form's points under a
    // force field, a solid, a crowd — as sound (hits, impact) and place (centre), with no view needed. The same
    // Rust steps as mesh_view 0.1.12 (a moving solid's speed, the shared crowd push, exact gradient)
    name: 'points_motion', title: 'Points in motion', kernel: PointsMotion, capabilities: ['motion.collisions', 'motion.rev2'], stateful: false, // 0.1.1: motion revision 2 (as mesh_view 0.1.13)
    ports: [
      { id: 'mesh', direction: 'in', type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole', optional: true },
      ...[1, 2, 3, 4].map(k => sig(`s${k}`, 'in', '1', { optional: true })),
      ...[1, 2, 3, 4].map(k => sig(`s${k}_now`, 'out')),
      sig('hits', 'out'), sig('impact', 'out', 'm/s'), sig('centre_x', 'out', 'm'), sig('centre_y', 'out', 'm'), sig('centre_z', 'out', 'm'),
    ],
    parameters: [...[1, 2, 3, 4].map(k => num(`s${k}`, 0, [null, null])),
      { id: 'motion', type: 'string', default: 'vec3(0.0, 0.0, -9.8)', update: 'live', modulatable: false },
      num('damping', 0.5, [0, 100]), { id: 'motion_hz', type: 'integer', default: 240, range: [1, 1000], update: 'live', modulatable: false },
      { id: 'solid', type: 'string', default: 'p.z + 1.0', update: 'live', modulatable: false },
      { id: 'bounce', type: 'number', default: 0.5, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'friction', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      num('spacing', 0, [0, 100], 'm')],
  },
  {
    // Plaits (Mutable Instruments, Emilie Gillet, MIT): 24 synthesis engines in one voice — each with three timbre
    // controls (harmonics, timbre, morph), a strike (trigger) through its own low-pass gate (decay, colour) or a level
    // (a VCA), an out and an aux (each engine's second voice: a sub, a variant, a raw signal). The six-operator FM
    // engines read the trigger as a gate — a key held down (their DX envelopes release when it falls: a one-sample
    // pulse is all but silent); the others strike on its rising edge. Rendered by the Rust
    // engine at 48 kHz: the whole piece at once in a batch render, block by block in its realtime plan (export, the
    // native player); the browser's own audio thread cannot run it
    name: 'macro_voice', title: 'Macro voice (Plaits)', kernel: MacroVoice, capabilities: ['signal.generate', 'dsp.native'], stateful: false,
    ports: [audio('note', 'in', 'semitone', { optional: true }), audio('harmonics', 'in', '1', { optional: true }), audio('timbre', 'in', '1', { optional: true }),
      audio('morph', 'in', '1', { optional: true }), audio('trigger', 'in', '1', { optional: true }), audio('level', 'in', '1', { optional: true }),
      audio('out', 'out'), audio('aux', 'out')],
    parameters: [ENUM('engine', 'virtual_analog', ['virtual_analog_vcf', 'phase_distortion', 'six_op_fm_1', 'six_op_fm_2', 'six_op_fm_3', 'wave_terrain', 'string_machine', 'chiptune',
      'virtual_analog', 'waveshaping', 'fm', 'grain', 'additive', 'wavetable', 'chord', 'speech', 'swarm', 'noise', 'particle', 'string', 'modal', 'bass_drum', 'snare_drum', 'hi_hat']),
      num('note', 48, [-24, 120], 'semitone'), num('harmonics', 0.5, [0, 1]), num('timbre', 0.5, [0, 1]), num('morph', 0.5, [0, 1]),
      num('decay', 0.5, [0, 1]), num('colour', 0.5, [0, 1]), num('fm_amount', 0, [-1, 1]), num('timbre_amount', 0, [-1, 1]), num('morph_amount', 0, [-1, 1])],
  },
  {
    // Rings (Mutable Instruments, MIT): a resonator — modal bodies, sympathetic strings, inharmonic strings, FM voices,
    // a string machine — excited by its `in` (any sound) or, without one, by its own exciter at each `strum`; polyphonic
    // (1, 2 or 4 voices ringing on). out is the whole sound; aux its side (Rings' odd voices minus its even ones, or with
    // one voice its two sets of harmonics): out ± aux is a stereo pair. Both voices run the modules' own 24-sample
    // blocks whatever the host's block (0.5 ms later than their input), so every render of a work gives the same
    // samples. Rendered by the Rust engine at 48 kHz, like macro_voice
    name: 'resonator', title: 'Resonator (Rings)', kernel: RingsVoice, capabilities: ['signal.process', 'dsp.native'], stateful: false,
    ports: [audio('in', 'in', '1', { optional: true }), audio('strum', 'in', '1', { optional: true }), audio('note', 'in', 'semitone', { optional: true }),
      audio('structure', 'in', '1', { optional: true }), audio('brightness', 'in', '1', { optional: true }), audio('damping', 'in', '1', { optional: true }),
      audio('position', 'in', '1', { optional: true }), audio('out', 'out'), audio('aux', 'out')],
    parameters: [ENUM('model', 'modal', ['modal', 'sympathetic_strings', 'inharmonic_string', 'fm_voice', 'sympathetic_quantized', 'string_and_reverb']),
      { id: 'polyphony', type: 'integer', default: 2, range: [1, 4], update: 'rebuild', modulatable: false },
      num('tonic', 40, [0, 120], 'semitone'), num('structure', 0.4, [0, 1]), num('brightness', 0.6, [0, 1]), num('damping', 0.6, [0, 1]), num('position', 0.3, [0, 1]),
      { id: 'chord', type: 'integer', default: 0, range: [0, 10], update: 'live', modulatable: false }],
  },
  {
    // the spectrum of a sound as a field (V2-IMPL-58, renat-dsp spectral.rs): every frequency bin keeps a state of three
    // channels that a law in the field language rewrites each frame — r' = law(p, v, t, s, r, l) with p = (|in1|, |in2|,
    // f / nyquist) at the bin, v = (r.x below, r.x above, in1's frequency deviation in bins), l = the neighbours' mean
    // state minus its own, t, s = s1..s4. r.x is heard as out, r.y as aux (phase-vocoded: a held spectrum keeps its
    // pitch). Cross-synthesis, freezes, blur and drift, gates, reaction–diffusion on a spectrum fed by a sound. Frames of
    // `size` samples at 4× overlap; out and aux are `size` samples late. Rendered by the Rust engine at 48 kHz
    name: 'spectral_field', title: 'Spectral field', kernel: SpectralField, capabilities: ['signal.process', 'dsp.native'], stateful: false,
    ports: [audio('in1', 'in', '1', { optional: true }), audio('in2', 'in', '1', { optional: true }),
      audio('s1', 'in', '1', { optional: true }), audio('s2', 'in', '1', { optional: true }), audio('s3', 'in', '1', { optional: true }), audio('s4', 'in', '1', { optional: true }),
      audio('out', 'out', '1', { latency_s: 2048 / 48000 }), audio('aux', 'out', '1', { latency_s: 2048 / 48000 })],
    parameters: [{ id: 'law', type: 'string', default: 'vec3(p.x, p.x, 0.0)', update: 'rebuild', modulatable: false },
      { id: 'start', type: 'string', default: 'vec3(0.0, 0.0, 0.0)', update: 'rebuild', modulatable: false },
      { id: 'size', type: 'integer', default: 2048, range: [256, 16384], update: 'rebuild', modulatable: false },
      // 0.1.1 (V2-IMPL-65): `law` — the state's third channel moves each bin in frequency, r.z bins (shifting,
      // inharmonic stretching, detuning, spectral vibrato as laws); `kept` — r.z is only state (as 0.1.0)
      ENUM('frequency', 'kept', ['kept', 'law']),
      // 0.1.1: `binaural` — spatial spectra: r.x heard through measured ears (MIT KEMAR) from the azimuth r.y (−1…1:
      // −180°…180°, positive right), each bin from its own place; out = left ear, aux = right ear
      ENUM('space', 'stereo', ['stereo', 'binaural']),
      // 0.1.2 (V2-IMPL-82): how moved energy keeps its phase. `bins` — each bin by itself (as 0.1.1); `peaks` — each
      // spectral peak and its region move whole, phase-locked to the peak, the peak's phase continued across frames,
      // arrivals at one bin summed as signals (Laroche & Dolson 1999). Measured: peaks keep the level (−0.6…−0.9 dB
      // against −1.8…−2.9 dB) and leave far less out of place in glides (−26.6 → −33.7 dB) and compressions where
      // partials land on each other (−39.7 → −51.9 dB); a constant fractional shift is cleaner by bins (−51.0 against
      // −42.3 dB)
      ENUM('phase', 'bins', ['bins', 'peaks'])],
  },
  {
    // a lens on a sound's own past (V2-IMPL-61, Signalsmith Stretch, MIT): a read head moving at `rate` through what
    // has sounded — slower, held at 0, backwards below 0, never ahead of the present, at most `memory_s` back — heard
    // at its own pitch (`pitch` semitones; `formant` moves the formants apart from it). Time-stretch, freeze, reverse,
    // scrub and pitch from one control; the rate and pitch inputs (read per block) override the values. Two channels,
    // 0.12 s late (compensated). Rendered by the Rust engine
    name: 'time_lens', title: 'Time lens', kernel: TimeLens, capabilities: ['signal.process', 'dsp.native'], stateful: false,
    ports: [audio('in1', 'in', '1', { optional: true }), audio('in2', 'in', '1', { optional: true }),
      audio('rate', 'in', '1', { optional: true }), audio('pitch', 'in', 'semitone', { optional: true }),
      audio('out1', 'out', '1', { latency_s: 0.12 }), audio('out2', 'out', '1', { latency_s: 0.12 })],
    parameters: [num('rate', 1, [-8, 8]), num('pitch', 0, [-48, 48], 'semitone'), num('formant', 0, [-24, 24], 'semitone'),
      { id: 'memory_s', type: 'number', default: 60, range: [1, 600], unit: 's', update: 'rebuild', modulatable: false, smoothing_s: 0 }],
  },
  {
    // a world's own sound (mesh_view ≥ 0.1.41 `sounds`): its strikes and slides as they were rung, left and right
    name: 'world_sound', title: 'World sound', kernel: WorldSound, capabilities: ['signal.source', POLY], stateful: true,
    state_schema: { k: 'samples played' },
    ports: [{ id: 'sounds', direction: 'in', type: 'world.sound', unit: '1', time_domain: 'static', latency_s: 0, buffering: 'whole', optional: true },
      sig('left', 'out'), sig('right', 'out')],
    parameters: [num('gain', 1, [0, 16])],
  },
  {
    // sensor: a recorded take (microphone today); the data lives beside the work, the node holds its hash
    name: 'take', title: 'Recorded take', kernel: Take, capabilities: ['signal.asset', 'signal.source', POLY], stateful: true,
    state_schema: { k: 'samples played' },
    ports: [sig('out', 'out')],
    parameters: [{ id: 'asset', type: 'string', default: '', update: 'rebuild', modulatable: false },
      num('rate_hz', 48000, [1, 384000], 'Hz', 'rebuild'), num('gain', 1, [0, 4]), num('offset_s', 0, [0, 3600], 's'),
      // 0.1.1: trim — where in the recording to start, and how much of it (0 = to its end)
      num('start_s', 0, [0, 3600], 's'), num('length_s', 0, [0, 3600], 's'),
      // 0.1.2: 1 = while playing, the live input (microphone: the audience, the room) in place of the recording;
      // the batch render and export keep the recording (record the performance to keep it)
      { id: 'live', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.3: which sensor channel the take holds, and plays live when marked live: '' a microphone (audio), or a
      // body channel `body.<name>` (src/core/body.ts: presence, energy, cx, cy, spread, dx, dy, light — the camera
      // image as the person sees themselves, y up; not a position in the room). Provenance and frame of reference in
      // the take itself; while the camera is on and the piece plays, a live body take plays the camera's channel
      { id: 'source', type: 'string', default: '', update: 'live', modulatable: false }],
  },
  {
    name: 'chance', title: 'Random events', kernel: 'Chance', capabilities: ['signal.random', 'signal.trigger', POLY], stateful: true,
    state_schema: { k: 'sample index', since: 'samples since the last fire', left: 'gate samples left', prev: 'last clock input', val: 'held value' },
    ports: [sig('clock', 'in', '1', { optional: true }), sig('gate', 'out'), sig('value', 'out')],
    parameters: [
      num('rate_hz', 0.5, [0, 1000], 'Hz'), num('probability', 1, [0, 1]), num('min_gap_s', 0, [0, 60], 's'), num('length_s', 0.05, [0, 60], 's'),
      num('lo', 0, [null, null]), num('hi', 1, [null, null]), { id: 'values', type: 'string', default: '', update: 'rebuild', modulatable: false },
    ],
  },
  {
    // a sound written in Faust (faust.grame.fr), compiled by the host to WebAssembly and run in the batch render
    // and live alike (V2-IMPL-24): the language RENAT AI and people can write DSP in, without a new engine here
    name: 'faust', title: 'Faust program', kernel: 'Faust', capabilities: ['signal.dsp', 'signal.generate', 'signal.process'], stateful: true,
    state_schema: { t: 'samples since the start', dsp: "the program's memory (its whole state)" },
    ports: [audio('in1', 'in', '1', { optional: true }), audio('in2', 'in', '1', { optional: true }),
      ...[1, 2, 3, 4].map(k => sig(`k${k}`, 'in', '1', { optional: true })), audio('out1', 'out'), audio('out2', 'out')],
    parameters: [{ id: 'code', type: 'string', default: 'import("stdfaust.lib");\nprocess = os.osc(220) * 0.2 <: _, _;', update: 'rebuild', modulatable: false }],
  },
  {
    name: 'steps', title: 'Step sequencer', kernel: 'Steps', capabilities: ['signal.sequence', 'signal.generate', POLY], stateful: true,
    state_schema: { idx: 'step (−1 before the first clock edge)', prev: 'last clock input', prevR: 'last reset input' },
    ports: [sig('clock', 'in', '1', { optional: true }), sig('reset', 'in', '1', { optional: true }), sig('value', 'out'), sig('gate', 'out')],
    parameters: [{ id: 'values', type: 'string', default: '0 0 0 0', update: 'rebuild', modulatable: false }],
  },
  {
    // 0.1.14: render plain | studio and the studio's material; 0.1.15: grain; 0.1.16: sky and sun; 0.1.17: clouds and haze; 0.1.18: the sun as signals in and out; 0.1.19: lens and tone (manifest only); 0.1.20: bodies (rigid pieces); 0.1.21: joints and reach; 0.1.22: gi; 0.1.23: orbit and tilt; 0.1.24: hinges; 0.1.25: reflect; 0.1.26: surface laws; 0.1.27: bloom, vignette, film_grain; 0.1.28: soft forms; 0.1.29: floor laws; 0.1.30: fog and godrays; 0.1.31: path traced films; 0.1.32: transmission, ior, thickness, sheen, iridescence; 0.1.33: aim, zoom; 0.1.34: the stage (environment); 0.1.35: one world of things (with1..with4, thing); 0.1.36: soft things in a world (Jolt); 0.1.37: emission; 0.1.38: a soft form alone moves as a world of one soft thing; 0.1.39: struck_part; 0.1.40: world_field; 0.1.41: the world's own sound (sound, resonance, sound_gain, ground_sound; sounds); 0.1.42: ring_field (the world's ringing as a force); 0.1.43: bodies=field (a field living on the surface: field_start, field_reach, field_height, field_sub; field_a..c); 0.1.44: sound_space (stereo | binaural: the world heard through measured ears)
    name: 'mesh_view', title: 'Mesh view (live)', kernel: MeshView, capabilities: ['view.mesh', 'map.signal-to-view', 'motion.collisions'], stateful: false,
    ports: [
      { id: 'mesh', direction: 'in', type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole', optional: true },
      sig('turn', 'in', 'turn', { optional: true }), sig('scale', 'in', '1', { optional: true }), sig('swell', 'in', '1', { optional: true }), sig('hue', 'in', '1', { optional: true }),
      ...[1, 2, 3, 4].map(k => sig(`s${k}`, 'in', '1', { optional: true })),
      // 0.1.18: the sun moved by a signal (degrees added to sun_elevation / sun_azimuth)
      sig('sun_elevation', 'in', 'deg', { optional: true }), sig('sun_azimuth', 'in', 'deg', { optional: true }),
      { id: 'shown', direction: 'out', type: 'geometry.mesh', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole' },
      // 0.1.35: one world of things — other views joined to this one (each keeps its own material, laws, motion and
      // bodies; all of them move in one physical world and are drawn and traced together), and this view as a thing
      // for another world
      ...[1, 2, 3, 4].map(k => ({ id: `with${k}`, direction: 'in' as const, type: 'world.thing', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static' as const, latency_s: 0, buffering: 'whole' as const, optional: true })),
      { id: 'thing', direction: 'out', type: 'world.thing', unit: 'm', coordinate: 'right-handed z-up', time_domain: 'static', latency_s: 0, buffering: 'whole' },
      sig('turn_now', 'out', 'turn'), sig('scale_now', 'out'), sig('swell_now', 'out'), sig('hue_now', 'out'),
      ...[1, 2, 3, 4].map(k => sig(`s${k}_now`, 'out')),
      // 0.1.18: the sun as it is at each moment, and the daylight it gives (0..1), for the rest of the work
      sig('sun_elevation_now', 'out', 'deg'), sig('sun_azimuth_now', 'out', 'deg'), sig('daylight_now', 'out'),
      // 0.1.7: what the moving points' collisions with the solid sound like, per control sample: new contacts
      // (a point resting on the solid counts once) and the sum of their speeds into the surface (m/s). The same
      // steps as the view draws (Rust CPU reference of the GPU kernel), from rest at the start of the piece
      sig('hits', 'out'), sig('impact', 'out', 'm/s'),
      // 0.1.10: where the moving points are, their centre (m, before the shape field), per control sample:
      // a sound placed there follows what is drawn. Without a motion: the mesh's centre
      sig('centre_x', 'out', 'm'), sig('centre_y', 'out', 'm'), sig('centre_z', 'out', 'm'),
      // 0.1.21: which piece was struck (bodies: pieces): the number (0, 1, …, in the form's order) of the piece hit
      // hardest by a new contact — of two that meet, the one moving slower before — held until the next contact.
      // A sound can give each piece its own voice (a chime its pitch). Points: 0
      sig('struck', 'out'),
      // 0.1.39: in a world, which thing the struck body belongs to (0 = this view's own form, then the parts in order:
      // with1's, …): each thing its own voice — glass, brass, silk. Held like struck
      sig('struck_part', 'out'),
      // 0.1.41: the world's own sound — every strike and every slide of every thing that has a `sound`, rung through
      // the measured modes of its material (ThreeDWorld PyImpact's mode tables and surface scans, BSD-2) at its size,
      // mass and speed, from the same steps the view draws; for `world_sound` (left and right, placed by the camera)
      { id: 'sounds', direction: 'out', type: 'world.sound', unit: '1', time_domain: 'static', latency_s: 0, buffering: 'whole' },
      // 0.1.43: a living field's channel means over the surface, per control sample (what the rest of the work hears)
      sig('field_a', 'out'), sig('field_b', 'out'), sig('field_c', 'out'),
    ],
    parameters: [num('turn', 0, [null, null], 'turn'), num('scale', 1, [0, 100]), num('swell', 0, [-10, 10]), num('hue', 0.47, [null, null]),
      ...[1, 2, 3, 4].map(k => num(`s${k}`, 0, [null, null])),
      // where each vertex goes: a field expression of p (position), n (normal), t (time, s) and s1..s4 (src/core/../rust/renat-ir); "p" = unchanged
      { id: 'shape', type: 'string', default: 'p', update: 'live', modulatable: false },
      // the colour of each vertex (rgb 0..1), same inputs as shape; "" = the hue
      { id: 'colour', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.3: the vertices move as points under a force field a = f(p, v, t, s1..s4) from rest at the mesh;
      // "" = still. Stepped motion_hz times a second; velocity decays by e^(−damping per second)
      { id: 'motion', type: 'string', default: '', update: 'live', modulatable: false },
      num('damping', 0.5, [0, 100]), { id: 'motion_hz', type: 'integer', default: 60, range: [1, 1000], update: 'live', modulatable: false },
      // 0.1.5: the light each vertex gets, a vector toward the light (its length = intensity) of p (where the vertex
      // is drawn), n (the drawn surface's normal), t and s1..s4; "" = the fixed light
      { id: 'light', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.8: a moving solid's own speed counts (a point resting on a sinking floor rides it instead of chattering)
      // 0.1.6: a solid the moving points cannot enter, a signed distance of p, t, s1..s4 (< 0 inside: "p.z + 1" is
      // the ground at z = −1); a point inside is moved out and its velocity into the surface reflected, keeping
      // `bounce` of it (0 stops, 1 elastic). "" = none. Only with a motion
      { id: 'solid', type: 'string', default: '', update: 'live', modulatable: false },
      { id: 'bounce', type: 'number', default: 0.5, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.9: while touching the solid, this share of the sliding speed goes each step (0 = slides freely)
      { id: 'friction', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.11: the moving points keep this far apart (not closer than at rest): a crowd piles instead of passing
      // through itself. 0 = none. Up to 32768 points (the close pairs are found in a grid).
      // 0.1.12: a point pushed by more than 3 others takes 3 / count of their push (a dense crowd blew apart),
      // and the solid's gradient is multiplied by 1 / 2h (the GPU matched the CPU only then)
      // 0.1.13: the crowd's sums in fixed point (any order gives the same bits): the GPU walks the cells without
      // merging them into the all-pairs order, which was three quarters of a large crowd's step (GTX 1660)
      { id: 'spacing', type: 'number', default: 0, range: [0, 10], unit: 'm', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.20: what moves (V2-IMPL-32): 'points' (each vertex on its own, as before) or 'pieces' (each connected
      // part of the form is one rigid body: it turns, rests, stacks and strikes the others; Rapier's deterministic
      // build in the Rust engine). The same motion force (read at points of each piece, so it can turn it), the same
      // solid (still), bounce, friction and damping, and the same answers (hits, impact, centre)
      // 0.1.28: 'soft' — the whole form one soft body (cloth, a membrane; closed and with `pressure`, inflated), as
      // Jolt Physics keeps it together (edges, shear, dihedral bends; XPBD), moved by the same force per vertex and
      // meeting the same still solid; `pin` (an expression of p at rest, > 0) holds those vertices where they are
      ENUM('bodies', 'points', ['points', 'pieces', 'soft', 'whole', 'field']),
      // 0.1.21: joints between pieces (bodies: pieces): pieces that come within `reach` (m) of each other at rest are
      // joined where they come closest — 'balls' turn freely about that point (chains, pendulums, mobiles), 'welds'
      // hold (a solid of several pieces). A piece within reach of the solid is held by it there (hung from a ceiling)
      // 0.1.24: 'hinges' turn only about `hinge_axis` (at rest): a door, a wheel on its axle, a seesaw on its fulcrum
      ENUM('joints', 'none', ['none', 'balls', 'welds', 'hinges']),
      ENUM('hinge_axis', 'y', ['x', 'y', 'z']),
      { id: 'reach', type: 'number', default: 0.05, range: [0, 1], unit: 'm', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.14: how the form is rendered (V2-IMPL-27): 'plain' (one light term, as before) or 'studio' (Three.js:
      // physical material, environment light, soft shadows, ambient occlusion, AgX). The material's values are
      // the work's (time ranges and Act edit them like any value): roughness, metalness, clearcoat, exposure
      ENUM('render', 'plain', ['plain', 'studio']),
      { id: 'roughness', type: 'number', default: 0.38, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'metalness', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'clearcoat', type: 'number', default: 0.35, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'exposure', type: 'number', default: 1, range: [0.05, 8], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.15: in the studio, each moving point drawn as a grain of this radius (m), coloured by its speed, read
      // straight from the motion's own state on the GPU; 0 = the surface (as before)
      { id: 'grain', type: 'number', default: 0, range: [0, 10], unit: 'm', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.16: the studio's light from a physical sky: the sky, the light it gives the form (environment) and the sun's
      // key light all from one sun direction (degrees; z up, azimuth from +x toward +y); room = as before
      // 0.1.34 stage: a black room with strip softboxes behind the form and a box overhead (glass photography's dark
      // field), turned about the up axis by sun_azimuth
      ENUM('environment', 'room', ['room', 'sky', 'stage']),
      { id: 'sun_elevation', type: 'number', default: 35, range: [-10, 90], unit: 'deg', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'sun_azimuth', type: 'number', default: -40, range: [-180, 180], unit: 'deg', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.17: the sky's air: clouds (coverage, held still: the same picture every time) and haze (turbidity)
      { id: 'clouds', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'haze', type: 'number', default: 4, range: [1, 20], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.19: the lens and the look: depth of field (aperture 0 = all sharp; focus = metres from the form's centre
      // toward or away from the camera, so a time range racks focus) and the tone mapping
      { id: 'aperture', type: 'number', default: 0, range: [0, 10], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'focus', type: 'number', default: 0, range: [-100, 100], unit: 'm', update: 'live', modulatable: false, smoothing_s: 0 },
      ENUM('tone', 'agx', ['agx', 'neutral', 'aces']),
      // 0.1.22: light that bounces (studio): 0 = none (ambient occlusion as before); more = the scene's own colours
      // lighting each other — screen-space global illumination (Three.js SSGI), deterministic per frame
      { id: 'gi', type: 'number', default: 0, range: [0, 40], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.23: the work's camera, added to the angle a person drags (degrees): orbit around the vertical, tilt up or
      // down. With time ranges the camera moves through the piece (a film follows it)
      { id: 'orbit', type: 'number', default: 0, range: [-3600, 3600], unit: 'deg', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'tilt', type: 'number', default: 0, range: [-80, 80], unit: 'deg', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.25: reflections (studio, 0..1): the scene seen in its own metal and clear coat — screen-space reflections
      // (Three.js SSR, one mirror ray softened by roughness), deterministic per frame
      { id: 'reflect', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.26: surface laws (studio, WebGPU): the material written in the same field language as the shape and the
      // motion, run per pixel — `surface` the base colour (vec3, linear rgb), `bump` a height (metres) whose slopes
      // tilt the shading; `solid_surface` and `solid_bump` the same for the solid. They read p and n where the
      // material point is at rest (the solid: in its own frame), so the pattern stays with what moves; t, s1..s4; and
      // noise, fbm (fractal) and cells (Worley) for stone, grain, rust and veins. Empty = the plain material.
      { id: 'surface', type: 'string', default: '', update: 'live', modulatable: false },
      { id: 'bump', type: 'string', default: '', update: 'live', modulatable: false },
      { id: 'solid_surface', type: 'string', default: '', update: 'live', modulatable: false },
      { id: 'solid_bump', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.27: the finish (studio): bloom — light above white spreads as in a lens (Three.js BloomNode, 0 = none);
      // vignette — the edges darkened (0..1); film_grain — grain of the work's own time, so a film is the same each
      // time (0..1). Time ranges move them.
      { id: 'bloom', type: 'number', default: 0, range: [0, 3], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'vignette', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'film_grain', type: 'number', default: 0, range: [0, 1], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.28 soft forms: `pin` (number expression of p at rest; > 0 = held), `stretch` (0 = edges keep their length;
      // more = rubber), `limp` (bending: 0 = a stiff sheet, more = silk), `pressure` (a closed form inflated; 0 = none)
      { id: 'pin', type: 'string', default: '', update: 'live', modulatable: false },
      { id: 'stretch', type: 'number', default: 0, range: [0, 100], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'limp', type: 'number', default: 0.5, range: [0, 100], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'pressure', type: 'number', default: 0, range: [0, 100000], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.29: the floor's own surface laws (studio, WebGPU): `floor_surface` colour and `floor_bump` height of p
      // where it is on the floor (world metres) — flagstones, sand, still water. Empty = only the shadows it catches
      { id: 'floor_surface', type: 'string', default: '', update: 'live', modulatable: false },
      { id: 'floor_bump', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.37 the form's own light: a law (field language, rgb radiance of p at rest, n, t, s1..s4) — a lamp, embers,
      // a screen; in a world it lights the other things (path traced as a light; bloom and GI in the raster view)
      { id: 'emission', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.40 the world's own field: a force of p, v, t, s, r on every thing of this view's world (its own form and every
      // joined view that moves as pieces, a whole or soft), added to each thing's own motion — a wind through the room
      { id: 'world_field', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.41 the thing's own sound: what it is made of when it strikes and slides (glass, metal, brass, ceramic,
      // porcelain, stone, marble, wood, wood_hard, wood_soft, fabric, silk, leather, plastic, foam, rubber, paper,
      // cardboard; empty = silent), how long it rings (resonance: × its material's decay) and how loud (sound_gain);
      // `ground_sound`: what the world's floor and still things are made of where nothing else says
      { id: 'sound', type: 'string', default: '', update: 'live', modulatable: false },
      num('resonance', 1, [0.05, 8]), num('sound_gain', 1, [0, 8]),
      { id: 'ground_sound', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.44 how the world is heard: stereo (each thing panned across the listener) or binaural (each thing through
      // measured ears from where it is — in front, behind, above: renat-dsp binaural.rs, MIT KEMAR; for headphones)
      ENUM('sound_space', 'stereo', ['stereo', 'binaural']),
      // 0.1.42 a law no world had: what the world's ringing does to it. A force of p, v, t, s, r felt by every moving thing,
      // r the sound field where it is — each other ringing thing's ringing (its strikes' speed², dying away as its
      // `sound` material rings) along the way from it, over distance² — so `r * 3.0` pushes things from what rings,
      // `-r` draws them to it, `vec3(0.0, 0.0, length(r))` lifts them. Strike → ring → push → strike: one loop, one step
      { id: 'ring_field', type: 'string', default: '', update: 'live', modulatable: false },
      // 0.1.43 bodies = field: a field that lives on the surface. Each vertex carries a state of three channels; `motion`
      // is then how the state changes — a law of p (rest), v (the normal), t, s, r (the state) and l (the neighbours'
      // state minus its own: diffusion; with `field_reach` > 0 m a Lenia ring kernel over that distance) — reaction–
      // diffusion, Lenia-like growth, waves or laws of one's own. `field_start` is the state at the start (a vec3 of
      // p); the surface rises along its normal by `field_height` × the first channel; `field_sub` substeps a step
      { id: 'field_start', type: 'string', default: 'vec3(1.0, 0.0, 0.0)', update: 'live', modulatable: false },
      num('field_reach', 0, [0, 10], 'm'), num('field_height', 0.05, [-10, 10], 'm'),
      { id: 'field_sub', type: 'integer', default: 4, range: [1, 64], update: 'live', modulatable: false },
      // 0.1.30: the air (studio): `fog` — the scene thickens with distance toward the air's colour (0 = clear);
      // `godrays` — the key light's shafts through the shadows (Three.js GodraysNode, fixed noise: the same frame
      // each time; 0 = none). Time ranges move them.
      { id: 'fog', type: 'number', default: 0, range: [0, 10], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      { id: 'godrays', type: 'number', default: 0, range: [0, 4], unit: '1', update: 'live', modulatable: false, smoothing_s: 0 },
      // 0.1.31: a film's frames path traced (three-gpu-pathtracer, WebGPU, on the studio's own renderer): light
      // bounces between the forms, exact reflections and refraction, shadows as soft as the light is large; this many
      // samples per pixel, a fixed random sequence (the same film each time). 0 = the raster studio. The live view
      // stays raster.
      { id: 'path_samples', type: 'integer', default: 0, range: [0, 4096], update: 'live', modulatable: false },
      // 0.1.32 the form's matter (studio; exact in path traced films): `transmission` (0 opaque .. 1 glass, water),
      // `ior` (1.33 water, 1.5 glass, 2.4 diamond), `thickness` (m, how far light travels inside), `sheen` (cloth's
      // velvet rim), `iridescence` (a thin film: soap, oil, beetle)
      num('transmission', 0, [0, 1], '1'), num('ior', 1.5, [1, 3], '1'), num('thickness', 0.1, [0, 10], 'm'), num('sheen', 0, [0, 1], '1'), num('iridescence', 0, [0, 1], '1'),
      // 0.1.33 the work's own shot: `aim` raises or lowers where the camera looks (m), `zoom` brings it nearer (×);
      // with time ranges, a camera move written into the work
      num('aim', 0, [-100, 100], 'm'), num('zoom', 1, [0.05, 20], '1')],
  },
]

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
/** The exact executed text: shared helper + kernel class. */
export const kernelSource = (d: { kernel: Ctor | string }) =>
  // line ends as in the repository (a Windows checkout with autocrlf has CRLF: the same kernel)
  (typeof d.kernel === 'string' ? K.blep.toString() + '\n' + KERNELS[d.kernel]!.toString() : d.kernel.toString()).replace(/\r\n/g, '\n')
/**
 * The pinned source hash comes from primitives.lock.json, not from the live text, so bundling or a
 * different TS stripper cannot silently change project pins. test/primitives.test.ts fails when a
 * kernel's text changes without a lock update (scripts/lock-primitives.ts) — i.e. without a new pin.
 */
const LOCK: Record<string, { version: string; sha256: string }> =
  JSON.parse(readFileSync(new URL('./primitives.lock.json', import.meta.url), 'utf8'))
const lockedSha = (d: Def) => {
  const l = LOCK[d.name]
  if (!l) throw new Error(`primitive ${d.name} missing from primitives.lock.json`)
  return l.sha256
}

function manifestFor(d: Def): Manifest {
  const man: Manifest = {
    lce: '01-draft.2',
    module: { id: `renat.prim.${d.name}`, version: LOCK[d.name]?.version ?? '0.0.0', hash: '0'.repeat(64), title: d.title },
    source: { files: [{ path: `native/${d.name}.js`, sha256: lockedSha(d) }], entrypoint: `native:${typeof d.kernel === 'string' ? d.kernel : d.kernel.name}`, runtime: 'native', abi: 'renat-native/0' },
    capabilities: d.capabilities,
    project_revision: null,
    dependencies: { lock: [] },
    rights: { license: 'LicenseRef-owner-pending', author: 'Renat Table V2', provenance: 'Table built-in primitive', trust: 'first-party' },
    permissions: { network: false, filesystem: 'none', subprocess: false, devices: [] },
    resources: { cpu_s: 10, mem_mb: 64, wall_s: 10 },
    side_effects: [],
    ports: d.ports,
    parameters: d.parameters,
    lifecycle: {
      supports: d.stateful ? ['init', 'step', 'reset', 'snapshot', 'restore'] : ['init', 'step'],
      modes: ['offline', 'batch', 'realtime'],
      deterministic: true,
      seed: d.name === 'noise' ? 'node seed selects the noise sequence' : 'unused',
      state_migration: d.stateful ? 'reset' : 'none',
      ...(d.state_schema ? { state_schema: d.state_schema } : {}),
    },
    tests: [{ id: 'test/primitives.test.ts', kind: 'unit' }],
    evidence: [],
  }
  man.module.hash = manifestHash(man)
  return man
}

/** module.hash = sha256(JCS(manifest without module.hash and evidence)) — same rule as the shared tool. */
export function manifestHash(man: Manifest): string {
  const m: any = structuredClone(man)
  delete m.module.hash
  delete m.evidence
  return sha(canonical(m))
}

export interface NativeModule {
  manifest: Manifest
  source: string
  create(): Instance
  /** key of the realtime kernel (RtGraph): the class name, or `<Class>@<version>` for an archived version */
  kernelKey: string
  /** an earlier version kept for old pins (primitives-archive): resolvable by hash, not offered in palettes */
  archived?: boolean
}

export const PRIMITIVE_DEFS: readonly { name: string; kernel: Ctor | string }[] = DEFS

function instanceOf(d: Def): Instance {
  if (typeof d.kernel !== 'string') return new d.kernel()
  return kernelInstance(KERNELS[d.kernel]!, d.kernel, d.ports)
}

/** Batch adapter for a realtime kernel class (current or archived). */
function kernelInstance(ctor: new () => RtKernel, kernelName: string, ports: PortSpec[]): Instance {
  const ins = ports.filter(p => p.direction === 'in').map(p => p.id)
  const outs = ports.filter(p => p.direction === 'out').map(p => p.id)
  // rate converters need the other side's rate: it is the clock of the other domain
  const other = kernelName === 'ToAudio' ? (r: number) => (r === CLOCK_HINT.audio ? CLOCK_HINT.control : CLOCK_HINT.control)
    : kernelName === 'ToControl' ? () => CLOCK_HINT.audio : kernelName === 'Faust' ? () => CLOCK_HINT.control : undefined
  return new KernelInstance(ctor, ins, outs, other)
}

/**
 * Rates of the work being rendered, for kernels that convert between domains. Set by the engine before a
 * render (the engine is serialized, so this is not shared across concurrent renders).
 */
export const CLOCK_HINT = { audio: 48000, control: 100 }

let cache: NativeModule[] | null = null
/** All current native primitives (manifests built on first use from primitives.lock.json). */
export function primitives(): NativeModule[] {
  cache ??= DEFS.map(d => ({
    manifest: manifestFor(d),
    source: kernelSource(d),
    create: () => instanceOf(d),
    kernelKey: typeof d.kernel === 'string' ? d.kernel : d.kernel.name,
  }))
  return cache
}

/** Earlier versions kept for old pins (src/core/primitives-archive). */
export function archivedPrimitives(): NativeModule[] {
  return ARCHIVE.map(a => {
    const name = a.manifest.source.entrypoint.replace(/^native:/, '')
    return {
      manifest: a.manifest, source: a.source, archived: true, kernelKey: archivedKernelKey(a),
      create: () => (a.realtime ? kernelInstance(a.kernel, name, a.manifest.ports) : new a.kernel()),
    }
  })
}
