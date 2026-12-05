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

function input(inputs: Record<string, any>, id: string, n: number, fallback: number): Float64Array {
  const v = inputs[id]
  if (v === undefined) return new Float64Array(n).fill(fallback)
  if (v.length !== n) throw new Error(`input ${id} block length ${v.length} != ${n}`)
  return v instanceof Float64Array ? v : Float64Array.from(v)
}

// ------------------------------------------------------------------ kernels
class Oscillator implements Instance {
  p: any = {}
  phase = 0
  init(params: any) { this.p = params; this.phase = params.phase; return { ready: true } }
  step(inputs: any, n: number, rate: number) {
    if (rate <= 0) throw new Error('rate_hz required')
    const fm = input(inputs, 'freq_mod', n, 0)
    const out = new Float64Array(n)
    const { freq, amp, offset, shape } = this.p
    for (let i = 0; i < n; i++) {
      const x = this.phase - Math.floor(this.phase)
      const w = shape === 'sine' ? Math.sin(2 * Math.PI * x)
        : shape === 'saw' ? 2 * x - 1
          : shape === 'square' ? (x < 0.5 ? 1 : -1)
            : 1 - 4 * Math.abs(x - 0.5)
      out[i] = offset + amp * w
      this.phase += Math.max(0, freq + fm[i]!) / rate
    }
    this.phase -= Math.floor(this.phase)
    return { out }
  }
  snapshot() { return { phase: this.phase } }
  restore(s: any) { this.phase = Number(s.phase); return { restored: true } }
  reset() { this.phase = this.p.phase; return { reset: true } }
}

/** Seeded smooth value noise (mulberry32 + cosine interpolation). Deterministic per seed. */
class Noise implements Instance {
  p: any = {}
  seed = 0
  t = 0
  init(params: any, seed: number) { this.p = params; this.seed = seed >>> 0; this.t = 0; return { ready: true } }
  rand(k: number) {
    let a = (this.seed ^ Math.imul(k, 0x9e3779b1)) >>> 0
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 * 2 - 1
  }
  step(_inputs: any, n: number, rate: number) {
    if (rate <= 0) throw new Error('rate_hz required')
    const out = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const k = Math.floor(this.t), f = this.t - k
      const u = (1 - Math.cos(Math.PI * f)) / 2
      out[i] = this.p.amp * (this.rand(k) * (1 - u) + this.rand(k + 1) * u)
      this.t += this.p.rate / rate
    }
    return { out }
  }
  snapshot() { return { t: this.t } }
  restore(s: any) { this.t = Number(s.t); return { restored: true } }
  reset() { this.t = 0; return { reset: true } }
}

class MathOp implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step(inputs: any, n: number) {
    const a = input(inputs, 'a', n, 0), b = input(inputs, 'b', n, this.p.b)
    const out = new Float64Array(n)
    const op = this.p.op
    for (let i = 0; i < n; i++) {
      const x = a[i]! * this.p.scale_a, y = b[i]!
      out[i] = op === 'add' ? x + y : op === 'sub' ? x - y : op === 'mul' ? x * y
        : op === 'div' ? (y === 0 ? 0 : x / y) : op === 'min' ? Math.min(x, y)
          : op === 'max' ? Math.max(x, y) : Math.pow(Math.abs(x), y) * Math.sign(x)
    }
    return { out }
  }
}

class MapRange implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step(inputs: any, n: number) {
    const x = input(inputs, 'in', n, 0)
    const { in_min, in_max, out_min, out_max, clamp, curve } = this.p
    const span = in_max - in_min || 1
    const out = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      let u = (x[i]! - in_min) / span
      if (clamp) u = Math.min(1, Math.max(0, u))
      const c = Math.sign(u) * Math.pow(Math.abs(u), curve)
      out[i] = out_min + c * (out_max - out_min)
    }
    return { out }
  }
}

