/**
 * One of Reach's measuring workers (V2-IMPL-134): its own engine (and its own Rust motion process), rendering
 * candidate versions of a work in parallel with the others. It reads the work's module registry and recorded takes
 * from the work folder and never writes to it. Each request: a content, the nodes to render, and the goals to
 * measure (output, port, feature, times); the answer: the measured features, or the failure.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { join } from 'node:path'
import { installFaust } from './faust.ts'
import { Engine, type RenderResult } from '../core/engine.ts'
import { Registry } from '../core/registry.ts'
import { RustEngine } from './rust-engine.ts'
import { RustSync } from './rust-sync.ts'
import { pitchAt } from '../core/features.ts'
import { featureAt, centroidHz, type GoalFeature } from '../core/reach.ts'
import type { WorkContent } from '../core/types.ts'

installFaust()
const { dir, threads } = workerData as { dir: string; threads?: number }
// this worker's Rust process uses its share of the cores (the workers run side by side): set before it starts
if (threads) process.env.RENAT_MOTION_THREADS = String(threads)
const registry = new Registry(join(dir, 'modules'))
const engine = new Engine(registry)
engine.assetDir = join(dir, 'assets')
let probe: RustSync | null = null
if (RustEngine.locate()) engine.motionProbe = req => (probe ??= new RustSync(RustEngine.locate()!)).call(req, 600_000)

export interface MeasureJob { id: number; content: WorkContent; only: string[]; targets: { node: string; port: string; feature: GoalFeature; times: number[] }[] }

parentPort!.on('message', async (job: MeasureJob) => {
  try {
    const needed = new Set(job.only)
    const r: RenderResult = await engine.render(job.content, { only: needed })
    for (const id of needed) {
      const x = r.nodes[id]
      if (!x || x.stale || !['ok', 'cached'].includes(x.status)) throw new Error(`output dependency ${id} failed: ${x?.error ?? 'unavailable or stale'}`)
    }
    const d = job.content.clock.duration_s
    const measured = job.targets.map(tg => {
      const res = r.nodes[tg.node], port = tg.port || Object.keys(res?.outputs ?? {}).find(k => res!.outputs[k] instanceof Float64Array) || ''
      const v = res?.outputs[port]
      if (!(v instanceof Float64Array)) throw new Error(res?.error ?? `${tg.node} gives no signal`)
      return tg.times.map(t => featureAt(v, v.length / d, t, tg.feature, (vv, rr, a, n) => pitchAt(vv, rr, a, n)?.hz ?? null, centroidHz))
    })
    parentPort!.postMessage({ id: job.id, measured })
  } catch (e) { parentPort!.postMessage({ id: job.id, error: (e as Error).message }) }
})
