/**
 * A realtime plan as JSON for the native player and benches (renat-play, renat-bench): the bench's load work
 * (`voices` filtered saws, optionally the mesh view). Run with node (not tsx).
 *   node scripts/export-plan.ts <voices> <out.json> [audio_hz=48000]
 */
import { writeFileSync } from 'node:fs'
import { loadPlan } from './gpu-bench.ts'

const voices = Number(process.argv[2] ?? 4), out = process.argv[3] ?? 'plan.json', hz = Number(process.argv[4] ?? 48000)
const plan = await loadPlan(voices, false, hz)
writeFileSync(out, JSON.stringify(plan))
console.log(`${out}: ${plan.nodes.length} nodes, ${plan.audio_hz} Hz`)