/** Stateful leaky integrator: y' = gain·x − leak·y. Native counterpart of a stateful module. */
class Integrator implements Instance {
  p: any = {}
  y = 0
  init(params: any) { this.p = params; this.y = params.initial; return { ready: true } }
  step(inputs: any, n: number, rate: number) {
    if (rate <= 0) throw new Error('rate_hz required')
    const x = input(inputs, 'in', n, 0)
    const dt = 1 / rate
    const out = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      this.y += (this.p.gain * x[i]! - this.p.leak * this.y) * dt
      out[i] = this.y
    }
    return { out }
  }
  snapshot() { return { y: this.y } }
  restore(s: any) { this.y = Number(s.y); return { restored: true } }
  reset() { this.y = this.p.initial; return { reset: true } }
}

/**
 * Sweep a circular section along a parametric spiral/line and read a whole signal history as the
 * section radius: a time → form mapping usable by any stateful process (physics, noise, audio env).
 */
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
        faces.push([a0, a0 + sides, a1], [a1, a0 + sides, a1 + sides])
      }
    }
    return { mesh: { vertices, faces } }
  }
}

// ------------------------------------------------------------------ manifests
interface Def {
  name: string
  title: string
  kernel: Ctor
  capabilities: string[]
  ports: PortSpec[]
  parameters: ParamSpec[]
  stateful: boolean
  state_schema?: Record<string, string>
}

const DEFS: Def[] = [
  {
    name: 'oscillator', title: 'Oscillator', kernel: Oscillator, capabilities: ['signal.generate', 'signal.periodic'], stateful: true,
    state_schema: { phase: 'cycles' },
    ports: [sig('freq_mod', 'in', 'Hz', { optional: true }), sig('out', 'out')],
    parameters: [
      num('freq', 0.5, [0, 20000], 'Hz'), num('amp', 1, [null, null]), num('offset', 0, [null, null]),
      num('phase', 0, [0, 1], '1', 'rebuild'),
      { id: 'shape', type: 'enum', default: 'sine', choices: ['sine', 'triangle', 'saw', 'square'], update: 'live', modulatable: false },
    ],
  },
  {
    name: 'noise', title: 'Smooth noise', kernel: Noise, capabilities: ['signal.generate', 'signal.random'], stateful: true,
    state_schema: { t: 'cells' },
    ports: [sig('out', 'out')],
    parameters: [num('rate', 2, [0, 20000], 'Hz'), num('amp', 1, [null, null])],
  },
  {
    name: 'math', title: 'Math', kernel: MathOp, capabilities: ['signal.combine'], stateful: false,
    ports: [sig('a', 'in', '1', { optional: true }), sig('b', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [
      { id: 'op', type: 'enum', default: 'mul', choices: ['add', 'sub', 'mul', 'div', 'min', 'max', 'pow'], update: 'live', modulatable: false },
      num('scale_a', 1, [null, null]), num('b', 1, [null, null]),
    ],
  },
  {
    name: 'map_range', title: 'Map range', kernel: MapRange, capabilities: ['signal.map'], stateful: false,
    ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [
      num('in_min', -1, [null, null]), num('in_max', 1, [null, null]), num('out_min', 0, [null, null]), num('out_max', 1, [null, null]),
      num('curve', 1, [0.01, 100]),
      { id: 'clamp', type: 'boolean', default: true, update: 'live', modulatable: false },
    ],
  },
  {
    name: 'integrator', title: 'Leaky integrator', kernel: Integrator, capabilities: ['signal.state', 'signal.integrate'], stateful: true,
    state_schema: { y: 'output units' },
    ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')],
    parameters: [num('gain', 1, [null, null]), num('leak', 0.5, [0, 1e6], 'Hz'), num('initial', 0, [null, null], '1', 'rebuild')],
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
]

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
/** The exact executed text: shared helper + kernel class. */
export const kernelSource = (d: { kernel: Ctor }) => input.toString() + '\n' + d.kernel.toString()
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
    source: { files: [{ path: `native/${d.name}.js`, sha256: lockedSha(d) }], entrypoint: `native:${d.kernel.name}`, runtime: 'native', abi: 'renat-native/0' },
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
}

export const PRIMITIVE_DEFS: readonly { name: string; kernel: Ctor }[] = DEFS

let cache: NativeModule[] | null = null
/** All native primitives (manifests built on first use from primitives.lock.json). */
export function primitives(): NativeModule[] {
  cache ??= DEFS.map(d => ({
    manifest: manifestFor(d),
    source: kernelSource(d),
    create: () => new d.kernel(),
  }))
  return cache
}
