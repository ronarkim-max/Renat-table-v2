/**
 * Execution engine (batch/offline mode of the common runtime).
 *
 * One plan for every runtime: topological order over typed edges; each node runs its whole timeline
 * span in one `step(n)` call (identical to block stepping for causal modules — checked by the shared
 * `@resume_equals_uninterrupted` fixture). Native primitives run in-process; python3 modules run in a
 * persistent managed worker. Results are cached per node by a content key, so an edit re-executes only
 * the edited node and what depends on it.
 *
 * Failure isolation: a failing node never aborts the render. It reports `failed`; if it produced a good
 * result before, that result is kept (marked stale) so the work keeps playing; dependants of a node with
 * no good result are `blocked`. Realtime (audio-callback) execution is a separate later path; nothing in
 * this file may run inside one.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLOCK_HINT } from './primitives.ts'
import { domainRate, effectiveManifest, motionFlags, nodeDomain, nodeParams, paramBreaks, restorable } from './contract.ts'
import { latencyAlign } from './latency.ts'
import { canonical } from './jcs.ts'
import { KernelInstance, type Instance } from './primitives.ts'
import { PythonWorker, WorkerError } from './python-worker.ts'
import { ensureFaust } from './kernels.ts'
import type { Registry } from './registry.ts'
import type { Manifest, NodeDoc, WorkContent } from './types.ts'

export type NodeStatus = 'ok' | 'cached' | 'failed' | 'blocked'

/**
 * A view's s1..s4 at each motion step (step k at time k / hz reads control sample ⌊k·rate/hz⌋), from its
 * `s*_now` outputs: what the collisions (engine) and the drawn motion (workspace, /api/motion-signals) step with.
 */
export function motionSignals(out: Record<string, unknown>, n: number, rate: number, hz: number, smooth = false): Float32Array {
  const steps = Math.floor((n / rate) * hz + 1e-9), s = [1, 2, 3, 4].map(k => out[`s${k}_now`] as Float64Array | undefined), sig = new Float32Array(steps * 4)
  for (let k = 0; k < steps; k++) {
    // `smooth` (mesh_view ≥ 0.1.8): between control samples, linearly — a moving solid driven by a control
    // signal then moves at its speed instead of in steps (each step was a jolt of the surface)
    const x = (k / hz) * rate, c = Math.min(n - 1, Math.floor(x + 1e-9)), u = smooth && c + 1 < n ? x - c : 0
    for (let j = 0; j < 4; j++) { const a = s[j]?.[c] ?? 0; sig[k * 4 + j] = u > 0 ? a + ((s[j]?.[c + 1] ?? 0) - a) * u : a }
  }
  return sig
}

/**
 * What the Rust engine needs to run a view's motion (motion_probe without its signals, motion_live_open): the
 * force and solid, the collision values, the flags of the pinned version, the mesh at rest, dt and damping per
 * step and the steps per second (`hz`); `rigid` (mesh_view ≥ 0.1.20 bodies: pieces) moves each connected piece as one body; `soft` (≥ 0.1.28) the whole form as one soft body. Null when the node has no motion or no mesh.
 */
/** The key of a world's simulation: its motion request without what is only asked of it (sound, events). */
export function worldEventsKey(req: Record<string, unknown>): string { const { foley: _f, events: _e, ...rest } = req; return sha(JSON.stringify(rest)) }
/** base64 little-endian f32 (the Rust engine's sound) */
function f32Of(b64: string): Float32Array {
  const bin = typeof Buffer !== 'undefined' ? Buffer.from(b64, 'base64') : Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  const u = new Uint8Array(bin.byteLength); u.set(bin)
  return new Float32Array(u.buffer, 0, u.byteLength >> 2)
}
function cmpVersion(a: string, b: string): number { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0 }
/** a world's part (mesh_view ≥ 0.1.35): whose vertices and faces, and how that view's form moves */
export interface WorldPart { at: number[]; from: number; count: number; faces_from: number; faces_count: number; body?: { bodies: string; motion: string; bounce: number; friction: number; pin?: string; stretch?: number; limp?: number; pressure?: number; sound?: string; resonance?: number; sound_gain?: number } }
export function motionRequest(man: Manifest, node: NodeDoc, mesh: { vertices?: number[][]; faces?: number[][]; parts?: WorldPart[] } | undefined): (Record<string, unknown> & { hz: number }) | null {
  const p = nodeParams(man, node)
  let motion = String(p['motion'] ?? '').trim()
  // 0.1.40: the world's own field (`field`): a force of p, v, t, s, r on every thing of this view's world — its own
  // form and every joined view — added to each thing's own (a wind through the whole still life, a vortex, a slow
  // gravity of the whole). Written once, where the world is
  const field = String(p['world_field'] ?? '').trim()
  const withField = (own: string) => !field ? own : own ? `(${own}) + (${field})` : field
  motion = field ? withField(motion) : motion
  const solid = String(p['solid'] ?? '').trim(), spacing = Number(p['spacing'] ?? 0)
  // one world of things (0.1.35): every part a thing of one rigid world — pieces, one whole body, or still (a view
  // whose form does not move as bodies: points, soft or no motion: what the others land on and strike)
  // (0.1.36: a soft thing — cloth, a skin — makes the whole world a Jolt world, soft and rigid coupled both ways)
  const softWorlds = man.ports.some(q => q.id === 'with1') && !!(man.module.version && cmpVersion(man.module.version, '0.1.36') >= 0)
  // (a thing without a motion of its own still moves under the world's field if it is pieces, whole or soft; a view
  // of points stays still — a bowl is not blown away)
  // (0.1.42: under a ring_field a thing of pieces, a whole or soft is moved by the world's ringing even without a force of its own)
  const ring = String(p['ring_field'] ?? '').trim()
  const kindOf = (b?: WorldPart['body']) => !b || (!b.motion.trim() && !field && !(ring && b.bodies !== 'points')) ? 'still' : b.bodies === 'pieces' ? 'pieces' : b.bodies === 'whole' ? 'whole' : b.bodies === 'soft' && softWorlds ? 'soft' : 'still'
  const parts = Array.isArray(mesh?.parts) && mesh!.parts.length > 1 && (p['bodies'] !== 'soft' || softWorlds) ? mesh!.parts : null
  let things: Record<string, unknown>[] | undefined = parts?.map(q => ({ from: q.from, count: q.count, bodies: kindOf(q.body), bounce: q.body?.bounce ?? 0.5, friction: q.body?.friction ?? 0, sound: q.body?.sound ?? '', src: kindOf(q.body) === 'still' ? '' : withField(q.body?.motion.trim() ?? ''), ...(kindOf(q.body) === 'soft' ? { pin: q.body?.pin ?? '', stretch: q.body?.stretch ?? 0, limp: q.body?.limp ?? 0.5, pressure: q.body?.pressure ?? 0 } : {}) }))
  // 0.1.38: a soft form alone is a world of one soft thing (Jolt, the worlds' matter: limp drapes, cloth kept off thin
  // edges) — one soft path; works pinned to older versions keep the soft forms' own run
  if (!things && p['bodies'] === 'soft' && motion && mesh?.vertices?.length && man.module.version && cmpVersion(man.module.version, '0.1.38') >= 0)
    things = [{ from: 0, count: mesh.vertices.length, bodies: 'soft', bounce: Number(p['bounce'] ?? 0.5), friction: Number(p['friction'] ?? 0), src: motion, pin: String(p['pin'] ?? '').trim(), stretch: Number(p['stretch'] ?? 0), limp: Number(p['limp'] ?? 0.5), pressure: Number(p['pressure'] ?? 0) }]
  const worldMoves = !!things?.some(t => t.bodies !== 'still')
  const softWorld = !!things?.some(t => t.bodies === 'soft')
  if (worldMoves && !motion) motion = 'vec3(0.0, 0.0, 0.0)'
  if (!motion || !mesh?.vertices?.length) return null
  const hz = Math.max(1, Math.round(Number(p['motion_hz'] ?? 60)))
  const dt = Math.fround(1 / hz), damp = Math.fround(Math.exp(-Number(p['damping'] ?? 0.5) / hz)), fl = motionFlags(man)
  const faces = mesh.faces?.flatMap(f => { const o: number[] = []; for (let q = 1; q + 1 < f.length; q++) o.push(f[0]!, f[q]!, f[q + 1]!); return o }) ?? []
  // 0.1.43: a field living on the surface (renat_dsp::grow): `motion` is the state's law; drawn as each vertex risen
  if (p['bodies'] === 'field' && man.ports.some(q => q.id === 'field_a')) return { src: motion, grow: { start: String(p['field_start'] ?? 'vec3(1.0, 0.0, 0.0)'), reach: Number(p['field_reach'] ?? 0), height: Number(p['field_height'] ?? 0.05), sub: Math.max(1, Math.round(Number(p['field_sub'] ?? 4))) }, positions: mesh.vertices.flat(), faces, dt, damp, hz, moving: false, rev: 0, bounce: 0, friction: 0 }
  return { src: motion, ...(ring ? { ring_field: ring } : {}), ...(solid ? { solid } : {}), bounce: Number(p['bounce'] ?? 0.5), friction: Number(p['friction'] ?? 0), ...(spacing > 0 ? { spacing } : {}), moving: fl.moving, rev: fl.rev, positions: mesh.vertices.flat(), faces, dt, damp, hz, ...(p['bodies'] === 'soft' && !softWorld ? { soft: true, ...(String(p['pin'] ?? '').trim() ? { pin: String(p['pin']).trim() } : {}), stretch: Number(p['stretch'] ?? 0), limp: Number(p['limp'] ?? 0.5), pressure: Number(p['pressure'] ?? 0) } : {}), ...(softWorld ? { soft_world: true, things } : p['bodies'] === 'pieces' || p['bodies'] === 'whole' || worldMoves ? { rigid: true, ...(things && worldMoves ? { things } : p['bodies'] === 'whole' ? { things: [{ from: 0, count: mesh.vertices.length, bodies: 'whole', bounce: Number(p['bounce'] ?? 0.5), friction: Number(p['friction'] ?? 0), src: motion }] } : {}), ...(p['joints'] === 'balls' || p['joints'] === 'welds' || p['joints'] === 'hinges' ? { joints: p['joints'], reach: Number(p['reach'] ?? 0.05), ...(p['joints'] === 'hinges' ? { axis: String(p['hinge_axis'] ?? 'y') } : {}) } : {}) } : {}) }
}

