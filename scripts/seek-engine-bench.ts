/**
 * A far jump's start state: the browser's way (the TypeScript graph run from the start, as the seek worker
 * does before it has checkpoints) against the host's Rust engine (`/api/seek-state`), same plan, same
 * target, and the two states compared. `node scripts/seek-engine-bench.ts [voices] [piece_s] [at_s]`
 */
import { RtGraph } from '../src/core/rtgraph.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { loadPlan } from './gpu-bench.ts'

const voices = Number(process.argv[2] ?? 64), piece = Number(process.argv[3] ?? 120), at = Number(process.argv[4] ?? 100)
const p0: any = await loadPlan(voices)
const plan = { ...p0, duration_s: piece, loop: false, externals: p0.externals.map((x: any) => ({ ...x, data: Float64Array.from(x.data) })) }
const t0 = performance.now()
const g = new RtGraph(plan, 128), o = [new Float32Array(128), new Float32Array(128)], target = Math.round(at * plan.audio_hz)
while (g.position < target) g.process(o, Math.min(128, target - g.position))
const tsMs = performance.now() - t0, tsState = JSON.parse(JSON.stringify(g.exportState()))
const eng = RustEngine.find()
if (!eng) { console.log(JSON.stringify({ voices, piece, at, ts_ms: Math.round(tsMs), rust: 'not built' })); process.exit(0) }
const t1 = performance.now(), r = await eng.seekState(plan, at, undefined, 5), rustWall = performance.now() - t1
// a second jump a little later starts from the last checkpoint the first one passed (as the host keeps them)
const cp = r.checkpoints[r.checkpoints.length - 1]!
const t2 = performance.now(), r2 = await eng.seekState(plan, at + 2, cp.state), second = performance.now() - t2
eng.close()
// how far the two states are apart (the Rust engine's state is what the browser's TypeScript graph imports)
let worst = 0, n = 0
const walk = (x: any, y: any) => { if (typeof x === 'number') { n++; worst = Math.max(worst, Math.abs(x - y) / Math.max(1, Math.abs(x))) } else if (x && typeof x === 'object') for (const k of Object.keys(x)) walk(x[k], y?.[k]) }
walk(tsState, r.state)
console.log(JSON.stringify({ voices, piece_s: piece, jump_to_s: at, ts_graph_ms: Math.round(tsMs), rust_ms: Math.round(r.ms), rust_wall_ms_incl_ipc: Math.round(rustWall), speedup: +(tsMs / rustWall).toFixed(2),
  checkpoints: r.checkpoints.length, second_jump: { to_s: at + 2, from_checkpoint_s: cp.at_s, wall_ms: Math.round(second) },
  state_numbers: n, state_max_rel_diff_ts_vs_rust: worst }))
