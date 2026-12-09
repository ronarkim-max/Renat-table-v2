/**
 * Build the realtime plan for the current work: every native signal node becomes a kernel in RtGraph;
 * every other node (python worker, geometry) contributes its last rendered outputs as pre-rendered
 * buffers. Audio reaches the device only through `audio_out` nodes.
 */
import { domainRate, effectiveManifest, nodeDomain, nodeParams, paramBreaks } from './contract.ts'
import { topoOrder, type RenderResult } from './engine.ts'
import type { Registry } from './registry.ts'
import type { RtPlan } from './rtgraph.ts'
import type { WorkContent } from './types.ts'

/**
 * What the realtime plan needs rendered in batch: the nodes the audio thread does not run (python
 * modules, geometry) and everything upstream of them. A change elsewhere needs no batch render before
 * the sound can follow it.
 */
export function realtimeBatchNodes(c: WorkContent, reg: Registry): Set<string> {
  const need = new Set<string>()
  for (const [id, n] of Object.entries(c.nodes)) {
    const e = reg.get(n.module)
    if (!e) continue
    const man = effectiveManifest(e.manifest, n), d = nodeDomain(man)
    const signal = man.ports.every(p => p.type === 'signal' && p.time_domain !== 'static')
    if (!(e.kind === 'native' && signal && (d === 'audio' || d === 'control'))) need.add(id)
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
  for (const id of topoOrder(c)) {
    const n = c.nodes[id]!
    const e = reg.get(n.module)
    if (!e) continue
    const man = effectiveManifest(e.manifest, n)
    const d = nodeDomain(man)
    const kernel = e.kind === 'native' ? (e.kernelKey ?? e.manifest.source.entrypoint.replace(/^native:/, '')) : ''
    const signal = man.ports.every(p => p.type === 'signal' && p.time_domain !== 'static')
    if (e.kind === 'native' && signal && (d === 'audio' || d === 'control')) {
      native.add(id)
      plan.nodes.push({ id, kernel, params: nodeParams(man, n), seed: n.seed, state: n.state?.value ?? null, domain: d,
        ins: man.ports.filter(p => p.direction === 'in').map(p => p.id), outs: man.ports.filter(p => p.direction === 'out').map(p => p.id),
        ...(n.regions ? { breaks: paramBreaks(man, n, domainRate(c.clock, d), Math.round(c.clock.duration_s * domainRate(c.clock, d)), c.clock.rate_hz) } : {}),
        live: man.parameters.filter(p => p.update === 'live' && !n.regions?.[p.id]).map(p => p.id) })
      if (e.manifest.module.id === 'renat.prim.audio_out') {
        plan.outputs.push({ node: id, port: 'out_left', channel: 0, gain: 1 }, { node: id, port: 'out_right', channel: 1, gain: 1 })
      }
    }
  }
  for (const e of Object.values(c.edges)) {
    if (!native.has(e.to.node)) continue
    plan.edges.push({ from: e.from.node, fromPort: e.from.port, to: e.to.node, toPort: e.to.port, delay: e.delay ?? 0 })
    if (!native.has(e.from.node)) {
      const out = rendered?.nodes[e.from.node]?.outputs[e.from.port]
      const src = c.nodes[e.from.node]!, m = reg.get(src.module)
      const dom = m ? nodeDomain(effectiveManifest(m.manifest, src)) : 'control'
      if (out instanceof Float64Array && (dom === 'audio' || dom === 'control')) plan.externals.push({ node: e.from.node, port: e.from.port, domain: dom, data: out })
    }
  }
  // live view inputs: what a mesh_view node is connected to, read by the workspace every frame
  plan.taps = []
  for (const n of Object.values(c.nodes)) {
    const e = reg.get(n.module)
    if (!e || e.manifest.module.id !== 'renat.prim.mesh_view') continue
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
  return plan
}
