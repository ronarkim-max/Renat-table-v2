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
import { resolveParams } from './contract.ts'
import { canonical } from './jcs.ts'
import type { Instance } from './primitives.ts'
import { PythonWorker, WorkerError } from './python-worker.ts'
import type { Registry } from './registry.ts'
import type { Manifest, NodeDoc, WorkContent } from './types.ts'

export type NodeStatus = 'ok' | 'cached' | 'failed' | 'blocked'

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
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export function topoOrder(c: WorkContent): string[] {
  const indeg = new Map<string, number>(Object.keys(c.nodes).map(k => [k, 0]))
  const out = new Map<string, string[]>()
  for (const e of Object.values(c.edges)) {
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
  if (order.length !== indeg.size) throw new Error('cycle in graph')
  return order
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

  constructor(registry: Registry) {
    this.registry = registry
  }

  private nodeKey(c: WorkContent, n: NodeDoc, upstream: Record<string, string>): string {
    return sha(canonical({ m: n.module, p: n.params, s: n.seed, st: n.state, clk: c.clock, up: upstream }))
  }

  private queue: Promise<unknown> = Promise.resolve()

  /** Renders are serialized: workers are stateful, two runs must never interleave their ops. */
  render(c: WorkContent, opts: RenderOptions = {}): Promise<RenderResult> {
    const run = this.queue.then(() => this.renderNow(c, opts))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async renderNow(c: WorkContent, opts: RenderOptions): Promise<RenderResult> {
    const t0 = performance.now()
    const order = topoOrder(c)
    const n = Math.round(c.clock.rate_hz * c.clock.duration_s)
    const nodes: Record<string, NodeResult> = {}
    for (const id of order) {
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
        inputs[e.to.port] = r.outputs[e.from.port]
        upstream[e.to.port] = `${r.key}:${e.from.port}`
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
      try {
        const run = entry.kind === 'native'
          ? this.runNative(entry.create!(), entry.manifest, node, inputs, c.clock.rate_hz, n, wantCapture)
          : await this.runPython(id, entry.dir!, entry.manifest, node, inputs, c.clock.rate_hz, n, wantCapture)
        const res: NodeResult = {
          status: 'ok', outputs: checkOutputs(entry.manifest, run.outputs, n), stale: upstreamStale,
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
    return { hash: '', clock: { ...c.clock, n }, order, nodes, ms: performance.now() - t0 }
  }

  private runNative(inst: Instance, man: Manifest, node: NodeDoc, inputs: Record<string, unknown>, rate: number, n: number, capture?: { at_s: number }) {
    inst.init(resolveParams(man, node.params), node.seed)
    if (node.state) {
      if (!inst.restore) throw new Error('module cannot restore captured state')
      inst.restore(structuredClone(node.state.value))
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
    return { outputs: inst.step(ins, n, rate), isolation: 'in-process' }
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
    await must({ op: 'init', params: resolveParams(man, node.params), seed: node.seed })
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
