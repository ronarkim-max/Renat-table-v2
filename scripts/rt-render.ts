/** Step a realtime plan (stdin JSON {plan, frames}) through RtGraph in 128-frame callbacks; print the left channel. */
import { readFileSync } from 'node:fs'
import { RtGraph } from '../src/core/rtgraph.ts'
const { plan, frames } = JSON.parse(readFileSync(0, 'utf8'))
const g = new RtGraph(plan, 128)
const left: number[] = [], blk = [new Float32Array(128), new Float32Array(128)]
for (let i = 0; i < frames; i += 128) { g.process(blk, Math.min(128, frames - i)); for (let j = 0; j < Math.min(128, frames - i); j++) left.push(blk[0]![j]!) }
process.stdout.write(JSON.stringify({ left }))
