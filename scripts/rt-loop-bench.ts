/**
 * Realtime cost of a short feedback loop in a large graph (Node, the product's RtGraph): the generic
 * N-voice bench load (gpu-bench.ts loadPlan) with and without a 2-node loop closed by a 1-sample delay.
 * Load = processing time / audio time at 48 kHz, 128-sample callbacks.
 *   node scripts/rt-loop-bench.ts [voices...]   (default 16 64)
 */
import { loadPlan } from './gpu-bench.ts'
import { RtGraph } from '../src/core/rtgraph.ts'

const voicesList = process.argv.slice(2).map(Number).filter(Boolean)
for (const voices of voicesList.length ? voicesList : [16, 64]) {
  const plan: any = await loadPlan(voices)
  const loop = structuredClone(plan)
  const proto = plan.nodes.find((n: any) => n.kernel.startsWith('MathOp'))
  loop.nodes.push({ ...structuredClone(proto), id: 'la', params: { ...proto.params, op: 'add' } }, { ...structuredClone(proto), id: 'lb', params: { ...proto.params, op: 'mul', b: 0.5 } })
  loop.edges.push({ from: 'saw0', fromPort: 'out', to: 'la', toPort: 'a', delay: 0 }, { from: 'la', fromPort: 'out', to: 'lb', toPort: 'a', delay: 0 }, { from: 'lb', fromPort: 'out', to: 'la', toPort: 'b', delay: 1 })
  const load = (p: any) => {
    const g = new RtGraph(p, 128), b = [new Float32Array(128), new Float32Array(128)]
    for (let i = 0; i < 48000; i += 128) g.process(b, 128)
    const t = performance.now(); for (let i = 0; i < 48000 * 3; i += 128) g.process(b, 128)
    return +(((performance.now() - t) / 3000) * 100).toFixed(1)
  }
  console.log(JSON.stringify({ voices, nodes: plan.nodes.length, load_pct: load(plan), load_pct_with_1sample_loop: load(loop), schedule: new RtGraph(loop, 128).schedule() }))
}
