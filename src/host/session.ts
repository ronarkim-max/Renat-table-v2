import { learn, learnEvents, onsets, type Candidate } from '../core/learn.ts'
import { Law } from '../core/kernels.ts'
import { resolveDeps } from './deps.ts'
import { installFaust } from './faust.ts'
import { autoLayout } from '../core/layout.ts'
import { meshFeatures, meshPreview, partials, pitchAt, powerDb, preview, signalFeatures, type MeshFeatures, type SignalFeatures } from '../core/features.ts'
import { cmaes, featureAt, FEATURE_UNIT, goalDistance, scaleOf, literalsOf, withLiterals, EXPRESSION_PARAMS, centroidHz, rng, type GoalFeature, type ReachStep } from '../core/reach.ts'
import { paramSpec, effectiveManifest, motionFlags as motionFlagsOf } from '../core/contract.ts'
import { encodeWav } from '../core/wav.ts'
import { motionPicture, sensePicture } from './sense-picture.ts'
import { faustPortNames, renderAct } from '../core/act.ts'
import { measure, measure as measureLoudness } from '../core/loudness.ts'
import { domainRate } from '../core/contract.ts'
import { homedir } from 'node:os'
/**
 * Session: one open work = store + engine + capability proposals. Every client (workspace UI, RENAT AI,
 * CLI, tests) goes through these methods, so human and AI edits share validation, history and undo.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { tableConformance, type ConformanceReport } from '../core/conformance.ts'
import { Engine, motionRequest, motionSignals, topoOrder, worldEventsKey, type RenderResult, type WorldPart } from '../core/engine.ts'
import { latencyAlign } from '../core/latency.ts'
import { validateWithSharedTool, verifyStored, type ModuleEntry } from '../core/registry.ts'
import { LIMITS } from '../core/python-worker.ts'
import { appendLine, atomicWrite, readJsonl, WorkStore, rebaseCommand, type QuarantineResult, type RevertResult } from '../core/store.ts'
import { RustWorkStore } from './rust-store.ts'
import { VERSIONS } from '../core/versions.ts'

/**
 * The work store runs in the Rust engine (rust/renat-core store.rs) where the engine is built (same files, same
 * rules as the TypeScript store; a stopped engine is restarted on the files). `RENAT_STORE=ts`: the TypeScript
 * store. Without a built engine (the PC until Rust is built there) the TypeScript store too.
 */
const rustStore = () => process.env.RENAT_STORE !== 'ts' && RustWorkStore.available()
import { instantiate, recordTool, selfBinding, type Tool } from '../core/tools.ts'
import { buildRtPlan, realtimeBatchNodes } from '../core/rtplan.ts'
import { RustEngine } from './rust-engine.ts'
import { RustSync } from './rust-sync.ts'
import { ReachPool, reachWorkers } from './reach-pool.ts'
import { RtGraph, type RtPlan } from '../core/rtgraph.ts'
import { closure, FragmentLibrary, insertOps, type Fragment } from '../core/fragments.ts'
import { applyOps, contentHash, OpError, validate } from '../core/document.ts'
import { canonical } from '../core/jcs.ts'
import { resolveParams } from '../core/contract.ts'
import { nodeSurface, validatePanels, type NodeSurface, type Panel } from '../core/ui-spec.ts'
import type { Command, CommitResult, EdgeDoc, Manifest, NodeDoc, Op, ParamValue, SurfaceDoc, WorkContent } from '../core/types.ts'

export interface ProposalInput {
  intent: string
  origin: string
  /** module.json, sources, fixture.json — text files, paths relative to the module root */
  files: Record<string, string>
  rationale?: string
  /** what the proposer suggests doing with it; the human (or an approved policy) decides */
  suggest?: {
    node?: { id?: string; label?: string; params?: Record<string, ParamValue>; at?: { x: number; y: number } }
    connect?: { from: { node: string; port: string }; to: { node: string; port: string } }[]
    replace?: string
    surface?: Omit<SurfaceDoc, 'origin'>
  }
}

export interface Proposal {
  id: string
  status: 'validating' | 'validated' | 'rejected' | 'applied'
  intent: string
  origin: string
  rationale?: string
  module?: { id: string; version: string; hash: string; title?: string; runtime: string; trust: string }
  manifest?: Manifest
  suggest?: ProposalInput['suggest']
  evidence: { shared_tool?: string; conformance?: ConformanceReport; isolation?: string; validate_ms?: number; dependencies?: { packages: { name: string; version: string; license: string }[]; seconds: number; cached: boolean; bytes: number } }
  error?: string
  created: string
  appliedAt?: { revision: number; node: string; at?: string }
  /** what the bundle carried (for the capability report: does an author ship its own controls?) */
  bundle?: { files: string[]; ui: boolean; bytes: number }
  /** tries in a copy of the work before a decision */
  trials?: { count: number; first_at: string }
  preview?: NodeSurface
}

const SAFE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/

export interface Capture { id: string; label: string; revision: number; hash: string; from_s: number; to_s: number; by: string; at: string; sound: 'recomputed from the revision' }

/** A node and everything it depends on (delayed connections included): all a measurement of its output needs rendered. */
function upstreamOf(c: { edges: Record<string, EdgeDoc> }, ...ids: string[]): Set<string> {
  const need = new Set(ids), stack = [...ids]
  const inputs = new Map<string, string[]>()
  for (const e of Object.values(c.edges)) {
    let list = inputs.get(e.to.node)
    if (!list) { list = []; inputs.set(e.to.node, list) }
    list.push(e.from.node)
  }
  while (stack.length) {
    for (const source of inputs.get(stack.pop()!) ?? []) {
      if (!need.has(source)) { need.add(source); stack.push(source) }
    }
  }
  return need
}

/** One exploration run: candidates for one value, each measured on the same engine (a record, replayable). */
export interface Sweep {
  id: string; base_revision: number; base_hash: string; node: string; param: string; current: number; values: number[]
  /** a grid: the second value and its candidates (every pair is a candidate) */
  node2?: string; param2?: string; values2?: number[]; current2?: number
  output: { node: string; port: string }; from_s: number; to_s: number; by: string; at: string
  /** a reach (V2-IMPL-121): candidate 0 is the work as it is, candidate 1 the best found for the drawn goal */
  kind?: 'reach'
  reach?: ReachInfo
  candidates: { value: number; value2?: number; ops: Op[]; features?: Omit<SignalFeatures, 'rms_db'> & { rms_db: number | null }; preview?: { lo: number[]; hi: number[]; from_s: number; to_s: number }; mesh?: MeshFeatures; meshPreview?: { points: [number, number][] }; port?: string; error?: string }[]
}

export interface ReachSpec {
  output: { node: string; port?: string }; feature: GoalFeature; goal: [number, number][]
  params?: { node: string; param: string; literal?: number }[]; over_time?: number; budget?: number; seed?: number
  /** the goal taken from another output instead of drawn: its feature (the same by default) at 48 times, plus `offset` (V2-IMPL-127) */
  goal_from?: { node: string; port?: string; feature?: GoalFeature; offset?: number; from_s?: number; to_s?: number }
  /** a self-check (V2-IMPL-140): the goals' values are replaced by what the work gives at a random setting of the searched values (known reachable), so the distance found measures the search, not the work */
  contrived?: { seed?: number }
  /** more goals met together, on other outputs and features (V2-IMPL-128): one search for all */
  also?: { output: { node: string; port?: string }; feature: GoalFeature; goal: [number, number][] }[]
}
export interface PadEntry { id: string; label: string; site: [number, number]; by: string; at: string }
export interface ReachInfo {
  feature: GoalFeature; unit: string; goal: [number, number][]; params: { node: string; param: string; min: number; max: number; from: number; fixed?: boolean; literal?: number }[]
  over_time: number; evals: number; seconds: number; base_distance: number; distance: number; selection_renders: number
  measured_base: (number | null)[]; measured_best: (number | null)[]; history: ReachStep[]; stopped?: string
  /** values the best result pushed to an end of their range: the goal may need more range or another structure */
  at_edge?: { node: string; param: string; literal?: number; end: 'min' | 'max' }[]
  /** a self-check's hidden setting (the ops that make the contrived goal) */
  contrived?: { seed: number; ops: Op[] }
  /** the other goals (V2-IMPL-128); with them base_distance and distance are the first goal's units of the combined miss */
  first?: { base_distance: number; distance: number }
  also?: { output: { node: string; port: string }; feature: GoalFeature; unit: string; goal: [number, number][]; base_distance: number; distance: number; measured_base: (number | null)[]; measured_best: (number | null)[] }[]
}

/** Spectral centroid (Hz) of samples [a, a + n), Hann-windowed, over the bins above -90 dB. */

/** Pieces at least this long get their jump checkpoints filled in the background (Session.warmSeek). */
export const WARM_MIN_S = 30

// the Faust compiler for the engine's `faust` nodes (src/host/faust.ts)
installFaust()

/** mesh_view 0.1.26 surface laws (field expressions run per pixel in the studio) */
const SURFACE_LAWS = ['surface', 'bump', 'solid_surface', 'solid_bump', 'pin', 'floor_surface', 'floor_bump', 'emission']
/** fields checked as motions (a force of p, v, t, s, r): mesh_view 0.1.40 world_field */
const MOTION_LAWS = ['world_field']

/** What one side attends to (V2-IMPL-76): any of nodes, a place on a view (work coordinates), a time span, a line */
/** A line said in the session (V2-IMPL-80): its order, who, when, the fence it was said under, what it was about */
export type Utterance = { n: number; who: 'human' | 'agent'; at: number; text: string; fence: number; speak?: boolean; lang?: string; nodes?: string[]; view?: string; point?: [number, number, number]; heard?: { seconds?: number; ms?: number } }
export type Presence = { at?: number; nodes?: string[]; view?: string; point?: [number, number, number]; time?: [number, number]; say?: string; doing?: 'looking' | 'thinking' | 'trying' | 'changing' | 'listening' | 'done' }
export interface ViewUse { module: string; id: string; version: string; file: string; trust: string; sdk: boolean; shown: number; handshake: number; held: number; calls: number; applied: number; refused: Record<string, number>; errors: Record<string, number>; last: string }

/** One sentence on what the observations say, for the view's author (person or AI). */
export function viewVerdict(v: ViewUse): string {
  if (!v.shown) return 'not shown yet'
  if (v.sdk && !v.handshake) return 'shown, but the MCP Apps handshake never completed (app.connect() not reached, or it threw first)'
  if (v.applied) return `works: ${v.applied} value change(s) applied from ${v.calls} call(s)`
  if (v.calls && Object.keys(v.refused).length) return `calls were made but refused: ${Object.keys(v.refused).join('; ')}`
  const threw = Object.keys(v.errors).length ? `; it threw: ${Object.keys(v.errors).slice(0, 2).join('; ')}` : ''
  if (v.held && !v.calls) return `a person's hand was in the view ${v.held} time(s) but it never called set_params${threw}`
  if (Object.keys(v.errors).length) return `the page threw: ${Object.keys(v.errors).slice(0, 3).join('; ')}`
  return 'shown; not used by hand yet'
}

export class Session extends EventEmitter {
  readonly store: WorkStore | RustWorkStore
  readonly engine: Engine
  readonly proposals = new Map<string, Proposal>()
  readonly tools = new Map<string, Tool>()
  /** How module views behaved in a person's hands (V2-IMPL-118): reported by the page, kept for this run of the host,
   *  read by an AI in the capability report so it can see why a view it wrote does or does not work. */
  readonly viewUse = new Map<string, ViewUse>()
  private assetGeneration = 0
  private lastRender: { hash: string; result: RenderResult } | null = null
  private rendering: Promise<RenderResult> | null = null

  /** Fragments shared by works (default ~/.renat-table/library, or RENAT_TABLE_LIBRARY; set by the host's --library). */
  library: FragmentLibrary

  private constructor(store: WorkStore | RustWorkStore) {
    super()
    this.store = store
    this.engine = this.makeEngine()
    this.library = new FragmentLibrary(process.env.RENAT_TABLE_LIBRARY ?? join(homedir(), '.renat-table', 'library'))
  }

  // ------------------------------------------------- recorded takes (sensors)
  /** Keep a recorded take (f32 little-endian samples) beside the work; its name is its sha256. Preserve damaged copies on repair. */
  saveAsset(bytes: Buffer): { hash: string; samples: number } {
    if (bytes.length === 0 || bytes.length % 4 !== 0) throw Object.assign(new Error('a take is f32 samples: the length must be a non-zero multiple of 4'), { status: 400 })
    const f = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    for (const x of f) if (!Number.isFinite(x)) throw Object.assign(new Error('a take holds a non-finite sample'), { status: 400 })
    const hash = createHash('sha256').update(bytes).digest('hex'), dir = this.engine.assetDir!, file = join(dir, `${hash}.f32`)
    mkdirSync(dir, { recursive: true })
    if (existsSync(file)) {
      const previous = readFileSync(file)
      if (previous.equals(bytes)) return { hash, samples: f.length }
      // A re-import of the original is also an explicit repair. Keep the bad bytes for diagnosis.
      atomicWrite(file + '.damaged-' + randomUUID(), previous)
    }
    atomicWrite(file, bytes)
    // A missing or damaged recording may have left a failed render cached
    // under this exact revision. Reimporting it does not change the graph.
    this.assetGeneration++
    this.lastRender = null
    this.lastLoudness = null
    this.engine.invalidate()
    this.sweepEngine?.invalidate()
    return { hash, samples: f.length }
  }
  asset(hash: string): Buffer | null {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null
    const file = join(this.engine.assetDir!, `${hash}.f32`)
    if (!existsSync(file)) return null
    const bytes = readFileSync(file)
    if (createHash('sha256').update(bytes).digest('hex') !== hash) {
      throw new Error(`asset ${hash.slice(0, 12)} is corrupt`)
    }
    return bytes
  }

  // ------------------------------------------------- fragments (cut out, keep in the library, put into a work)
  /** Cut nodes of the current revision out as a fragment and keep it in the library. Changes nothing in the work. */
  saveFragment(ids: string[], title: string): { ok: true; id: string; fragment: Fragment } | { ok: false; message: string } {
    try {
      const reg = this.store.registry
      const carry = (h: string) => { const e = reg.get(h); return e?.kind === 'stored' && Boolean(e.dir) && this.library.saveModule(e.dir!, h) }
      const f = closure(this.store.current.content, this.store.current.head, ids, reg, title.trim() || ids.join(' + '), carry)
      return { ok: true, id: this.library.save(f), fragment: f }
    } catch (e) { return { ok: false, message: (e as Error).message } }
  }

  /** Put a library fragment into this work: one command, one undo step; others' commands go through the usual checks. */
  insertFragment(id: string, at: { x: number; y: number }, bind: Record<string, { node: string; port: string }>, by: string, expected: { revision: number; hash: string }): QuarantineResult | { ok: false; code: string; message: string; head: any } {
    const head = this.store.current.head
    const f = this.library.get(id)
    if (!f) return { ok: false, code: 'unknown-fragment', message: `no fragment ${id} in the library`, head }
    // carried modules this work lacks come in only by a person's decision, through the same validation as any module
    for (const h of f.carried ?? []) {
      if (this.store.registry.get(h)) continue
      const name = f.modules.find(m => m.hash === h)?.id ?? h
      if (by !== 'human') return { ok: false, code: 'needs-person', message: `module ${name} would enter this work; a person decides that`, head }
      try { this.store.registry.admit(this.library.moduleDir(h)) } catch (e) { return { ok: false, code: 'cannot-insert', message: `module ${name} did not pass validation: ${(e as Error).message}`, head } }
    }
    const r = insertOps(f, this.store.current.content, this.store.registry, at, bind)
    if (!r.ok) return { ok: false, code: 'cannot-insert', message: r.message, head }
    return this.commit({ commandId: `frag-${id}-${expected.revision}`, expectedRevision: expected.revision, expectedHash: expected.hash, origin: by, label: `fragment: ${f.title}`, ops: r.ops })
  }

  static open(dir: string, opts: { recover?: boolean } = {}): Session {
    const s = new Session(rustStore() ? RustWorkStore.open(dir, opts) : WorkStore.open(dir, opts))
    s.loadProposals()
    if (existsSync(s.toolLog)) readJsonl<Tool>(s.toolLog, t => s.tools.set(t.id, t))
    return s
  }

  // ------------------------------------------------- tools from demonstrated edits (<work>/tools.jsonl)
  private get toolLog(): string { return join(this.store.dir, 'tools.jsonl') }
  private saveTool(t: Tool): void { appendLine(this.toolLog, t); this.tools.set(t.id, t) }
  private moduleId = (h: string) => this.store.registry.get(h)?.manifest.module.id ?? h
  /** content with every node's parameters resolved (defaults filled), for comparing outcomes */
  private normal(c: any): string {
    const x = structuredClone(c)
    for (const n of Object.values(x.nodes) as any[]) { const e = this.store.registry.get(n.module); if (e) n.params = resolveParams(e.manifest, n.params); n.protected.sort() }
    return canonical(x)
  }

  /**
   * Record history steps from..to (consecutive commits) as a tool and test it at once: replayed on the
   * start state it must give the end state. An AI may record (draft); registering is a human's.
   */
  recordTool(from: number, to: number, name: string, origin: string): { ok: true; tool: Tool } | { ok: false; message: string } {
    const j = this.store.history().journal
    const steps = j.filter(e => e.seq >= from && e.seq <= to)
    if (!steps.length || steps.length !== to - from + 1) return { ok: false, message: 'those steps are not in the recent history' }
    if (steps.some(e => e.kind !== 'commit')) return { ok: false, message: 'the range contains an undo or redo; record a straight run of edits' }
    let tool: Tool
    try {
      tool = recordTool(`t${this.tools.size + 1}-${Date.now().toString(36)}`, name, origin,
        steps.map(e => ({ seq: e.seq, before: this.store.load(e.from!), after: this.store.load(e.to) })), this.moduleId)
    } catch (e) { return { ok: false, message: (e as Error).message } }
    const base = this.store.load(steps[0]!.from!), result = this.store.load(steps.at(-1)!.to)
    tool.recorded.base = steps[0]!.from!; tool.recorded.result = steps.at(-1)!.to
    const sb = selfBinding(tool)
    const inst = instantiate(tool, base, sb.bind, sb.fresh, this.moduleId)
    try {
      if (!inst.ok) throw new Error(inst.message)
      const { next } = applyOps(base, inst.ops, this.store.registry, 'human')
      tool.test = this.normal(next) === this.normal(result) ? { ok: true, message: 'replayed on its start state it gives the recorded end state' } : { ok: false, message: 'replay differs from the recording' }
    } catch (e) { tool.test = { ok: false, message: `replay failed: ${(e as Error).message}` } }
    if (tool.test.ok) tool.status = 'tested'
    this.saveTool(tool)
    return { ok: true, tool }
  }

  registerTool(id: string, by: string): { ok: boolean; message?: string } {
    const t = this.tools.get(id)
    if (by !== 'human') return { ok: false, message: 'registering a tool is a human decision' }
    if (!t) return { ok: false, message: `no tool ${id}` }
    if (t.status !== 'tested') return { ok: false, message: t.status === 'registered' ? 'already registered' : `not tested: ${t.test?.message ?? ''}` }
    this.saveTool({ ...t, status: 'registered' })
    return { ok: true }
  }

  /** Put a registered tool in the shared library so other works can take it. A person's decision. */
  shareTool(id: string, by: string): { ok: true; id: string } | { ok: false; message: string } {
    if (by !== 'human') return { ok: false, message: 'sharing a tool with other works is a human decision' }
    const t = this.tools.get(id)
    if (!t) return { ok: false, message: `no tool ${id}` }
    if (t.status !== 'registered') return { ok: false, message: 'only a registered tool can be shared' }
    return { ok: true, id: this.library.saveTool(t, { workId: this.store.current.content.workId, title: this.store.current.content.title }) }
  }

  /** Take a shared tool into this work (registered, with where it came from). A person's decision. */
  importTool(libId: string, by: string): { ok: true; tool: Tool } | { ok: false; message: string } {
    if (by !== 'human') return { ok: false, message: 'taking a shared tool into a work is a human decision' }
    const e = this.library.getTool(libId)
    if (!e) return { ok: false, message: `no shared tool ${libId}` }
    const have = [...this.tools.values()].find(t => t.imported?.library === libId)
    if (have) return { ok: true, tool: have }
    const tool: Tool = { ...e.tool, id: `lib-${libId}`, status: 'registered', imported: { library: libId, ...e.source } }
    this.saveTool(tool)
    return { ok: true, tool }
  }

