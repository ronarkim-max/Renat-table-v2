/**
 * Table-side enforcement of the LCE-01 parameter and port contract.
 * Manifest schema validation and sealed-file verification stay in the shared Python tool
 * (contracts/lce-01/tools/lce_conformance.py) — one implementation; this file only enforces what the
 * editor and the engine need at every edit, and mirrors `resolve_params` exactly (tested on fixtures).
 */
import type { Issue, Manifest, ParamOverride, ParamSpec, ParamValue, PortSpec, RegionOverride } from './types.ts'
import { unitRelation, UNITS } from './units.ts'

export class ContractError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function paramSpec(man: Manifest, id: string): ParamSpec | undefined {
  return man.parameters.find(p => p.id === id)
}

export function portSpec(man: Manifest, id: string, direction: 'in' | 'out'): PortSpec | undefined {
  return man.ports.find(p => p.id === id && p.direction === direction)
}

export const POLYMORPHIC = 'signal.domain-polymorphic'

/** The manifest as this node runs it: polymorphic signal primitives move their control ports to node.domain. */
export function effectiveManifest(man: Manifest, node: { domain?: 'control' | 'audio' }): Manifest {
  if (!node.domain || !man.capabilities.includes(POLYMORPHIC)) return man
  const d = node.domain
  return { ...man, ports: man.ports.map(p => (p.type === 'signal' && p.time_domain === 'control' ? { ...p, time_domain: d } : p)) }
}

export function domainRate(clock: { rate_hz: number; audio_hz?: number; frame_hz?: number }, d: string): number {
  return d === 'audio' ? clock.audio_hz ?? 48000 : d === 'frame' ? clock.frame_hz ?? 60 : clock.rate_hz
}

/** The node's running domain: its first timed signal output (or input), else control. */
export function nodeDomain(man: Manifest): string {
  const p = man.ports.find(x => x.direction === 'out' && x.time_domain !== 'static') ?? man.ports.find(x => x.time_domain !== 'static')
  return p?.time_domain ?? 'control'
}

/** Validate one value against its parameter spec. Returns an error message or null. */
export function checkParam(p: ParamSpec, v: unknown): string | null {
  switch (p.type) {
    case 'integer':
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) return `parameter ${p.id} must be integer`
      break
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return `parameter ${p.id} must be a finite number`
      break
    case 'boolean':
      if (typeof v !== 'boolean') return `parameter ${p.id} must be boolean`
      break
    case 'string':
      if (typeof v !== 'string') return `parameter ${p.id} must be string`
      break
    case 'enum':
      if (!(p.choices ?? []).some(c => c === v)) return `parameter ${p.id} not in choices`
      break
  }
  if ((p.type === 'number' || p.type === 'integer') && p.range) {
    const [lo, hi] = p.range
    const n = v as number
    if ((lo !== null && n < lo) || (hi !== null && n > hi)) return `parameter ${p.id}=${n} outside [${lo}, ${hi}]`
  }
  return null
}

/** Complete parameter set for init: defaults for missing ids, unknown ids rejected (= resolve_params). */
export function resolveParams(man: Manifest, given: Record<string, unknown>): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {}
  for (const k of Object.keys(given)) {
    if (!paramSpec(man, k)) throw new ContractError('unknown-param', `unknown parameter ${k}`)
  }
  for (const p of man.parameters) {
    const v = Object.hasOwn(given, p.id) ? given[p.id] : p.default
    const err = checkParam(p, v)
    if (err) throw new ContractError('param-invalid', err)
    out[p.id] = v as ParamValue
  }
  return out
}

/** One override applied to a value (before the range is enforced). */
export function applyOverride(x: number, o: ParamOverride): number {
  if (o.mode === 'mul') return x * o.amount
  if (o.mode === 'add') return x + o.amount
  const pts = o.points
  if (x <= pts[0]![0]) return pts[0]![1]
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i]!, [x0, y0] = pts[i - 1]!
    if (x <= x1) return x1 === x0 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0)
  }
  return pts[pts.length - 1]![1]
}

/**
 * The values a node runs with: resolved parameters with its human relative overrides applied
 * (base + amount or base × amount, kept in the parameter's range; integers rounded).
 */
export function nodeParams(man: Manifest, node: { params: Record<string, unknown>; overrides?: Record<string, ParamOverride> }): Record<string, ParamValue> {
  const out = resolveParams(man, node.params)
  for (const [id, o] of Object.entries(node.overrides ?? {})) {
    const p = paramSpec(man, id)
    if (!p || typeof out[id] !== 'number') continue
    let v = applyOverride(out[id] as number, o)
    const [lo, hi] = p.range ?? [null, null]
    if (lo !== null && lo !== undefined) v = Math.max(lo, v)
    if (hi !== null && hi !== undefined) v = Math.min(hi, v)
    if (p.type === 'integer') v = Math.round(v)
    out[id] = v
  }
  return out
}