export interface NodeResult {
  status: NodeStatus
  outputs: Record<string, unknown>
  /** outputs come from an earlier successful run because the current one failed */
  stale: boolean
  error?: string
  ms: number
  runtime: string
  isolation: string
  key: string
  /** set when the render was asked to capture this node's state */
  captured?: { at_s: number; value: unknown }
}

export interface RenderResult {
  hash: string
  clock: { rate_hz: number; duration_s: number; n: number }
  order: string[]
  nodes: Record<string, NodeResult>
  ms: number
}

export interface RenderOptions {
  /** take a lifecycle snapshot of `node` at `at_s` (the node then continues to the end, unchanged) */
  capture?: { node: string; at_s: number }
  /** render only these nodes (closed under upstream: every input of a node in the set is in it); others are left out of the result */
  only?: Set<string>
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

/** Topological order over zero-delay edges (delayed edges may close loops). */
export function topoOrder(c: WorkContent): string[] {
  const indeg = new Map<string, number>(Object.keys(c.nodes).map(k => [k, 0]))
  const out = new Map<string, string[]>()
  for (const e of Object.values(c.edges)) {
    if (e.delay) continue
    indeg.set(e.to.node, (indeg.get(e.to.node) ?? 0) + 1)
    out.set(e.from.node, [...(out.get(e.from.node) ?? []), e.to.node])
  }
  const ready = [...indeg].filter(([, d]) => d === 0).map(([k]) => k).sort()
  const order: string[] = []
  while (ready.length) {
    const k = ready.shift()!
    order.push(k)
    for (const m of (out.get(k) ?? []).sort()) {
      indeg.set(m, indeg.get(m)! - 1)
      if (indeg.get(m) === 0) { ready.push(m); ready.sort() }
    }
  }
  if (order.length !== indeg.size) throw new Error('zero-delay cycle in graph')
  return order
}

/**
 * Execution units: strongly connected components over ALL edges (delayed ones included), in an order
 * where every unit comes after the units it reads from. A unit of one node without a self-loop runs its
 * whole span in one step; a feedback loop runs block-wise with block ≤ its shortest delay, so every
 * delayed read refers to samples already produced.
 */
export function executionUnits(c: WorkContent): string[][] {
  const zero = topoOrder(c) // validates zero-delay acyclicity; also the in-unit order
  const rank = new Map(zero.map((id, i) => [id, i]))
  const adj = new Map<string, string[]>(Object.keys(c.nodes).map(k => [k, []]))
  for (const e of Object.values(c.edges)) adj.get(e.from.node)!.push(e.to.node)
  // Tarjan
  let idx = 0
  const index = new Map<string, number>(), low = new Map<string, number>(), on = new Set<string>(), st: string[] = [], comps: string[][] = []
  const visit = (v: string) => {
    index.set(v, idx); low.set(v, idx); idx++; st.push(v); on.add(v)
    for (const w of adj.get(v)!) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
      else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = []
      let w: string
      do { w = st.pop()!; on.delete(w); comp.push(w) } while (w !== v)
      comps.push(comp.sort((x, y) => rank.get(x)! - rank.get(y)!))
    }
  }
  for (const v of zero) if (!index.has(v)) visit(v)
  // Tarjan emits sinks first; order units by dependency (reverse), ties by first member's rank
  const unitOf = new Map<string, number>()
  comps.forEach((cmp, i) => cmp.forEach(n => unitOf.set(n, i)))
  const deps = comps.map(() => new Set<number>())
  for (const e of Object.values(c.edges)) {
    const a = unitOf.get(e.from.node)!, b = unitOf.get(e.to.node)!
    if (a !== b) deps[b]!.add(a)
  }
  const done = new Set<number>(), order: string[][] = []
  const ready = () => comps.map((_, i) => i).filter(i => !done.has(i) && [...deps[i]!].every(d => done.has(d))).sort((x, y) => rank.get(comps[x]![0]!)! - rank.get(comps[y]![0]!)!)
  for (let r = ready(); r.length; r = ready()) { done.add(r[0]!); order.push(comps[r[0]!]!) }
  return order
}

/** Value of a delayed edge: the source signal shifted right by d samples (zeros before the start). */
function delayed(src: Float64Array, d: number, from = 0, to = src.length): Float64Array {
  const out = new Float64Array(to - from)
  for (let t = from; t < to; t++) out[t - from] = t - d >= 0 ? src[t - d]! : 0
  return out
}

function toSignal(v: unknown, n: number, port: string): Float64Array {
  const a = v instanceof Float64Array ? v : Array.isArray(v) ? Float64Array.from(v.flat(Infinity) as number[]) : null
  if (!a) throw new Error(`output ${port} is not a signal array`)
  if (a.length !== n) throw new Error(`output ${port} has ${a.length} samples, expected ${n}`)
  for (const x of a) if (!Number.isFinite(x)) throw new Error(`output ${port} contains non-finite values`)
  return a
}

function checkMesh(v: any, port: string): { vertices: number[][]; faces: number[][] } {
  if (!v || !Array.isArray(v.vertices) || !Array.isArray(v.faces)) throw new Error(`output ${port} is not a geometry.mesh {vertices, faces}`)
  const nv = v.vertices.length
  for (const p of v.vertices) if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) throw new Error(`output ${port}: bad vertex`)
  for (const f of v.faces) if (!Array.isArray(f) || f.length < 3 || !f.every((i: number) => Number.isInteger(i) && i >= 0 && i < nv)) throw new Error(`output ${port}: bad face index`)
  return v
}

