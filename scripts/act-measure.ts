/**
 * Act against the typed JSON commands on the creative trials' real works (scripts/trials): how much text an AI
 * reads and writes for the same thing, and whether each work survives the round trip work → Act → work.
 *   node scripts/act-measure.ts [--out file.json]
 * Tokens: with TOKENIZER=<path to js-tiktoken> (cl100k_base, a proxy for an LLM tokenizer) the counts are
 * tokens, else characters. Each trial runs on a temporary work first (as scripts/run-trials.ts does).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lowerAct, renderAct } from '../src/core/act.ts'
import { diffOps } from '../src/core/diff.ts'
import { applyOps, emptyWork } from '../src/core/document.ts'
import { Session } from '../src/host/session.ts'
import type { WorkContent } from '../src/core/types.ts'

let count = (s: string) => s.length, unit = 'characters'
if (process.env.TOKENIZER) {
  const req = createRequire(join(process.env.TOKENIZER, 'x.js'))
  const { Tiktoken } = req('js-tiktoken/lite'), enc = new Tiktoken(req('js-tiktoken/ranks/cl100k_base'))
  count = (s: string) => enc.encode(s).length; unit = 'cl100k tokens'
}
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1]! : null
const dir = fileURLToPath(new URL('./trials/', import.meta.url))
const rows: Record<string, unknown>[] = []
for (const f of readdirSync(dir).filter(x => x.endsWith('.ts')).sort()) {
  const w = join(mkdtempSync(join(tmpdir(), 'renat-act-')), 'w')
  const r = spawnSync(process.execPath, [join(dir, f), w], { encoding: 'utf8', timeout: 300_000 })
  if (r.status !== 0) { rows.push({ trial: f, skipped: (r.stderr || r.stdout).slice(-200) }); continue }
  let s: Session
  try { s = Session.open(w) } catch (e) { rows.push({ trial: f, skipped: String(e) }); continue }
  try {
    const c = s.store.current.content, reg = s.store.registry
    const act = renderAct(c, reg)
    // the commands that build it from nothing, as the typed API takes them
    const empty = { ...emptyWork(c.workId, c.title), clock: c.clock }
    const build = diffOps(empty, c)
    const back = lowerAct(empty, reg, act)
    let same: boolean | string = false
    if (back.ok) {
      const c2 = applyOps(empty, back.ops, reg, 'human').next
      const key = (x: WorkContent) => JSON.stringify({
        n: Object.values(x.nodes).map(n => [n.id, n.module, n.label, n.seed, n.domain ?? null, Object.entries(n.params).sort()]).sort(),
        e: Object.values(x.edges).map(e => `${e.from.node}.${e.from.port}>${e.to.node}.${e.to.port}:${e.delay ?? 0}`).sort(),
      })
      same = key(c2) === key(c)
    } else same = back.errors.map(e => `${e.line}: ${e.message}`).slice(0, 2).join(' | ')
    // what only a person sets and Act lists as comments, not commands (lost in the round trip)
    const personOnly = Object.values(c.nodes).reduce((k, n) => k + n.protected.length + Object.keys(n.overrides ?? {}).length + Object.keys(n.regions ?? {}).length + (n.pinned ? 1 : 0), 0) + Object.keys(c.constraints ?? {}).length + Object.keys(c.surfaces).length
    // one node and its neighbours: the part an edit usually needs
    const centre = Object.keys(c.nodes).sort((a, b) => Object.values(c.edges).filter(e => e.from.node === b || e.to.node === b).length - Object.values(c.edges).filter(e => e.from.node === a || e.to.node === a).length)[0]
    const part = centre ? renderAct(c, reg, { around: [centre], depth: 1 }) : ''
    // a typical edit: two values on the busiest node, one new connection-free node
    const nm = centre ? reg.get(c.nodes[centre]!.module)!.manifest : null
    const nums = nm ? nm.parameters.filter(p => p.type === 'number').slice(0, 2) : []
    const editAct = nums.map(p => `${centre}.${p.id} = ${Number(c.nodes[centre!]!.params[p.id] ?? p.default) * 1.5}`).join('\n') + '\nlfo2 = oscillator(freq=0.25)'
    const ea = lowerAct(c, reg, editAct)
    rows.push({
      trial: f, nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length,
      work_json: count(JSON.stringify(c)), work_act: count(act),
      build_ops_json: count(JSON.stringify(build)), build_act: count(act),
      part_act: count(part), part_of: centre,
      edit_ops_json: ea.ok ? count(JSON.stringify(ea.ops)) : null, edit_act: count(editAct),
      round_trip: same, person_only_items: personOnly,
    })
  } finally { s.close() }
  console.log(JSON.stringify(rows.at(-1)))
}
const ok = rows.filter(r => typeof r.work_json === 'number') as any[]
const sum = (k: string) => ok.reduce((a, r) => a + (r[k] ?? 0), 0)
const summary = {
  unit, works: ok.length, skipped: rows.length - ok.length, round_trip_same: ok.filter(r => r.round_trip === true).length,
  read_whole_work: { json: sum('work_json'), act: sum('work_act'), ratio: +(sum('work_json') / sum('work_act')).toFixed(2) },
  write_whole_work: { ops_json: sum('build_ops_json'), act: sum('build_act'), ratio: +(sum('build_ops_json') / sum('build_act')).toFixed(2) },
  read_one_neighbourhood_vs_whole_json: +(sum('work_json') / Math.max(1, sum('part_act'))).toFixed(2),
  edit: { ops_json: sum('edit_ops_json'), act: sum('edit_act'), ratio: +(sum('edit_ops_json') / sum('edit_act')).toFixed(2) },
}
console.log(JSON.stringify(summary, null, 1))
if (out) writeFileSync(out, JSON.stringify({ summary, rows }, null, 1))
