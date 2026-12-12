/**
 * Act examples from Table's own works (the creative trials, scripts/trials): for a model that has to learn to
 * read and write Act (RENAT AI noted that a model trained on JSON pays for a switch of notation). Each line:
 *   { work, around, context: <Act of that node and its neighbours>, edit: <Act lines>, digest: <what changed>,
 *     probe: <the node's output after the edit, one line> }
 * Edits are drawn from what is there (a number scaled within its range, another choice of an enum, a node
 * removed, a new node joined to an output), applied for real (strict lowering, then the digest), so every
 * example is one Table accepted. Seeded; nothing private goes in (Table's own trial works only).
 *   node scripts/act-corpus.ts <out.jsonl> [--per-work 12] [--seed 1]
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { actDigest, lowerAct, renderAct } from '../src/core/act.ts'
import { applyOps } from '../src/core/document.ts'
import { Session } from '../src/host/session.ts'

const out = process.argv[2] ?? 'act-corpus.jsonl'
const arg = (k: string, d: number) => (process.argv.includes(k) ? Number(process.argv[process.argv.indexOf(k) + 1]) : d)
const per = arg('--per-work', 12)
let x = arg('--seed', 1) >>> 0 || 1
const rnd = (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
const pick = <T>(a: T[]): T => a[rnd(a.length)]!
const dir = fileURLToPath(new URL('./trials/', import.meta.url))
const lines: string[] = []
for (const f of readdirSync(dir).filter(n => n.endsWith('.ts')).sort()) {
  const w = join(mkdtempSync(join(tmpdir(), 'renat-corpus-')), 'w')
  if (spawnSync(process.execPath, [join(dir, f), w], { encoding: 'utf8', timeout: 300_000 }).status !== 0) continue
  let s: Session
  try { s = Session.open(w) } catch { continue }
  try {
    const c = s.store.current.content, reg = s.store.registry
    const ids = Object.keys(c.nodes).sort()
    for (let k = 0; k < per && ids.length; k++) {
      const id = pick(ids), n = c.nodes[id]!, man = reg.get(n.module)?.manifest
      if (!man) continue
      const kind = rnd(4)
      let edit = ''
      if (kind <= 1) {
        const ps = man.parameters.filter(p => p.type === 'number' || p.type === 'enum')
        if (!ps.length) continue
        const p = pick(ps)
        if (p.type === 'enum') { const ch = (p.choices ?? []).filter(v => v !== n.params[p.id]); if (!ch.length) continue; edit = `${id}.${p.id} = ${pick(ch)}` }
        else {
          const cur = Number(n.params[p.id] ?? p.default), [lo, hi] = [p.range?.[0] ?? -1e9, p.range?.[1] ?? 1e9]
          const v = Math.min(hi, Math.max(lo, cur === 0 ? (rnd(9) + 1) / 10 : cur * pick([0.5, 0.75, 1.25, 1.5, 2])))
          edit = `${id}.${p.id} = ${+v.toPrecision(4)}`
        }
      } else if (kind === 2) {
        edit = `del ${id}`
      } else {
        const out1 = man.ports.find(p => p.direction === 'out' && p.type === 'signal')
        if (!out1) continue
        const nid = `${pick(['lvl', 'mod', 'ctl', 'aux'])}${k}`
        edit = `${nid} = map_range(out_min=${pick([0, 0.2, 0.5])}, out_max=${pick([1, 2, 4])})\n${id}.${out1.id} -> ${nid}.in`
      }
      const low = lowerAct(c, reg, edit)
      if (!low.ok) continue
      let after
      try { after = applyOps(c, low.ops, reg, 'human').next } catch { continue }
      const digest = actDigest(c, after)
      const probeNode = after.nodes[id] ? id : null
      let probe = ''
      if (probeNode) { const q = await s.probe(probeNode, undefined, 4, after); probe = q.ok ? q.line : '' }
      lines.push(JSON.stringify({ work: f.replace(/\.ts$/, ''), around: id, context: renderAct(c, reg, { around: [id], depth: 1 }), edit, digest, ...(probe ? { probe } : {}) }))
    }
  } finally { s.close() }
}
writeFileSync(out, lines.join('\n') + '\n')
console.log(JSON.stringify({ out, examples: lines.length }))