/** Enforce the declared output contract on whatever a module returned. */
function checkOutputs(man: Manifest, raw: Record<string, unknown>, n: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    const p = man.ports.find(x => x.id === k && x.direction === 'out')
    if (!p) throw new Error(`undeclared output port ${k}`)
    if (p.type === 'signal') out[k] = p.time_domain === 'static' ? toSignal(v, (v as ArrayLike<number>).length, k) : toSignal(v, n, k)
    else if (p.type === 'geometry.mesh') out[k] = checkMesh(v, k)
    else out[k] = v
  }
  return out
}

export class Engine {
  private cache = new Map<string, NodeResult>()
  private workers = new Map<string, PythonWorker>()

  readonly registry: Registry

  /** where the work's recorded takes are (<work>/assets): `take` nodes read their data from here */
  assetDir: string | null = null
  /**
   * The collisions of a view's motion with its solid, step by step (the Rust engine's `motion_probe`, called
   * synchronously). Set by the host; without it a view whose motion has a solid fails (it needs Rust anyway).
   */
  motionProbe: ((req: Record<string, unknown>) => { hits: number[]; impact: number[] }) | null = null
  /** the contacts of the worlds the last renders simulated, by their motion request (worldEventsKey) */
  worldEvents = new Map<string, { events: string; body_thing: number[]; raw_events: number; kept_strike_energy: number }>()
  private motionMemo = new Map<string, { hits: number[]; impact: number[] }>()  // also field_mesh (any synchronous Rust engine call)

  /** mesh_view ≥ 0.1.7 (motion.collisions): hits and impact from the same steps the view draws. */
  private collisions(man: Manifest, node: NodeDoc, inputs: Record<string, unknown>, out: Record<string, unknown>, rate: number, n: number): Record<string, Float64Array> {
    const hits = new Float64Array(n), impact = new Float64Array(n), p = nodeParams(man, node)
    const motion = String(p['motion'] ?? '').trim(), solid = String(p['solid'] ?? '').trim()
    // (0.1.35: the view's world — its own form and the views joined to it — is what moves; without one, its form)
    const mesh = (out['shown'] ?? inputs['mesh']) as { vertices?: number[][]; faces?: number[][]; parts?: WorldPart[] } | undefined
    // 0.1.10: the points' centre too (with or without a solid)
    const wantCentre = man.ports.some(q => q.id === 'centre_x')
    const cx = new Float64Array(n), cy = new Float64Array(n), cz = new Float64Array(n)
    const restCentre = [0, 1, 2].map(j => (mesh?.vertices?.length ? mesh.vertices.reduce((a, v) => a + v[j]!, 0) / mesh.vertices.length : 0))
    cx.fill(restCentre[0]!); cy.fill(restCentre[1]!); cz.fill(restCentre[2]!)
    const centre: Record<string, Float64Array> = wantCentre ? { centre_x: cx, centre_y: cy, centre_z: cz } : {}
    // 0.1.21: the piece struck (held between contacts)
    const struckOut = man.ports.some(q => q.id === 'struck') ? new Float64Array(n) : null
    if (struckOut) centre['struck'] = struckOut
    // 0.1.39: the world part of the body struck (held, as struck)
    const partOut = man.ports.some(q => q.id === 'struck_part') ? new Float64Array(n) : null
    if (partOut) centre['struck_part'] = partOut
    // 0.1.43: a living field's channel means per control sample (held between steps)
    if (p['bodies'] === 'field' && man.ports.some(q => q.id === 'field_a') && motion && mesh?.vertices?.length && n > 0) {
      if (!this.motionProbe) throw new Error('a living field needs the Rust engine')
      const hz = Math.max(1, Math.round(Number(p['motion_hz'] ?? 60))), steps = Math.floor((n / rate) * hz + 1e-9)
      const sig = Array.from(motionSignals(out, n, rate, hz, motionFlags(man).moving))
      const req = { cmd: 'motion_probe', ...motionRequest(man, node, mesh)!, from: 0, sig }
      const rk = sha(JSON.stringify(req))
      let r = this.motionMemo.get(rk)
      if (!r) { r = this.motionProbe(req); this.motionMemo.set(rk, r); if (this.motionMemo.size > 8) this.motionMemo.delete(this.motionMemo.keys().next().value!) }
      const m = (r as unknown as { field_means: number[] }).field_means ?? []
      const fa = new Float64Array(n), fb = new Float64Array(n), fc = new Float64Array(n)
      let at = -1
      for (let c = 0; c < n; c++) { const k = Math.min(steps - 1, Math.floor((c / rate) * hz + 1e-9)); if (k >= 0 && 3 * k + 2 < m.length) at = k; if (at >= 0) { fa[c] = m[3 * at]!; fb[c] = m[3 * at + 1]!; fc[c] = m[3 * at + 2]! } }
      return { hits, impact, field_a: fa, field_b: fb, field_c: fc }
    }
    if ((!motion && !motionRequest(man, node, mesh)) || (!solid && !wantCentre) || !mesh?.vertices?.length || n === 0) return { hits, impact, ...centre, ...(man.ports.some(q => q.id === 'sounds') ? { sounds: { rate: 48000, left: new Float32Array(0), right: new Float32Array(0) } as unknown as Float64Array } : {}) }
    if (!this.motionProbe) throw new Error('collisions need the Rust engine (motion with a solid)')
    const hz = Math.max(1, Math.round(Number(p['motion_hz'] ?? 60))), steps = Math.floor((n / rate) * hz + 1e-9)
    const fl = motionFlags(man)
    const sig = Array.from(motionSignals(out, n, rate, hz, fl.moving))
    // the same steps asked twice (a view and a points_motion part of the same form and forces: what is seen is
    // what sounds) are computed once: the request is the whole input of a pure function
    // 0.1.41: the world's own sound — each thing's material, how long it rings and how loud (in the world's order:
    // this view's own form, then the joined things), what the floor is, heard from where the camera looks
    const wantSound = man.ports.some(q => q.id === 'sounds')
    const own = { sound: String(p['sound'] ?? '').trim(), resonance: Number(p['resonance'] ?? 1), sound_gain: Number(p['sound_gain'] ?? 1) }
    const sounding = (b?: WorldPart['body']) => ({ material: b?.sound ?? '', resonance: b?.resonance ?? 1, gain: b?.sound_gain ?? 1 })
    const yaw = 0.6 + (Number(p['orbit'] ?? 0) * Math.PI) / 180
    const AUDIO = 48000, na = Math.ceil((n / rate) * AUDIO)
    const foley = wantSound && (own.sound || mesh.parts?.some(q => q.body?.sound)) ? { foley: {
      things: Array.isArray(mesh.parts) && mesh.parts.length > 1 ? mesh.parts.map((q, i) => i === 0 ? { material: own.sound, resonance: own.resonance, gain: own.sound_gain } : sounding(q.body)) : [{ material: own.sound, resonance: own.resonance, gain: own.sound_gain }],
      ground: String(p['ground_sound'] ?? '').trim(), rate: AUDIO, n: na, forward: [-Math.cos(yaw), -Math.sin(yaw)], space: String(p['sound_space'] ?? 'stereo') } } : {}
    const mreq = motionRequest(man, node, mesh)!
    // a world that moves as bodies also keeps its contacts one by one (V2-IMPL-48): the observation reads them from
    // this same simulation (Session.worldEvents), not from a second one
    const isWorld = !!(mreq['rigid'] || mreq['soft'] || mreq['soft_world'])
    const req = { cmd: 'motion_probe', ...mreq, ...foley, ...(isWorld ? { events: true } : {}), from: 0, sig }
    const rk = sha(JSON.stringify(req))
    let r = this.motionMemo.get(rk)
    if (r) { this.motionMemo.delete(rk); this.motionMemo.set(rk, r) }
    else { r = this.motionProbe(req); this.motionMemo.set(rk, r); if (this.motionMemo.size > 8) this.motionMemo.delete(this.motionMemo.keys().next().value!) }
    for (let k = 0; k < steps; k++) { const c = Math.min(n - 1, Math.floor((k / hz) * rate + 1e-9)); hits[c]! += r.hits[k] ?? 0; impact[c]! += r.impact[k] ?? 0 }
    const st = (r as unknown as { struck?: number[] }).struck
    if (struckOut && st) {
      // per control sample the piece of its hardest step's contact (struck is −1 at steps without one), held
      const best = new Float64Array(n).fill(-1), at = new Float64Array(n).fill(-1)
      for (let k = 0; k < steps; k++) { const c = Math.min(n - 1, Math.floor((k / hz) * rate + 1e-9)); if (st[k]! >= 0 && (r.impact[k] ?? 0) > best[c]!) { best[c] = r.impact[k] ?? 0; at[c] = st[k]! } }
      let held = 0
      for (let c = 0; c < n; c++) { if (at[c]! >= 0) held = at[c]!; struckOut[c] = held }
      const sp = (r as unknown as { struck_part?: number[] }).struck_part
      if (partOut && sp) {
        const best2 = new Float64Array(n).fill(-1), at2 = new Float64Array(n).fill(-1)
        for (let k = 0; k < steps; k++) { const c = Math.min(n - 1, Math.floor((k / hz) * rate + 1e-9)); if (sp[k]! >= 0 && (r.impact[k] ?? 0) > best2[c]!) { best2[c] = r.impact[k] ?? 0; at2[c] = sp[k]! } }
        let h2 = 0
        for (let c = 0; c < n; c++) { if (at2[c]! >= 0) h2 = at2[c]!; partOut[c] = h2 }
      }
    }
    if (wantCentre) {
      // each control sample: the centre after the last step in it (held until the next step)
      const ce = (r as unknown as { centre: number[] }).centre, last = new Int32Array(n).fill(-1)
      for (let k = 0; k < steps; k++) last[Math.min(n - 1, Math.floor((k / hz) * rate + 1e-9))] = k
      let at = -1
      for (let c = 0; c < n; c++) { if (last[c]! >= 0) at = last[c]!; if (at >= 0) { cx[c] = ce[at * 3]!; cy[c] = ce[at * 3 + 1]!; cz[c] = ce[at * 3 + 2]! } }
    }
    const fl2 = r as unknown as { foley_l?: string; foley_r?: string }
    const ev = r as unknown as { events?: string; body_thing?: number[]; raw_events?: number; kept_strike_energy?: number }
    if (isWorld && typeof ev.events === 'string') {
      this.worldEvents.set(worldEventsKey({ cmd: 'motion_probe', ...mreq, from: 0, sig }), { events: ev.events, body_thing: ev.body_thing ?? [], raw_events: ev.raw_events ?? 0, kept_strike_energy: ev.kept_strike_energy ?? 1 })
      while (this.worldEvents.size > 8) this.worldEvents.delete(this.worldEvents.keys().next().value!)
    }
    if (wantSound) (centre as Record<string, unknown>)['sounds'] = { rate: AUDIO, left: fl2.foley_l ? f32Of(fl2.foley_l) : new Float32Array(0), right: fl2.foley_r ? f32Of(fl2.foley_r) : new Float32Array(0) }
    return { hits, impact, ...centre }
  }

