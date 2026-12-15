/**
 * Build the realtime plan for the current work: every native signal node becomes a kernel in RtGraph;
 * every other node (python worker, geometry) contributes its last rendered outputs as pre-rendered
 * buffers. Audio reaches the device only through `audio_out` nodes.
 */
import { FAUST, FAUST_ERRORS, faustKey } from './kernels.ts'
import { domainRate, effectiveManifest, nodeDomain, nodeParams, paramBreaks } from './contract.ts'
import { latencyAlign } from './latency.ts'
import { topoOrder, type RenderResult } from './engine.ts'
import type { Registry } from './registry.ts'
import type { RtPlan } from './rtgraph.ts'
import type { Manifest, NodeDoc, WorkContent } from './types.ts'

/**
 * What the realtime plan needs rendered in batch: the nodes the audio thread does not run (python
 * modules, geometry) and everything upstream of them. A change elsewhere needs no batch render before
 * the sound can follow it.
 */
/** Runs inside the audio thread: a native signal kernel at audio/control rate. A recorded take (signal.asset)
 *  does not: its data is read on the host and reaches the thread as an external, like any batch output. */
function runsLive(kind: string, man: Manifest, signal: boolean, d: string): boolean {
  return kind === 'native' && signal && (d === 'audio' || d === 'control') && !man.capabilities.includes('signal.asset')
}

export function realtimeBatchNodes(c: WorkContent, reg: Registry): Set<string> {
  const need = new Set<string>()
  for (const [id, n] of Object.entries(c.nodes)) {
    const e = reg.get(n.module)
    if (!e) continue
    const man = effectiveManifest(e.manifest, n), d = nodeDomain(man)
    const signal = man.ports.every(p => p.type === 'signal' && p.time_domain !== 'static')
    if (!runsLive(e.kind, man, signal, d)) need.add(id)
  }
  const stack = [...need]
  while (stack.length) {
    const id = stack.pop()!
    for (const e of Object.values(c.edges)) if (e.to.node === id && !need.has(e.from.node)) { need.add(e.from.node); stack.push(e.from.node) }
  }
  return need
}

