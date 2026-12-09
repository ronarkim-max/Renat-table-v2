/**
 * The page's seek worker: jump targets (and repeat starts) computed off the audio thread with
 * checkpoints (src/core/seekcache.ts). The audio thread imports the answered state and takes over at
 * the next callback. Messages: { id, plan, at_s } → { id, state, ms, from_s, checkpoints } or
 * { id, error };  { warm: plan } → nothing (start filling checkpoints for that plan).
 */
import { SeekCache } from '../core/seekcache.ts'
import type { RtPlan } from '../core/rtgraph.ts'

declare const self: { onmessage: ((e: MessageEvent) => void) | null; postMessage(m: unknown, transfer?: Transferable[]): void }

const cache = new SeekCache()
let timer: ReturnType<typeof setTimeout> | null = null
/** keep filling checkpoints 10 ms at a time with 10 ms rests (half a core at most), so new messages are not kept waiting */
function runAhead() {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; if (cache.ahead(10)) runAhead() }, 10)
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data as { id?: number; plan?: RtPlan; at_s?: number; warm?: RtPlan }
  if (m.warm) { try { cache.use(m.warm); runAhead() } catch { /* a jump request reports it */ } return }
  const { id, plan, at_s } = m as { id: number; plan: RtPlan; at_s: number }
  try {
    const t0 = performance.now()
    const r = cache.seek(plan, at_s)
    // exportState copies the rings: they can be handed over without another copy
    self.postMessage({ id, state: r.state, ms: performance.now() - t0, from_s: r.from / plan.audio_hz, checkpoints: cache.checkpoints }, r.state.rings.map(x => x.buf.buffer))
    runAhead()
  } catch (err) {
    self.postMessage({ id, error: String((err as Error)?.message ?? err) })
  }
}