  /** Plaits / Rings (renat-mi, capability dsp.native): the Rust engine renders the whole piece at 48 kHz */
  /** A node whose kernel lives only in the Rust plan (capability dsp.native: macro_voice, resonator, spectral_field):
   *  the Rust engine runs that same kernel over the whole render in the plan's own blocks (kernel_render), so a batch
   *  render hears what the realtime plan plays (V2-IMPL-58). */
  private nativeVoice(man: Manifest, node: NodeDoc, inputs: Record<string, unknown>, rate: number, n: number): Record<string, Float64Array> {
    if (!this.motionProbe) throw new Error(`${man.module.title} needs the Rust engine`)
    const kernel = man.source.entrypoint.replace(/^native:/, '')
    // the Mutable Instruments voices are tuned to 48 kHz (their tables and filters); a spectral field runs at any rate
    if (rate !== 48000 && (kernel === 'MacroVoice' || kernel === 'RingsVoice')) throw new Error(`${man.module.title} runs at 48 kHz (this work's audio is ${rate} Hz)`)
    const b64 = (v: unknown) => v instanceof Float64Array && v.length >= n ? Buffer.from(Float32Array.from(v.subarray(0, n)).buffer).toString('base64') : null
    const ins = man.ports.filter(q => q.direction === 'in'), outs = man.ports.filter(q => q.direction === 'out')
    const r = this.motionProbe({ cmd: 'kernel_render', kernel, params: nodeParams(man, node),
      seed: node.seed ?? 0, rate, n, inputs: ins.map(q => b64(inputs[q.id])), outputs: outs.length }) as unknown as { outs: string[] }
    return Object.fromEntries(outs.map((q, j) => [q.id, Float64Array.from(f32Of(r.outs[j]!))]))
  }

  constructor(registry: Registry) {
    this.registry = registry
  }

