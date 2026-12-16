/**
 * Latency compensation (V2-IMPL-60), derived execution: the work is not changed. Some kernels answer late — a spectral
 * field by its frame (`size` samples), the Mutable Instruments voices by their 24-sample block. Where paths of
 * different lateness meet (a sum, a stereo pair, a speaker's two sides, a modulation beside the sound it shapes), the
 * earlier paths are delayed to the latest one, as a mixing desk's delay compensation does: every node hears its
 * inputs as one moment. Only audio-rate edges, and never an edge inside a feedback loop (its timing is the loop's
 * own: the work's explicit delays decide it). Both engines apply the same alignment: the TypeScript batch render
 * where it reads an input, the Rust plan as that edge's delay (an acyclic delayed edge keeps its producer first).
 */
import type { Manifest, NodeDoc, WorkContent } from './types.ts'
import type { Registry } from './registry.ts'
import { domainRate, effectiveManifest, nodeDomain } from './contract.ts'
import { nodeParams } from './contract.ts'

/** samples a node's output port answers late (its kernel's own latency) */
function portLatency(kernel: string, man: Manifest, node: NodeDoc, port: string, rate: number): number {
  if (kernel === 'SpectralField') { const s = Number(nodeParams(man, node)['size'] ?? 2048); return Math.min(16384, 2 ** Math.ceil(Math.log2(Math.max(256, s)))) }
  if (kernel === 'MacroVoice' || kernel === 'RingsVoice') return 24
  if (kernel === 'Convolve') return 128   // one partition (kernels.ts Convolve.B)
  if (kernel === 'TimeLens') return Math.round(0.12 * rate)   // Signalsmith Stretch's default preset (asserted in renat-stretch)
  const p = man.ports.find(q => q.id === port && q.direction === 'out')
  return p ? Math.round((p.latency_s ?? 0) * rate) : 0
}

/** Strongly connected components (Tarjan) over every edge: an edge between two nodes of one component is in a loop */
function components(c: WorkContent): Map<string, number> {
  const ids = Object.keys(c.nodes), succ = new Map<string, string[]>(ids.map(k => [k, []]))
  for (const e of Object.values(c.edges)) succ.get(e.from.node)?.push(e.to.node)
  const num = new Map<string, number>(), low = new Map<string, number>(), comp = new Map<string, number>()
  const stack: string[] = [], on = new Set<string>()
  let counter = 0, nc = 0
  for (const r of ids) {
    if (num.has(r)) continue
    const work: [string, number][] = [[r, 0]]
    num.set(r, counter); low.set(r, counter++); stack.push(r); on.add(r)
    while (work.length) {
      const top = work[work.length - 1]!, [v, ix] = top, ss = succ.get(v)!
      if (ix < ss.length) {
        top[1]++
        const w = ss[ix]!
        if (!num.has(w)) { num.set(w, counter); low.set(w, counter++); stack.push(w); on.add(w); work.push([w, 0]) }
        else if (on.has(w)) low.set(v, Math.min(low.get(v)!, num.get(w)!))
      } else {
        work.pop()
        if (work.length) { const u = work[work.length - 1]![0]; low.set(u, Math.min(low.get(u)!, low.get(v)!)) }
        if (low.get(v) === num.get(v)) { for (;;) { const w = stack.pop()!; on.delete(w); comp.set(w, nc); if (w === v) break } nc++ }
      }
    }
  }
  return comp
}

/** Per edge id: samples to delay it by (absent = 0); and each node's lateness (when its inputs arrive) */
export function latencyAlign(c: WorkContent, reg: Registry, order: string[]): { align: Map<string, number>; arrival: Map<string, number> } {
  const align = new Map<string, number>(), arrival = new Map<string, number>()
  const comp = components(c)
  const info = new Map<string, { man: Manifest; kernel: string; audio: boolean; node: NodeDoc }>()
  for (const id of order) {
    const n = c.nodes[id]!, e = reg.get(n.module)
    if (!e) continue
    const man = effectiveManifest(e.manifest, n)
    info.set(id, { man, node: n, audio: nodeDomain(man) === 'audio', kernel: e.kind === 'native' ? (e.kernelKey ?? e.manifest.source.entrypoint.replace(/^native:/, '')) : '' })
  }
  const rate = domainRate(c.clock, 'audio')
  const into = new Map<string, typeof c.edges[string][]>()
  for (const e of Object.values(c.edges)) into.set(e.to.node, [...(into.get(e.to.node) ?? []), e])
  // a port's lateness = when its node's inputs arrive + the kernel's own latency there
  const late = (id: string, port: string) => { const i = info.get(id); return (arrival.get(id) ?? 0) + (i ? portLatency(i.kernel, i.man, i.node, port, rate) : 0) }
  // the components form a DAG, but `order` ignores delayed edges: passes until nothing changes (at most one per node)
  for (let pass = 0, changed = true; changed && pass <= order.length; pass++) {
    changed = false
    for (const id of order) {
      const i = info.get(id)
      const es = (into.get(id) ?? []).filter(e => i?.audio && info.get(e.from.node)?.audio && comp.get(e.from.node) !== comp.get(id))
      const at = es.map(e => late(e.from.node, e.from.port) + (e.delay ?? 0))
      const a = at.length ? Math.max(...at) : 0
      if (arrival.get(id) !== a) { arrival.set(id, a); changed = true }
      es.forEach((e, k) => { if (a - at[k]! > 0) align.set(e.id, a - at[k]!); else align.delete(e.id) })
    }
  }
  return { align, arrival }
}
