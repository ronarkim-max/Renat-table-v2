/**
 * Reach on a piece, timed (V2-IMPL-121..127): node scripts/trials/reach-bench.ts <piece.act> <out node> <port|-> <feature>
 *   '<goal json [[t,v],...]>' [budget] [params json|-] [over_time]
 * Prints one JSON line: the values searched, tries, seconds, the distance before and after, and the cores used.
 * Runs on any machine with the work's engine (the PC: RENAT_ENGINE set to the built renat-engine.exe).
 */
import { readFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, cpus } from 'node:os'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'
const [piece, out, port, feature, goalText, budget, paramsText, overTime] = process.argv.slice(2)
if (!piece || !out || !feature || !goalText) { console.error('usage: reach-bench.ts <piece.act> <out> <port|-> <feature> <goal json> [budget] [params json|-] [over_time]'); process.exit(2) }
const s = Session.create(join(mkdtempSync(join(tmpdir(), 'reach-bench-')), 'w'), 'w', 'w')
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, readFileSync(piece, 'utf8')))
if (!low.ok) { console.error(JSON.stringify(low.errors)); process.exit(1) }
const h = s.store.current.head
s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: low.ops })
const t0 = Date.now()
const r = await s.reach({ output: { node: out, ...(port && port !== '-' ? { port } : {}) }, feature: feature as any, goal: JSON.parse(goalText),
  ...(budget ? { budget: Number(budget) } : {}), ...(paramsText && paramsText !== '-' ? { params: JSON.parse(paramsText) } : {}), over_time: Number(overTime ?? 0) }, 'human')
const x = r.ok ? r.sweep.reach! : null
console.log(JSON.stringify(x ? { ok: true, engine: s.engine.constructor.name, cores: cpus().length, params: x.params.map(p => `${p.node}.${p.param}${p.literal !== undefined ? `#${p.literal}` : ''}`),
  selection_renders: x.selection_renders, evals: x.evals, seconds: x.seconds, wall_s: (Date.now() - t0) / 1000, base: x.base_distance, distance: x.distance, ops: r.ok ? r.sweep.candidates[1]!.ops : [] } : r))
s.close(); process.exit(0)