  /** A node's init values; a recorded take (capability signal.asset) also gets its data (`__data`, f32). */
  private initParams(man: Manifest, node: NodeDoc): Record<string, unknown> {
    const p: Record<string, unknown> = nodeParams(man, node)
    if (man.capabilities.includes('geometry.field')) {
      // the surface of a field (the Rust engine polygonizes it): vertices and triangles as a mesh
      if (!this.motionProbe) throw new Error('a shape from a field needs the Rust engine')
      const r = this.motionProbe({ cmd: 'field_mesh', src: String(p['field'] ?? ''), half: Number(p['size'] ?? 1.5), res: Number(p['res'] ?? 32), s: [1, 2, 3, 4].map(k => Number(p[`s${k}`] ?? 0)), ...(p['snap'] === true ? { snap: true } : {}), ...(Number(p['simplify'] ?? 0) > 0 ? { simplify: Number(p['simplify']) } : {}) }) as unknown as { vertices: number[]; faces: number[] }
      const vertices: number[][] = [], faces: number[][] = []
      for (let i = 0; i < r.vertices.length; i += 3) vertices.push([r.vertices[i]!, r.vertices[i + 1]!, r.vertices[i + 2]!])
      for (let i = 0; i < r.faces.length; i += 3) faces.push([r.faces[i]!, r.faces[i + 1]!, r.faces[i + 2]!])
      return { ...p, __mesh: { vertices, faces } }
    }
    if (!man.capabilities.includes('signal.asset')) return p
    const h = String(p['asset'] ?? '')
    if (!/^[0-9a-f]{64}$/.test(h)) return { ...p, __data: new Float32Array(0) }
    if (!this.assetDir) throw new Error('this engine has no asset folder: a recorded take cannot be read')
    const b = readFileSync(join(this.assetDir, `${h}.f32`))
    if (createHash('sha256').update(b).digest('hex') !== h) throw new Error(`asset ${h.slice(0, 12)} is corrupt`)
    return { ...p, __data: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) }
  }

  private nodeKey(c: WorkContent, n: NodeDoc, upstream: Record<string, string>): string {
    // everything that changes what the node computes: values used (base + overrides), rate domain, …
    return sha(canonical({ m: n.module, p: n.params, o: n.overrides ?? null, r: n.regions ?? null, d: n.domain ?? null, s: n.seed, st: n.state, clk: c.clock, up: upstream }))
  }

  private tasks: { urgent: boolean; run: () => Promise<void> }[] = []
  private running = false

  /**
   * Renders are serialized: workers are stateful, two runs must never interleave their ops. An `urgent`
   * render (what the sound waits for: the realtime plan) goes ahead of renders that have not started yet;
   * one that is already running finishes first.
   */
  render(c: WorkContent, opts: RenderOptions & { urgent?: boolean } = {}): Promise<RenderResult> {
    return new Promise((resolve, reject) => {
      const task = { urgent: Boolean(opts.urgent), run: () => this.renderNow(c, opts, Boolean(opts.urgent)).then(resolve, reject) }
      if (task.urgent) { const i = this.tasks.findIndex(t => !t.urgent); i < 0 ? this.tasks.push(task) : this.tasks.splice(i, 0, task) } else this.tasks.push(task)
      void this.pump()
    })
  }
  /**
   * Between nodes of a render: give the host's event loop a turn (native kernels run synchronously, so a
   * long render would otherwise hold every request), and let a waiting urgent render run first. Safe at
   * this point: no node is mid-run (a python worker finishes its node before this).
   */
  private async yieldPoint(c: WorkContent, urgent: boolean): Promise<void> {
    await new Promise<void>(r => setImmediate(r))
    if (!urgent) for (let i = this.tasks.findIndex(t => t.urgent); i >= 0; i = this.tasks.findIndex(t => t.urgent)) await this.tasks.splice(i, 1)[0]!.run()
    // another render may have set the clock hint for a different clock
    CLOCK_HINT.audio = domainRate(c.clock, 'audio')
    CLOCK_HINT.control = c.clock.rate_hz
  }
  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try { for (let t = this.tasks.shift(); t; t = this.tasks.shift()) await t.run() } finally { this.running = false }
  }

  /** per edge: the latency compensation of the render in progress (edge id → samples) */
  private align = new Map<string, number>()
  /** an edge's delay as rendered: its own (a loop's) plus its compensation */
  private lag(e: { id: string; delay?: number }): number { return (e.delay ?? 0) + (this.align.get(e.id) ?? 0) }

  private async renderNow(c: WorkContent, opts: RenderOptions, urgent = false): Promise<RenderResult> {
    const t0 = performance.now()
    CLOCK_HINT.audio = domainRate(c.clock, 'audio')
    CLOCK_HINT.control = c.clock.rate_hz
    const units = executionUnits(c)
    const order = units.flat()
    // latency compensation (V2-IMPL-60): the samples each edge is delayed by beyond its own delay
    this.align = latencyAlign(c, this.registry, order).align
    const nControl = Math.round(c.clock.rate_hz * c.clock.duration_s)
    const nodes: Record<string, NodeResult> = {}
    const manOf = (id: string) => {
      const e = this.registry.get(c.nodes[id]!.module)
      return e ? effectiveManifest(e.manifest, c.nodes[id]!) : null
    }
    const span = (id: string) => {
      const m = manOf(id)
      const d = m ? nodeDomain(m) : 'control'
      const rate = domainRate(c.clock, d)
      return { domain: d, rate, n: Math.round(rate * c.clock.duration_s) }
    }
    // Faust programs are compiled (by the host's compiler, once per program text) before anything runs
    for (const n of Object.values(c.nodes)) { const m = this.registry.get(n.module)?.manifest; if (m?.module.id === 'renat.prim.faust') await ensureFaust(String(nodeParams(m, n)['code'] ?? '')) } // every program, rendered here or not: the realtime plan carries their bytes (a partial render for the plan skips the realtime nodes)
    for (const unit of units) {
      if (opts.only && !unit.some(id => opts.only!.has(id))) continue
      await this.yieldPoint(c, urgent)
      const loop = unit.length > 1 || Object.values(c.edges).some(e => e.from.node === unit[0] && e.to.node === unit[0])
      if (loop) { await this.runLoop(c, unit, nodes, manOf, span); continue }
      const id = unit[0]!
      const node = c.nodes[id]!
      const entry = this.registry.get(node.module)
      const prev = this.cache.get(id)
      const runtime = entry?.manifest.source.runtime ?? 'missing'
      const inputs: Record<string, unknown> = {}
      const upstream: Record<string, string> = {}
      let blockedBy: string | null = null
      let upstreamStale = false
      for (const e of Object.values(c.edges)) {
        if (e.to.node !== id) continue
        const r = nodes[e.from.node]
        if (!r || r.status === 'blocked' || (r.status === 'failed' && !r.stale)) { blockedBy = e.from.node; continue }
        if (r.stale) upstreamStale = true
        const v = r.outputs[e.from.port]
        inputs[e.to.port] = this.lag(e) && v instanceof Float64Array ? delayed(v, this.lag(e)) : v
        upstream[e.to.port] = `${r.key}:${e.from.port}${this.lag(e) ? `@${this.lag(e)}` : ''}`
      }
      if (!entry) {
        nodes[id] = { status: 'failed', outputs: {}, stale: false, error: 'module missing from registry', ms: 0, runtime, isolation: 'n/a', key: '' }
        continue
      }
      if (blockedBy) {
        nodes[id] = { status: 'blocked', outputs: {}, stale: false, error: `waiting for ${blockedBy}`, ms: 0, runtime, isolation: 'n/a', key: '' }
        continue
      }
      const key = this.nodeKey(c, node, upstream)
      const wantCapture = opts.capture?.node === id ? opts.capture : undefined
      if (prev && prev.key === key && (prev.status === 'ok' || prev.status === 'cached') && !wantCapture) {
        nodes[id] = { ...prev, status: 'cached', ms: 0, stale: upstreamStale }
        continue
      }
      const t = performance.now()
      const man = manOf(id)!
      const { rate, n } = span(id)
      try {
        const run = entry.kind === 'native'
          ? this.runNative(entry.create!(), man, node, inputs, rate, n, wantCapture, c.clock.rate_hz)
          : await this.runPython(id, entry.dir!, man, node, inputs, rate, n, wantCapture)
        const res: NodeResult = {
          status: 'ok', outputs: checkOutputs(man, run.outputs, n), stale: upstreamStale,
          ms: performance.now() - t, runtime, isolation: run.isolation, key,
          ...(run.captured ? { captured: run.captured } : {}),
        }
        nodes[id] = res
        this.cache.set(id, res)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        const good = prev && (prev.status === 'ok' || prev.status === 'cached') && prev.outputs
        nodes[id] = {
          status: 'failed', outputs: good ? prev!.outputs : {}, stale: Boolean(good), error: msg,
          ms: performance.now() - t, runtime, isolation: e instanceof WorkerError ? 'worker' : 'in-process', key: good ? prev!.key : '',
        }
      }
    }
    for (const id of [...this.cache.keys()]) if (!c.nodes[id]) this.cache.delete(id)
    for (const [id, w] of [...this.workers]) {
      if (!c.nodes[id] || c.nodes[id]!.module !== w.man.module.hash) { w.kill(); this.workers.delete(id) }
    }
    return { hash: '', clock: { ...c.clock, n: nControl }, order, nodes, ms: performance.now() - t0 }
  }

  /**
   * A feedback loop: every member steps block by block (block ≤ shortest delay in the loop, ≤ 4096),
   * members in zero-delay order inside each block. All members must share one time domain.
   */
  /**
   * A feedback loop across time domains (2026-12-12, trial 22b: a body's sound pushing the pile that strikes it):
   * stepped one control sample at a time (the audio members a control period's worth of samples). Each delayed edge
   * read before its source runs in a step must be at least one step long in its source's domain. A part that
   * moves points (motion.collisions) steps its motion as the loop goes (the Rust engine's live run: motion_probe's
   * answers, step by step); inside a loop it reads its signals held per control sample (it cannot look ahead to
   * smooth between them).
   */
  private async runMixedLoop(c: WorkContent, unit: string[], nodes: Record<string, NodeResult>,
    manOf: (id: string) => Manifest | null, span: (id: string) => { domain: string; rate: number; n: number }, fail: (msg: string, status?: NodeStatus) => void): Promise<void> {
    const t = performance.now()
    const members = new Set(unit)
    const cr = c.clock.rate_hz, ar = domainRate(c.clock, 'audio'), R = ar / cr
    if (unit.some(id => !['audio', 'control'].includes(span(id).domain))) return fail('a feedback loop across time domains takes audio and control parts only')
    if (!Number.isInteger(R)) return fail(`a feedback loop across time domains needs the audio rate to be a whole multiple of the control rate (${ar} / ${cr})`)
    for (const id of unit) {
      const x = c.nodes[id]!, e = this.registry.get(x.module)!
      if (e.kind !== 'native') return fail(`${id}: a feedback loop across time domains runs Table's own parts only`)
      if (x.regions) return fail(`${id}: time ranges inside a feedback loop across time domains are not supported yet`)
    }
    const inner = Object.values(c.edges).filter(e => members.has(e.to.node) && members.has(e.from.node))
    // order: zero-delay edges first (a delayed edge may close the loop)
    const order: string[] = [], indeg = new Map(unit.map(id => [id, 0]))
    for (const e of inner) if (!e.delay) indeg.set(e.to.node, indeg.get(e.to.node)! + 1)
    const ready = unit.filter(id => indeg.get(id) === 0)
    while (ready.length) { const id = ready.shift()!; order.push(id); for (const e of inner) if (!e.delay && e.from.node === id) { indeg.set(e.to.node, indeg.get(e.to.node)! - 1); if (indeg.get(e.to.node) === 0) ready.push(e.to.node) } }
    if (order.length !== unit.length) return fail('zero-delay loop')
    const len = (id: string) => (span(id).domain === 'audio' ? R : 1)
    for (const e of inner) if (e.delay && order.indexOf(e.from.node) >= order.indexOf(e.to.node) && e.delay < len(e.from.node))
      return fail(`${e.from.node}.${e.from.port} -> ${e.to.node}.${e.to.port}: a feedback loop across time domains steps one control sample at a time; this delay must be at least ${len(e.from.node)} ${span(e.from.node).domain} samples`)
    // inputs from outside the loop
    const extIn: Record<string, Record<string, unknown>> = {}
    const up: Record<string, unknown> = {}
    let stale = false
    for (const e of Object.values(c.edges)) {
      if (!members.has(e.to.node) || members.has(e.from.node)) continue
      const r = nodes[e.from.node]
      if (!r || r.status === 'blocked' || (r.status === 'failed' && !r.stale)) return fail(`waiting for ${e.from.node}`, 'blocked')
      stale ||= r.stale
      const v = r.outputs[e.from.port]
      ;(extIn[e.to.node] ??= {})[e.to.port] = this.lag(e) && v instanceof Float64Array ? delayed(v, this.lag(e)) : v
      up[`${e.to.node}.${e.to.port}`] = `${r.key}:${e.from.port}@${this.lag(e)}`
    }
    const key = sha(canonical({ mixed: unit.map(id => { const x = c.nodes[id]!; return { id, m: x.module, p: x.params, o: x.overrides ?? null, s: x.seed, st: x.state, d: x.domain ?? null } }), inner, clk: c.clock, up }))
    const prev = this.cache.get(unit[0]!)
    if (prev && prev.key === key && (prev.status === 'ok' || prev.status === 'cached')) {
      for (const id of unit) nodes[id] = { ...this.cache.get(id)!, status: 'cached', ms: 0, stale }
      return
    }
    const nC = Math.round(c.clock.duration_s * cr), lives: number[] = []
    try {
      const outs = new Map<string, Record<string, Float64Array>>(unit.map(id => [id, {}]))
      const steppers = new Map<string, (ins: Record<string, unknown>, b: number) => Record<string, Float64Array>>()
      for (const id of order) {
        const node = c.nodes[id]!, man = manOf(id)!, inst = this.registry.get(node.module)!.create!()
        inst.init(this.initParams(man, node), node.seed)
        if (node.state) inst.restore?.(structuredClone(node.state.value))
        const { rate } = span(id), m = len(id)
        if (!man.capabilities.includes('motion.collisions')) { steppers.set(id, ins => inst.step(ins, m, rate) as Record<string, Float64Array>); continue }
        // a part that moves points: its motion steps as the loop goes
        // (a world, 0.1.35: its form and the things joined to it, as the view itself makes it — V2-IMPL-51: a world in a loop)
        const shown = man.ports.some(q => q.id === 'with1') ? (inst.step({ ...(extIn[id] ?? {}) }, 1, span(id).rate) as Record<string, unknown>)['shown'] : undefined
        if (shown) { inst.init(this.initParams(man, node), node.seed); if (node.state) inst.restore?.(structuredClone(node.state.value)) }
        const mesh = (shown ?? extIn[id]?.['mesh']) as { vertices?: number[][]; faces?: number[][]; parts?: WorldPart[] } | undefined
        const p = nodeParams(man, node), req = motionRequest(man, node, mesh)
        const wantCentre = man.ports.some(q => q.id === 'centre_x'), solid = String(p['solid'] ?? '').trim()
        const rest = [0, 1, 2].map(j => (mesh?.vertices?.length ? mesh.vertices.reduce((a, v) => a + v[j]!, 0) / mesh.vertices.length : 0))
        const centre = [...rest], wantStruck = man.ports.some(q => q.id === 'struck'), wantPart = man.ports.some(q => q.id === 'struck_part')
        let live = -1, hz = 1, steps = 0, struck = 0, part = 0
        if (req && (solid || wantCentre)) {
          if (!this.motionProbe) throw new Error('motion needs the Rust engine')
          const { hz: h, ...open } = req
          hz = h; steps = Math.floor(c.clock.duration_s * hz + 1e-9)
          live = (this.motionProbe({ cmd: 'motion_live_open', ...open }) as unknown as { live: number }).live
          lives.push(live)
        }
        let k = 0
        steppers.set(id, (ins, b) => {
          const o = inst.step(ins, 1, rate) as Record<string, Float64Array>
          const hits = new Float64Array(1), impact = new Float64Array(1)
          if (live >= 0) {
            const sig: number[] = []
            while (k < steps && Math.floor((k / hz) * cr + 1e-9) <= b) { for (let j = 1; j <= 4; j++) sig.push(o[`s${j}_now`]?.[0] ?? 0); k++ }
            if (sig.length) {
              const r = this.motionProbe!({ cmd: 'motion_live_step', live, sig }) as unknown as { hits: number[]; impact: number[]; centre: number[]; struck?: number[]; struck_part?: number[] }
              for (const x of r.hits) hits[0]! += x
              for (const x of r.impact) impact[0]! += x
              if (r.struck) { let best = -1; r.struck.forEach((x, j) => { if (x >= 0 && (r.impact[j] ?? 0) > best) { best = r.impact[j] ?? 0; struck = x; part = r.struck_part?.[j] ?? part } }) }
              const q = r.centre.length - 3; if (q >= 0) { centre[0] = r.centre[q]!; centre[1] = r.centre[q + 1]!; centre[2] = r.centre[q + 2]! }
            }
          }
          return { ...o, hits, impact, ...(wantCentre ? { centre_x: Float64Array.of(centre[0]!), centre_y: Float64Array.of(centre[1]!), centre_z: Float64Array.of(centre[2]!) } : {}), ...(wantStruck ? { struck: Float64Array.of(struck) } : {}), ...(wantPart ? { struck_part: Float64Array.of(part) } : {}) }
        })
      }
      const full = (id: string) => span(id).n
      for (let b = 0; b < nC; b++) {
        for (const id of order) {
          const m = len(id), t0 = b * m, ins: Record<string, unknown> = {}
          for (const [port, v] of Object.entries(extIn[id] ?? {})) ins[port] = v instanceof Float64Array && v.length === full(id) ? v.subarray(t0, t0 + m) : v
          for (const e of inner) {
            if (e.to.node !== id) continue
            const sm = len(e.from.node), src = outs.get(e.from.node)![e.from.port] ?? new Float64Array(full(e.from.node))
            const a0 = b * sm - (e.delay ?? 0), seg = new Float64Array(sm)
            for (let j = 0; j < sm; j++) { const q = a0 + j; seg[j] = q >= 0 && q < src.length ? src[q]! : 0 }
            ins[e.to.port] = seg
          }
          const res = steppers.get(id)!(ins, b), o = outs.get(id)!
          for (const [port, v] of Object.entries(res)) {
            if (!(v instanceof Float64Array)) continue
            ;(o[port] ??= new Float64Array(full(id))).set(v.subarray(0, Math.min(v.length, full(id) - t0)), t0)
          }
        }
      }
      const ms = performance.now() - t
      for (const id of unit) {
        const r: NodeResult = { status: 'ok', outputs: checkOutputs(manOf(id)!, outs.get(id)!, span(id).n), stale, ms, runtime: `loop(across domains, 1 control sample)`, isolation: 'in-process', key }
        nodes[id] = r
        this.cache.set(id, r)
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      for (const live of lives) { try { this.motionProbe?.({ cmd: 'motion_live_close', live }) } catch { /* closed with the engine */ } }
    }
  }

  private async runLoop(c: WorkContent, unit: string[], nodes: Record<string, NodeResult>,
    manOf: (id: string) => Manifest | null, span: (id: string) => { domain: string; rate: number; n: number }): Promise<void> {
    const t = performance.now()
    const members = new Set(unit)
    const fail = (msg: string, status: NodeStatus = 'failed') => { for (const id of unit) nodes[id] = { status, outputs: {}, stale: false, error: msg, ms: 0, runtime: 'loop', isolation: 'n/a', key: '' } }
    const doms = new Set(unit.map(id => span(id).domain))
    if (unit.some(id => !manOf(id))) return fail('module missing from registry')
    if (doms.size !== 1) return this.runMixedLoop(c, unit, nodes, manOf, span, fail)
    const inner = Object.values(c.edges).filter(e => members.has(e.to.node) && members.has(e.from.node))
    const delays = inner.filter(e => e.delay).map(e => e.delay!)
    if (!delays.length) return fail('zero-delay loop')
    const { rate, n } = span(unit[0]!)
    const B = Math.min(4096, ...delays)
    // external inputs and the cache key of the whole loop
    const extIn: Record<string, Record<string, Float64Array | unknown>> = {}
    const up: Record<string, unknown> = {}
    let stale = false
    for (const e of Object.values(c.edges)) {
      if (!members.has(e.to.node) || members.has(e.from.node)) continue
      const r = nodes[e.from.node]
      if (!r || r.status === 'blocked' || (r.status === 'failed' && !r.stale)) return fail(`waiting for ${e.from.node}`, 'blocked')
      stale ||= r.stale
      const v = r.outputs[e.from.port]
      ;(extIn[e.to.node] ??= {})[e.to.port] = this.lag(e) && v instanceof Float64Array ? delayed(v, this.lag(e)) : v
      up[`${e.to.node}.${e.to.port}`] = `${r.key}:${e.from.port}@${this.lag(e)}`
    }
    const key = sha(canonical({ loop: unit.map(id => { const x = c.nodes[id]!; return { id, m: x.module, p: x.params, o: x.overrides ?? null, r: x.regions ?? null, s: x.seed, st: x.state, d: x.domain ?? null } }), inner, clk: c.clock, up }))
    const prev = this.cache.get(unit[0]!)
    if (prev && prev.key === key && (prev.status === 'ok' || prev.status === 'cached')) {
      for (const id of unit) nodes[id] = { ...this.cache.get(id)!, status: 'cached', ms: 0, stale }
      return
    }
    // all members native kernels without time ranges: step them synchronously with views into the result
    // buffers (no await, no per-block copies) — a 1-sample loop otherwise awaited every member every sample
    if (unit.every(id => { const x = c.nodes[id]!; return this.registry.get(x.module)!.kind === 'native' && !x.regions }) ) {
      const insts = unit.map(id => { const x = c.nodes[id]!; const inst = this.registry.get(x.module)!.create!(); inst.init(this.initParams(manOf(id)!, x), x.seed); if (x.state) inst.restore?.(structuredClone(x.state.value)); return inst })
      if (insts.every(i => i instanceof KernelInstance)) {
        try {
          const K = insts as KernelInstance[]
          const ks = K.map(k => k.direct(rate, B))
          const outs = K.map(k => k.outs.map(() => new Float64Array(n)))
          const pos = new Map(unit.map((id, i) => [id, i]))
          // per member and input: where it reads from
          const feeds = unit.map((id, i) => K[i]!.ins.map(port => {
            const e = inner.find(x => x.to.node === id && x.to.port === port)
            if (e) return { kind: 'inner' as const, src: outs[pos.get(e.from.node)!]![K[pos.get(e.from.node)!]!.outs.indexOf(e.from.port)]!, d: e.delay ?? 0 }
            const v = extIn[id]?.[port]
            return v instanceof Float64Array && v.length === n ? { kind: 'ext' as const, src: v, d: 0 } : { kind: 'none' as const, src: null, d: 0 }
          }))
          const scratch = feeds.map(f => f.map(() => new Float64Array(B)))
          const insArr = feeds.map(f => f.map(() => null as Float64Array | null)), inN = feeds.map(f => f.map(() => 0))
          const outV = outs.map(o => o.map(() => null as unknown as Float64Array))
          for (let t0 = 0; t0 < n; t0 += B) {
            const t1 = Math.min(n, t0 + B), m = t1 - t0
            for (let i = 0; i < unit.length; i++) {
              const f = feeds[i]!, ins = insArr[i]!, nn = inN[i]!
              for (let k = 0; k < f.length; k++) {
                const x = f[k]!
                if (x.kind === 'none') { ins[k] = null; nn[k] = 0; continue }
                if (x.d === 0) { ins[k] = x.src!.subarray(t0, t1); nn[k] = m; continue }
                const a = t0 - x.d
                if (a >= 0) ins[k] = x.src!.subarray(a, a + m)
                else { const sc = scratch[i]![k]!; for (let j = 0; j < m; j++) sc[j] = a + j >= 0 ? x.src![a + j]! : 0; ins[k] = sc.subarray(0, m) }
                nn[k] = m
              }
              const o = outs[i]!, ov = outV[i]!
              for (let k = 0; k < o.length; k++) ov[k] = o[k]!.subarray(t0, t1)
              ks[i]!.process(ins, nn, ov, m)
            }
          }
          const ms = performance.now() - t
          unit.forEach((id, i) => {
            const res = Object.fromEntries(K[i]!.outs.map((p, k) => [p, outs[i]![k]!]))
            const r: NodeResult = { status: 'ok', outputs: checkOutputs(manOf(id)!, res, n), stale, ms, runtime: `loop(block ${B})`, isolation: 'in-process', key }
            nodes[id] = r
            this.cache.set(id, r)
          })
        } catch (e) { fail((e as Error).message) }
        return
      }
    }
    try {
      // start every member
      const steppers = new Map<string, (ins: Record<string, unknown>, m: number) => Promise<Record<string, unknown>>>()
      for (const id of unit) {
        const node = c.nodes[id]!, entry = this.registry.get(node.module)!, man = manOf(id)!
        if (entry.kind === 'native') {
          const inst = entry.create!()
          inst.init(this.initParams(man, node), node.seed)
          if (node.state) inst.restore?.(structuredClone(node.state.value))
          let pos = 0
          steppers.set(id, async (ins, m) => { const r = node.regions ? regionalStep(inst, man, node, ins, rate, n, pos, m, c.clock.rate_hz) : inst.step(ins, m, rate) as Record<string, unknown>; pos += m; return r })
        } else {
          const w = await this.worker(id, entry.dir!, man)
          const must = async (op: Record<string, unknown>) => { const r = await w.call(op); if (!r.ok) throw new Error(`${id} ${r.op}: ${r.error}`); return r.value }
          await must({ op: 'init', params: nodeParams(man, node), seed: node.seed })
          if (node.state) await must({ op: 'restore', state: node.state.value })
          steppers.set(id, async (ins, m) => must({ op: 'step', inputs: Object.fromEntries(Object.entries(ins).map(([k, v]) => [k, v instanceof Float64Array ? Array.from(v) : v])), n: m, rate_hz: rate }))
        }
      }
      const outs = new Map<string, Record<string, Float64Array>>(unit.map(id => [id, {}]))
      for (let t0 = 0; t0 < n; t0 += B) {
        const t1 = Math.min(n, t0 + B), m = t1 - t0
        for (const id of unit) {
          const ins: Record<string, unknown> = {}
          for (const [port, v] of Object.entries(extIn[id] ?? {})) ins[port] = v instanceof Float64Array && v.length === n ? v.subarray(t0, t1) : v
          for (const e of inner) {
            if (e.to.node !== id) continue
            const src = outs.get(e.from.node)![e.from.port] ?? new Float64Array(n)
            ins[e.to.port] = e.delay ? delayed(src, e.delay, t0, t1) : src.subarray(t0, t1)
          }
          const res = await steppers.get(id)!(ins, m)
          const o = outs.get(id)!
          for (const [port, v] of Object.entries(res)) {
            const arr = v instanceof Float64Array ? v : Float64Array.from(v as number[])
            if (arr.length !== m) throw new Error(`${id}.${port}: ${arr.length} samples for a block of ${m}`)
            ;(o[port] ??= new Float64Array(n)).set(arr, t0)
          }
        }
      }
      const ms = performance.now() - t
      for (const id of unit) {
        const r: NodeResult = { status: 'ok', outputs: checkOutputs(manOf(id)!, outs.get(id)!, n), stale, ms, runtime: `loop(block ${B})`, isolation: this.registry.get(c.nodes[id]!.module)!.kind === 'native' ? 'in-process' : 'worker', key }
        nodes[id] = r
        this.cache.set(id, r)
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    }
  }

  private runNative(inst: Instance, man: Manifest, node: NodeDoc, inputs: Record<string, unknown>, rate: number, n: number, capture?: { at_s: number }, ctlRate = rate) {
    inst.init(this.initParams(man, node), node.seed)
    if (node.regions) {
      const outputs = regionalStep(inst, man, node, inputs, rate, n, 0, n, ctlRate)
      return { outputs: man.capabilities.includes('dsp.native') ? this.nativeVoice(man, node, inputs, rate, n) : man.capabilities.includes('motion.collisions') ? { ...outputs, ...this.collisions(man, node, inputs, outputs, rate, n) } : outputs, isolation: 'in-process' as const }
    }
    if (node.state) {
      if (!inst.restore) throw new Error('module cannot restore captured state')
      if (restorable(node.state.value)) inst.restore(structuredClone(node.state.value))
    }
    const arr = (v: unknown) => (v instanceof Float64Array ? v : Array.isArray(v) ? Float64Array.from(v as number[]) : v)
    const ins = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, arr(v)]))
    if (capture && inst.snapshot) {
      const k = Math.max(0, Math.min(n, Math.round(capture.at_s * rate)))
      const slice = (from: number, to: number) => Object.fromEntries(Object.entries(ins).map(([p, v]) => [p, v instanceof Float64Array && v.length === n ? v.subarray(from, to) : v]))
      const a = k > 0 ? inst.step(slice(0, k), k, rate) : {}
      const value = structuredClone(inst.snapshot())
      const b = inst.step(slice(k, n), n - k, rate)
      return { outputs: concatOutputs(man, a, b, k, n), isolation: 'in-process', captured: { at_s: k / rate, value } }
    }
    const outputs = inst.step(ins, n, rate)
    return { outputs: man.capabilities.includes('dsp.native') ? this.nativeVoice(man, node, inputs, rate, n) : man.capabilities.includes('motion.collisions') ? { ...outputs, ...this.collisions(man, node, inputs, outputs, rate, n) } : outputs, isolation: 'in-process' }
  }

  private async worker(id: string, dir: string, man: Manifest): Promise<PythonWorker> {
    const w = this.workers.get(id)
    if (w && !w.dead && w.man.module.hash === man.module.hash) return w
    w?.kill()
    const nw = new PythonWorker(dir, man)
    this.workers.set(id, nw)
    try {
      await nw.start()
    } catch (e) {
      nw.kill()
      this.workers.delete(id)
      throw e
    }
    return nw
  }

  private async runPython(id: string, dir: string, man: Manifest, node: NodeDoc, inputs: Record<string, unknown>, rate: number, n: number, capture?: { at_s: number }) {
    const w = await this.worker(id, dir, man)
    const must = async (op: Record<string, unknown>) => {
      const r = await w.call(op)
      if (!r.ok) throw new Error(`${r.op}: ${r.error}`)
      return r.value
    }
    const json = (v: unknown) => (v instanceof Float64Array ? Array.from(v) : v)
    // init must fully (re)start the module: the worker is reused across renders (01-draft.2 serve rule)
    await must({ op: 'init', params: nodeParams(man, node), seed: node.seed })
    if (node.state) await must({ op: 'restore', state: node.state.value })
    const ins = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, json(v)]))
    if (capture && man.lifecycle.supports.includes('snapshot')) {
      const k = Math.max(0, Math.min(n, Math.round(capture.at_s * rate)))
      const slice = (from: number, to: number) => Object.fromEntries(Object.entries(ins).map(([p, v]) => [p, Array.isArray(v) && v.length === n ? v.slice(from, to) : v]))
      const a = k > 0 ? await must({ op: 'step', inputs: slice(0, k), n: k, rate_hz: rate }) : {}
      const value = await must({ op: 'snapshot' })
      const b = await must({ op: 'step', inputs: slice(k, n), n: n - k, rate_hz: rate })
      return { outputs: concatOutputs(man, a, b, k, n), isolation: w.isolation, captured: { at_s: k / rate, value } }
    }
    return { outputs: await must({ op: 'step', inputs: ins, n, rate_hz: rate }), isolation: w.isolation }
  }

  /** Stop all workers (work closed or engine replaced). */
  dispose(): void {
    for (const w of this.workers.values()) w.kill()
    this.workers.clear()
  }

  /** Forget cached results (e.g. after the registry changed under the same keys — not expected). */
  invalidate(): void {
    this.cache.clear()
  }
}

