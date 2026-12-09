/** Where LiveGraph swaps an edge-armed plan: node scripts/rt-swap-point.ts planA.json planB.json <editSample> <node.port>. Prints {"at": sample}. */
import { readFileSync } from 'node:fs'
import { RtGraph } from '../src/core/rtgraph.ts'
import { LiveGraph } from '../src/core/rtswap.ts'
const [a, b, at, np] = process.argv.slice(2)
const pa = JSON.parse(readFileSync(a!, 'utf8')), pb = JSON.parse(readFileSync(b!, 'utf8'))
const live = new LiveGraph(); live.set(new RtGraph(pa, 128))
const out = [new Float32Array(128), new Float32Array(128)], edit = Number(at), dot = np!.lastIndexOf('.')
let swap: number | null = null
for (let i = 0; i < pa.audio_hz * pa.duration_s && swap === null; i += 128) {
  if (i === edit) { const r = live.set(new RtGraph(pb, 128), { edge: { node: np!.slice(0, dot), port: np!.slice(dot + 1) } }); if (r.kind !== 'armed') throw new Error(JSON.stringify(r)) }
  const r = live.process(out, 128); if (r) swap = r.at
}
console.log(JSON.stringify({ at: swap }))