  /** Run a registered tool with roles bound to nodes of this work: one command, one undo step. */
  runTool(id: string, bind: Record<string, string>, by: string, expected: { revision: number; hash: string }): QuarantineResult | { ok: false; code: string; message: string; head: any } {
    const t = this.tools.get(id)
    const { head, content } = this.store.current
    if (!t) return { ok: false, code: 'unknown-tool', message: `no tool ${id}`, head }
    if (t.status !== 'registered') return { ok: false, code: 'not-registered', message: 'a tool runs after a human registered it', head }
    const used = new Set([...Object.keys(content.nodes), ...Object.keys(content.edges), ...Object.keys(content.surfaces)])
    const fresh = (_k: string, orig: string) => { let k = 2, x = `${orig}_${k}`; while (used.has(x)) x = `${orig}_${++k}`; used.add(x); return x }
    const inst = instantiate(t, content, bind, fresh, this.moduleId, h => { try { return this.store.registry.pinOf(h) } catch { return null } })
    if (!inst.ok) return { ok: false, code: 'role-mismatch', message: inst.message, head }
    if (!inst.ops.length) return { ok: false, code: 'nothing-to-do', message: 'the tool changes nothing here', head }
    return this.commit({ commandId: `tool-${id}-${expected.revision}-${Object.values(bind).join('.')}`.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 80), expectedRevision: expected.revision, expectedHash: expected.hash, origin: by, label: `tool: ${t.name}`, ops: inst.ops })
  }

  /**
   * Capabilities brought into this work, by who claims to have made them (V2-IMPL-102): how many were proposed,
   * passed their own tests, were tried, applied; how long that took; why the rest failed; whether they shipped
   * their own controls. The origin is the agent's claim (agents share the work's token): the report keeps claims
   * apart, it does not prove authorship.
   */
  /** One view's observed use, merged (counts add up; error texts kept as given, at most 12 kinds; sizes capped). */
  observeView(o: unknown): { ok: boolean } {
    const x = o as Partial<ViewUse> & { errors?: Record<string, number>; refused?: Record<string, number> }
    if (!x || typeof x.module !== 'string' || typeof x.file !== 'string' || x.module.length > 128 || x.file.length > 200) return { ok: false }
    const key = `${x.module}|${x.file}`
    const v = this.viewUse.get(key) ?? { module: x.module, id: String(x.id ?? '').slice(0, 120), version: String(x.version ?? '').slice(0, 40), file: x.file, trust: String(x.trust ?? '').slice(0, 20),
      shown: 0, handshake: 0, held: 0, calls: 0, applied: 0, refused: {}, errors: {}, sdk: Boolean(x.sdk), last: '' }
    const n = (k: 'shown' | 'handshake' | 'held' | 'calls' | 'applied') => { const d = Number(x[k]); if (Number.isFinite(d) && d > 0) v[k] += Math.min(d, 10_000) }
    n('shown'); n('handshake'); n('held'); n('calls'); n('applied')
    const add = (into: Record<string, number>, from: unknown) => {
      if (!from || typeof from !== 'object') return
      for (const [k, c] of Object.entries(from as Record<string, unknown>).slice(0, 12)) {
        const t = String(k).slice(0, 200), d = Number(c)
        if (!Number.isFinite(d) || d <= 0) continue
        if (into[t] === undefined && Object.keys(into).length >= 12) continue
        into[t] = (into[t] ?? 0) + Math.min(d, 10_000)
      }
    }
    add(v.errors, x.errors); add(v.refused, x.refused)
    v.last = new Date().toISOString()
    this.viewUse.set(key, v)
    if (this.viewUse.size > 64) this.viewUse.delete(this.viewUse.keys().next().value!)
    return { ok: true }
  }

  capabilityReport() {
    const by: Record<string, { proposed: number; validated: number; rejected: number; applied: number; tried: number; with_ui: number; validate_ms: number[]; to_applied_s: number[]; failures: Record<string, number> }> = {}
    const cause = (e: string) => e.replace(/[\d.]+/g, '#').replace(/"[^"]*"/g, '"…"').slice(0, 80)
    for (const p of this.proposals.values()) {
      const o = (by[p.origin] ??= { proposed: 0, validated: 0, rejected: 0, applied: 0, tried: 0, with_ui: 0, validate_ms: [], to_applied_s: [], failures: {} })
      o.proposed++
      if (p.status === 'validated' || p.status === 'applied') o.validated++
      if (p.status === 'rejected') { o.rejected++; const c = cause(p.error ?? 'unknown'); o.failures[c] = (o.failures[c] ?? 0) + 1 }
      if (p.status === 'applied') o.applied++
      if (p.trials?.count) o.tried++
      if (p.bundle?.ui) o.with_ui++
      if (p.evidence.validate_ms !== undefined) o.validate_ms.push(p.evidence.validate_ms)
      if (p.appliedAt?.at) o.to_applied_s.push((Date.parse(p.appliedAt.at) - Date.parse(p.created)) / 1000)
    }
    const med = (a: number[]) => a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]! : null
    return { note: 'origins are claims made by agents sharing this work\'s token; they separate reports, they do not prove authorship',
      origins: Object.fromEntries(Object.entries(by).map(([k, o]) => [k, { proposed: o.proposed, validated: o.validated, rejected: o.rejected, tried: o.tried, applied: o.applied, with_own_ui: o.with_ui,
        median_validate_ms: med(o.validate_ms), median_seconds_to_applied: med(o.to_applied_s), failures: o.failures }])),
      // module views as people used them in this run (V2-IMPL-118): did the handshake happen, did a hand in the view
      // lead to a call, what did the page throw, what did Table refuse and why. A plain reading for whoever wrote it.
      views: [...this.viewUse.values()].map(v => ({ ...v, verdict: viewVerdict(v) })) }
  }

  // ------------------------------------------------- proposal persistence (<work>/proposals.jsonl)
  private get proposalLog(): string { return join(this.store.dir, 'proposals.jsonl') }

  /** Durable record of a proposal's current state (append-only; the last line per id wins on reopen). */
  private saveProposal(p: Proposal): void {
    appendLine(this.proposalLog, p)
  }

  /**
   * Reopen: proposals come back with their status and evidence. One left mid-validation by a stopped
   * host is marked rejected (interrupted). A validated one whose staged files no longer verify is
   * rejected too, so nothing unverified can be applied after a restart.
   */
  private loadProposals(): void {
    if (!existsSync(this.proposalLog)) return
    readJsonl<Proposal>(this.proposalLog, p => this.proposals.set(p.id, p))
    for (const p of this.proposals.values()) {
      let why = ''
      if (p.status === 'validating') why = 'host stopped during validation; propose again'
      else if (p.status === 'validated') {
        try {
          const man = verifyStored(this.stagingDir(p.id))
          if (man.module.hash !== p.module?.hash) why = 'staged files changed since validation'
        } catch (e) { why = `staged files no longer verify: ${(e as Error).message}` }
      }
      if (why) {
        p.status = 'rejected'; p.error = why
        rmSync(this.stagingDir(p.id), { recursive: true, force: true })
        this.saveProposal(p)
      }
    }
  }

  static create(dir: string, workId: string, title?: string): Session {
    return new Session(rustStore() ? RustWorkStore.create(dir, workId, title) : WorkStore.create(dir, workId, title))
  }

  private probeSync: RustSync | null = null
  /** An engine for this work: its recorded takes (assets) and a view's collisions (the Rust engine's CPU steps, synchronously). */
  private makeEngine(registry = this.store.registry): Engine {
    const e = new Engine(registry)
    e.assetDir = join(this.store.dir, 'assets')
    // (a world of soft and rigid things over a whole piece takes minutes on a CPU: 10 minutes before the engine is
    // given up, not the 2 of other requests)
    if (RustEngine.locate()) e.motionProbe = req => (this.probeSync ??= new RustSync(RustEngine.locate()!)).call(req, 600_000)
    return e
  }
  close(): void {
    this.closed = true; this.warmGen++
    this.rust?.close(); this.rust = null
    this.probeSync?.close(); this.probeSync = null
    this.engine.dispose()
    this.sweepEngine?.dispose()
    this.store.close()
  }

  /** What any editor needs: head, content, generated surfaces, issues and history. */
  private panelCache = new Map<string, Panel[]>()
  /** a stored module's surface.json, validated against its parameters (read once per module folder) */
  panelsOf(dir: string, man: Manifest): Panel[] {
    const hit = this.panelCache.get(dir)
    if (hit) return hit
    let pn: Panel[] = []
    try {
      const f = join(dir, 'surface.json')
      if (existsSync(f)) pn = validatePanels(JSON.parse(readFileSync(f, 'utf8')), man).panels
      // a widget's page travels with the view (sealed with the module; at most 1 MB: a page may bundle a library, e.g. the MCP Apps SDK)
      pn = pn.flatMap((x): Panel[] => {
        if (x.kind !== 'widget') return [x]
        const h = join(dir, x.file)
        if (!existsSync(h)) return []
        const html = readFileSync(h, 'utf8')
        return html.length <= 1_048_576 ? [{ ...x, html }] : []
      })
    } catch { pn = [] }
    this.panelCache.set(dir, pn)
    return pn
  }
  view() {
    const { head, content } = this.store.current
    const surfaces: Record<string, NodeSurface> = {}
    for (const n of Object.values(content.nodes)) {
      const e = this.store.registry.get(n.module)
      if (e) surfaces[n.id] = nodeSurface(e.manifest, n)
      // panels a stored module ships for its purpose (surface.json, sealed with it)
      if (e?.kind === 'stored' && e.dir) { const pn = this.panelsOf(e.dir, e.manifest); if (pn.length) surfaces[n.id]!.panels = pn }
      // a Faust program's controls by name on its k ports (as Act reads them), once the program is compiled
      if (e?.manifest.module.id === 'renat.prim.faust') {
        const names = faustPortNames(String(n.params['code'] ?? paramSpec(e.manifest, 'code')?.default ?? ''))
        for (const p of surfaces[n.id]!.inputs) if (names[p.id]) p.label = names[p.id]
      }
    }
    const palette = this.store.registry.list().filter(e => !e.archived).map(e => ({
      hash: e.manifest.module.hash, id: e.manifest.module.id, version: e.manifest.module.version,
      title: e.manifest.module.title ?? e.manifest.module.id, runtime: e.manifest.source.runtime,
      capabilities: e.manifest.capabilities, trust: e.manifest.rights.trust,
      // its ports, so the page can wire a new node in where the person is working (insert after the selected node)
      ins: e.manifest.ports.filter(q => q.direction === 'in').map(q => ({ id: q.id, type: q.type, optional: Boolean((q as { optional?: boolean }).optional) })),
      outs: e.manifest.ports.filter(q => q.direction === 'out').map(q => ({ id: q.id, type: q.type })),
    }))
    return { head, content, surfaces, palette, issues: this.store.issues(), history: this.store.history(), pending: this.store.pending(), recovered: this.store.recovered, ai: Boolean(process.env.RENAT_AI_URL) }
  }

  /** Commit; a conflicting AI/tool command is kept as a conflict-pending candidate (see WorkStore). */
  // ------------------------------------------------- working together (V2-IMPL-76)
  /** what each side is attending to now: the person and the agent (shared attention, both ways) */
  private presence: Record<'human' | 'agent', Presence | null> = { human: null, agent: null }
  /** raised by each interruption; an agent's command must carry the latest */
  private fenceN = 0
  get fence(): number { return this.fenceN }
  /**
   * Say what you attend to: nodes, a place on a view, a stretch of time, a short line, what you are doing. Kept per
   * side (the latest only) and sent to the open page and any listener; nothing in the work changes.
   */
  attend(who: 'human' | 'agent', p: Presence): Presence {
    const keep: Presence = { at: Date.now(), ...p, ...(p.say ? { say: String(p.say).slice(0, 280) } : {}), ...(p.nodes ? { nodes: p.nodes.slice(0, 32).map(String) } : {}) }
    this.presence[who] = keep
    this.emit('presence', { who, ...keep })
    return keep
  }
  attention(): { human: Presence | null; agent: Presence | null; fence: number } { return { ...this.presence, fence: this.fenceN } }
  // ------------------------------------------------- talking (V2-IMPL-80)
  private said: Utterance[] = []
  private saidN = 0
  /**
   * A line said by either side (the person's speech as recognised on their machine, or typed; the agent's words, to
   * be spoken by the page when `speak`). The person's line carries what they attended to when they began (their
   * pointing or selection, unless given): "this" in what they say means that. Kept in order (the last 200).
   */
  utter(who: 'human' | 'agent', u: { text: string; speak?: boolean; lang?: string; nodes?: string[]; view?: string; point?: [number, number, number]; heard?: { seconds?: number; ms?: number } }): Utterance {
    const att = who === 'human' && !u.nodes && !u.point ? this.presence.human : null
    const keep: Utterance = { n: ++this.saidN, who, at: Date.now(), text: String(u.text).slice(0, 2000), fence: this.fenceN,
      ...(u.speak ? { speak: true } : {}), ...(u.lang ? { lang: String(u.lang).slice(0, 8) } : {}),
      ...(u.nodes ? { nodes: u.nodes.slice(0, 32).map(String) } : att?.nodes ? { nodes: att.nodes } : {}),
      ...(u.view ? { view: u.view } : att?.view ? { view: att.view } : {}), ...(u.point ? { point: u.point } : att?.point ? { point: att.point } : {}),
      ...(u.heard ? { heard: u.heard } : {}) }
    this.said.push(keep); if (this.said.length > 200) this.said.shift()
    this.emit('utterance', keep)
    return keep
  }
  utterances(since = 0): Utterance[] { return this.said.filter(u => u.n > since) }
  /**
   * What an agent needs to answer the person now (V2-IMPL-83): their latest line, what they attended to when they said
   * it (the thing pointed at or selected, the place on its form), that part of the work as Act text (the nodes and
   * their neighbours, with every value and law), each attended node's outputs measured now (probe lines: what it
   * sounds or looks like, not only what it is set to), and the head and fence to act under. One read: the agent
   * needs no second channel, and what it is shown is what the person meant when they spoke.
   */
  async context(opts: { utterance?: number; depth?: number; probes?: boolean } = {}): Promise<{ head: { revision: number; hash: string }; fence: number; utterance: Utterance | null; attention: Presence | null; agent: Presence | null; nodes: string[]; act: string; outputs: Record<string, string>; targets: string[]; sources: string[]; place?: { view: string; point: [number, number, number] } }> {
    const c = this.store.current.content, head = this.store.current.head
    const human = this.said.filter(u => u.who === 'human')
    const u = opts.utterance ? this.said.find(x => x.n === opts.utterance) ?? null : human.at(-1) ?? null
    const att = this.presence.human
    const nodes = (u?.nodes?.length ? u.nodes : att?.nodes ?? []).filter(n => c.nodes[n])
    // (the caller makes Faust ports known first: the server does, as for /api/act)
    const act = renderAct(c, this.store.registry, nodes.length ? { around: nodes, depth: opts.depth ?? 1 } : {})
    const outputs: Record<string, string> = {}
    if (opts.probes !== false) for (const n of nodes.slice(0, 6)) {
      const m = this.store.registry.get(c.nodes[n]!.module)
      for (const port of (m?.manifest.ports ?? []).filter(q => q.direction === 'out').slice(0, 3)) {
        const r = await this.probe(n, port.id, 8).catch(() => null)
        if (r && r.ok) outputs[`${n}.${port.id}`] = r.line
      }
    }
    const pt = u?.point ?? att?.point, view = u?.view ?? att?.view
    // what can be driven on the attended nodes (their inputs, a Faust program's controls by name) and what signals
    // exist in the work to drive them with — so an agent names real ports, not guesses (V2-IMPL-85)
    const portsOf = (n: string, dir: 'in' | 'out') => {
      const nd = c.nodes[n]!, m = this.store.registry.get(nd.module), code = typeof nd.params['code'] === 'string' ? nd.params['code'] as string : null
      const named = code ? faustPortNames(code) : {}
      return (m?.manifest.ports ?? []).filter(q => q.direction === dir).map(q => `${n}.${named[q.id] ?? q.id}`).filter(x => !(code && dir === 'in' && /\.k[1-4]$/.test(x)))
    }
    const targets = nodes.flatMap(n => portsOf(n, 'in')), sources = Object.keys(c.nodes).filter(n => !nodes.includes(n)).flatMap(n => portsOf(n, 'out')).slice(0, 60)
    return { head: { revision: head.revision, hash: head.hash }, fence: this.fenceN, utterance: u, attention: att, agent: this.presence.agent, nodes, act, outputs, targets, sources, ...(pt && view ? { place: { view, point: pt } } : {}) }
  }
  /** The person stops the agent: its commands made before this are refused until it reads the new fence. */
  interrupt(reason = ''): { fence: number } {
    this.fenceN++
    this.presence.agent = null
    this.emit('interrupt', { fence: this.fenceN, reason: String(reason).slice(0, 200), at: Date.now() })
    return { fence: this.fenceN }
  }
  commit(cmd: Command): QuarantineResult {
    if (cmd.origin !== 'human' && this.fenceN > 0 && (cmd.fence ?? 0) < this.fenceN) {
      return { ok: false, code: 'interrupted', message: `the person interrupted (fence ${this.fenceN}); read /api/presence and decide again`, head: this.store.current.head } as unknown as QuarantineResult
    }
    // side by side: an agent's command on an earlier revision onto the head when nothing it changes has moved
    if (cmd.rebase && cmd.origin !== 'human') {
      const cur = this.store.current, rb = rebaseCommand(cmd, cur.head, cur.content, this.store.history().journal, this.store.registry)
      if (rb.ok && rb.over > 0) {
        const r = this.store.commitOrQuarantine(rb.cmd)
        if (r.ok && !r.reused) this.emit('change', { head: r.head, origin: cmd.origin, label: cmd.label, changed: r.changed, rebased: rb.over })
        if (!r.ok && r.code === 'conflict-pending') this.emit('pending', { id: (r as { pending: string }).pending, origin: cmd.origin, label: cmd.label })
        return r.ok ? { ...r, rebased: rb.over } as QuarantineResult : r
      }
    }
    const r = this.store.commitOrQuarantine(cmd)
    if (r.ok && !r.reused) this.emit('change', { head: r.head, origin: cmd.origin, label: cmd.label, changed: r.changed })
    if (!r.ok && r.code === 'conflict-pending') this.emit('pending', { id: (r as { pending: string }).pending, origin: cmd.origin, label: cmd.label })
    return r
  }

  adoptPending(id: string, by: string, expected: { revision: number; hash: string }, ops?: number[]): CommitResult {
    const r = this.store.adoptPending(id, by, expected, ops)
    if (r.ok) this.emit('change', { head: r.head, origin: by, label: `adopt ${id}`, changed: r.changed })
    return r
  }

  revertStep(seq: number, by: string, expected: { revision: number; hash: string }, includeLater = false, through = seq): RevertResult {
    const r = this.store.revertStep(seq, by, expected, includeLater, through)
    if (r.ok) this.emit('change', { head: r.head, origin: by, label: `revert ${seq}`, changed: r.changed })
    return r
  }

  /**
   * Compare a saved version with the current work by rendering both again (same engine, clock in each
   * content, same seeds): per node and output, whether it differs and by how much. Not a comparison of
   * live playback state, and no score or ranking (V1 PD-09).
   */
  /** A saved version's content, with what the audio thread cannot run rendered (to listen to it: realtime plan). */
  async versionForRealtime(id: string) {
    const v = this.store.versions().find(x => x.id === id)
    if (!v) return null
    const content = this.store.load(v.hash)
    return { version: v, content, render: await this.engine.render(content, { only: realtimeBatchNodes(content, this.store.registry), urgent: true }) }
  }

  async compareVersion(id: string) {
    const v = this.store.versions().find(x => x.id === id)
    if (!v) return { ok: false as const, code: 'unknown-version', message: `no version ${id}` }
    const now = await this.render()
    const then = await this.engine.render(this.store.load(v.hash))
    const nodes: Record<string, { status: 'same' | 'different' | 'only-now' | 'only-version'; outputs: Record<string, { max_abs_diff?: number; note?: string }> }> = {}
    for (const id of new Set([...Object.keys(now.nodes), ...Object.keys(then.nodes)])) {
      const a = now.nodes[id], b = then.nodes[id]
      if (!a || !b) { nodes[id] = { status: a ? 'only-now' : 'only-version', outputs: {} }; continue }
      const outputs: Record<string, { max_abs_diff?: number; note?: string }> = {}
      let differs = false
      for (const port of new Set([...Object.keys(a.outputs), ...Object.keys(b.outputs)])) {
        const x = a.outputs[port], y = b.outputs[port]
        if (x instanceof Float64Array && y instanceof Float64Array) {
          let d = x.length === y.length ? 0 : Infinity
          if (x.length === y.length) for (let i = 0; i < x.length; i++) d = Math.max(d, Math.abs(x[i]! - y[i]!))
          outputs[port] = d === Infinity ? { note: `length ${y.length} → ${x.length}` } : { max_abs_diff: d }
          if (d > 0) differs = true
        } else {
          const same = JSON.stringify(x) === JSON.stringify(y)
          outputs[port] = { note: same ? 'same' : 'different' }
          if (!same) differs = true
        }
      }
      nodes[id] = { status: differs ? 'different' : 'same', outputs }
    }
    return { ok: true as const, version: v, nodes }
  }

  rejectPending(id: string, by: string) {
    const r = this.store.rejectPending(id, by)
    if (r.ok) this.emit('pending', { id, resolved: 'rejected' })
    return r
  }

  undo(origin = 'human'): CommitResult {
    const r = this.store.undo(origin)
    if (r.ok) this.emit('change', { head: r.head, origin, label: 'undo', changed: ['*'] })
    return r
  }

  redo(origin = 'human'): CommitResult {
    const r = this.store.redo(origin)
    if (r.ok) this.emit('change', { head: r.head, origin, label: 'redo', changed: ['*'] })
    return r
  }

  /** Render the current head (deduplicated; cached per head hash). */
  /** Arrange nodes (all, or the given ones) left to right by signal flow: one command, one undo step. */
  autoLayout(ids: string[] | undefined, by: string, expected: { revision: number; hash: string }): QuarantineResult | { ok: false; code: string; message: string; head: any } {
    const { content, head } = this.store.current
    if (ids?.some(id => !content.nodes[id])) return { ok: false, code: 'unknown-node', message: 'no such node', head }
    const ports = (id: string) => { const m = this.store.registry.get(content.nodes[id]!.module)?.manifest; return { ins: m?.ports.filter(p => p.direction === 'in').length ?? 0, outs: m?.ports.filter(p => p.direction === 'out').length ?? 0 } }
    const pos = autoLayout(content, ports, ids?.length ? ids : undefined)
    const ops = Object.entries(pos).filter(([id, p]) => content.nodes[id]!.at.x !== p.x || content.nodes[id]!.at.y !== p.y).map(([id, at]) => ({ op: 'setNodeMeta' as const, node: id, at }))
    if (!ops.length) return { ok: false, code: 'nothing-to-do', message: 'already in place', head }
    return this.commit({ commandId: `layout-${expected.revision}-${by}`.replace(/[^A-Za-z0-9_.:-]/g, '_'), expectedRevision: expected.revision, expectedHash: expected.hash, origin: by, label: '자동 배치', ops })
  }

  // ------------------------------------------------- sound out: WAV export and captured moments (<work>/captures.jsonl)
  /** The work's speaker output (all audio_out nodes summed, as the realtime path plays them) for a revision. */
  /**
   * The Rust engine process (rust/renat-dsp `renat-engine`), when built and not turned off
   * (RENAT_RUST=0). Started on first use; if it fails the TypeScript path is used and the failure kept.
   */
  private rust: RustEngine | null = null
  private rustFailed: string | null = null
  /** The graph's state at `at_s` for a plan the workspace plays (a jump or a repeat start), computed by the Rust engine. */
  async seekState(plan: RtPlan, at_s: number, planId?: string): Promise<{ state: unknown; ms: number; from_s: number } | null> {
    const rust = this.rustEngine()
    if (!rust) return null
    // never past the piece's end (a jump there is its end; without this a huge time would run for ever)
    at_s = Math.min(at_s, plan.duration_s)
    // checkpoints every 5 s per plan (a few plans kept): a later jump starts from the nearest one before it
    const EVERY = 5
    const cp = planId ? (this.seekPoints.get(planId) ?? new Map<number, unknown>()) : null
    let from_s = 0, from: unknown
    if (cp) for (const [t, st] of cp) if (t <= at_s + 1e-9 && t > from_s) { from_s = t; from = st }
    const r = await rust.seekState(plan, at_s, from, cp ? EVERY : undefined)
    if (cp && planId) {
      for (const c of r.checkpoints) cp.set(c.at_s, c.state)
      // a jump that lands on a checkpoint time is one too (the background filling ends each stretch there)
      if (Math.abs(at_s / EVERY - Math.round(at_s / EVERY)) < 1e-9 && at_s > 0) cp.set(Math.round(at_s / EVERY) * EVERY, r.state)
      this.seekPoints.delete(planId); this.seekPoints.set(planId, cp)
      while (this.seekPoints.size > 3) this.seekPoints.delete(this.seekPoints.keys().next().value!)
    }
    return { state: r.state, ms: r.ms, from_s }
  }
  private seekPoints = new Map<string, Map<number, unknown>>()
  /**
   * A view's motion moved live (the audience: a take marked live drives its s1..s4): the steps from `from` with
   * the signals the workspace sends (4 per step), answered with motion_probe's outputs for those steps (new
   * contacts, their speed into the surface, the points' centre). The run continues between calls; one that does
   * not continue where the last ended (a jump, a new edit) starts again from rest and runs the rendered signals up
   * to `from` first, so a live run picks up where the piece is. Null without the Rust engine or a motion.
   */
  liveMotion(nodeId: string, from: number, sig: number[]): Promise<{ hits: number[]; impact: number[]; centre: number[]; struck?: number[]; at: number; hz: number } | null> {
    // one at a time per node: two at once would both restart the run (and leave one open in the engine)
    const prev = this.liveQueue.get(nodeId) ?? Promise.resolve(null)
    const next = prev.catch(() => null).then(() => this.liveMotionNow(nodeId, from, sig))
    this.liveQueue.set(nodeId, next)
    return next
  }
  private liveQueue = new Map<string, Promise<unknown>>()
  private async liveMotionNow(nodeId: string, from: number, sig: number[]): Promise<{ hits: number[]; impact: number[]; centre: number[]; struck?: number[]; at: number; hz: number } | null> {
    const rust = this.rustEngine()
    if (!rust || !Number.isSafeInteger(from) || from < 0 || sig.length % 4 || sig.length > 4 * 10_000) return null
    const r = await this.render(), { head, content } = this.store.current
    const node = content.nodes[nodeId], e = node ? this.store.registry.get(node.module) : undefined
    if (!node || !e || !e.manifest.capabilities.includes('motion.collisions')) return null
    const man = effectiveManifest(e.manifest, node)
    const edge = Object.values(content.edges).find(x => x.to.node === nodeId && x.to.port === 'mesh')
    // (the view's world, 0.1.35: its own form and the views joined to it; without others, its form)
    const mesh = (r.nodes[nodeId]?.outputs['shown'] ?? (edge ? r.nodes[edge.from.node]?.outputs[edge.from.port] : undefined)) as { vertices?: number[][]; faces?: number[][] } | undefined
    const req = motionRequest(man, node, mesh)
    if (!req) return null
    // a step inside the piece (a run restarted there first runs the rendered steps up to it)
    if (from > Math.ceil(content.clock.duration_s * req.hz) + 1) return null
    const key = `${head.hash}\u0000${nodeId}`
    let run = this.liveRuns.get(nodeId)
    if (!run || run.key !== key || run.at !== from) {
      if (run) await rust.request({ cmd: 'motion_live_close', live: run.id }).catch(() => undefined)
      const { hz, ...open } = req
      const id = (await rust.request({ cmd: 'motion_live_open', ...open })).live as number
      run = { key, id, at: 0, hz }
      this.liveRuns.set(nodeId, run)
      if (from > 0) {
        // where the piece is: the rendered signals of the steps before `from`
        const out = r.nodes[nodeId]?.outputs ?? {}, rate = content.clock.rate_hz, n = Math.round(content.clock.duration_s * rate)
        const all = motionSignals(out, n, rate, hz, motionFlagsOf(man).moving)
        // in pieces the engine takes at once (each a few MB of JSON at most)
        for (let k = 0; k < from; k += 50_000) {
          const end = Math.min(from, k + 50_000), piece: number[] = []
          for (let q = k; q < end; q++) for (let j = 0; j < 4; j++) piece.push(q * 4 + j < all.length ? all[q * 4 + j]! : all.length >= 4 ? all[all.length - 4 + j]! : 0)
          await rust.request({ cmd: 'motion_live_step', live: id, sig: piece })
        }
        run.at = from
      }
    }
    const a = await rust.request({ cmd: 'motion_live_step', live: run.id, sig })
    run.at = a.at as number
    return { hits: a.hits, impact: a.impact, centre: a.centre, ...(a.struck ? { struck: a.struck } : {}), at: run.at, hz: run.hz }
  }
  private liveRuns = new Map<string, { key: string; id: number; at: number; hz: number }>()
  /**
   * A view's rigid pieces (mesh_view ≥ 0.1.20, bodies: pieces) over the whole piece, as the engine's collisions
   * stepped them (the same signals per step): each step's pose of every piece (x, y, z, qx, qy, qz, qw), the
   * piece of each vertex and each piece's origin at rest. The workspace draws the form from these (one small
   * upload per frame); a film's frames are these poses. A moving solid's plane per step too (`planes`: nx, ny, nz,
   * offset), so the floor drawn tips with it; a solid that is a surface (`solid_mesh`, its start triangles) and, if it
   * moves, its pose per step (`solid_poses`), so it is drawn where the pieces meet it. A field living on the form
   * (bodies=field) gives `field` instead of poses: its state per frame (3 per vertex), height and rest normals. Per
   * render; null without pieces.
   */
  async motionPoses(nodeId: string): Promise<{ hash: string; hz: number; bodies: number; steps: number; owner: number[]; origin: number[]; poses: Float32Array; field?: { height: number; normals: Float32Array; state: Float32Array }; planes?: number[]; solid_poses?: number[]; solid_mesh?: { vertices: number[]; faces: number[] }; floor?: number[] } | null> {
    const rust = this.rustEngine()
    if (!rust) return null
    const r = await this.render(), { content } = this.store.current
    const key = `${r.hash}\u0000${nodeId}`, have = this.posesMemo.get(key)
    if (have) return have
    const node = content.nodes[nodeId], e = node ? this.store.registry.get(node.module) : undefined
    if (!node || !e || !e.manifest.capabilities.includes('motion.collisions')) return null
    const man = effectiveManifest(e.manifest, node)
    const edge = Object.values(content.edges).find(x => x.to.node === nodeId && x.to.port === 'mesh')
    // (the view's world, 0.1.35: its own form and the views joined to it; without others, its form)
    const mesh = (r.nodes[nodeId]?.outputs['shown'] ?? (edge ? r.nodes[edge.from.node]?.outputs[edge.from.port] : undefined)) as { vertices?: number[][]; faces?: number[][] } | undefined
    const req = motionRequest(man, node, mesh)
    if (!req || (!req['rigid'] && !req['soft'] && !req['soft_world'] && !req['grow'])) return null
    const { hz, ...base } = req, rate = content.clock.rate_hz, n = Math.round(content.clock.duration_s * rate)
    const sig = motionSignals(r.nodes[nodeId]?.outputs ?? {}, n, rate, hz, motionFlagsOf(man).moving)
    const a = await rust.request({ cmd: 'motion_probe', ...base, from: 0, sig: Array.from(sig), poses: true })
    const f32 = (b64: string) => { const b = Buffer.from(b64, 'base64'), u = new Uint8Array(b.byteLength); u.set(b); return new Float32Array(u.buffer) }
    if (req['grow']) {
      // a field living on the form: its state per frame (3 per vertex, a 30th of a second), sent as it is — the view
      // makes the form from it (rest + normal·height·r.x) and its surface and emission laws read it (no poses)
      const state = f32(a.field_state_b64 as string), rest = req['positions'] as number[], nv = rest.length / 3
      const out = { hash: r.hash, hz: hz / Number(a.every), bodies: nv, steps: Math.floor(state.length / (nv * 3)), owner: [], origin: rest, poses: new Float32Array(0), field: { height: Number(a.height), normals: Float32Array.from(a.normals as number[]), state } }
      this.posesMemo.set(key, out)
      while (this.posesMemo.size > 4) this.posesMemo.delete(this.posesMemo.keys().next().value!)
      return out
    }
    if (req['soft']) {
      // a soft form drawn as the rigid pieces are: each vertex a 'piece' of its own (origin at rest, not turned), its
      // pose per frame its position — the same poses, GPU pass, film and solid drawing; frames at a 30th of a second
      const fr: ArrayLike<number> = typeof a.soft_frames_b64 === 'string' ? f32(a.soft_frames_b64 as string) : a.soft_frames as number[]
      const every = Number(a.every), rest = (req['positions'] as number[]), nv = rest.length / 3
      const steps = Math.floor(fr.length / (nv * 3)), poses = new Float32Array(steps * nv * 7)
      for (let k = 0; k < steps; k++) for (let i = 0; i < nv; i++) { const o = (k * nv + i) * 7, q = (k * nv + i) * 3; poses[o] = fr[q]!; poses[o + 1] = fr[q + 1]!; poses[o + 2] = fr[q + 2]!; poses[o + 6] = 1 }
      const soft = { hash: r.hash, hz: hz / every, bodies: nv, steps, owner: Array.from({ length: nv }, (_, i) => i), origin: rest, poses, ...(a.solid_mesh ? { solid_mesh: a.solid_mesh as { vertices: number[]; faces: number[] } } : {}), ...(Array.isArray(a.floor) ? { floor: a.floor as number[] } : {}) }
      this.posesMemo.set(key, soft)
      while (this.posesMemo.size > 4) this.posesMemo.delete(this.posesMemo.keys().next().value!)
      return soft
    }
    // (a world with soft things, 0.1.36: its poses every `every` steps, a 30th of a second)
    const every = req['soft_world'] ? Math.max(1, Number(a.every)) : 1
    const origin = a.origin as number[], out = { hash: r.hash, hz: hz / every, bodies: origin.length / 3, steps: Math.floor(sig.length / 4 / every), owner: a.owner as number[], origin, poses: Float32Array.from(a.poses as number[]), ...(Array.isArray(a.planes) ? { planes: a.planes as number[] } : {}), ...(Array.isArray(a.solid_poses) ? { solid_poses: a.solid_poses as number[] } : {}), ...(a.solid_mesh ? { solid_mesh: a.solid_mesh as { vertices: number[]; faces: number[] } } : {}), ...(Array.isArray(a.floor) ? { floor: a.floor as number[] } : {}) }
    this.posesMemo.set(key, out)
    while (this.posesMemo.size > 4) this.posesMemo.delete(this.posesMemo.keys().next().value!)
    return out
  }
  /**
   * A world's contacts, each as it happened (mesh_view ≥ 0.1.35, a view whose world moves as bodies): when (s), the
   * two things (world parts: 0 = the view's own form, then the joined things in order; −1 the floor or a still
   * solid), strike or slide, how fast (m/s) and where — the same steps the view draws and sounds, for a person to
   * inspect and for RENAT AI to observe (V2-IMPL-46). Only what is asked is returned: a time range, a least speed,
   * one kind, one thing, at most `limit` (the hardest first when cut). Null when the view has no such world.
   */
  async worldEvents(nodeId: string, q: { from_s?: number; to_s?: number; min_speed?: number; kind?: 'strike' | 'slide'; thing?: number; limit?: number } = {}): Promise<{ hash: string; revision: number; hz: number; total: number; raw: number; kept_strike_energy: number; reused: boolean; things: { part: number; at: number[]; bodies: string; sound: string }[]; events: { t: number; kind: 'strike' | 'slide'; a: number; b: number; body_a: number; body_b: number; speed: number; at: [number, number, number] }[] } | null> {
    const rust = this.rustEngine()
    if (!rust) return null
    const r = await this.render(), { content } = this.store.current
    const node = content.nodes[nodeId], e = node ? this.store.registry.get(node.module) : undefined
    if (!node || !e || !e.manifest.capabilities.includes('motion.collisions')) return null
    const man = effectiveManifest(e.manifest, node)
    const edge = Object.values(content.edges).find(x => x.to.node === nodeId && x.to.port === 'mesh')
    const mesh = (r.nodes[nodeId]?.outputs['shown'] ?? (edge ? r.nodes[edge.from.node]?.outputs[edge.from.port] : undefined)) as { vertices?: number[][]; faces?: number[][]; parts?: WorldPart[] } | undefined
    const req = motionRequest(man, node, mesh)
    if (!req || (!req['rigid'] && !req['soft'] && !req['soft_world'])) return null
    const key = `${r.hash}\u0000${nodeId}`
    let a = this.eventsMemo.get(key)
    const { hz, ...base } = req, rate = content.clock.rate_hz, n = Math.round(content.clock.duration_s * rate)
    let reused = !!a
    if (!a) {
      const sig = motionSignals(r.nodes[nodeId]?.outputs ?? {}, n, rate, hz, motionFlagsOf(man).moving)
      // the render's own simulation when it kept its contacts (Engine.worldEvents); else simulate once more
      const kept = this.engine.worldEvents.get(worldEventsKey({ cmd: 'motion_probe', ...req, from: 0, sig: Array.from(sig) }))
      reused = !!kept
      const o: Record<string, unknown> = kept ?? await rust.request({ cmd: 'motion_probe', ...base, from: 0, sig: Array.from(sig), events: true })
      const b = Buffer.from(String(o.events ?? ''), 'base64'), u = new Uint8Array(b.byteLength); u.set(b)
      a = { flat: new Float32Array(u.buffer, 0, u.byteLength >> 2), bodyThing: (o.body_thing as number[]) ?? [], raw: Number(o.raw_events ?? 0), keptEnergy: Number(o.kept_strike_energy ?? 1) }
      this.eventsMemo.set(key, a)
      while (this.eventsMemo.size > 4) this.eventsMemo.delete(this.eventsMemo.keys().next().value!)
    }
    const thingOf = (b: number) => (b < 0 ? -1 : a!.bodyThing[b] ?? -1)
    let ev: { t: number; kind: 'strike' | 'slide'; a: number; b: number; body_a: number; body_b: number; speed: number; at: [number, number, number] }[] = []
    for (let i = 0; i + 8 <= a.flat.length; i += 8) {
      const f = a.flat, t = f[i]! / hz, kind = f[i + 3]! > 0.5 ? 'slide' as const : 'strike' as const, sp = f[i + 4]!
      if ((q.from_s !== undefined && t < q.from_s) || (q.to_s !== undefined && t > q.to_s) || (q.min_speed !== undefined && sp < q.min_speed) || (q.kind && q.kind !== kind)) continue
      const ta = thingOf(f[i + 1]!), tb = thingOf(f[i + 2]!)
      if (q.thing !== undefined && ta !== q.thing && tb !== q.thing) continue
      ev.push({ t: +t.toFixed(6), kind, a: ta, b: tb, body_a: f[i + 1]!, body_b: f[i + 2]!, speed: +sp.toFixed(4), at: [+f[i + 5]!.toFixed(4), +f[i + 6]!.toFixed(4), +f[i + 7]!.toFixed(4)] })
    }
    const total = ev.length, limit = Math.max(0, Math.floor(q.limit ?? 2000))
    if (ev.length > limit) ev = [...ev].sort((x, y) => y.speed - x.speed).slice(0, limit).sort((x, y) => x.t - y.t)
    const parts = mesh?.parts?.length ? mesh.parts : [{ at: [], body: undefined } as unknown as WorldPart]
    const p = node.params as Record<string, unknown>
    const things = parts.map((pt, i) => ({ part: i, at: pt.at, bodies: i === 0 ? String(p['bodies'] ?? 'points') : pt.body?.bodies ?? 'still', sound: i === 0 ? String(p['sound'] ?? '') : pt.body?.sound ?? '' }))
    return { hash: r.hash, revision: this.store.current.head.revision, hz, total, raw: a.raw, kept_strike_energy: +a.keptEnergy.toFixed(4), reused, things, events: ev }
  }
  private eventsMemo = new Map<string, { flat: Float32Array; bodyThing: number[]; raw: number; keptEnergy: number }>()
  private posesMemo = new Map<string, { hash: string; hz: number; bodies: number; steps: number; owner: number[]; origin: number[]; poses: Float32Array; field?: { height: number; normals: Float32Array; state: Float32Array }; planes?: number[]; solid_poses?: number[]; solid_mesh?: { vertices: number[]; faces: number[] }; floor?: number[] }>()
  /** The times (s) a plan's jump checkpoints are kept at. */
  checkpointsOf(planId: string): number[] { return [...(this.seekPoints.get(planId)?.keys() ?? [])].sort((a, b) => a - b) }
  /**
   * Fill a long plan's jump checkpoints in the background (every 5 s to its end), one 5-second stretch per
   * engine request, so a jump the person makes meanwhile waits for at most one stretch and the first far jump
   * starts near its target instead of from the beginning. One plan at a time: a newer plan (an edit) stops the
   * older one's filling. Short pieces need none.
   */
  warmSeek(plan: RtPlan, planId: string): void {
    // any plan served stops an older filling (only the plan playing now is filled)
    const gen = ++this.warmGen
    if (plan.duration_s < WARM_MIN_S || !this.rustEngine()) return
    void (async () => {
      for (let t = 5; t < plan.duration_s && gen === this.warmGen && !this.closed; t += 5) {
        try { await this.seekState(plan, t, planId) } catch { return }
        await new Promise(r => setImmediate(r)) // let a request waiting on the engine go first
      }
    })()
  }
  private warmGen = 0
  private closed = false
  private rustEngine(): RustEngine | null {
    if (this.rust || this.rustFailed || process.env.RENAT_RUST === '0') return this.rust
    try { this.rust = RustEngine.find() } catch (e) { this.rustFailed = (e as Error).message }
    return this.rust
  }
  /** The versions this host speaks and whether the Rust engine fits them (GET /api/about). */
  about() {
    const path = RustEngine.locate()
    return { versions: VERSIONS, rust_engine: path ? { path, ok: true } : { ok: false, why: RustEngine.whyNot }, store: this.store instanceof WorkStore ? 'typescript' : 'rust' }
  }
  /** Which engine computed the last sound output (WAV, captures): 'rust' or 'ts', and why not Rust. */
  lastAudioEngine: { engine: 'rust' | 'ts'; reason?: string } = { engine: 'ts' }

  /**
   * Expressions in a command that do not compile: `shape`, `colour`, `motion` and `light` of mesh_view nodes (setParam, addNode).
   * The host refuses an AI's or tool's command with one (V2-IMPL-08); a person's goes in (they may be
   * mid-way through writing it, and the view says where it is wrong). Without the Rust engine nothing
   * can be checked here and the command goes in (the view reports the error).
   */
  async badShapes(ops: readonly any[]): Promise<{ node: string; param: string; at?: number; error: string }[]> {
    if (!this.rustEngine()) return []
    const view = (h: unknown) => { try { return this.store.registry.get(String(h))?.manifest.module.id === 'renat.prim.mesh_view' } catch { return false } }
    const fieldMesh = (h: unknown) => { try { return this.store.registry.get(String(h))?.manifest.module.id === 'renat.prim.field_mesh' } catch { return false } }
    const out: { node: string; param: string; at?: number; error: string }[] = []
    for (const o of ops) {
      let node: string | null = null
      const fields: [string, unknown][] = []
      if (o?.op === 'setParam' && (o.param === 'shape' || o.param === 'colour' || o.param === 'motion' || o.param === 'light' || o.param === 'solid' || SURFACE_LAWS.includes(o.param) || MOTION_LAWS.includes(o.param))) { node = o.node; const n = this.store.current.content.nodes[o.node]; if (!n || !view(n.module)) continue; fields.push([o.param, o.value]) }
      else if (o?.op === 'addNode' && o.node?.params && view(o.node.module)) { node = o.node.id; for (const k of ['shape', 'colour', 'motion', 'light', 'solid', ...SURFACE_LAWS, ...MOTION_LAWS]) if (k in o.node.params) fields.push([k, o.node.params[k]]) }
      // field_mesh: its field is a number expression too
      else if (o?.op === 'setParam' && o.param === 'field' && fieldMesh(this.store.current.content.nodes[o.node]?.module)) { node = o.node; fields.push(['field', o.value]) }
      else if (o?.op === 'addNode' && fieldMesh(o.node?.module) && typeof o.node?.params?.field === 'string') { node = o.node.id; fields.push(['field', o.node.params.field]) }
      if (node === null) continue
      for (const [param, src] of fields) {
        if (typeof src !== 'string' || (param !== 'shape' && src.trim() === '')) continue
        const c = param === 'motion' || MOTION_LAWS.includes(param) ? await this.compileMotion(src) : param === 'solid' || param === 'field' || param === 'bump' || param === 'solid_bump' || param === 'floor_bump' || param === 'pin' ? await this.compileField(src, 'f') : await this.compileField(src, 'v3')
        if (!c.ok) out.push({ node, param, ...(c.at !== undefined ? { at: c.at } : {}), error: c.error })
      }
    }
    return out
  }

  /** A field_mesh node's form at time t (field_mesh ≥ 0.1.2, for a view that draws it over the piece). */
  async fieldMeshAt(node: string, t: number): Promise<{ ok: true; vertices: number[]; faces: number[]; uses_time: boolean } | { ok: false; error: string }> {
    const rust = this.rustEngine(), n = this.store.current.content.nodes[node]
    if (!rust) return { ok: false, error: 'needs the Rust engine' }
    const e = n ? this.store.registry.get(n.module) : undefined
    if (!n || !e || e.manifest.module.id !== 'renat.prim.field_mesh') return { ok: false, error: 'not a field_mesh node' }
    const p = resolveParams(e.manifest, n.params) as Record<string, unknown>
    try {
      const r = await rust.request({ cmd: 'field_mesh', src: String(p['field'] ?? ''), half: Number(p['size'] ?? 1.5), res: Number(p['res'] ?? 32), s: [1, 2, 3, 4].map(k => Number(p[`s${k}`] ?? 0)), ...(p['snap'] === true ? { snap: true } : {}), ...(Number(p['simplify'] ?? 0) > 0 ? { simplify: Number(p['simplify']) } : {}), t })
      return { ok: true, vertices: r.vertices, faces: r.faces, uses_time: r.uses_time }
    } catch (x) { return { ok: false, error: (x as Error).message } }
  }

  /**
   * A short digest of one output (Cochlea-style probe): level, peak, pitch, brightness overall and in `segs`
   * equal stretches of the piece, and rough onsets (10 ms energy frames rising 6 dB above the quiet before,
   * at least 50 ms apart). Renders only what the output depends on (the engine's per-node cache keeps the rest).
   * One line of text for a model, the numbers for a program. Nothing changes.
   */
  /** One signal output, rendering only what it depends on (probe, look, listen). */
  private async outputOf(node: string, port: string | undefined, content?: WorkContent): Promise<{ ok: true; v: Float64Array; port: string; domain: string; rate: number; duration_s: number } | { ok: false; code: string; message: string }> {
    const c = content ?? this.store.current.content
    const n = c.nodes[node]
    if (!n) return { ok: false, code: 'unknown-node', message: `no node ${node}` }
    const e = this.store.registry.get(n.module)
    const man = e ? effectiveManifest(e.manifest, n) : null
    const outs = man?.ports.filter(p => p.direction === 'out' && p.type === 'signal') ?? []
    const op = port ? outs.find(p => p.id === port) : outs.length === 1 ? outs[0] : undefined
    if (!op) return { ok: false, code: 'unknown-port', message: port ? `${node} has no signal output ${port}` : `${node}: which output? ${outs.map(p => p.id).join(', ')}` }
    let r: RenderResult
    try { r = await this.measuredRender(c, node) } catch (x) { return { ok: false, code: 'render-failed', message: (x as Error).message } }
    const v = r.nodes[node]?.outputs[op.id]
    if (!(v instanceof Float64Array)) return { ok: false, code: 'render-failed', message: r.nodes[node]?.error ?? `${node}.${op.id} gives no signal` }
    return { ok: true, v, port: op.id, domain: String(op.time_domain), rate: domainRate(c.clock, String(op.time_domain)), duration_s: c.clock.duration_s }
  }

  /**
   * What one output sounds like over [from_s, to_s): a picture (its waveform and a log-frequency spectrogram, with
   * seconds and Hz marked) and the samples as a WAV — the sense itself, for a person or a multimodal critic, where
   * the probe line is only a summary. Nothing changes.
   */
  async sense(node: string, port: string | undefined, from_s = 0, to_s?: number, content?: WorkContent, gainDb = 0): Promise<{ ok: true; png: Uint8Array; wav: Uint8Array; port: string; from_s: number; to_s: number; rate: number; lo_hz: number; hi_hz: number; peak: number } | { ok: false; code: string; message: string }> {
    const c = content ?? this.store.current.content
    const end = to_s ?? c.clock.duration_s
    const bad = { ok: false as const, code: 'invalid-range', message: 'select a nonempty interval inside the work' }
    if (!Number.isFinite(from_s) || !Number.isFinite(end) || from_s < 0 || end > c.clock.duration_s || from_s >= end) return bad
    if (!Number.isFinite(gainDb) || gainDb < -60 || gainDb > 120)
      return { ok: false, code: 'invalid-gain', message: 'display gain must be in [-60,120] dB' }
    const o = await this.outputOf(node, port, c)
    if (!o.ok) return o
    if (!Number.isSafeInteger(o.rate) || o.rate <= 0)
      return { ok: false, code: 'noninteger-rate', message: 'WAV requires an integer sample rate' }
    // Half-open, using sample instants. Avoid skipping a boundary due to an ulp.
    const at = (t: number) => Math.min(o.v.length, Math.ceil(t * o.rate * (1 - Number.EPSILON)))
    const a = at(from_s), b = at(end)
    if (a >= b) return bad
    const audio = o.domain === 'audio'
    let peak = 0
    for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(o.v[i]!))
    if (!Number.isFinite(Math.fround(peak))) return { ok: false, code: 'invalid-signal', message: 'non-finite float samples' }
    // A listen request need not render an 800-column spectrogram. A look
    // request need not allocate a second copy of a potentially long recording.
    let png: Uint8Array | undefined, wav: Uint8Array | undefined
    return { ok: true, port: o.port, from_s: a / o.rate, to_s: b / o.rate, rate: o.rate,
      lo_hz: audio ? 30 : 0, hi_hz: audio ? o.rate / 2 : 0, peak,
      get png() { return png ??= sensePicture(o.v, o.rate, a, b - a, audio, gainDb).png },
      get wav() { return wav ??= encodeWav([o.v.subarray(a, b)], o.rate, 32).bytes },
    }
  }

  /**
   * What a moving form looks like: its points at `frames` times over [from_s, to_s) (the Rust CPU reference of the
   * motion the view draws, with the signals the render gave it), as a filmstrip from the front and from above.
   */
  async senseMotion(node: string, from_s = 0, to_s?: number, frames = 6): Promise<{ ok: true; png: Uint8Array; times: number[]; points: number } | { ok: false; code: string; message: string }> {
    const c = this.store.current.content, n = c.nodes[node]
    if (!n) return { ok: false, code: 'unknown-node', message: `no node ${node}` }
    const e = this.store.registry.get(n.module)
    const man = e ? effectiveManifest(e.manifest, n) : null
    if (!man || !man.capabilities.includes('motion.collisions')) return { ok: false, code: 'not-motion', message: `${node} moves no points (a points_motion or mesh_view with a motion)` }
    const rust = this.rustEngine()
    if (!rust) return { ok: false, code: 'no-rust', message: 'motion needs the Rust engine' }
    this.sweepEngine ??= this.makeEngine()
    const r = await this.sweepEngine.render(c, { only: upstreamOf(c, node) })
    const res = r.nodes[node]
    if (!res || (res.status !== 'ok' && res.status !== 'cached')) return { ok: false, code: 'render-failed', message: res?.error ?? `${node} did not render` }
    const edge = Object.values(c.edges).find(x => x.to.node === node && x.to.port === 'mesh')
    const mesh = (res.outputs['shown'] ?? (edge ? r.nodes[edge.from.node]?.outputs[edge.from.port] : undefined)) as { vertices?: number[][]; faces?: number[][] } | undefined
    const req = motionRequest(man, n, mesh)
    if (!req) return { ok: false, code: 'not-motion', message: `${node} has no motion or no mesh` }
    const rate = c.clock.rate_hz, nC = Math.round(c.clock.duration_s * rate), { hz, ...base } = req
    // a part run inside a loop across domains read its signals held per control sample (no look-ahead)
    const sig = motionSignals(res.outputs, nC, rate, hz, motionFlagsOf(man).moving && !/across domains/.test(res.runtime))
    const total = sig.length / 4, end = Math.min(total, Math.round((to_s ?? c.clock.duration_s) * hz)), start = Math.min(end, Math.max(0, Math.round(from_s * hz)))
    const F = Math.max(1, Math.min(12, Math.round(frames)))
    const at = Array.from({ length: F }, (_, i) => Math.round(start + ((end - start) * i) / Math.max(1, F - 1)))
    const out: { t: number; pos: Float32Array; speed: Float32Array }[] = []
    const rest = Float32Array.from(base.positions as number[]), np = rest.length / 3
    let state: Float32Array | null = null, k = 0
    for (const goal of at) {
      const piece = Array.from(sig.subarray(k * 4, goal * 4))
      const prev = k > 0 ? Array.from(sig.subarray((k - 1) * 4, k * 4)) : undefined
      // rigid pieces (bodies: pieces) run from rest each time (the engine keeps no body state between calls)
      if (base['rigid']) { state = Float32Array.from((await rust.request({ cmd: 'motion_run', ...base, from: 0, sig: Array.from(sig.subarray(0, goal * 4)) })).state as number[]); k = goal }
      const rq: Record<string, unknown> = { cmd: 'motion_run', ...base, from: k, sig: piece.length ? piece : [0, 0, 0, 0].slice(0, 0), ...(prev ? { prev } : {}) }
      if (base['rigid']) { /* state set above */ } else if (state) { delete rq['positions']; rq['state'] = Array.from(state); rq['rest'] = Array.from(rest) }
      if (!base['rigid'] && (piece.length || !state)) state = Float32Array.from((await rust.request(rq)).state as number[])
      k = goal
      const pos = new Float32Array(np * 3), speed = new Float32Array(np)
      if (!state) continue
      for (let i = 0; i < np; i++) { for (let j = 0; j < 3; j++) pos[i * 3 + j] = state[i * 8 + j]!; speed[i] = Math.hypot(state[i * 8 + 4]!, state[i * 8 + 5]!, state[i * 8 + 6]!) }
      out.push({ t: goal / hz, pos, speed })
    }
    return { ok: true, png: motionPicture(out), times: out.map(f => f.t), points: np }
  }

  async probe(node: string, port: string | undefined, segs = 8, content?: WorkContent): Promise<{ ok: true; line: string; data: Record<string, unknown> } | { ok: false; code: string; message: string }> {
    const c = content ?? this.store.current.content
    const o = await this.outputOf(node, port, content)
    if (!o.ok) return o
    const v = o.v, op = { id: o.port, time_domain: o.domain }
    const d = c.clock.duration_s, rate = v.length / d, audio = op.time_domain === 'audio'
    const f = signalFeatures(v, rate, 0, v.length, audio)
    const k = Math.max(1, Math.min(64, Math.round(segs))), len = Math.floor(v.length / k)
    // each stretch's pitch is read on 0.15 s in its middle (features.ts): where that bit is near silence (a
    // decayed hit) the period is noise, so it is left out
    const quietAt = (a: number, n: number) => { const m = Math.min(n, Math.round(0.15 * rate)), st = a + Math.floor((n - m) / 2); let s2 = 0; for (let j = st; j < st + m; j++) s2 += v[j]! * v[j]!; return 10 * Math.log10(s2 / Math.max(1, m) + 1e-20) < -50 }
    const seg = Array.from({ length: k }, (_, i) => { const x = signalFeatures(v, rate, i * len, len, audio); return quietAt(i * len, len) ? { ...x, pitch_hz: null } : x })
    // onsets: 20 ms energy frames every 10 ms (longer than a bass period, so its ripple is not a hit), a frame
    // 6 dB above the quietest of the three before it, above −40 dB, at least 50 ms after the last one
    const win = Math.max(1, Math.round(rate * 0.02)), hop = Math.max(1, Math.round(rate * 0.01)), onsets: number[] = [], dbs: number[] = []
    let last = -Infinity
    for (let i = 0; i + win <= v.length; i += hop) {
      let s2 = 0; for (let j = i; j < i + win; j++) s2 += v[j]! * v[j]!
      const db = 10 * Math.log10(s2 / win + 1e-20), k = dbs.length
      dbs.push(db)
      const before = k === 0 ? -120 : Math.min(...dbs.slice(Math.max(0, k - 3), k))
      if (db > -40 && db > before + 6 && (i - last) / rate >= 0.05) { onsets.push(+(i / rate).toFixed(3)); last = i }
    }
    const ps = seg.map(x => x.pitch_hz).filter((x): x is number => x !== null).sort((x, y) => x - y)
    f.pitch_hz = ps.length * 2 > seg.length ? ps[ps.length >> 1]! : null // one stretch can land on a change of note
    // the strongest partials of the loudest stretch (audio): more than one pitch says what an inharmonic body is
    let loud = 0; seg.forEach((x, i) => { if (x.rms_db > seg[loud]!.rms_db) loud = i })
    const parts = audio && Number.isFinite(seg[loud]?.rms_db) && seg[loud]!.rms_db > -60 ? partials(v, rate, loud * len, len, 3) : []
    const r1 = (x: number | null) => (x === null || !Number.isFinite(x) ? '-' : String(Math.round(x)))
    const line = `${node}.${op.id} ${op.time_domain} ${Math.round(rate)}/s ${d}s | rms ${r1(f.rms_db)}dB peak ${f.peak.toFixed(2)} pitch ${f.pitch_hz ? Math.round(f.pitch_hz) + 'Hz' : '-'} zc ${Math.round(f.crossings_hz)}Hz | rms/${k}: ${seg.map(x => r1(x.rms_db)).join(' ')}${audio ? ` | pitch/${k}: ${seg.map(x => (x.pitch_hz ? Math.round(x.pitch_hz) : '-')).join(' ')}` : ''}${parts.length ? ` | partials ${parts.map(Math.round).join(' ')}Hz @${loud + 1}` : ''} | onsets ${onsets.length}${onsets.length ? ` (${onsets.slice(0, 16).join(' ')}${onsets.length > 16 ? ' …' : ''})` : ''}`
    const json = (x: typeof f) => ({ ...x, rms_db: Number.isFinite(x.rms_db) ? x.rms_db : null })
    return { ok: true, line, data: { node, port: op.id, domain: op.time_domain, rate, duration_s: d, ...json(f), segments: seg.map(json), partials: parts, partials_stretch: parts.length ? loud : null, onsets } }
  }

  /** The expression language as a typed GBNF grammar (renat-ir grammar.rs): kind shape (vec3), number, motion. */
  async grammar(kind: string): Promise<{ ok: true; kind: string; format: 'gbnf'; grammar: string; examples: string[] } | { ok: false; error: string }> {
    const rust = this.rustEngine()
    if (!rust) return { ok: false, error: `the grammar needs the Rust engine: ${RustEngine.whyNot ?? 'not available'}` }
    try { const r = await rust.request({ cmd: 'grammar', kind }); return { ok: true, kind: r.kind, format: 'gbnf', grammar: r.grammar, examples: r.examples } }
    catch (e) { return { ok: false, error: (e as Error).message.replace(/^rust engine: /, '') } }
  }
  /** A motion (mesh_view `motion`, a force field of p, v, t, s1..s4) compiled by the Rust engine to its compute kernel. */
  async compileMotion(src: string, solid?: { src: string; bounce: number; moving?: boolean; friction?: number; spacing?: number; rev?: number }): Promise<{ ok: true; wgsl: string; signals: number[]; uses_time: boolean } | { ok: false; error: string; at?: number; in?: 'solid' }> {
    const rust = this.rustEngine()
    if (!rust) return { ok: false, error: `motions need the Rust engine: ${RustEngine.whyNot ?? 'not available'}` }
    try { const r = await rust.request({ cmd: 'motion', src, ...(solid?.src.trim() ? { solid: solid.src, bounce: solid.bounce, moving: !!solid.moving, friction: solid.friction ?? 0 } : {}), ...(solid?.spacing ? { spacing: solid.spacing } : {}), ...(solid?.rev ? { rev: solid.rev } : {}) }); return { ok: true, wgsl: r.wgsl, signals: r.signals, uses_time: r.uses_time } }
    catch (e) { const m = /(solid )?at (\d+): (.*)$/.exec((e as Error).message.replace(/^rust engine: /, '')); return m ? { ok: false, at: Number(m[2]), error: m[3]!, ...(m[1] ? { in: 'solid' as const } : {}) } : { ok: false, error: (e as Error).message } }
  }
  /** The CPU reference of a motion: the state (8 numbers per point) after sig.length/4 steps from `from`; `positions` = the rest positions (start at rest); `faces` (triangles) for a force that uses `l`. */
  async runMotion(src: string, start: { positions: Float32Array } | { state: Float32Array; rest: Float32Array }, dt: number, damp: number, from: number, sig: Float32Array, faces?: Uint32Array, solid?: { src: string; bounce: number; moving?: boolean; prev?: number[]; friction?: number; spacing?: number; rev?: number }): Promise<Float32Array> {
    const rust = this.rustEngine()
    if (!rust) throw new Error('no Rust engine')
    const r = await rust.request({ cmd: 'motion_run', src, ...(solid?.src.trim() ? { solid: solid.src, bounce: solid.bounce, moving: !!solid.moving, friction: solid.friction ?? 0, ...(solid.prev ? { prev: solid.prev } : {}) } : {}), ...(solid?.spacing ? { spacing: solid.spacing, ...(solid.prev ? { prev: solid.prev } : {}) } : {}), ...(solid?.rev ? { rev: solid.rev } : {}), ...('positions' in start ? { positions: Array.from(start.positions) } : { state: Array.from(start.state), rest: Array.from(start.rest) }), ...(faces ? { faces: Array.from(faces) } : {}), dt, damp, from, sig: Array.from(sig) })
    return Float32Array.from(r.state)
  }

  /** A field expression (mesh_view `shape`, rust/renat-ir) compiled to WGSL by the Rust engine. */
  async compileField(src: string, type: 'v3' | 'f' = 'v3', name: 'field' | 'colour' | 'light' | 'surface' | 'bump' | `field_p${number}` = 'field'): Promise<{ ok: true; wgsl: string; signals: number[]; uses_time: boolean } | { ok: false; error: string; at?: number }> {
    const rust = this.rustEngine()
    if (!rust) return { ok: false, error: `shapes need the Rust engine: ${RustEngine.whyNot ?? 'not available'}` }
    try { const r = await rust.request({ cmd: 'field', src, type, name }); return { ok: true, wgsl: r.wgsl, signals: r.signals, uses_time: r.uses_time } }
    catch (e) { const m = /at (\d+): (.*)$/.exec((e as Error).message.replace(/^rust engine: /, '')); return m ? { ok: false, at: Number(m[1]), error: m[2]! } : { ok: false, error: (e as Error).message } }
  }
  /** The CPU reference of a shape: the vertices it moves the mesh to at time t with s1..s4. */
  async evalField(src: string, vertices: Float32Array, normals: Float32Array, t: number, s: number[]): Promise<Float32Array> {
    const rust = this.rustEngine()
    if (!rust) throw new Error('no Rust engine')
    const r = await rust.request({ cmd: 'field_eval', src, vertices: Array.from(vertices), normals: Array.from(normals), t, s })
    return Float32Array.from(r.vertices)
  }

  /** Verify only the observed path, including delayed edges. Asset files can change
   * without changing the revision, so even a cache hit requires a file check. */
  private audioDependencies(content: WorkContent, reg = this.store.registry): Set<string> {
    const speakers = Object.values(content.nodes).filter(n =>
      reg.get(n.module)?.manifest.module.id === 'renat.prim.audio_out').map(n => n.id)
    return this.observedDependencies(content, speakers, reg)
  }

  private observedDependencies(content: WorkContent, outputs: string[], reg = this.store.registry): Set<string> {
    const needed = upstreamOf(content, ...outputs)
    const verified = new Set<string>()
    for (const id of needed) {
      const node = content.nodes[id]
      const entry = node && reg.get(node.module)
      if (!node || !entry) throw new Error('missing output dependency: ' + id)
      if (!entry.manifest.capabilities.includes('signal.asset')) continue
      const hash = String(resolveParams(entry.manifest, node.params)['asset'] ?? '')
      if (!hash || verified.has(hash)) continue // an unassigned take is intentionally silent
      if (!this.asset(hash)) throw new Error('missing recording at ' + id + ': ' + hash.slice(0, 12))
      verified.add(hash)
    }
    return needed
  }

  private pathProblems(r: RenderResult, needed: Set<string>, partial = false) {
    const problems: { node: string; message: string }[] = []
    for (const id of needed) {
      const result = r.nodes[id]
      if (!result && partial) continue // native nodes will run in the realtime plan
      if (!result || result.stale || !['ok', 'cached'].includes(result.status)) {
        problems.push({ node: id, message: result?.error ?? 'unavailable or stale' })
      }
    }
    return problems
  }

  /** Verify external inputs at acquisition even on a warm render. A batch
   * opened earlier remains a snapshot, not evidence of present disk health. */
  async observeBatch(outputs: string[]): Promise<RenderResult> {
    const { head, content } = this.store.current
    const result = await this.render()
    const now = this.store.current.head
    if (head.revision !== now.revision || head.hash !== now.hash || result.hash !== head.hash)
      throw new Error('stale observation')
    this.observedDependencies(content, outputs)
    for (const id of Object.keys(content.nodes)) {
      const r = result.nodes[id]
      if (!r || r.stale || (r.status !== 'ok' && r.status !== 'cached')) throw new Error('incomplete render at ' + id)
    }
    return result
  }

  private checkMeasuredRender(r: RenderResult, needed: Set<string>): void {
    const issue = this.pathProblems(r, needed)[0]
    if (issue) throw new Error('output dependency ' + issue.node + ' failed: ' + issue.message)
  }

  /** The interactive renderer may keep a last-good audition while code is incomplete.
   * A probe or comparison must never attribute that audition to the new code. */
  /** [`measuredRender`] for several outputs at once (what any of them depends on). */
  private async measuredRenderOf(content: WorkContent, outputs: string[]): Promise<RenderResult> {
    const needed = this.observedDependencies(content, outputs)
    this.sweepEngine ??= this.makeEngine()
    const result = await this.sweepEngine.render(content, { only: needed })
    this.checkMeasuredRender(result, needed)
    return result
  }
  private async measuredRender(content: WorkContent, output: string): Promise<RenderResult> {
    const needed = this.observedDependencies(content, [output])
    this.sweepEngine ??= this.makeEngine()
    const result = await this.sweepEngine.render(content, { only: needed })
    this.checkMeasuredRender(result, needed)
    return result
  }

  /**
   * The speaker output, with `problems`: what is silent in it and why (a part that failed, a Faust program that
   * does not start). A failure is reported, never passed off as quiet (2026-12-12 audit).
   */
  async audio(hash?: string): Promise<{ left: Float64Array; right: Float64Array; rate: number; revisionHash: string; problems: { node: string; message: string }[] }> {
    const head = this.store.current.head
    const content = hash && hash !== head.hash ? this.store.load(hash) : this.store.current.content
    const needed = this.audioDependencies(content)
    // Report a failed speaker dependency once, even if it is diagnosed by both the plan and a kernel.
    const relevant = (list: { node: string; message: string }[]) => {
      const seen = new Set<string>()
      return list.filter(p => needed.has(p.node) && !seen.has(p.node) && seen.add(p.node))
    }
    // Rust first: the realtime plan (batch only for what the audio thread cannot run) rendered natively.
    // Same speaker output as the TypeScript path (scripts/rust-golden.ts, test/rust-engine.test.ts).
    const rust = this.rustEngine()
    if (rust) {
      try {
        const partial = hash && hash !== head.hash ? await this.engine.render(content, { only: realtimeBatchNodes(content, this.store.registry) }) : await this.renderForRealtime()
        const plan = buildRtPlan(content, this.store.registry, partial, true)
        const n = Math.round(plan.audio_hz * content.clock.duration_s)
        const r = await rust.render(plan, n, 128)
        if (r.left.length !== n || r.right.length !== n) throw new Error('incomplete Rust render')
        const problems = relevant([...r.problems, ...(plan.problems ?? []), ...this.pathProblems(partial, needed, true)])
        this.lastAudioEngine = { engine: 'rust' }
        return { left: Float64Array.from(r.left), right: Float64Array.from(r.right), rate: plan.audio_hz, revisionHash: hash ?? head.hash, problems }
      } catch (e) { this.lastAudioEngine = { engine: 'ts', reason: (e as Error).message } }
    } else this.lastAudioEngine = { engine: 'ts', reason: this.rustFailed ?? (process.env.RENAT_RUST === '0' ? 'RENAT_RUST=0' : RustEngine.whyNot ?? 'no Rust engine') }
    // An edit may have arrived while the Rust path was awaiting a response.
    // Keep the requested revision even when falling back to the batch renderer.
    const r = (hash ?? head.hash) !== this.store.current.head.hash ? await this.engine.render(content) : await this.render()
    const rate = domainRate(content.clock, 'audio'), n = Math.round(rate * content.clock.duration_s)
    const failures = this.pathProblems(r, needed)
    if (failures.length || [...needed].some(id => content.modules[content.nodes[id]!.module]?.id === 'renat.prim.faust')) {
      const plan = buildRtPlan(content, this.store.registry, r, false)
      const reported = relevant([...(plan.problems ?? []), ...failures])
      if (reported.length) {
        // A blocked batch speaker loses both channels. Audition the independent voices using
        // the existing realtime graph. Its incomplete mix must never be treated as a master.
        const graph = new RtGraph(plan, 128)
        const l = new Float32Array(n), r = new Float32Array(n)
        graph.process([l, r], n)
        return { left: Float64Array.from(l), right: Float64Array.from(r), rate,
          revisionHash: hash ?? head.hash, problems: relevant([...reported, ...graph.problems]) }
      }
    }
    const left = new Float64Array(n), right = new Float64Array(n)
    for (const [id, node] of Object.entries(content.nodes)) {
      if (this.store.registry.get(node.module)?.manifest.module.id !== 'renat.prim.audio_out') continue
      const L = r.nodes[id]?.outputs['out_left'], R = r.nodes[id]?.outputs['out_right']
      if (!(L instanceof Float64Array) || !(R instanceof Float64Array) || L.length !== n || R.length !== n) throw new Error('incomplete speaker ' + id)
      for (let i = 0; i < n; i++) { left[i]! += L[i]!; right[i]! += R[i]! }
    }
    return { left, right, rate, revisionHash: hash ?? head.hash, problems: [] }
  }

  /** Only a complete, finite speaker mix can be measured, compared, or exported. */
  async completeAudio(hash?: string) {
    const mix = await this.audio(hash)
    if (mix.problems.length) throw new Error('incomplete mix: ' + mix.problems.map(p => p.node + ' ' + p.message).join(', '))
    if (!mix.left.every(Number.isFinite) || !mix.right.every(Number.isFinite)) throw new Error('non-finite speaker mix')
    return mix
  }

  /**
   * How loud the work's speaker output is (BS.1770 integrated LUFS, true peak, correlation...) and the gain that
   * would bring it to `target` LUFS without its true peak going over -1 dBTP: a measure and a suggestion, nothing
   * is changed. Kept per revision.
   */
  async loudness(target = -16): Promise<ReturnType<typeof measure> & { revisionHash: string; target_lufs: number; suggested_gain_db: number | null; problems: { node: string; message: string }[] }> {
    const { head, content } = this.store.current
    if (this.lastLoudness?.hash === head.hash) this.audioDependencies(content)
    if (this.lastLoudness?.hash !== head.hash) { const a = await this.completeAudio(); this.lastLoudness = { hash: head.hash, m: measure(a.left, a.right, a.rate), problems: a.problems } }
    const m = this.lastLoudness.m
    const g = m.integrated_lufs === null ? null : Math.min(target - m.integrated_lufs, m.true_peak_dbtp === null ? Infinity : -1 - m.true_peak_dbtp)
    return { ...m, revisionHash: head.hash, target_lufs: target, suggested_gain_db: g === null ? null : +g.toFixed(2), problems: this.lastLoudness.problems }
  }
  private lastLoudness: { hash: string; m: ReturnType<typeof measure>; problems: { node: string; message: string }[] } | null = null

  /** A WAV of the speaker output, whole or [from_s, to_s), of the current or a given revision. */
  async exportWav(o: { hash?: string; from_s?: number; to_s?: number; bits?: 16 | 32 } = {}): Promise<{ ok: true; bytes: Uint8Array; clipped: number; seconds: number; revisionHash: string; problems: { node: string; message: string }[] } | { ok: false; message: string }> {
    try {
      const a = await this.completeAudio(o.hash)
      const from = Math.max(0, Math.round((o.from_s ?? 0) * a.rate)), to = Math.min(a.left.length, Math.round((o.to_s ?? Infinity) * a.rate))
      if (!(to > from)) return { ok: false, message: 'empty interval' }
      // the speakers' own lateness (latency compensation delays everything to the latest path, V2-IMPL-60): the file
      // starts where the work's time 0 is heard; its last moments are the clock's end (silence after)
      const lat = this.outputLatency(o.hash)
      const cut = (x: Float32Array | Float64Array) => { const y = new (x.constructor as Float64ArrayConstructor)(to - from); const s = x.subarray(Math.min(x.length, from + lat), Math.min(x.length, to + lat)); y.set(s as any); return y }
      const w = encodeWav([cut(a.left), cut(a.right)], a.rate, o.bits ?? 32)
      return { ok: true, bytes: w.bytes, clipped: w.clipped, seconds: (to - from) / a.rate, revisionHash: a.revisionHash, problems: a.problems }
    } catch (e) { return { ok: false, message: (e as Error).message } }
  }

  /** samples by which the work's speakers hear time 0 late (the latest path into them; 0 without latent kernels) */
  outputLatency(hash?: string): number {
    const c = hash && hash !== this.store.current.head.hash ? this.store.load(hash) : this.store.current.content
    const { arrival } = latencyAlign(c, this.store.registry, topoOrder(c))
    let m = 0
    for (const [id, n] of Object.entries(c.nodes)) if (this.store.registry.get(n.module)?.manifest.module.id === 'renat.prim.audio_out') m = Math.max(m, arrival.get(id) ?? 0)
    return m
  }

  private get captureLog(): string { return join(this.store.dir, 'captures.jsonl') }
  /** Hold on to a moment: this revision and a time range. Its sound is recomputed from the revision (deterministic engine), not recorded. */
  capture(from_s: number, to_s: number, label: string, by: string): { ok: true; capture: Capture } | { ok: false; message: string } {
    const d = this.store.current.content.clock.duration_s
    if (!(Number.isFinite(from_s) && Number.isFinite(to_s)) || from_s < 0 || to_s > d + 1e-9 || to_s <= from_s) return { ok: false, message: `range must lie in [0, ${d}] s and not be empty` }
    const h = this.store.current.head
    const c: Capture = { id: `c${h.revision}-${Date.now().toString(36)}`, label: label.trim() || `${from_s.toFixed(1)}–${to_s.toFixed(1)} s`, revision: h.revision, hash: h.hash, from_s, to_s, by, at: new Date().toISOString(), sound: 'recomputed from the revision' }
    appendLine(this.captureLog, c)
    return { ok: true, capture: c }
  }
  captures(): Capture[] {
    const out: Capture[] = []
    if (existsSync(this.captureLog)) readJsonl<Capture>(this.captureLog, c => out.push(c))
    return out
  }

  // ------------------------------------------------- exploration: sweep one value (ACS S1; <work>/sweeps.jsonl)
  private sweepEngine: Engine | null = null
  private get sweepLog(): string { return join(this.store.dir, 'sweeps.jsonl') }
  // ------------------------------------------------- the shared intention pad (V2-IMPL-131)
  /** The reach results on the pad, where they sit, and who put them there: the person's or an agent's proposals. */
  private get padFile(): string { return join(this.store.dir, 'pad.json') }
  pad(): PadEntry[] {
    try { const v = JSON.parse(readFileSync(this.padFile, 'utf8')); return Array.isArray(v) ? v : [] } catch { return [] }
  }
  /** Change the pad: add a reach result (up to 4, all from the same version), move one, remove one, or empty it. */
  editPad(edit: { add?: { id: string; label?: string; site?: [number, number] }; move?: { id: string; site: [number, number] }; remove?: string; clear?: boolean }, by: string): { ok: true; pad: PadEntry[] } | { ok: false; code: string; message: string } {
    let pad = this.pad()
    const site = (s: unknown): [number, number] | undefined => Array.isArray(s) && s.length === 2 && s.every(x => Number.isFinite(Number(x))) ? [Math.min(1, Math.max(0, Number(s[0]))), Math.min(1, Math.max(0, Number(s[1])))] : undefined
    if (edit.clear) pad = []
    if (edit.remove) pad = pad.filter(e => e.id !== edit.remove)
    if (edit.move) { const e = pad.find(x => x.id === edit.move!.id), st = site(edit.move.site); if (!e || !st) return { ok: false, code: 'not-found', message: 'no such result on the pad, or no site [x, y]' }; e.site = st }
    if (edit.add) {
      const sw = this.sweeps().find(x => x.id === edit.add!.id)
      if (!sw || sw.kind !== 'reach') return { ok: false, code: 'not-found', message: `no reach ${edit.add.id}` }
      if (pad.some(e => e.id === sw.id)) return { ok: true, pad }
      if (pad.length >= 4) return { ok: false, code: 'full', message: 'the pad holds up to four results' }
      const first = pad[0] && this.sweeps().find(x => x.id === pad[0]!.id)
      if (first && first.base_hash !== sw.base_hash) return { ok: false, code: 'other-version', message: 'results found from another version cannot be blended; empty the pad first' }
      const spots: [number, number][] = [[0.85, 0.15], [0.15, 0.85], [0.85, 0.85], [0.5, 0.92]]
      pad.push({ id: sw.id, label: String(edit.add.label ?? `${sw.output.node} ${sw.reach?.feature ?? ''}`).slice(0, 80), site: site(edit.add.site) ?? spots.find(sp => !pad.some(e => e.site[0] === sp[0] && e.site[1] === sp[1])) ?? [0.5, 0.5], by, at: new Date().toISOString() })
    }
    writeFileSync(this.padFile, JSON.stringify(pad, null, 1))
    this.emit('pad', pad)
    return { ok: true, pad }
  }
  /**
   * Render the work with one numeric value set to each of a few candidates (nothing is committed) and
   * measure one output for each: the same engine as the work, deterministic, so a sweep can be run again
   * from its record and give the same results. A candidate is adopted by a normal human command.
   */
  async sweep(spec: { node: string; param: string; values: number[]; node2?: string; param2?: string; values2?: number[]; output?: { node: string; port: string }; from_s?: number; to_s?: number }, by: string): Promise<{ ok: true; sweep: Sweep } | { ok: false; code: string; message: string }> {
    const { head, content } = this.store.current
    const n = content.nodes[spec.node]
    if (!n) return { ok: false, code: 'unknown-node', message: `no node ${spec.node}` }
    const e = this.store.registry.get(n.module)
    const ps = e ? paramSpec(effectiveManifest(e.manifest, n), spec.param) : undefined
    if (!ps || ps.type !== 'number' && ps.type !== 'integer') return { ok: false, code: 'unknown-param', message: `${spec.node} has no numeric value ${spec.param}` }
    if (n.protected.includes(spec.param)) return { ok: false, code: 'protected', message: `${spec.param} is protected: unprotect it to explore it` }
    const values = (spec.values ?? []).map(Number).filter(Number.isFinite)
    if (values.length < 2 || values.length > 12) return { ok: false, code: 'invalid-command', message: 'a sweep takes 2 to 12 values' }
    // a second value of the same node: every pair (a grid, at most 36 renders) — how the two interact
    let values2: number[] | null = null
    const node2 = spec.node2 ?? spec.node
    if (spec.param2) {
      const n2 = content.nodes[node2], e2 = n2 && this.store.registry.get(n2.module)
      if (!n2) return { ok: false, code: 'unknown-node', message: `no node ${node2}` }
      const ps2 = e2 ? paramSpec(effectiveManifest(e2.manifest, n2), spec.param2) : undefined
      if (!ps2 || ps2.type !== 'number' && ps2.type !== 'integer' || (spec.param2 === spec.param && node2 === spec.node)) return { ok: false, code: 'unknown-param', message: `${node2} has no other numeric value ${spec.param2}` }
      if (n2.protected.includes(spec.param2)) return { ok: false, code: 'protected', message: `${spec.param2} is protected: unprotect it to explore it` }
      values2 = (spec.values2 ?? []).map(Number).filter(Number.isFinite)
      if (values2.length < 2 || values.length * values2.length > 36) return { ok: false, code: 'invalid-command', message: 'a grid takes 2+ values each and at most 36 pairs' }
    }
    const out = spec.output ?? { node: spec.node, port: '' }
    const d = content.clock.duration_s
    const from = Math.max(0, Math.min(d, spec.from_s ?? 0)), to = Math.max(from, Math.min(d, spec.to_s ?? d))
    const candidates: Sweep['candidates'] = []
    const pairs = values2 ? values.flatMap(v => values2!.map(w => [v, w] as const)) : values.map(v => [v, null] as const)
    for (const [value, value2] of pairs) {
      const ops: Op[] = [{ op: 'setParam', node: spec.node, param: spec.param, value }, ...(value2 !== null ? [{ op: 'setParam', node: node2, param: spec.param2!, value: value2 } as Op] : [])]
      const tag = value2 !== null ? { value2 } : {}
      try {
        const { next } = applyOps(content, ops, this.store.registry, 'human')
        const r: RenderResult = await this.measuredRender(next, out.node) // only what the measured output depends on
        const res: RenderResult["nodes"][string] | undefined = r.nodes[out.node]
        const isMesh = (x: unknown): x is { vertices: number[][]; faces: number[][] } => !!x && typeof x === 'object' && Array.isArray((x as any).vertices) && Array.isArray((x as any).faces)
        const port = out.port || Object.keys(res?.outputs ?? {}).find(k => res!.outputs[k] instanceof Float64Array || isMesh(res!.outputs[k])) || ''
        const v = res?.outputs[port]
        // a mesh (the visual side): its counts, size and area, and a small picture
        if (isMesh(v)) { candidates.push({ value, ...tag, ops, mesh: meshFeatures(v), meshPreview: meshPreview(v), port }); continue }
        if (!(v instanceof Float64Array)) { candidates.push({ value, ...tag, ops, error: res?.error ?? `${out.node} gives no signal` }); continue }
        const audio = v.length === Math.round(d * (content.clock.audio_hz ?? 48000)) && content.clock.audio_hz !== content.clock.rate_hz
        const rate = v.length / d, a = Math.round(from * rate), len = Math.max(1, Math.round((to - from) * rate))
        const f = signalFeatures(v, rate, a, len, audio)
        // the picture: an audio-rate signal's waveform over 30 ms from the middle of the range (its shape), a control signal over the whole range
        const pv = audio ? Math.min(len, Math.round(0.03 * rate)) : len, pa = audio ? a + Math.floor((len - pv) / 2) : a
        candidates.push({ value, ...tag, ops, features: { ...f, rms_db: Number.isFinite(f.rms_db) ? f.rms_db : null }, preview: { ...preview(v, pa, pv, 160), from_s: pa / rate, to_s: (pa + pv) / rate }, port })
      } catch (err) { candidates.push({ value, ...tag, ops, error: (err as Error).message }) }
    }
    const sw: Sweep = { id: `s${head.revision}-${Date.now().toString(36)}`, base_revision: head.revision, base_hash: head.hash, node: spec.node, param: spec.param, current: n.params[spec.param] as number, values, ...(values2 ? { node2, param2: spec.param2!, values2, current2: content.nodes[node2]!.params[spec.param2!] as number } : {}), output: out, from_s: from, to_s: to, by, at: new Date().toISOString(), candidates }
    appendLine(this.sweepLog, sw)
    if (candidates.every(x => x.error)) return { ok: false, code: 'render-failed', message: candidates[0]!.error! }
    return { ok: true, sweep: sw }
  }
  /**
   * How much each numeric value of a node moves one output (ACS §4, minimal): every value nudged down
   * and up a little (±5 % of its size, or of its range when it is 0), rendered on the same engine, the
   * change in level and pitch measured. Values that change nothing are marked, not hidden. Nothing changes.
   */
  async sensitivity(spec: { node: string; output?: { node: string; port: string }; from_s?: number; to_s?: number }): Promise<{ ok: true; base: SignalFeatures | null; values: { param: string; at: number; down: number; up: number; d_rms_db: number | null; d_pitch_cents: number | null; d_crossings_pct: number | null; d_area_pct?: number | null; d_size_pct?: number | null; none: boolean; protected?: boolean; error?: string }[] } | { ok: false; code: string; message: string }> {
    const { content } = this.store.current
    const n = content.nodes[spec.node]
    if (!n) return { ok: false, code: 'unknown-node', message: `no node ${spec.node}` }
    const e = this.store.registry.get(n.module)!
    const man = effectiveManifest(e.manifest, n)
    const out = spec.output ?? { node: spec.node, port: '' }
    const d = content.clock.duration_s, from = Math.max(0, spec.from_s ?? 0), to = Math.min(d, spec.to_s ?? d)
    const measure = async (c: typeof content) => {
      const r: RenderResult = await this.measuredRender(c, out.node)
      const res: RenderResult['nodes'][string] | undefined = r.nodes[out.node]
      const isMesh = (x: unknown): x is { vertices: number[][]; faces: number[][] } => !!x && typeof x === 'object' && Array.isArray((x as any).vertices) && Array.isArray((x as any).faces)
      const port = out.port || Object.keys(res?.outputs ?? {}).find(k => res!.outputs[k] instanceof Float64Array || isMesh(res!.outputs[k])) || ''
      const v = res?.outputs[port]
      if (isMesh(v)) {
        // a mesh: its surface area and size stand in (level in dB of area, so the same "how much" scale; no pitch)
        const m = meshFeatures(v)
        return { rms_db: m.area > 0 ? 10 * Math.log10(m.area) : -Infinity, peak: Math.max(...m.size), mean: 0, crossings_hz: 0, pitch_hz: null, mesh: m } as SignalFeatures & { mesh?: MeshFeatures }
      }
      if (!(v instanceof Float64Array)) throw new Error(res?.error ?? `${out.node} gives no signal`)
      const audio = v.length === Math.round(d * (c.clock.audio_hz ?? 48000)) && c.clock.audio_hz !== c.clock.rate_hz
      const rate = v.length / d
      return signalFeatures(v, rate, Math.round(from * rate), Math.max(1, Math.round((to - from) * rate)), audio) as SignalFeatures & { mesh?: MeshFeatures }
    }
    let base: SignalFeatures & { mesh?: MeshFeatures }
    try { base = await measure(content) } catch (err) { return { ok: false, code: 'render-failed', message: (err as Error).message } }
    const db = (x: number) => (Number.isFinite(x) ? x : -120)
    const values: any[] = []
    for (const p of man.parameters) {
      if (p.type !== 'number' && p.type !== 'integer') continue
      const at = Number(n.params[p.id] ?? p.default)
      // a protected value is the person's: not nudged (shown as such)
      if (n.protected.includes(p.id)) { values.push({ param: p.id, at, down: at, up: at, d_rms_db: null, d_pitch_cents: null, d_crossings_pct: null, none: false, protected: true }); continue }
      const lo = p.range?.[0] ?? -Infinity, hi = p.range?.[1] ?? Infinity
      const step = at !== 0 ? Math.abs(at) * 0.05 : Number.isFinite(hi - lo) ? (hi - lo) * 0.05 : 0.05
      let down = Math.max(lo, at - step), up = Math.min(hi, at + step)
      if (p.type === 'integer') { down = Math.floor(down); up = Math.ceil(up); if (up === at && up < hi) up++; if (down === at && down > lo) down-- }
      try {
        const fd = await measure(applyOps(content, [{ op: 'setParam', node: spec.node, param: p.id, value: down }], this.store.registry, 'human').next)
        const fu = await measure(applyOps(content, [{ op: 'setParam', node: spec.node, param: p.id, value: up }], this.store.registry, 'human').next)
        const dr = Math.max(Math.abs(db(fu.rms_db) - db(base.rms_db)), Math.abs(db(fd.rms_db) - db(base.rms_db)))
        const dp = base.pitch_hz && fu.pitch_hz && fd.pitch_hz ? Math.max(Math.abs(1200 * Math.log2(fu.pitch_hz / base.pitch_hz)), Math.abs(1200 * Math.log2(fd.pitch_hz / base.pitch_hz))) : null
        const dc = base.crossings_hz > 0 ? 100 * Math.max(Math.abs(fu.crossings_hz - base.crossings_hz), Math.abs(fd.crossings_hz - base.crossings_hz)) / base.crossings_hz : null
        const dsz = base.mesh && fu.mesh && fd.mesh ? 100 * Math.max(...[0, 1, 2].map(k => Math.max(Math.abs(fu.mesh!.size[k]! - base.mesh!.size[k]!), Math.abs(fd.mesh!.size[k]! - base.mesh!.size[k]!)) / Math.max(1e-12, base.mesh!.size[k]!))) : null
        const dar = base.mesh && fu.mesh && fd.mesh ? 100 * Math.max(Math.abs(fu.mesh.area - base.mesh.area), Math.abs(fd.mesh.area - base.mesh.area)) / Math.max(1e-12, base.mesh.area) : null
        values.push({ param: p.id, at, down, up, d_rms_db: base.mesh ? null : dr, d_pitch_cents: dp, d_crossings_pct: base.mesh ? null : dc, ...(base.mesh ? { d_area_pct: dar, d_size_pct: dsz } : {}), none: base.mesh ? (dar ?? 0) < 0.01 && (dsz ?? 0) < 0.01 : dr < 0.01 && (dp ?? 0) < 0.5 && (dc ?? 0) < 0.1 })
      } catch (err) { values.push({ param: p.id, at, down, up, d_rms_db: null, d_pitch_cents: null, d_crossings_pct: null, none: false, error: (err as Error).message }) }
    }
    // strongest first (pitch in cents and level in dB weighed alike: 1 dB ≈ 10 cent, a rough common scale for sorting only)
    const w = (v: any) => Math.max(v.d_rms_db ?? 0, (v.d_pitch_cents ?? 0) / 10, (v.d_area_pct ?? 0) / 10, (v.d_size_pct ?? 0) / 10)
    values.sort((x, y) => w(y) - w(x))
    return { ok: true, base: { ...base, rms_db: Number.isFinite(base.rms_db) ? base.rms_db : (null as unknown as number) }, values }
  }

  /**
   * What a waiting (conflict-pending) candidate would sound like: the current work with the chosen ops
   * applied to a copy, protection lifted in the copy only (hearing is not adopting; the work is unchanged).
   */
  async pendingForRealtime(id: string, opIdx?: number[]) {
    const c = this.store.pending().find(x => x.id === id)
    if (!c) return null
    const ops = opIdx ? c.ops.filter((_, i) => opIdx.includes(i)) : c.ops
    const { content } = this.store.current
    let next
    try {
      const unprotect: Op[] = Object.entries(content.nodes).filter(([, n]) => n.protected.length).map(([nid]) => ({ op: 'setProtected', node: nid, params: [] }) as Op)
      next = applyOps(content, [...unprotect, ...ops], this.store.registry, 'human').next
    } catch (e) { return { error: (e as Error).message } as const }
    return { content: next, render: await this.engine.render(next, { only: realtimeBatchNodes(next, this.store.registry), urgent: true }) }
  }

  /**
   * Measure a waiting candidate against the work (the same features as the sweep) on one output — by
   * default the first speaker's left channel. Nothing changes.
   */
  async measurePending(id: string, opIdx?: number[], output?: { node: string; port: string }) {
    const c = this.store.pending().find(x => x.id === id)
    if (!c) return { ok: false as const, code: 'unknown-candidate', message: `no waiting candidate ${id}` }
    const { content } = this.store.current
    const spk = Object.entries(content.nodes).find(([, n]) => this.store.registry.get(n.module)?.manifest.module.id === 'renat.prim.audio_out')?.[0]
    const out = output ?? (spk ? { node: spk, port: 'out_left' } : null)
    if (!out) return { ok: false as const, code: 'invalid-command', message: 'no output to measure (no speaker node)' }
    const ops = opIdx ? c.ops.filter((_, i) => opIdx.includes(i)) : c.ops
    const unprotect: Op[] = Object.entries(content.nodes).filter(([, n]) => n.protected.length).map(([nid]) => ({ op: 'setProtected', node: nid, params: [] }) as Op)
    let next
    try { next = applyOps(content, [...unprotect, ...ops], this.store.registry, 'human').next } catch (e) { return { ok: false as const, code: 'invalid-op', message: (e as Error).message } }
    const feat = async (c2: typeof content) => {
      const d = c2.clock.duration_s
      const r: RenderResult = await this.measuredRender(c2, out.node)
      const v = r.nodes[out.node]?.outputs[out.port]
      if (!(v instanceof Float64Array)) throw new Error(r.nodes[out.node]?.error ?? `${out.node}.${out.port} gives no signal`)
      const f = signalFeatures(v, v.length / d, 0, v.length, true)
      return { ...f, rms_db: Number.isFinite(f.rms_db) ? f.rms_db : null }
    }
    try { return { ok: true as const, output: out, now: await feat(content), candidate: await feat(next) } }
    catch (e) { return { ok: false as const, code: 'render-failed', message: (e as Error).message } }
  }

  /** A sweep candidate's content (its base revision with the candidate's commands), rendered for the realtime plan: to listen to it. */
  /** A work content (not the current one) rendered for listening: what its realtime plan needs. */
  async contentForRealtime(content: WorkContent) {
    return { content, render: await this.engine.render(content, { only: realtimeBatchNodes(content, this.store.registry), urgent: true }) }
  }
  async sweepCandidateForRealtime(id: string, k: number) {
    const sw = this.sweeps().find(x => x.id === id), c = sw?.candidates[k]
    if (!sw || !c) return null
    let next
    try { next = applyOps(this.store.load(sw.base_hash), c.ops, this.store.registry, 'human').next } catch { return null } // its base revision is gone (recovered work) or no longer applies
    return { content: next, render: await this.engine.render(next, { only: realtimeBatchNodes(next, this.store.registry), urgent: true }) }
  }
  /**
   * A reach result taken part of the way, or past it (V2-IMPL-125): every searched value moved by `t` from where the
   * work was (0) to what was found (1), on the scale it was searched on (log for frequencies, offset log for small
   * values), clamped to its range; ramps keep their shape. Nothing changes; the ops, when `measure`, with the output
   * measured at the goal's times and the distance — a control made from the goal: one slider for all found values.
   */
  async reachMorph(id: string, t: number, measure = true): Promise<{ ok: true; ops: Op[]; measured?: (number | null)[]; distance?: number; content: WorkContent } | { ok: false; code: string; message: string }> {
    if (!Number.isFinite(t)) return { ok: false, code: 'invalid-command', message: 't must be a number (0 = as it was, 1 = found)' }
    const r = await this.reachBlend([{ id, w: t }], measure)
    if (!r.ok) return r
    return { ok: true, ops: r.ops, content: r.content, ...(r.goals ? { measured: r.goals[0]!.measured, distance: r.goals[0]!.distance } : {}) }
  }
  /**
   * Several reach results of the same work blended (V2-IMPL-129): every searched value at u0 + Σ wᵢ(uᵢ − u0) on the
   * scale it was searched on (u0: where the work was), clamped to its range. A value one result left alone moves
   * only by the others; ramps of different lengths are resampled in time; the constants of a text each on their own.
   * Weights 0..1 each (−1..2 allowed): two results and a pad make a control whose axes are the person's intentions.
   * With `measure`, each result's first goal measured at its times in the blend, and its distance.
   */
  async reachBlend(entries: { id: string; w: number }[], measure = true, path?: { t: number; w: number[] }[]): Promise<{ ok: true; ops: Op[]; content: WorkContent; goals?: { id: string; measured: (number | null)[]; distance: number }[] } | { ok: false; code: string; message: string }> {
    // a performance: at most 30 segments (a value takes 32 regions), the path's points evenly in time; its mean
    // weights stand for the values that cannot change within the timeline
    if (path?.length) {
      path = path.filter(pt => Number.isFinite(pt.t) && Array.isArray(pt.w) && pt.w.length === entries.length).map(pt => ({ t: pt.t, w: pt.w.map(x => Math.max(-1, Math.min(2, Number(x) || 0))) })).sort((a, b) => a.t - b.t)
      if (path.length > 31) { const step = (path.length - 1) / 30; path = Array.from({ length: 31 }, (_, i) => path![Math.round(i * step)]!) }
      path = path.filter((pt, i) => i === 0 || pt.t > path![i - 1]!.t + 1e-6)
      entries = entries.map((e, i) => ({ id: e.id, w: path!.reduce((a, pt) => a + pt.w[i]!, 0) / Math.max(1, path!.length) }))
    }
    const sws = entries.map(e => ({ sw: this.sweeps().find(x => x.id === e.id), w: Math.max(-1, Math.min(2, Number(e.w))) }))
    const miss = sws.find(x => !x.sw || x.sw.kind !== 'reach' || !x.sw.reach)
    if (miss || !sws.length) return { ok: false, code: 'not-found', message: `no reach ${entries.find((_, i) => !sws[i]!.sw)?.id ?? ''}` }
    if (sws.some(x => !Number.isFinite(x.w))) return { ok: false, code: 'invalid-command', message: 'weights are numbers (0 = as it was, 1 = that result)' }
    const baseHash = sws[0]!.sw!.base_hash
    if (sws.some(x => x.sw!.base_hash !== baseHash)) return { ok: false, code: 'invalid-command', message: 'results to blend must start from the same version of the work (reach them again from here)' }
    const base = this.store.load(baseHash)
    type Dim = { node: string; param: string; literal?: number; min: number; max: number; from: number; fixed?: boolean }
    // per value: its scale, and per result the knots it found (in the unit space), with the region layout
    const dims = new Map<string, { p: Dim; per: { w: number; knots: number[]; layout?: any[] }[] }>()
    for (const { sw, w } of sws) {
      const info = sw!.reach!, ops = sw!.candidates[1]!.ops as any[]
      for (const p of info.params) {
        const key = `${p.node}\u0000${p.param}\u0000${p.literal ?? ''}`, sc = scaleOf(p.min, p.max, p.from)
        const op = ops.find(o => o.node === p.node && o.param === p.param)
        let knots: number[] = [], layout: any[] | undefined
        if (!op) continue
        if (p.literal !== undefined) { const v = typeof op.value === 'string' ? literalsOf(op.value)[p.literal]?.value : undefined; if (v === undefined) continue; knots = [sc.to01(v)] }
        else if (op.op === 'setParam') knots = [sc.to01(Number(op.value))]
        else if (op.op === 'setRegions') { layout = op.regions; knots = [...op.regions.map((r: any) => sc.to01(Number(r.amount))), sc.to01(Number(op.regions[op.regions.length - 1].to ?? op.regions[op.regions.length - 1].amount))] }
        if (!dims.has(key)) dims.set(key, { p, per: [] })
        dims.get(key)!.per.push({ w, knots, id: sw!.id, ...(layout ? { layout } : {}) } as any)
      }
    }
    const round = (v: number) => Number((Math.round(v * 1e6) / 1e6).toPrecision(8))
    const ops: Op[] = [], texts = new Map<string, { node: string; param: string; values: Map<number, number> }>()
    for (const { p, per } of dims.values()) {
      const sc = scaleOf(p.min, p.max, p.from), u0 = sc.to01(p.from)
      const tmpl = per.filter(x => x.layout).sort((a, b) => b.knots.length - a.knots.length)[0]
      const n = tmpl ? tmpl.knots.length : 1
      // a result's knot j of n, in time (a constant is the same at every time; other lengths are resampled)
      const at = (x: { knots: number[] }, j: number) => { if (x.knots.length === 1 || n === 1) return x.knots[0]!; const f = (j / (n - 1)) * (x.knots.length - 1), a = Math.floor(f), b = Math.min(x.knots.length - 1, a + 1); return x.knots[a]! + (f - a) * (x.knots[b]! - x.knots[a]!) }
      const knot = (j: number) => round(sc.from01(Math.min(1, Math.max(0, u0 + per.reduce((acc, x) => acc + x.w * (at(x, j) - u0), 0)))))
      // a performance on the pad (V2-IMPL-137): the weights over time become ramps of this value along the piece
      // (each result's own curve read at that time); a value that cannot change within the timeline (text, restart)
      // takes the performance's mean weights
      if (path?.length && p.literal === undefined && !p.fixed) {
        const dur = base.clock.duration_s, idx = new Map(sws.map((x, i) => [x.sw!.id, i]))
        const curve = (x: { knots: number[] }, tf: number) => { if (x.knots.length === 1) return x.knots[0]!; const f = Math.min(1, Math.max(0, tf)) * (x.knots.length - 1), a = Math.floor(f), b = Math.min(x.knots.length - 1, a + 1); return x.knots[a]! + (f - a) * (x.knots[b]! - x.knots[a]!) }
        const val = (pt: { t: number; w: number[] }) => round(sc.from01(Math.min(1, Math.max(0, u0 + per.reduce((acc, x) => acc + (pt.w[idx.get((x as any).id)!] ?? 0) * (curve(x, pt.t / dur) - u0), 0)))))
        const pts = path
        const regions: any[] = []
        if (pts[0]!.t > 0) regions.push({ from_s: 0, to_s: pts[0]!.t, mode: 'ramp', amount: val(pts[0]!), to: val(pts[0]!) })
        for (let i = 0; i + 1 < pts.length; i++) regions.push({ from_s: pts[i]!.t, to_s: pts[i + 1]!.t, mode: 'ramp', amount: val(pts[i]!), to: val(pts[i + 1]!) })
        const last = pts[pts.length - 1]!
        if (last.t < dur) regions.push({ from_s: last.t, to_s: dur, mode: 'ramp', amount: val(last), to: val(last) })
        ops.push({ op: 'setRegions', node: p.node, param: p.param, regions } as Op)
        continue
      }
      if (p.literal !== undefined) {
        const k = `${p.node}\u0000${p.param}`
        if (!texts.has(k)) texts.set(k, { node: p.node, param: p.param, values: new Map() })
        texts.get(k)!.values.set(p.literal, knot(0))
      } else if (!tmpl) ops.push({ op: 'setParam', node: p.node, param: p.param, value: knot(0) } as Op)
      else ops.push({ op: 'setRegions', node: p.node, param: p.param, regions: tmpl.layout!.map((r: any, j: number) => ({ ...r, amount: knot(j), ...(r.to !== undefined ? { to: knot(j + 1) } : {}) })) } as Op)
    }
    for (const t of texts.values()) {
      const nd = base.nodes[t.node], e = nd && this.store.registry.get(nd.module)
      const text = String(nd?.params[t.param] ?? (e ? paramSpec(effectiveManifest(e.manifest, nd!), t.param)?.default : '') ?? '')
      ops.push({ op: 'setParam', node: t.node, param: t.param, value: withLiterals(text, t.values) } as Op)
    }
    let next: WorkContent
    try { next = applyOps(base, ops, this.store.registry, 'human').next } catch (e) { return { ok: false, code: 'stale', message: (e as Error).message } }
    if (!measure) return { ok: true, ops, content: next }
    const outs = [...new Set(sws.map(x => x.sw!.output.node))]
    const r = await this.measuredRenderOf(next, outs)
    const goals = sws.map(({ sw }) => {
      const info = sw!.reach!, res = r.nodes[sw!.output.node], port = sw!.output.port || Object.keys(res?.outputs ?? {}).find(k => res!.outputs[k] instanceof Float64Array) || ''
      const v = res?.outputs[port]
      const measured = v instanceof Float64Array ? info.goal.map(([gt]) => featureAt(v, v.length / next.clock.duration_s, gt, info.feature, (vv, rr, a, nn) => pitchAt(vv, rr, a, nn)?.hz ?? null, centroidHz)) : info.goal.map(() => null)
      return { id: sw!.id, measured, distance: goalDistance(info.goal, measured, FEATURE_UNIT[info.feature].miss) }
    })
    return { ok: true, ops, content: next, goals }
  }
  /**
   * Reach a drawn goal (V2-IMPL-121): search values of the work (constant, or as ramps over `over_time` segments)
   * so that an output's value, level, pitch or brightness follows the goal curve. Each try is a render of only what
   * the output depends on, on the measuring engine; nothing in the work changes. The result is kept like a sweep:
   * candidate 0 = the work as it is, candidate 1 = the best found, both listenable (realtime plan) and appliable.
   * Protected values are never searched. `stop` ends it early (the best so far is kept).
   */
  async reach(spec: ReachSpec, by: string, onStep?: (s: ReachStep) => void, stop?: () => boolean): Promise<{ ok: true; sweep: Sweep } | { ok: false; code: string; message: string }> {
    const { head, content } = this.store.current
    const out = content.nodes[spec.output?.node ?? '']
    if (!out) return { ok: false, code: 'unknown-node', message: `no node ${spec.output?.node}` }
    if (!(['value', 'level', 'pitch', 'brightness'] as const).includes(spec.feature)) return { ok: false, code: 'invalid-command', message: 'feature is value, level, pitch or brightness' }
    const d = content.clock.duration_s
    let given = spec.goal ?? []
    if (spec.goal_from) {
      // another output as the goal (a hummed take's pitch for a synth, a sound's level for a motion): measured once
      const gf = spec.goal_from, src = content.nodes[gf.node]
      if (!src) return { ok: false, code: 'unknown-node', message: `no node ${gf.node}` }
      const fsrc = gf.feature ?? spec.feature
      let r: RenderResult
      try { r = await this.measuredRender(content, src.id) } catch (e) { return { ok: false, code: 'render-failed', message: (e as Error).message } }
      const res = r.nodes[src.id], port = gf.port || Object.keys(res?.outputs ?? {}).find(k => res!.outputs[k] instanceof Float64Array) || ''
      const v = res?.outputs[port]
      if (!(v instanceof Float64Array)) return { ok: false, code: 'render-failed', message: res?.error ?? `${src.id} gives no signal` }
      const a = Math.max(0, Number(gf.from_s ?? 0)), b = Math.min(d, Number(gf.to_s ?? d)), off = Number(gf.offset ?? 0)
      given = Array.from({ length: 48 }, (_, i) => a + ((b - a) * (i + 0.5)) / 48).flatMap(t => {
        const f = featureAt(v, v.length / d, t, fsrc, (vv, rr, s0, n) => pitchAt(vv, rr, s0, n)?.hz ?? null, centroidHz)
        return f === null || !Number.isFinite(f) ? [] : [[t, f + off] as [number, number]]
      })
      if (given.length < 2) return { ok: false, code: 'nothing-to-do', message: `${src.id} gives no ${fsrc} to follow (silent, or no pitch)` }
    }
    const goal = given.map(p => [Number(p[0]), Number(p[1])] as [number, number]).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[0] >= 0 && p[0] <= d).slice(0, 64)
    if (goal.length < 2) return { ok: false, code: 'invalid-command', message: 'a goal takes at least 2 points (time in s, value) within the work' }
    const K = Math.max(0, Math.min(6, Math.round(Number(spec.over_time ?? 0))))
    // the values to search: given, or the numeric, unprotected values with a range of every node the output depends on
    // (nearest first: the output itself, then what feeds it, and so on back)
    // the other goals, checked like the first (drawn points within the work)
    const also = (spec.also ?? []).slice(0, 4).map(a => ({ node: content.nodes[a?.output?.node ?? '']?.id, port: a?.output?.port ?? '', feature: a?.feature, goal: (a?.goal ?? []).map(p => [Number(p[0]), Number(p[1])] as [number, number]).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[0] >= 0 && p[0] <= d).slice(0, 64) }))
    for (const a of also) {
      if (!a.node) return { ok: false, code: 'unknown-node', message: 'a goal in also names no node of the work' }
      if (!(['value', 'level', 'pitch', 'brightness'] as const).includes(a.feature)) return { ok: false, code: 'invalid-command', message: 'feature is value, level, pitch or brightness' }
      if (a.goal.length < 2) return { ok: false, code: 'invalid-command', message: `the goal on ${a.node} takes at least 2 points within the work` }
    }
    const deps: string[] = [out.id, ...also.map(a => a.node!).filter((x, i, xs) => x !== out.id && xs.indexOf(x) === i)]
    for (let i = 0; i < deps.length; i++) for (const e of Object.values(content.edges)) if (e.to.node === deps[i] && !deps.includes(e.from.node)) deps.push(e.from.node)
    const wanted = spec.params?.length ? spec.params : deps.flatMap(id => {
      const n = content.nodes[id]!, e = this.store.registry.get(n.module)
      if (!e) return []
      const ps = effectiveManifest(e.manifest, n).parameters
      // the constants written in its laws, motions, shapes and code (V2-IMPL-126) come after its values
      const lits = ps.filter(p => p.type === 'string' && EXPRESSION_PARAMS.has(p.id)).flatMap(p => literalsOf(String(n.params[p.id] ?? p.default ?? '')).map((_, k) => ({ node: id, param: p.id, literal: k })))
      return [...ps.filter(p => p.type === 'number' || p.type === 'integer').map(p => ({ node: id, param: p.id } as { node: string; param: string; literal?: number })), ...lits]
    })
    const params: ReachInfo['params'] = []
    for (const w of wanted) {
      const n = content.nodes[w.node], e = n && this.store.registry.get(n.module)
      const ps = e ? paramSpec(effectiveManifest(e.manifest, n), w.param) : undefined
      if (w.literal !== undefined) {
        // a constant in a law or code: searched from 0 to 4× its size, with its sign kept; one value (text has no ramps)
        if (!n || !ps || ps.type !== 'string' || n.protected.includes(w.param) || n.pinned) continue
        const lit = literalsOf(String(n.params[w.param] ?? ps.default ?? ''))[w.literal]
        if (!lit) continue
        params.push({ node: w.node, param: w.param, literal: w.literal, min: 0, max: 4 * lit.value, from: lit.value, fixed: true })
        continue
      }
      if (!n || !ps || (ps.type !== 'number' && ps.type !== 'integer') || n.protected.includes(w.param) || n.pinned) continue
      const cur = Number(n.params[w.param] ?? ps.default ?? 0)
      // a value with no declared range is searched around where it is: [0, 4×] for a positive one, ±(1 + 4|v|) else
      let min = Number(ps.range?.[0] ?? NaN), max = Number(ps.range?.[1] ?? NaN)
      if (!Number.isFinite(min)) min = cur > 0 ? 0 : cur - (1 + 4 * Math.abs(cur))
      if (!Number.isFinite(max)) max = cur > 0 ? Math.max(1, 4 * cur) : cur + (1 + 4 * Math.abs(cur))
      // a frequency is searched as it is heard: on a log scale, from 1 Hz up (a range from 0 would make it linear)
      if (ps.unit === 'Hz' && min <= 0 && max > 10) min = Math.min(1, max / 1000)
      if (!(max > min) || !Number.isFinite(cur)) continue
      params.push({ node: w.node, param: w.param, min, max, from: Math.min(max, Math.max(min, cur)), ...(ps.update && ps.update !== 'live' ? { fixed: true } : {}) })
    }
    if (!params.length) return { ok: false, code: 'nothing-to-do', message: 'no unprotected value to search (protected and pinned ones are left alone)' }
    let scales = params.map(p => scaleOf(p.min, p.max, p.from))
    // constants of one text (law, code) become one setParam of the text with those constants replaced
    const literalOps = (ops: Op[]): Op[] => {
      const texts = new Map<string, { node: string; param: string; values: Map<number, number> }>()
      const rest: Op[] = []
      for (const op of ops as any[]) {
        if (op.literal === undefined) { rest.push(op); continue }
        const key = `${op.node}\u0000${op.param}`
        if (!texts.has(key)) texts.set(key, { node: op.node, param: op.param, values: new Map() })
        texts.get(key)!.values.set(op.literal, op.value)
      }
      for (const t of texts.values()) {
        const n = content.nodes[t.node]!, e = this.store.registry.get(n.module)!
        const text = String(n.params[t.param] ?? paramSpec(effectiveManifest(e.manifest, n), t.param)?.default ?? '')
        rest.push({ op: 'setParam', node: t.node, param: t.param, value: withLiterals(text, t.values) } as Op)
      }
      return rest
    }
    // a value that only changes on a restart (a phase, a size) takes one value; a live one takes K + 1 knots over time
    const dimsOf = (p: ReachInfo['params'][number]) => (K && !p.fixed ? K + 1 : 1)
    const offsetOf = (i: number) => params.slice(0, i).reduce((a, p) => a + dimsOf(p), 0)
    const opsOf = (x: number[]): Op[] => literalOps(params.flatMap((p, i) => {
      const val = (u: number) => { const v = scales[i]!.from01(u); return Number((Math.round(v * 1e6) / 1e6).toPrecision(8)) }
      const o = offsetOf(i)
      if (p.literal !== undefined) return [{ op: 'setParam', node: p.node, param: p.param, value: val(x[o]!), literal: p.literal } as unknown as Op]
      if (dimsOf(p) === 1) return [{ op: 'setParam', node: p.node, param: p.param, value: val(x[o]!) } as Op]
      const knots = Array.from({ length: K + 1 }, (_, j) => val(x[o + j]!))
      // a value searched on a log scale (a frequency) ramps exponentially, as it is heard; others linearly
      const exp = p.min > 0 && p.max / p.min > 100
      const regions = Array.from({ length: K }, (_, j) => ({ from_s: (d * j) / K, to_s: (d * (j + 1)) / K, mode: 'ramp' as const, amount: knots[j]!, to: knots[j + 1]!, ...(exp ? { curve: 'exp' as const } : {}) }))
      return [{ op: 'setRegions', node: p.node, param: p.param, regions } as Op]
    }))
    const miss = FEATURE_UNIT[spec.feature].miss
    const targets = [{ node: out.id, port: spec.output.port ?? '', feature: spec.feature, goal }, ...also.map(a => ({ node: a.node!, port: a.port, feature: a.feature, goal: a.goal }))]
    // every goal's output measured from one render of what they depend on
    const measureAll = async (c: WorkContent): Promise<(number | null)[][]> => {
      const r = targets.length > 1 ? await this.measuredRenderOf(c, targets.map(t => t.node)) : await this.measuredRender(c, out.id)
      return targets.map(tg => {
        const res = r.nodes[tg.node], port = tg.port || Object.keys(res?.outputs ?? {}).find(k => res!.outputs[k] instanceof Float64Array) || ''
        const v = res?.outputs[port]
        if (!(v instanceof Float64Array)) throw new Error(res?.error ?? `${tg.node} gives no signal`)
        const rate = v.length / d
        return tg.goal.map(([t]) => featureAt(v, rate, t, tg.feature, (vv, rr, a, n) => pitchAt(vv, rr, a, n)?.hz ?? null, centroidHz))
      })
    }
    const each = (ms: (number | null)[][]) => targets.map((tg, i) => goalDistance(tg.goal, ms[i]!, FEATURE_UNIT[tg.feature].miss))
    // one number for the search: each goal's miss relative to where the work was, in the first goal's units
    // (with one goal it is that goal's distance, as before)
    let scale: number[] = targets.map(() => 1)
    const objective = (ms: (number | null)[][]) => { const ds = each(ms); return ds.length === 1 ? ds[0]! : Math.sqrt(ds.reduce((a, x, i) => a + (x * scale[i]!) ** 2, 0) / ds.length) }
    const measure = async (c: WorkContent) => measureAll(c)
    const t0 = Date.now()
    let basesAll: (number | null)[][]
    const tb = Date.now()
    try { basesAll = await measure(content) } catch (e) { return { ok: false, code: 'render-failed', message: (e as Error).message } }
    // a slow render (physics, long pieces): candidates measured side by side on workers (V2-IMPL-134); the same
    // numbers as one by one, in the same order, so the result does not depend on it
    const workers = Date.now() - tb > 80 ? reachWorkers() : 1
    const pool = workers > 1 ? new ReachPool(this.store.dir, workers) : null
    const measureAny = (c: WorkContent): Promise<(number | null)[][]> => pool
      ? pool.measure({ content: c, only: [...this.observedDependencies(c, targets.map(t => t.node))], targets: targets.map(t => ({ node: t.node, port: t.port, feature: t.feature, times: t.goal.map(g => g[0]) })) })
      : measure(c)
    try {
    { const ds = each(basesAll); scale = ds.map((x, i) => ds[0]! > 0 ? Math.max(ds[0]!, 1e-9) / Math.max(x, 0.05 * FEATURE_UNIT[targets[i]!.feature].miss) : 1) }
    let measuredBase = basesAll[0]!
    let baseDistance = objective(basesAll)
    // not told which values: keep those that move the goal at all (each nudged both ways), the 6 that move it most
    let tried = 0
    const probe = new Map<ReachInfo['params'][number], { u: number; dist: number }>()
    if (!spec.params?.length && params.length > 1) {
      params.splice(16 + 8 * also.length)   // (the 16 nearest the output (8 more per other goal) are tried; name others to search them)
      const effect: number[] = []
      // every probe measured (side by side when there are workers), then read in order
      const jobs = params.flatMap(p => { const sc = scaleOf(p.min, p.max, p.from), u = sc.to01(p.from); return [-0.15, 0.15].map(du => { const uu = Math.min(1, Math.max(0, u + du)); return { p, uu, v: sc.from01(uu) } }) })
      const dists = await Promise.all(jobs.map(async j => {
        try { return objective(await measureAny(applyOps(content, literalOps([{ op: 'setParam', node: j.p.node, param: j.p.param, value: j.v, ...(j.p.literal !== undefined ? { literal: j.p.literal } : {}) } as unknown as Op]), this.store.registry, 'human').next)) }
        catch { return null }   // that value does not apply
      }))
      for (const p of params) {
        let move = 0
        jobs.forEach((j, k) => {
          if (j.p !== p) return
          tried++
          const dist = dists[k]
          if (dist === null || dist === undefined) return
          move = Math.max(move, Math.abs(dist - baseDistance))
          // a probe that already comes closer is where the search starts for this value
          if (dist < (probe.get(p)?.dist ?? baseDistance)) probe.set(p, { u: j.uu, dist })
        })
        effect.push(move)
      }
      const keep = params.map((p, i) => ({ p, e: effect[i]! })).filter(x => x.e > 1e-6).sort((a, b) => b.e - a.e).slice(0, Math.min(12, 6 + 3 * also.length)).map(x => x.p)
      if (!keep.length) return { ok: false, code: 'nothing-to-do', message: `no searchable value changes ${spec.feature} of ${out.id} (tried ${params.length})` }
      params.splice(0, params.length, ...keep)
      // the least moving ones go first when the kept ones would make too many dimensions
      while (params.length > 1 && params.reduce((a, p) => a + dimsOf(p), 0) > 24) params.pop()
    }
    const dims = params.reduce((a, p) => a + dimsOf(p), 0)
    if (dims > 24) return { ok: false, code: 'invalid-command', message: `too many dimensions (${dims} > 24): pick fewer values or fewer segments` }
    scales = params.map(p => scaleOf(p.min, p.max, p.from))
    const from = params.flatMap((p, i) => Array.from({ length: dimsOf(p) }, () => Math.min(1, Math.max(0, scales[i]!.to01(p.from)))))
    // a self-check: a hidden random setting of the same values makes the goal (so it is reachable by construction)
    let contrived: ReachInfo['contrived']
    if (spec.contrived) {
      const seed = Number(spec.contrived.seed ?? head.revision + 7), R = rng(seed)
      const hidden = from.map(() => 0.1 + 0.8 * R.u()), ops = opsOf(hidden)
      let ms: (number | null)[][]
      try { ms = await measure(applyOps(content, ops, this.store.registry, 'human').next) } catch (e) { return { ok: false, code: 'render-failed', message: (e as Error).message } }
      targets.forEach((tg, i) => { for (let k = tg.goal.length - 1; k >= 0; k--) { const v = ms[i]![k]; if (v === null || v === undefined || !Number.isFinite(v)) tg.goal.splice(k, 1); else tg.goal[k] = [tg.goal[k]![0], v] } })
      if (targets.some(tg => tg.goal.length < 2)) return { ok: false, code: 'nothing-to-do', message: 'the hidden setting gives no measurable goal (silent, or no pitch)' }
      basesAll = await measure(content)
      { const ds = each(basesAll); scale = ds.map((x, i) => ds[0]! > 0 ? Math.max(ds[0]!, 1e-9) / Math.max(x, 0.05 * FEATURE_UNIT[targets[i]!.feature].miss) : 1) }
      baseDistance = objective(basesAll); measuredBase = basesAll[0]!
      probe.clear()   // the probes measured the drawn goal, not this one
      contrived = { seed, ops }
    }
    let stopped: string | undefined
    const f = async (x: number[]) => {
      try { return objective(await measureAny(applyOps(content, opsOf(x), this.store.registry, 'human').next)) }
      catch { return miss * 2 }
    }
    const fBatch = pool ? (xs: number[][]) => Promise.all(xs.map(f)) : undefined
    // the start: where the work is, moved by every probe that came closer; if those together do worse than the
    // best single probe, from that probe alone (V2-IMPL-124)
    let x0 = from
    if (probe.size) {
      const moved = (ps: ReachInfo['params']) => params.flatMap((p, i) => Array.from({ length: dimsOf(p) }, (_, j) => ps.includes(p) ? probe.get(p)!.u : from[params.slice(0, i).reduce((a, q) => a + dimsOf(q), 0) + j]!))
      const all = moved(params.filter(p => probe.has(p)))
      const top = [...probe.entries()].filter(([p]) => params.includes(p)).sort((a, b) => a[1].dist - b[1].dist)[0]
      if (top) {
        const fAll = await f(all); tried++
        x0 = fAll <= top[1].dist ? all : moved([top[0]])
      }
    }
    // not told how many tries: enough for the dimensions (about 40 + 35 per dimension)
    const cap = 400 + 200 * also.length   // (several goals: more dimensions, more tries)
    const budget = Math.max(10, Math.min(cap, Math.round(Number(spec.budget ?? 40 + 35 * dims))))
    const step = (st: ReachStep) => { onStep?.(st); if (stop?.()) { stopped = 'stopped by the person'; return false } }
    // two wide searches with 35% of the tries each, then a close one around the best with the rest. The population
    // stays CMA-ES's default (V2-IMPL-146); RENAT_REACH_POP / _SPLIT / _SIGMA / _CLOSE / _TWICE=0 for measuring
    const lam0 = 4 + Math.floor(3 * Math.log(x0.length))
    const twice = process.env.RENAT_REACH_TWICE !== '0' && budget >= 300,   // (each run needs enough tries of its own)
      split = Number(process.env.RENAT_REACH_SPLIT) || (twice ? 0.35 : 0.7), sigW = Number(process.env.RENAT_REACH_SIGMA) || 0.25, sigC = Number(process.env.RENAT_REACH_CLOSE) || 0.06
    const wide = await cmaes(f, x0, { budget: Math.max(10, Math.round(budget * split)), seed: spec.seed ?? head.revision, sigma: sigW, target: 0.02, lambda: (Number(process.env.RENAT_REACH_POP) || 1) * lam0, onStep: step, ...(fBatch ? { fBatch } : {}) })
    let res = wide
    // a second wide run from the same start with another seed, the better one kept: fewer searches stuck in a
    // poor basin (contrived goals, V2-IMPL-147: median miss 0.39/1.24/2.21 → 0.30/0.99/1.38 semitones at 10/14/22 dims)
    if (twice && !stopped && wide.f > 0.02) {
      const w2 = await cmaes(f, x0, { budget: Math.max(10, Math.round(budget * split)), seed: (spec.seed ?? head.revision) + 17, sigma: sigW, target: 0.02, onStep: st => step({ ...st, evals: st.evals + wide.evals }), ...(fBatch ? { fBatch } : {}) })
      res = w2.f < wide.f ? { ...w2, evals: wide.evals + w2.evals } : { ...wide, evals: wide.evals + w2.evals }
    }
    if (!stopped && res.f > 0.02 && budget - res.evals >= 8) {
      const close = await cmaes(f, res.x, { budget: budget - res.evals, seed: (spec.seed ?? head.revision) + 1, sigma: sigC, target: 0.02, ...(fBatch ? { fBatch } : {}),
        onStep: st => step({ ...st, evals: st.evals + res.evals }) })
      res = { x: close.f < res.f ? close.x : res.x, f: Math.min(close.f, res.f), evals: res.evals + close.evals, history: [...res.history, ...close.history.map(h => ({ ...h, evals: h.evals + res.evals }))] }
    }
    const bestOps = opsOf(res.x)
    // where the search was stopped by a range, not by the goal: a value (any of its knots) at an end of its range
    const atEdge: NonNullable<ReachInfo['at_edge']> = []
    params.forEach((p, i) => {
      const o = offsetOf(i), us = res.x.slice(o, o + dimsOf(p))
      const end = us.some(u => u <= 0.005) ? 'min' : us.some(u => u >= 0.995) ? 'max' : null
      // (a value taken down to 0 is switched off, a natural end: not reported as a limiting range)
      if (end && !(end === 'min' && p.min === 0)) atEdge.push({ node: p.node, param: p.param, ...(p.literal !== undefined ? { literal: p.literal } : {}), end })
    })
    const bestAll = await measure(applyOps(content, bestOps, this.store.registry, 'human').next).catch(() => targets.map(tg => tg.goal.map(() => null)))
    const measuredBest = bestAll[0]!
    const info: ReachInfo = { feature: spec.feature, unit: FEATURE_UNIT[spec.feature].unit, goal, params, over_time: K, evals: res.evals, seconds: (Date.now() - t0) / 1000,
      base_distance: baseDistance, distance: objective(bestAll), selection_renders: tried, measured_base: measuredBase, measured_best: measuredBest, history: res.history, ...(stopped ? { stopped } : {}), ...(contrived ? { contrived } : {}), ...(atEdge.length && res.f > 0.02 ? { at_edge: atEdge } : {}),
      ...(also.length ? { first: { base_distance: each(basesAll)[0]!, distance: each(bestAll)[0]! }, also: targets.slice(1).map((tg, i) => ({ output: { node: tg.node, port: tg.port }, feature: tg.feature, unit: FEATURE_UNIT[tg.feature].unit, goal: tg.goal,
        base_distance: each(basesAll)[i + 1]!, distance: each(bestAll)[i + 1]!, measured_base: basesAll[i + 1]!, measured_best: bestAll[i + 1]! })) } : {}) }
    const sw: Sweep = { id: `r${head.revision}-${Date.now().toString(36)}`, kind: 'reach', reach: info, base_revision: head.revision, base_hash: head.hash, node: params[0]!.node, param: params[0]!.param, current: params[0]!.from, values: [],
      output: { node: out.id, port: spec.output.port ?? '' }, from_s: 0, to_s: d, by, at: new Date().toISOString(),
      candidates: [{ value: 0, ops: [] }, { value: 1, ops: bestOps }] }
    appendLine(this.sweepLog, sw)
    return { ok: true, sweep: sw }
    } finally { pool?.close() }
  }

  sweeps(): Sweep[] {
    const out: Sweep[] = []
    if (existsSync(this.sweepLog)) readJsonl<Sweep>(this.sweepLog, x => out.push(x))
    return out
  }

  /** Only what the realtime plan needs from batch (see realtimeBatchNodes); not kept as the work's render. */
  renderForRealtime(): Promise<RenderResult> {
    const { content } = this.store.current
    if (this.lastRender?.hash === this.store.current.head.hash) return Promise.resolve(this.lastRender.result)
    return this.engine.render(content, { only: realtimeBatchNodes(content, this.store.registry), urgent: true })
  }

  /**
   * A new rule from a demonstration (V2-IMPL-77): the work's own signals as it renders — the body and hand takes
   * (source body.* / hand.*, or the nodes named) as what the person did, `target` ("node.port") as what should follow —
   * through the learner; the chosen law (and the simpler ones beside it) as Act text that adds a `law` node wired from
   * those takes to `into` ("node.port", or left for the person to connect). Nothing changes until that text is applied
   * like any other (preview, protection, fence, undo).
   */
  async learnRule(target: string, opts: { inputs?: string[]; into?: string; by?: 'human' | 'agent' } = {}): Promise<{ ok: true; ranked: { channel: string; explains: number }[]; best: Candidate; front: Candidate[]; act: string } | { ok: false; code: string; message: string }> {
    // an agent's request ends at the person's interruption: its render and search stop there, and nothing comes back
    // that was made before it (V2-IMPL-77)
    const fence0 = this.fenceN, stopped = () => opts.by === 'agent' && this.fenceN !== fence0
    const c = this.store.current.content, [tn, tp] = target.split('.')
    if (!tn || !c.nodes[tn]) return { ok: false, code: 'unknown-node', message: `no node ${tn}` }
    const takes = (opts.inputs?.length ? opts.inputs : Object.values(c.nodes).filter(n => /^(body|hand)\./.test(String(n.params['source'] ?? ''))).map(n => n.id))
      .filter(id => c.nodes[id] && id !== tn)
    if (!takes.length) return { ok: false, code: 'no-inputs', message: 'no body or hand takes: record a performance first (the camera button)' }
    const r = await this.render()
    if (stopped()) return { ok: false, code: 'interrupted', message: 'the person interrupted: nothing learned' }
    const y = r.nodes[tn]?.outputs[tp ?? 'out']
    if (!(y instanceof Float64Array)) return { ok: false, code: 'no-target', message: `${target} has no signal in the render` }
    const inputs: Record<string, Float64Array> = {}
    for (const id of takes) { const o = r.nodes[id]?.outputs['out']; if (o instanceof Float64Array && o.length === y.length) inputs[id] = o }
    if (!Object.keys(inputs).length) return { ok: false, code: 'no-inputs', message: 'the takes and the target do not run at the same rate (both control-rate: put the target through to_control)' }
    const rate = c.clock.rate_hz
    const runLaw = (law: string, r0: [number, number, number], sv: number[][]) => {
      const k = new Law(); k.init({ law, r0x: r0[0], r0y: r0[1], r0z: r0[2] }, 0, rate, 4096)
      const out: number[] = []
      for (let i0 = 0; i0 < sv.length; i0 += 4096) {
        const n = Math.min(4096, sv.length - i0), ins = [0, 1, 2, 3].map(j => Float64Array.from({ length: n }, (_, i) => sv[i0 + i]![j]!)), a = new Float64Array(n), b = new Float64Array(n)
        k.process(ins, [n, n, n, n], [a, b], n); for (let i = 0; i < n; i++) out.push(a[i]!)
      }
      return out
    }
    // moments (V2-IMPL-81): a target that is mostly 0 with short rises (taps, hits, a key) asks for when, not how much
    const marks = onsets(y), high = y.reduce((a, v) => a + (v > 0.5 ? 1 : 0), 0) / y.length
    if (marks.length >= 3 && high < 0.15) {
      const E = learnEvents({ inputs, marks, rate }, runLaw)
      if (stopped()) return { ok: false, code: 'interrupted', message: 'the person interrupted: nothing learned' }
      let id = 'moment', q = 2
      while (c.nodes[id]) id = `moment_${q++}`
      const e = E.best
      const act = [`${id} = law(law=${JSON.stringify(e.law)}) @control  # learned moment: ${e.family} of ${e.channels.join(', ')}; held-out F1 ${e.heldout.f1.toFixed(2)}`,
        ...e.channels.map((ch, j) => `${ch}.out -> ${id}.s${j + 1}`), ...(opts.into ? [`${id}.out -> ${opts.into}`] : [])].join('\n')
      return { ok: true, ranked: E.ranked.map(r => ({ channel: r.channel, explains: r.separates })), best: e as unknown as Candidate, front: [], act, moment: e } as any
    }
    const L = learn({ inputs, target: y, rate }, (law, r0, sv) => {
      const k = new Law(); k.init({ law, r0x: r0[0], r0y: r0[1], r0z: r0[2] }, 0, rate, 4096)
      const out: number[] = []
      for (let i0 = 0; i0 < sv.length; i0 += 4096) {
        const n = Math.min(4096, sv.length - i0), ins = [0, 1, 2, 3].map(j => Float64Array.from({ length: n }, (_, i) => sv[i0 + i]![j]!)), a = new Float64Array(n), b = new Float64Array(n)
        k.process(ins, [n, n, n, n], [a, b], n); for (let i = 0; i < n; i++) out.push(a[i]!)
      }
      return out
    })
    if (stopped()) return { ok: false, code: 'interrupted', message: 'the person interrupted: nothing learned' }
    let id = 'rule', q = 2
    while (c.nodes[id]) id = `rule_${q++}`
    const b = L.best
    const act = [`${id} = law(law=${JSON.stringify(b.law)}, r0x=${b.r0[0]}) @control  # learned: ${b.family} of ${b.channels.join(', ')}; held-out error ${b.error.toFixed(4)}`,
      ...b.channels.map((ch, j) => `${ch}.out -> ${id}.s${j + 1}`), ...(opts.into ? [`${id}.out -> ${opts.into}`] : [])].join('\n')
    return { ok: true, ranked: L.ranked, best: b, front: L.front, act }
  }

  /** A content that is not the work's (a blend being previewed) rendered whole, after the work's own render. */
  async renderOther(content: WorkContent): Promise<RenderResult> {
    if (this.rendering) await this.rendering.catch(() => undefined)
    return { ...(await this.engine.render(content)), hash: contentHash(content) } as RenderResult
  }
  async render(): Promise<RenderResult> {
    const { head, content } = this.store.current
    if (this.lastRender?.hash === head.hash) return this.lastRender.result
    if (this.rendering) await this.rendering.catch(() => undefined)
    if (this.lastRender?.hash === head.hash) return this.lastRender.result
    const generation = this.assetGeneration
    const task = this.engine.render(content).then(r => ({ ...r, hash: head.hash }))
    this.rendering = task
    try {
      const result = await task
      if (generation === this.assetGeneration && this.store.current.head.hash === head.hash) this.lastRender = { hash: head.hash, result }
      return result
    } finally {
      if (this.rendering === task) this.rendering = null
    }
  }

  /**
   * Freeze a stateful node's state at a timeline position into the work. The next run (and every
   * reopen) restores from it: the part of the process before `at_s` becomes the new starting point.
   */
  async captureState(node: string, at_s: number, origin: string, expected: { revision: number; hash: string }): Promise<CommitResult> {
    const { head, content } = this.store.current
    if (expected.revision !== head.revision || expected.hash !== head.hash) {
      return { ok: false, code: 'stale', message: 'work changed; re-read before capturing', head }
    }
    const n = content.nodes[node]
    if (!n) return { ok: false, code: 'unknown-node', message: `no node ${node}`, head }
    const r = await this.engine.render(content, { capture: { node, at_s } })
    const res = r.nodes[node]
    if (!res?.captured) return { ok: false, code: 'capture-failed', message: res?.error ?? 'module produced no snapshot', head }
    return this.commit({
      commandId: `capture-${randomUUID()}`, expectedRevision: head.revision, expectedHash: head.hash, origin,
      label: `capture ${n.label || node} state at ${res.captured.at_s.toFixed(2)} s`,
      ops: [{ op: 'captureState', node, state: { value: res.captured.value, at_s: res.captured.at_s, module: n.module } }],
    })
  }

  // ---------------------------------------------------------------- capability proposals (LCE)
  private stagingDir(id: string): string {
    return join(this.store.dir, 'staging', id)
  }

  /** Stage → shared-tool validation → Table-runtime conformance. Never touches the work content. */
  async propose(input: ProposalInput): Promise<Proposal> {
    const id = `p-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
    const p: Proposal = {
      id, status: 'validating', intent: String(input.intent ?? '').slice(0, 2000), origin: String(input.origin ?? 'ai:unknown'),
      ...(input.rationale ? { rationale: String(input.rationale).slice(0, 4000) } : {}),
      ...(input.suggest ? { suggest: input.suggest } : {}),
      evidence: {}, created: new Date().toISOString(),
    }
    this.proposals.set(id, p)
    this.saveProposal(p)
    this.emit('proposal', p)
    const t0 = performance.now()
    const dir = this.stagingDir(id)
    try {
      if (!p.origin.startsWith('ai:') && !p.origin.startsWith('human')) throw new Error('origin must be ai:<agent> or human')
      const files = input.files ?? {}
      p.bundle = { files: Object.keys(files).slice(0, 64), ui: 'surface.json' in files, bytes: Object.values(files).reduce((a, t) => a + (typeof t === 'string' ? t.length : 0), 0) }
      if (!files['module.json']) throw new Error('bundle has no module.json')
      if (!files['fixture.json']) throw new Error('bundle has no fixture.json: a generated module must carry its own tests')
      if (Object.keys(files).length > 64) throw new Error('bundle has too many files')
      for (const [path, text] of Object.entries(files)) {
        if (!SAFE_PATH.test(path) || path.includes('..') || normalize(path).startsWith(sep)) throw new Error(`unsafe path ${path}`)
        if (typeof text !== 'string' || text.length > 2_000_000) throw new Error(`file ${path} too large or not text`)
        mkdirSync(join(dir, path, '..'), { recursive: true })
        writeFileSync(join(dir, path), text)
      }
      const shared = validateWithSharedTool(dir)
      if (!shared.ok) throw new Error(shared.error)
      p.evidence.shared_tool = 'schema+hash ok'
      const man = verifyStored(dir)
      if (man.source.runtime !== 'python3') throw new Error(`runtime ${man.source.runtime} not executable by this Table build`)
      // its own dependencies, resolved now (wheels only, licences read) — never while a work plays
      const deps = await resolveDeps(man)
      if (!deps.ok) throw new Error(`${deps.code}: ${deps.message}`)
      if (deps.packages.length) p.evidence.dependencies = { packages: deps.packages, seconds: deps.seconds, cached: deps.cached, bytes: deps.bytes }
      const r = man.resources
      if (r.wall_s > LIMITS.wall_s || r.cpu_s > LIMITS.cpu_s || r.mem_mb > LIMITS.mem_mb) {
        throw new Error(`module asks for more than Table's limits (wall ${LIMITS.wall_s} s, cpu ${LIMITS.cpu_s} s, ${LIMITS.mem_mb} MB)`)
      }
      if (man.permissions.network || man.permissions.subprocess || man.permissions.devices.length) {
        throw new Error('module asks for network/subprocess/device permissions: needs a separate human approval record')
      }
      p.manifest = man
      p.module = { id: man.module.id, version: man.module.version, hash: man.module.hash, runtime: man.source.runtime, trust: man.rights.trust, ...(man.module.title ? { title: man.module.title } : {}) }
      const rep = await tableConformance(dir)
      if (p.status !== 'validating') return p // a decision made during validation wins
      p.evidence.conformance = rep
      p.evidence.isolation = [...new Set(rep.cases.map(c => c.isolation))].join(',')
      if (!rep.passed) throw new Error(`module failed its own fixture: ${rep.cases.flatMap(c => c.fails).slice(0, 3).join('; ') || rep.load_error}`)
      p.preview = nodeSurface(man, { id: 'preview', module: man.module.hash, label: man.module.title ?? man.module.id, params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } })
      p.status = 'validated'
    } catch (e) {
      if (p.status !== 'validating') return p
      p.status = 'rejected'
      p.error = (e as Error).message
      rmSync(dir, { recursive: true, force: true })
    }
    p.evidence.validate_ms = Math.round(performance.now() - t0)
    this.saveProposal(p)
    this.emit('proposal', p)
    return p
  }

  /** The ops that put a validated proposal into the work (its module pinned, its node added or put in place, its connections and surface). */
  private proposalOps(p: Proposal, entry: ModuleEntry, overrides: { nodeId?: string; connect?: boolean; surface?: boolean; params?: Record<string, ParamValue> }): { ops: Op[]; nodeId: string } {
    const hash = entry.manifest.module.hash
    const content = this.store.current.content
    const s = p.suggest ?? {}
    const ops: Op[] = []
    if (!content.modules[hash]) {
      const m = entry.manifest
      ops.push({ op: 'pinModule', pin: { id: m.module.id, version: m.module.version, hash, runtime: m.source.runtime } })
    }
    let nodeId: string
    if (s.replace !== undefined) {
      if (!Object.hasOwn(content.nodes, s.replace)) throw new OpError('unknown-node', 'the replacement target is no longer in the work')
      nodeId = s.replace
      const keep = Object.fromEntries(Object.entries(content.nodes[nodeId]!.params).filter(([k]) => entry.manifest.parameters.some(x => x.id === k)))
      ops.push({ op: 'replaceModule', node: nodeId, to: hash, params: { ...keep, ...(s.node?.params ?? {}), ...(overrides.params ?? {}) } })
    } else {
      const base = (overrides.nodeId ?? s.node?.id ?? entry.manifest.module.id.split('.').at(-1) ?? 'node').replace(/[^A-Za-z0-9_-]/g, '_')
      nodeId = /^[A-Za-z]/.test(base) ? base : `n_${base}`
      let k = 2
      while (content.nodes[nodeId]) nodeId = `${base}_${k++}`
      const node: NodeDoc = {
        id: nodeId, module: hash, label: s.node?.label ?? entry.manifest.module.title ?? nodeId,
        params: { ...(s.node?.params ?? {}), ...(overrides.params ?? {}) }, seed: 0, protected: [], state: null, at: s.node?.at ?? { x: 80, y: 80 },
      }
      ops.push({ op: 'addNode', node })
    }
    if (overrides.connect !== false) {
      for (const [i, c] of (s.connect ?? []).entries()) {
        const map = (x: { node: string; port: string }) => ({ node: x.node === '$new' ? nodeId : x.node, port: x.port })
        const to = map(c.to)
        for (const [eid, e] of Object.entries(content.edges)) {
          if (e.to.node === to.node && e.to.port === to.port) ops.push({ op: 'disconnect', id: eid })
        }
        const edge: EdgeDoc = { id: `e_${nodeId}_${i}_${Date.now().toString(36)}`, from: map(c.from), to }
        ops.push({ op: 'connect', edge })
      }
    }
    if (overrides.surface !== false && s.surface) {
      const surf = JSON.parse(JSON.stringify(s.surface).replaceAll('"$new"', JSON.stringify(nodeId)))
      ops.push({ op: 'putSurface', surface: { ...surf, origin: p.origin } })
    }
    return { ops, nodeId }
  }

  /**
   * Apply a validated proposal as ONE undoable transaction: admit (copy into the work's module store),
   * pin, add or replace a node, make the suggested connections and surface. Requires an explicit
   * decision (`by`), recorded in the history label.
   */
  apply(id: string, by: string, expected: { revision: number; hash: string }, overrides: { nodeId?: string; connect?: boolean; surface?: boolean } = {}): CommitResult & { node?: string } {
    const p = this.proposals.get(id)
    const head = this.store.current.head
    if (!p || p.status !== 'validated' || !p.manifest) return { ok: false, code: 'not-applicable', message: 'proposal is not validated', head }
    if (head.revision !== expected.revision || head.hash !== expected.hash) {
      return { ok: false, code: 'stale', message: 'work changed; re-read before approving', head }
    }
    // An approval must not install an unused module when the edit would be refused.
    // The real store still validates and commits the ordinary typed transaction.
    let ops: Op[], nodeId: string
    try {
      const dir = this.stagingDir(id), hash = p.manifest.module.hash
      const { registry, entry } = this.store.registry.forProposal(dir, hash)
      const plan = this.proposalOps(p, entry, overrides)
      ops = plan.ops
      nodeId = plan.nodeId
      const preview = applyOps(this.store.current.content, ops, registry, p.origin)
      const issue = validate(preview.next, registry).errors[0]
      if (issue) return { ok: false, code: issue.code, message: issue.message, head }
      this.store.registry.admit(dir, hash)
    } catch (e) {
      return { ok: false, code: e instanceof OpError ? e.code : 'invalid-module', message: (e as Error).message, head }
    }
    // a human approval acting now: a conflict means the approver re-reads, not a new candidate
    const r = this.store.commit({
      commandId: `apply-${id}`, expectedRevision: expected.revision, expectedHash: expected.hash, origin: p.origin,
      label: `${p.module?.title ?? p.module?.id}: ${p.intent.slice(0, 60)} (approved by ${by})`, ops,
    })
    if (r.ok && !r.reused) this.emit('change', { head: r.head, origin: p.origin, label: 'apply proposal', changed: r.changed })
    if (r.ok) {
      p.status = 'applied'
      p.appliedAt = { revision: r.head.revision, node: nodeId, at: new Date().toISOString() }
      this.saveProposal(p)
      this.emit('proposal', p)
      this.releaseStaging(p)
    }
    return { ...r, node: nodeId }
  }

  // An approval or rejection may arrive while several trials are reading.
  // Keep those files only for the lifetime of the readers. No trial can pin them.
  private trialReaders = new Map<string, number>()
  private releaseStaging(p: Proposal): void {
    if (!this.trialReaders.has(p.id) && (p.status === 'applied' || p.status === 'rejected')) {
      rmSync(this.stagingDir(p.id), { recursive: true, force: true })
    }
  }
  private beginTrial(p: Proposal) {
    const { registry, entry } = this.store.registry.forProposal(this.stagingDir(p.id), p.manifest!.module.hash)
    const engine = this.makeEngine(registry)
    this.trialReaders.set(p.id, (this.trialReaders.get(p.id) ?? 0) + 1)
    const done = () => {
      engine.dispose()
      const left = this.trialReaders.get(p.id)! - 1
      if (left > 0) this.trialReaders.set(p.id, left)
      else { this.trialReaders.delete(p.id); this.releaseStaging(p) }
    }
    return { registry, entry, engine, done }
  }

  /**
   * Listen to a validated proposal (with `params` for its node) before applying it: the realtime plan of the
   * work with the proposal put in a copy. Its module is used where it is staged and dropped again; the work,
   * the module store and the proposal are unchanged.
   */
  async proposalRealtimePlan(id: string, params?: Record<string, ParamValue>): Promise<RtPlan | { error: string } | null> {
    const p = this.proposals.get(id)
    if (!p || p.status !== 'validated' || !p.manifest) return null
    let finish: (() => void) | undefined
    try {
      const { registry: reg, entry, engine, done } = this.beginTrial(p)
      finish = done
      const { content } = this.store.current
      const o = this.proposalOps(p, entry, { params, surface: false })
      const unprotect: Op[] = Object.entries(content.nodes).filter(([, n]) => n.protected.length).map(([nid]) => ({ op: 'setProtected', node: nid, params: [] }) as Op)
      const next = applyOps(content, [...unprotect, ...o.ops], reg, 'human').next
      const render = await engine.render(next, { only: realtimeBatchNodes(next, reg), urgent: true })
      const proposed = render.nodes[o.nodeId]
      if (proposed && (proposed.stale || proposed.status === 'failed' || proposed.status === 'blocked')) {
        return { error: proposed.error ?? 'proposal output unavailable' }
      }
      return buildRtPlan(next, reg, render, true)
    } catch (e) { return { error: (e as Error).message } }
    finally { finish?.() }
  }

  /**
   * Try a validated proposal without applying it: the work with the proposal put in (as `apply` would: its node,
   * connections; `params` for the node may differ, to try values) rendered and measured against the work as it
   * is — the speaker's loudness, level, brightness and pitch, and every output of the new node. RENAT AI's
   * invent → run → observe → revise loop runs on this before a person is asked; nothing in the work changes and
   * the module is not admitted (it is used where it is staged, then dropped from memory).
   */
  async trialProposal(id: string, opts: { params?: Record<string, ParamValue>; connect?: boolean } = {}) {
    const p = this.proposals.get(id)
    if (!p || p.status !== 'validated' || !p.manifest) return { ok: false as const, code: 'not-applicable', message: 'proposal is not validated' }
    p.trials = { count: (p.trials?.count ?? 0) + 1, first_at: p.trials?.first_at ?? new Date().toISOString() }
    this.saveProposal(p)
    let finish: (() => void) | undefined
    try {
      const { registry: reg, entry, engine, done } = this.beginTrial(p)
      finish = done
      const { content } = this.store.current
      let next: WorkContent, nodeId: string
      try {
        const o = this.proposalOps(p, entry, { connect: opts.connect, params: opts.params, surface: false })
        nodeId = o.nodeId
        // an effect (audio in and out) is heard *in place* in the copy: what went from its source to a speaker now goes
        // through it (V2-IMPL-96: the room could be measured but not heard while the speaker's input was taken)
        const audioIn = p.manifest.ports.find(q => q.direction === 'in' && q.time_domain === 'audio')
        const audioOut = p.manifest.ports.find(q => q.direction === 'out' && q.time_domain === 'audio')
        const src = o.ops.find((op: any) => op.op === 'connect' && op.edge?.to?.node === nodeId && op.edge?.to?.port === audioIn?.id) as any
        if (opts.connect && audioIn && audioOut && src) {
          for (const e of Object.values(content.edges)) {
            const to = content.nodes[e.to.node]
            if (e.from.node === src.edge.from.node && e.from.port === src.edge.from.port && to && reg.get(to.module)?.manifest.module.id === 'renat.prim.audio_out')
              o.ops.push({ op: 'disconnect', id: e.id } as Op, { op: 'connect', edge: { id: `${e.id}__try`, from: { node: nodeId, port: audioOut.id }, to: e.to } } as Op)
          }
        }
        // trying is not applying: the copy may go where the person's protections would stop an agent's command
        const unprotect: Op[] = Object.entries(content.nodes).filter(([, n]) => n.protected.length).map(([nid]) => ({ op: 'setProtected', node: nid, params: [] }) as Op)
        next = applyOps(content, [...unprotect, ...o.ops], reg, 'human').next
      } catch (e) { return { ok: false as const, code: 'invalid-op', message: (e as Error).message } }
      const d = content.clock.duration_s
      const speaker = async (c: WorkContent, r: RenderResult) => {
        const rate = domainRate(c.clock, 'audio'), n = Math.round(rate * d), L = new Float64Array(n), R = new Float64Array(n)
        let any = false
        for (const [nid, node] of Object.entries(c.nodes)) {
          if (reg.get(node.module)?.manifest.module.id !== 'renat.prim.audio_out') continue
          const l = r.nodes[nid]?.outputs['out_left'], rr = r.nodes[nid]?.outputs['out_right']
          if (l instanceof Float64Array) { any = true; for (let i = 0; i < Math.min(n, l.length); i++) L[i]! += l[i]! }
          if (rr instanceof Float64Array) for (let i = 0; i < Math.min(n, rr.length); i++) R[i]! += rr[i]!
        }
        if (!any) return null
        const f = signalFeatures(L, rate, 0, n, true)
        return { ...measureLoudness(L, R, rate), rms_db: Number.isFinite(f.rms_db) ? f.rms_db : null, pitch_hz: f.pitch_hz, crossings_hz: f.crossings_hz }
      }
      const rNow = await this.render(), rTry = await engine.render(next)
      this.checkMeasuredRender(rNow, this.audioDependencies(content))
      this.checkMeasuredRender(rTry, this.audioDependencies(next, reg))
      this.checkMeasuredRender(rTry, this.observedDependencies(next, [nodeId], reg))
      const proposed = rTry.nodes[nodeId]
      if (!proposed || proposed.stale || !['ok', 'cached'].includes(proposed.status)) {
        return { ok: false as const, code: 'render-failed', message: proposed?.error ?? 'proposal output unavailable' }
      }
      const outs: Record<string, unknown> = {}
      for (const [port, v] of Object.entries(rTry.nodes[nodeId]?.outputs ?? {})) {
        if (v instanceof Float64Array) { const f = signalFeatures(v, v.length / d, 0, v.length, true); outs[port] = { ...f, rms_db: Number.isFinite(f.rms_db) ? f.rms_db : null } }
        else if (v && typeof v === 'object' && Array.isArray((v as any).vertices)) outs[port] = { mesh: meshFeatures(v as any) }
      }
      return { ok: true as const, node: nodeId, error: rTry.nodes[nodeId]?.error ?? null, outputs: outs, speaker: { now: await speaker(content, rNow), with_proposal: await speaker(next, rTry) } }
    } catch (e) { return { ok: false as const, code: 'render-failed', message: (e as Error).message } }
    finally { finish?.() }
  }

  reject(id: string): boolean {
    const p = this.proposals.get(id)
    if (!p || p.status === 'applied') return false
    p.status = 'rejected'
    p.error = p.error ?? 'declined'
    this.releaseStaging(p)
    this.saveProposal(p)
    this.emit('proposal', p)
    return true
  }
}