/**
 * Where a node's values change over the timeline because of its regional overrides, in samples of the
 * node's own rate: for each parameter, `at[i]` is the first sample index from which `values[i]` holds
 * (at[0] = 0: the value at the start). Sample k is at time k / rate; a region [from, to) covers it when
 * from ≤ k/rate < to. Values are kept in the parameter's range.
 */
/**
 * Where time-range overrides change a parameter, in the node's own samples (rate `rate`, `n` samples):
 * the single source for batch and realtime, so both switch at the same sample. A `ramp` steps once per
 * control sample of the work (`ctlRate`; for an audio-rate node: at the first audio sample of each).
 */
export function paramBreaks(man: Manifest, node: { params: Record<string, unknown>; overrides?: Record<string, ParamOverride>; regions?: Record<string, RegionOverride[]> }, rate: number, n: number, ctlRate = rate): { param: string; at: number[]; values: number[] }[] {
  const base = nodeParams(man, node), out: { param: string; at: number[]; values: number[] }[] = []
  for (const [id, regs] of Object.entries(node.regions ?? {})) {
    const p = paramSpec(man, id)
    if (!p || typeof base[id] !== 'number' || !regs.length) continue
    const idx = (t: number) => Math.max(0, Math.min(n, Math.ceil(t * rate - 1e-9)))
    const cutSet = new Set([0, ...regs.flatMap(r => [idx(r.from_s), idx(r.to_s)])])
    // a ramp changes at every control sample inside it
    for (const r of regs) if (r.mode === 'ramp') {
      for (let j = Math.ceil(r.from_s * ctlRate - 1e-9); j / ctlRate < r.to_s - 1e-12; j++) cutSet.add(Math.max(0, Math.min(n, Math.ceil((j * rate) / ctlRate - 1e-9))))
    }
    const cuts = [...cutSet].filter(k => k < n).sort((a, b) => a - b)
    const at: number[] = [], values: number[] = []
    for (const k of cuts) {
      let v = base[id] as number
      const t = k / rate
      for (const r of regs) if (t >= r.from_s - 1e-12 && idx(r.from_s) <= k && k < idx(r.to_s)) {
        if (r.mode === 'ramp') {
          // the value of the control sample this piece starts at (its time, not the audio sample's)
          const tc = Math.floor((k * ctlRate) / rate + 1e-9) / ctlRate, u = Math.min(1, Math.max(0, (tc - r.from_s) / (r.to_s - r.from_s)))
          const b = r.to ?? r.amount
          v = r.curve === 'exp' ? r.amount * Math.pow(b / r.amount, u) : r.curve === 'smooth' ? r.amount + (b - r.amount) * (u * u * (3 - 2 * u)) : r.amount + (b - r.amount) * u
        } else v = r.mode === 'set' ? r.amount : r.mode === 'mul' ? v * r.amount : v + r.amount
      }
      const [lo, hi] = p.range ?? [null, null]
      if (lo !== null && lo !== undefined) v = Math.max(lo, v)
      if (hi !== null && hi !== undefined) v = Math.min(hi, v)
      if (p.type === 'integer') v = Math.round(v)
      if (values.length && values[values.length - 1] === v) continue
      at.push(k); values.push(v)
    }
    out.push({ param: id, at, values })
  }
  return out
}

/** Can `from` (an output) feed `to` (an input)? Errors block execution; warnings are shown. */
export function portCompatibility(from: PortSpec, to: PortSpec): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = []
  const warnings: Issue[] = []
  if (from.direction !== 'out' || to.direction !== 'in') {
    errors.push({ code: 'port-direction', message: 'connections run from an output to an input' })
  }
  if (from.type !== to.type) {
    errors.push({ code: 'port-type', message: `type ${from.type} cannot feed ${to.type}; insert an explicit converter` })
  }
  const staticIn = to.time_domain === 'static'
  if (from.time_domain !== to.time_domain && !(from.time_domain === 'static')) {
    // static values may feed any domain (held constant); a timed signal into a static input is a
    // whole-history read and must be declared by the input as buffering:"whole".
    if (!(staticIn && to.buffering === 'whole')) {
      errors.push({
        code: 'time-domain',
        message: `time domain ${from.time_domain} cannot feed ${to.time_domain} without an explicit resampler`,
      })
    }
  }
  const rel = unitRelation(from.unit, to.unit)
  const dimFrom = UNITS[from.unit]?.dim
  const dimTo = UNITS[to.unit]?.dim
  if (rel.kind === 'mismatch') {
    if (dimFrom === 'none' || dimTo === 'none') {
      warnings.push({ code: 'unit-assumed', message: `dimensionless ${dimFrom === 'none' ? 'output' : 'input'} connected to ${dimFrom === 'none' ? to.unit : from.unit}: value passes unchanged` })
    } else {
      errors.push({ code: 'unit-mismatch', message: `unit ${from.unit} (${rel.from}) cannot feed ${to.unit} (${rel.to})` })
    }
  } else if (rel.kind === 'convert') {
    errors.push({ code: 'unit-convert-required', message: `unit ${from.unit} → ${to.unit} needs an explicit ×${Number(rel.factor.toPrecision(6))} conversion node` })
  } else if (rel.kind === 'unknown') {
    warnings.push({ code: 'unit-unknown', message: `unit relation ${from.unit} → ${to.unit} unknown: value passes unchanged` })
  }
  return { errors, warnings }
}

