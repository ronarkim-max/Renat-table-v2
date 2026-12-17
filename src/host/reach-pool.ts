/**
 * Reach's measuring workers (V2-IMPL-134): a generation of CMA-ES candidates rendered side by side, one per worker,
 * each with its own engine and Rust motion process. The search is the same as one by one (the candidates are drawn
 * first, then measured; the order of results is kept), so the result does not depend on the number of workers.
 * How many: RENAT_REACH_WORKERS, else half the cores (at most 4: a physics render already uses threads); 1 = none.
 */
import { Worker } from 'node:worker_threads'
import { cpus } from 'node:os'
import type { MeasureJob } from './reach-worker.ts'

export function reachWorkers(): number {
  const env = Number(process.env.RENAT_REACH_WORKERS)
  if (Number.isFinite(env) && env >= 1) return Math.min(8, Math.floor(env))
  return Math.max(1, Math.min(4, Math.floor(cpus().length / 2)))
}

export class ReachPool {
  private workers: Worker[] = []
  private free: Worker[] = []
  private waiting: (() => void)[] = []
  private next = 1
  private pending = new Map<number, { ok: (m: (number | null)[][]) => void; no: (e: Error) => void }>()
  readonly dir: string
  readonly size: number
  constructor(dir: string, size: number) {
    this.dir = dir; this.size = size
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('./reach-worker.ts', import.meta.url), { workerData: { dir, threads: Math.max(1, Math.floor(cpus().length / size)) } })
      w.unref()
      w.on('message', (m: { id: number; measured?: (number | null)[][]; error?: string }) => {
        const p = this.pending.get(m.id); this.pending.delete(m.id)
        this.release(w)
        if (!p) return
        if (m.error !== undefined) p.no(new Error(m.error)); else p.ok(m.measured!)
      })
      w.on('error', e => { for (const p of this.pending.values()) p.no(e as Error); this.pending.clear() })
      this.workers.push(w); this.free.push(w)
    }
  }
  private release(w: Worker) { this.free.push(w); this.waiting.shift()?.() }
  private async take(): Promise<Worker> {
    while (!this.free.length) await new Promise<void>(ok => this.waiting.push(ok))
    return this.free.shift()!
  }
  /** Measure one candidate on the next free worker. */
  async measure(job: Omit<MeasureJob, 'id'>): Promise<(number | null)[][]> {
    const w = await this.take(), id = this.next++
    return new Promise((ok, no) => { this.pending.set(id, { ok, no }); w.postMessage({ ...job, id }) })
  }
  close() { for (const w of this.workers) void w.terminate(); this.workers = []; this.free = [] }
}