/** Join the two halves of a captured run: timed signals concatenate, static outputs come from the second call. */
function concatOutputs(man: Manifest, a: Record<string, any>, b: Record<string, any>, k: number, n: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [port, vb] of Object.entries(b)) {
    const p = man.ports.find(x => x.id === port && x.direction === 'out')
    if (p?.type === 'signal' && p.time_domain !== 'static') {
      const va = a[port] ?? []
      const r = new Float64Array(n)
      r.set(Array.from(va as ArrayLike<number>).slice(0, k), 0)
      r.set(Array.from(vb as ArrayLike<number>), k)
      out[port] = r
    } else out[port] = vb
  }
  return out
}

/**
 * Run samples [from, from+m) of a native kernel node with time-range overrides: split at the value
 * changes (paramBreaks) and set the value before each piece — the same samples at which the realtime
 * graph switches. Inputs sliced to each piece; outputs joined.
 */
function regionalStep(inst: Instance, man: Manifest, node: NodeDoc, inputs: Record<string, unknown>, rate: number, n: number, from: number, m: number, ctlRate = rate): Record<string, Float64Array> {
  const set = (inst as { setParam?: (id: string, v: unknown) => void }).setParam
  if (!set) throw new Error('time-range overrides need a native realtime kernel')
  const breaks = paramBreaks(man, node, rate, n, ctlRate)
  const cuts = [...new Set([from, from + m, ...breaks.flatMap(b => b.at).filter(k => k > from && k < from + m)])].sort((a, b) => a - b)
  const valueAt = (b: { at: number[]; values: number[] }, k: number) => { let v = b.values[0]!; for (let i = 0; i < b.at.length && b.at[i]! <= k; i++) v = b.values[i]!; return v }
  const outs: Record<string, Float64Array> = {}
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!, z = cuts[i + 1]!
    for (const b of breaks) set.call(inst, b.param, valueAt(b, a))
    const slice = Object.fromEntries(Object.entries(inputs).map(([p, v]) => [p, v instanceof Float64Array ? v.subarray(a - from, z - from) : Array.isArray(v) ? (v as number[]).slice(a - from, z - from) : v]))
    const r = inst.step(slice, z - a, rate) as Record<string, Float64Array>
    // signals are joined piece by piece; a whole-history output (a view's mesh) is the same in every piece
    for (const [p, v] of Object.entries(r)) { if (!(v instanceof Float64Array)) { (outs as Record<string, unknown>)[p] ??= v; continue } (outs[p] ??= new Float64Array(m)).set(v, a - from) }
  }
  return outs
}

