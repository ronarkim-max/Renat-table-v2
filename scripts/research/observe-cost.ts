/**
 * What a world's contact observation costs and keeps (V2-IMPL-48), on Still Life with Veil (built by its trial):
 * the render with and without its contacts kept, the observation read from the render's own simulation vs simulated
 * again, a filtered read, what merging drops, the time resolution, and revision consistency (an edit changes the
 * hash and the contacts; undo restores both exactly).
 *   node scripts/research/observe-cost.ts <work dir made by scripts/trials/still-life.ts>
 */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const s = Session.open(process.argv[2]!)
const ms = (t: number) => Math.round(performance.now() - t)
let t = performance.now()
const r0 = await s.render()
const renderMs = ms(t)
t = performance.now(); const a = (await s.worldEvents('show'))!; const reusedMs = ms(t)
// the same observation without the render's contacts: a second simulation
s.engine.worldEvents.clear(); (s as any).eventsMemo.clear()
t = performance.now(); const b = (await s.worldEvents('show'))!; const resimMs = ms(t)
t = performance.now(); const c = (await s.worldEvents('show', { kind: 'strike', min_speed: 0.3, thing: 2 }))!; const filteredMs = ms(t)
const same = JSON.stringify(a.events) === JSON.stringify(b.events)
const s0 = (await s.worldEvents('show', { kind: 'strike', limit: 1e9 }))!
const bytes = Buffer.byteLength(JSON.stringify(a))
// revision consistency: scripts/research/observe-revision.ts
console.log(JSON.stringify({
  render_ms: renderMs, observe_reused_ms: reusedMs, reused: a.reused, observe_resimulated_ms: resimMs, resim_reused: b.reused, filtered_ms: filteredMs,
  identical_reused_vs_resimulated: same, total: a.total, raw: a.raw, kept_strike_energy: a.kept_strike_energy, filtered: c.total, json_bytes: bytes,
  time_resolution_s: 1 / a.hz, hz: a.hz,
}, null, 1))
s.close()