export function buildRtPlan(c: WorkContent, reg: Registry, rendered: RenderResult | null, loop = true): RtPlan {
  const plan: RtPlan = { audio_hz: domainRate(c.clock, 'audio'), control_hz: c.clock.rate_hz, duration_s: c.clock.duration_s, loop, nodes: [], edges: [], externals: [], outputs: [] }
  const native = new Set<string>()
  const problems: { node: string; message: string }[] = []
  for (const id of topoOrder(c)) {
    const n = c.nodes[id]!
    const e = reg.get(n.module)
    if (!e) { problems.push({ node: id, message: 'its module is missing from this Table' }); continue }
    const man = effectiveManifest(e.manifest, n)
    const d = nodeDomain(man)
    const kernel = e.kind === 'native' ? (e.kernelKey ?? e.manifest.source.entrypoint.replace(/^native:/, '')) : ''
    const signal = man.ports.every(p => p.type === 'signal' && p.time_domain !== 'static')
    if (runsLive(e.kind, man, signal, d)) {
      native.add(id)
      plan.nodes.push({ id, kernel, params: nodeParams(man, n), seed: n.seed, state: n.state?.value ?? null, domain: d as 'audio' | 'control',
        ins: man.ports.filter(p => p.direction === 'in').map(p => p.id), outs: man.ports.filter(p => p.direction === 'out').map(p => p.id),
        ...(n.regions ? { breaks: paramBreaks(man, n, domainRate(c.clock, d), Math.round(c.clock.duration_s * domainRate(c.clock, d)), c.clock.rate_hz) } : {}),
        live: man.parameters.filter(p => p.update === 'live' && !n.regions?.[p.id]).map(p => p.id) })
      if (e.manifest.module.id === 'renat.prim.faust') {
        const key = faustKey(String(nodeParams(man, n)['code'] ?? '')), f = FAUST.get(key)
        if (f) {
          (plan.faust ??= {})[key] = { bytes: Array.from(f.bytes), meta: f.meta }
          // a node has two inputs and two outputs: more in the program would be dropped without a word
          if (f.meta.outputs > 2 || f.meta.inputs > 2) problems.push({ node: id, message: `its Faust program has ${f.meta.inputs} inputs and ${f.meta.outputs} outputs; a faust node takes two of each (the rest are not heard)` })
        }
        if (!f) problems.push({ node: id, message: FAUST_ERRORS.get(key) ? `its Faust program does not compile: ${FAUST_ERRORS.get(key)!.split('\n')[0]}` : 'its Faust program is not compiled' })
      }
      if (e.manifest.module.id === 'renat.prim.audio_out') {
        plan.outputs.push({ node: id, port: 'out_left', channel: 0, gain: 1 }, { node: id, port: 'out_right', channel: 1, gain: 1 })
      }
    }
  }
  // latency compensation (V2-IMPL-60): the same alignment as the batch render, carried as the edge's delay
  const { align } = latencyAlign(c, reg, topoOrder(c))
  for (const e of Object.values(c.edges)) {
    if (!native.has(e.to.node)) continue
    plan.edges.push({ from: e.from.node, fromPort: e.from.port, to: e.to.node, toPort: e.to.port, delay: (e.delay ?? 0) + (align.get(e.id) ?? 0) })
    if (!native.has(e.from.node)) {
      const out = rendered?.nodes[e.from.node]?.outputs[e.from.port]
      const src = c.nodes[e.from.node]!, m = reg.get(src.module)
      const dom = m ? nodeDomain(effectiveManifest(m.manifest, src)) : 'control'
      if (out instanceof Float64Array && (dom === 'audio' || dom === 'control')) plan.externals.push({ node: e.from.node, port: e.from.port, domain: dom, data: out })
      else if (rendered && m) {
        // the part feeding this input did not give its signal: the input would be silent without a word
        const r = rendered.nodes[e.from.node]
        const why = !r ? 'was not rendered' : r.status === 'failed' ? `failed: ${String(r.error ?? '').split('\n')[0]}` : r.status === 'blocked' ? String(r.error ?? 'is blocked') : `gives no signal on ${e.from.port}`
        if (!problems.some(x => x.node === e.from.node)) problems.push({ node: e.from.node, message: `${e.from.node} ${why} (so ${e.to.node}.${e.to.port} hears nothing)` })
      }
    }
  }
  // a recorded take is always audible on its own (listen), even before it is wired to anything
  for (const n of Object.values(c.nodes)) {
    const m = reg.get(n.module)
    if (!m || native.has(n.id) || !m.manifest.capabilities.includes('signal.asset')) continue
    const man = effectiveManifest(m.manifest, n)
    if (nodeDomain(man) !== 'audio') continue
    for (const p of man.ports) {
      const out = rendered?.nodes[n.id]?.outputs[p.id]
      if (p.direction === 'out' && out instanceof Float64Array && !plan.externals.some(x => x.node === n.id && x.port === p.id)) plan.externals.push({ node: n.id, port: p.id, domain: 'audio', data: out })
    }
  }
  // takes marked live: the live input replaces their recording while one is given (take 0.1.2 `live`); a control
  // take (a body channel, 0.1.3) is played from what the workspace sends instead (rtgraph: sensor ring)
  // (time ranges on its `live` and `gain` hold while playing too: where `live` is below 0.5 it plays its recording)
  const ar = domainRate(c.clock, 'audio'), nAudio = Math.round(c.clock.duration_s * ar)
  const takeBreaks = (n: NodeDoc) => paramBreaks(effectiveManifest(reg.get(n.module)!.manifest, n), n, ar, nAudio, c.clock.rate_hz)
  const live = Object.values(c.nodes).filter(n => {
    const m = reg.get(n.module)
    if (m?.manifest.module.id !== 'renat.prim.take') return false
    return Number(nodeParams(effectiveManifest(m.manifest, n), n)['live'] ?? 0) >= 0.5 || takeBreaks(n).some(b => b.param === 'live' && b.values.some(v => v >= 0.5))
  })
  if (live.length) plan.live_inputs = live.map(n => {
    const b = takeBreaks(n), on = b.find(x => x.param === 'live'), gain = b.find(x => x.param === 'gain')
    const sched = { ...(on ? { on: { at: on.at, values: on.values } } : {}), ...(gain ? { gain: { at: gain.at, values: gain.values } } : {}) }
    return { node: n.id, port: 'out', gain: Number(nodeParams(effectiveManifest(reg.get(n.module)!.manifest, n), n)['gain'] ?? 1), ...(on || gain ? { sched } : {}) }
  })
  // live view inputs: what a mesh_view node is connected to, read by the workspace every frame
  plan.taps = []
  for (const n of Object.values(c.nodes)) {
    const e = reg.get(n.module)
    // a view, and a motion without a view (its s1..s4 are read live when the audience moves it)
    if (!e || (e.manifest.module.id !== 'renat.prim.mesh_view' && !e.manifest.capabilities.includes('motion.collisions'))) continue
    for (const ed of Object.values(c.edges)) {
      if (ed.to.node !== n.id || ed.to.port === 'mesh') continue
      const src = c.nodes[ed.from.node], m = src ? reg.get(src.module) : undefined
      const dom = m ? nodeDomain(effectiveManifest(m.manifest, src!)) : 'control'
      if (dom !== 'audio' && dom !== 'control') continue
      if (native.has(ed.from.node)) plan.taps.push({ view: n.id, input: ed.to.port, node: ed.from.node, port: ed.from.port, domain: dom })
      else {
        const out = rendered?.nodes[ed.from.node]?.outputs[ed.from.port]
        if (!(out instanceof Float64Array)) continue
        if (!plan.externals.some(x => x.node === ed.from.node && x.port === ed.from.port)) plan.externals.push({ node: ed.from.node, port: ed.from.port, domain: dom, data: out })
        plan.taps.push({ view: n.id, input: ed.to.port, node: ed.from.node, port: ed.from.port, domain: dom, ext: true })
      }
    }
  }
  // motions the audience moves: a motion whose s1..s4 come (through any nodes) from a take marked live, and whose
  // collisions or centre the realtime graph reads. While the live input is on, the workspace steps them on the
  // host as the signals come and sends the answers in place of the rendered ones (RtGraph.pushLiveExt).
  if (live.length) {
    // every node downstream of a live take (forward from the takes, through feedback loops too)
    const fromLive = new Set(live.map(n => n.id)), queue = [...fromLive]
    while (queue.length) { const id = queue.pop()!; for (const e of Object.values(c.edges)) if (e.from.node === id && !fromLive.has(e.to.node)) { fromLive.add(e.to.node); queue.push(e.to.node) } }
    const reaches = (id: string) => fromLive.has(id)
    for (const n of Object.values(c.nodes)) {
      const e = reg.get(n.module)
      if (!e || !e.manifest.capabilities.includes('motion.collisions')) continue
      const sIn = Object.values(c.edges).filter(x => x.to.node === n.id && /^s[1-4]$/.test(x.to.port))
      if (!sIn.some(x => reaches(x.from.node))) continue
      const outs = plan.externals.filter(x => x.node === n.id && x.domain === 'control').map(x => x.port).filter(p => /^(hits|impact|centre_[xyz]|struck)$/.test(p))
      if (!outs.length) continue
      const hz = Math.max(1, Math.round(Number(nodeParams(effectiveManifest(e.manifest, n), n)['motion_hz'] ?? 60)))
      ;(plan.live_motion ??= []).push({ node: n.id, hz, outs })
    }
  }
  if (problems.length) plan.problems = problems
  return plan
}