/** Structural checks the engine relies on (the Python tool does the full schema). */
export function checkManifestShape(man: Manifest): void {
  if (!man?.module?.id || !/^[0-9a-f]{64}$/.test(man.module.hash ?? '')) throw new ContractError('manifest', 'manifest without module id/hash')
  const seen = new Set<string>()
  for (const p of man.ports) {
    const k = `${p.id}:${p.direction}`
    if (seen.has(k)) throw new ContractError('manifest', `duplicate port ${k}`)
    seen.add(k)
  }
  const pids = new Set<string>()
  for (const p of man.parameters) {
    if (pids.has(p.id)) throw new ContractError('manifest', `duplicate parameter ${p.id}`)
    pids.add(p.id)
    const err = checkParam(p, p.default)
    if (err) throw new ContractError('manifest', `default invalid: ${err}`)
  }
  if (!man.lifecycle.supports.includes('init')) throw new ContractError('manifest', 'lifecycle must support init')
}

/** mesh_view ≥ 0.1.8: a moving solid's own speed counts in its collisions (older pins: the still-surface rule). */
/** mesh_view ≥ 0.1.12: the motion revision 1 (rust/renat-ir motion.rs `Solid::rev`: a dense crowd shares its push out). */
/** mesh_view ≥ 0.1.13: revision 2 (the crowd's sums in fixed point, motion.rs `to_fix`; any order, same bits). */
export function motionRev(version: string): number {
  const [a, b, c] = version.split('.').map(Number)
  if (a! > 0 || b! > 1 || (b === 1 && c! >= 13)) return 2
  return b === 1 && c! >= 12 ? 1 : 0
}
/** The motion flags of a part that moves points (motion.rs): mesh_view by its version; a part declaring
 *  `motion.rev1` / `motion.rev2` (points_motion 0.1.0 / 0.1.1) has a moving solid and that revision. */
export function motionFlags(man: { module: { version: string }; capabilities: string[] }): { moving: boolean; rev: number } {
  if (man.capabilities.includes('motion.rev2')) return { moving: true, rev: 2 }
  if (man.capabilities.includes('motion.rev1')) return { moving: true, rev: 1 }
  return { moving: movingSolid(man.module.version), rev: motionRev(man.module.version) }
}
/** The same from a module pin (id, version) where the manifest is not at hand (the workspace, a host route). */
export function motionFlagsOfPin(pin: { id: string; version: string }): { moving: boolean; rev: number } {
  if (pin.id === 'renat.prim.points_motion') return { moving: true, rev: pin.version === '0.1.0' ? 1 : 2 }
  return { moving: movingSolid(pin.version), rev: motionRev(pin.version) }
}
export function movingSolid(version: string): boolean {
  const [a, b, c] = version.split('.').map(Number)
  return a! > 0 || b! > 1 || (b === 1 && c! >= 8)
}

/**
 * A captured state whose positions point into its own buffers (a write index `w` within `buf`, each of `fw`
 * within `fb`): a state from a file or an agent may not (independent review 2026-12-10, F5). Not restorable =
 * the node starts fresh, here and in the Rust kernels (which would otherwise index out of bounds).
 */
export function restorable(v: unknown): boolean {
  if (!v || typeof v !== 'object') return true
  const o = v as Record<string, unknown>, at = (x: unknown, n: number) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < n
  if ('w' in o && Array.isArray(o.buf) && !at(o.w, o.buf.length)) return false
  if (Array.isArray(o.fw) && Array.isArray(o.fb) && (o.fb as unknown[]).length && !o.fw.every(x => at(x, (o.fb as unknown[]).length))) return false
  return true
}
