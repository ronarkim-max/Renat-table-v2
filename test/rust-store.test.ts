/**
 * The work store in Rust (rust/renat-core store.rs) = WorkStore (src/core/store.ts): the same random mix of
 * person and agent commands, undo/redo by different hands, candidates adopted (whole or in part) and
 * rejected, versions saved — on a TypeScript store and a Rust store side by side. Every answer is
 * compared (ok, code, message, head, changed keys, candidate id and reason), and the history and the
 * candidate lists after each step. Then each opens the other's files (same head, history, candidates),
 * and both repair a torn journal the same way and refuse / recover a lost snapshot the same way.
 * Skipped when the Rust engine is not built.
 */
import assert from 'node:assert/strict'
import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
/** what both must agree on (timestamps differ by nature) */
const norm = (r: any): any => r === null || typeof r !== 'object' ? r : Array.isArray(r) ? r.map(norm)
  : Object.fromEntries(Object.entries(r).filter(([k]) => !['at', 'created', 'workId'].includes(k) || (k === 'at' && typeof r[k] !== 'string')).map(([k, v]) => [k, norm(v)]).sort(([a], [b]) => a < b ? -1 : 1))

test('Rust work store = TypeScript work store: commands, undo/redo, candidates, versions, reopen across, torn journal, lost snapshot', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const eng = RustEngine.find()!
  t.after(() => eng.close())
  const SEEDS = Number(process.env.RUST_STORE_SEEDS ?? 6)
  let recoveries = 0
  const total: Record<string, number> = {}
  for (let seed = 1; seed <= SEEDS; seed++) {
    const da = join(tmp(t), 'ts'), db = join(tmp(t), 'rs')
    const ts = WorkStore.create(da, 'w', 'W')
    const registry: Record<string, unknown> = {}
    for (const e of ts.registry.list()) registry[e.manifest.module.hash] = { manifest: e.manifest, native: e.kind === 'native' }
    const rh = (await eng.request({ cmd: 'store_create', dir: db, workId: 'w', title: 'W', registry })).handle
    const rs = async (call: string, args: unknown = {}) => (await eng.request({ cmd: 'store', handle: rh, call, args })).result
    const strip = (x: any) => x
    const same = (what: string, a: unknown, b: unknown) => assert.deepEqual(norm(strip(b)), norm(a), what)
    assert.equal((await rs('head')).hash, ts.current.head.hash, 'same empty work')
    const R = rng(seed)
    const pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)]!
    const H = (m: string) => ts.registry.native(`renat.prim.${m}`).manifest.module.hash
    const MODS = ['oscillator', 'math', 'filter']
    let n = 0, cid = 0
    const both = async (what: string, tsCall: () => unknown, call: string, args: unknown) => { const a = tsCall(); const b = await rs(call, args); same(`seed ${seed} ${what}`, a, b); return a as any }
    const cmdOf = (ops: Op[], origin: string, extra: Record<string, unknown> = {}) => { const h = ts.current.head; return { commandId: `c${seed}-${cid++}`, expectedRevision: h.revision, expectedHash: h.hash, origin, label: 'fuzz', ops, ...extra } }
    { const c = cmdOf(MODS.map(m => ({ op: 'pinModule', pin: ts.registry.pinOf(H(m)) }) as Op), 'human'); await both('pin', () => ts.commitOrQuarantine(c), 'commitOrQuarantine', { cmd: c }) }
    const counts: Record<string, number> = { ok: 0, pending: 0, refused: 0, undo: 0, redo: 0, adopt: 0, reject: 0 }
    let justUndid = false
    for (let step = 0; step < 160; step++) {
      const c = ts.current.content, ids = Object.keys(c.nodes)
      const origin = R() < 0.55 ? 'human' : pick(['ai:fuzz', 'tool:fuzz'])
      const r = R()
      if (r < 0.08) { const o = pick(['human', 'ai:fuzz', 'tool:fuzz']); const x = await both(`undo ${step}`, () => ts.undo(o), 'undo', { origin: o }); if (x.ok) { counts.undo++; justUndid = true } continue }
      if (r < 0.13 || (justUndid && R() < 0.5)) {
        justUndid = false; const o = pick(['human', 'ai:fuzz', 'tool:fuzz']); const x = await both(`redo ${step}`, () => ts.redo(o), 'redo', { origin: o }); if (x.ok) counts.redo++; continue }
      justUndid = false
      const waiting = ts.pending()
      if (r < 0.19 && waiting.length) {
        const w = pick(waiting), by = R() < 0.9 ? 'human' : 'ai:fuzz', h = ts.current.head
        if (R() < 0.6) {
          const ops = R() < 0.5 ? undefined : [Math.floor(R() * w.ops.length)]
          const x = await both(`adopt ${step}`, () => ts.adoptPending(w.id, by as any, { revision: h.revision, hash: h.hash }, ops), 'adopt', { id: w.id, by, expected: { revision: h.revision, hash: h.hash }, ...(ops ? { ops } : {}) })
          if (x.ok) counts.adopt++
        } else { const x = await both(`reject ${step}`, () => ts.rejectPending(w.id, by as any), 'reject', { id: w.id, by }); if (x.ok) counts.reject++ }
        continue
      }
      if (r < 0.21) { const label = pick(['', 'a version', 'v'.repeat(130)]); const a = ts.saveVersion(label, origin as any); const b = await rs('saveVersion', { label, origin }); same(`version ${step}`, a, b); continue }
      if (r < 0.25) {
        // selective revert of an earlier step (with or without the later steps that touched the same things)
        const commits = ts.history().journal.filter(e => e.kind === 'commit')
        if (commits.length) {
          const e = pick(commits), h = ts.current.head, inc = R() < 0.5, by = R() < 0.9 ? 'human' : 'ai:fuzz'
          const x = await both(`revert ${step} r${e.seq}${inc ? '+later' : ''}`, () => ts.revertStep(e.seq, by as any, { revision: h.revision, hash: h.hash }, inc), 'revert', { seq: e.seq, by, expected: { revision: h.revision, hash: h.hash }, includeLater: inc })
          if (x.ok) counts.revert = (counts.revert ?? 0) + 1
        }
        continue
      }
      if (r < 0.27 && ts.versions().length) {
        const v = pick(ts.versions()), by = pick(['human', 'ai:fuzz'])
        const x = await both(`offer ${step} ${v.id}`, () => ts.offerVersion(v.id, by as any), 'offerVersion', { id: v.id, by })
        if (x.code === 'conflict-pending' && !x.duplicate) counts.offer = (counts.offer ?? 0) + 1
        continue
      }
      let ops: Op[]
      const q = R()
      if (!ids.length || q < 0.15) {
        const m = pick(MODS), first = ts.registry.get(H(m))!.manifest.parameters.find(x => x.type === 'number')!.id
        ops = [{ op: 'addNode', node: { id: `n${n++}`, module: H(m), label: m, params: {}, seed: 0, protected: origin === 'human' && R() < 0.3 ? [first] : [], state: null, at: { x: 0, y: 0 } } }]
      } else {
        const id = pick(ids), ps = ts.registry.get(c.nodes[id]!.module)!.manifest.parameters.filter(p => p.type === 'number'), p = pick(ps)
        if (q < 0.5) ops = [{ op: 'setParam', node: id, param: p.id, value: +(R() * 10).toPrecision(3) }]
        else if (q < 0.58) ops = [{ op: 'setProtected', node: id, params: R() < 0.7 ? [p.id] : [] }]
        else if (q < 0.64) ops = [{ op: 'setPinned', node: id, pinned: R() < 0.6 }]
        else if (q < 0.7) ops = [{ op: 'removeNode', id }]
        else if (q < 0.8) ops = [{ op: 'setNodeMeta', node: id, at: { x: Math.round(R() * 900), y: Math.round(R() * 600) } }]
        else if (q < 0.9 && ids.length > 1) { const b = pick(ids.filter(x => x !== id)); ops = [{ op: 'putConstraint', constraint: { id: `k${cid}`, a: { node: id, param: p.id }, b: { node: b, param: pick(ts.registry.get(c.nodes[b]!.module)!.manifest.parameters.filter(x => x.type === 'number')).id }, rel: 'order' } }] }
        else ops = [{ op: 'setParam', node: id, param: p.id, value: 1 }, { op: 'setSeed', node: id, seed: 5 }]
      }
      // sometimes stale (written against an older revision), sometimes a repeated commandId, sometimes coalesced
      const cmd: any = cmdOf(ops, origin, R() < 0.1 ? { coalesceKey: 'drag' } : {})
      if (R() < 0.07) { cmd.expectedRevision -= 1 }
      if (R() < 0.05 && cid > 3) cmd.commandId = `c${seed}-${cid - 2}`
      const x = await both(`commit ${step} ${JSON.stringify(ops).slice(0, 120)}`, () => ts.commitOrQuarantine(cmd), 'commitOrQuarantine', { cmd })
      if (x.ok) counts.ok++; else if (x.code === 'conflict-pending') counts.pending++; else counts.refused++
      same(`seed ${seed} history ${step}`, { ...ts.history(), journal: ts.history().journal.map(e => ({ ...e })) }, await rs('history'))
      same(`seed ${seed} pending ${step}`, { list: ts.pending(true) }, { list: await rs('pending', { all: true }) })
    }
    t.diagnostic(`seed ${seed}: ${JSON.stringify(counts)}`)
    // diffOps between pairs of works on the way (each direction)
    const { diffOps } = await import('../src/core/diff.ts')
    const hashes = [...new Set(ts.history().journal.map(e => e.to))]
    for (let i = 0; i < 12 && hashes.length > 1; i++) {
      const a = ts.load(pick(hashes)), b = ts.load(pick(hashes))
      assert.deepEqual(await rs('diff', { from: a, to: b }), diffOps(a, b), `seed ${seed} diff ${i}`)
    }
    for (const [k, v] of Object.entries(counts)) total[k] = (total[k] ?? 0) + v
    // reopen across: each opens the other's files
    ts.close(); await rs('close')
    const tsOpensRust = WorkStore.open(db)
    const ro = await eng.request({ cmd: 'store_open', dir: da, registry })
    const rs2 = async (call: string, args: unknown = {}) => (await eng.request({ cmd: 'store', handle: ro.handle, call, args })).result
    assert.equal(ro.head.hash, tsOpensRust.current.head.hash, 'the same head from either side')
    assert.equal(ro.head.revision, tsOpensRust.current.head.revision)
    same(`seed ${seed} history across`, tsOpensRust.history(), await rs2('history'))
    same(`seed ${seed} pending across`, { list: tsOpensRust.pending(true) }, { list: await rs2('pending', { all: true }) })
    same(`seed ${seed} versions across`, { list: tsOpensRust.versions() }, { list: await rs2('versions') })
    tsOpensRust.close(); await rs2('close')
    // a torn last line (never acknowledged) and a last record without its newline: both repair alike
    for (const dir of [da, db]) appendFileSync(join(dir, 'journal.jsonl'), '{"seq":99999,"kind":"comm')
    const t1 = WorkStore.open(da), r1 = await eng.request({ cmd: 'store_open', dir: db, registry })
    assert.equal(readFileSync(join(da, 'journal.jsonl'), 'utf8').endsWith('}\n'), true); assert.equal(readFileSync(join(db, 'journal.jsonl'), 'utf8').endsWith('}\n'), true)
    assert.equal(r1.head.revision, t1.current.head.revision, 'the torn line is cut on both sides')
    t1.close(); await eng.request({ cmd: 'store', handle: r1.handle, call: 'close' })
    for (const dir of [da, db]) { const p = join(dir, 'journal.jsonl'); writeFileSync(p, readFileSync(p, 'utf8').replace(/\n$/, '')) }
    const t2 = WorkStore.open(da), r2 = await eng.request({ cmd: 'store_open', dir: db, registry })
    assert.equal(r2.head.revision, t2.current.head.revision, 'a missing final newline: the record is kept on both sides')
    t2.close(); await eng.request({ cmd: 'store', handle: r2.handle, call: 'close' })
    // a lost snapshot of the latest revision: both refuse with the same words; with recovery both open one revision back
    for (const dir of [da, db]) { const j = readFileSync(join(dir, 'journal.jsonl'), 'utf8').trim().split('\n'); const last = JSON.parse(j.at(-1)!); if (j.filter(l => l.includes(last.to)).length === 1 && !readFileSync(join(dir, 'versions.jsonl'), { encoding: 'utf8', flag: 'a+' }).includes(last.to)) rmSync(join(dir, 'snapshots', `${last.to}.json`)) }
    let tsErr = '', rsErr = ''
    try { WorkStore.open(da).close() } catch (e) { tsErr = (e as Error).message }
    try { const x = await eng.request({ cmd: 'store_open', dir: db, registry }); await eng.request({ cmd: 'store', handle: x.handle, call: 'close' }) } catch (e) { rsErr = (e as Error).message.replace(/^rust engine: /, '') }
    assert.equal(rsErr, tsErr, 'the same refusal')
    if (tsErr) {
      const t3 = WorkStore.open(da, { recover: true }), r3 = await eng.request({ cmd: 'store_open', dir: db, recover: true, registry })
      assert.equal(r3.head.revision, t3.current.head.revision)
      assert.equal(r3.recovered.entries, t3.recovered!.entries)
      assert.ok(readdirSync(db).some(f => f.startsWith('journal.recovered-')), 'the unreadable records were moved aside, not deleted')
      t3.close(); await eng.request({ cmd: 'store', handle: r3.handle, call: 'close' })
      recoveries++
    }
  }
  t.diagnostic(`lost-snapshot recoveries compared: ${recoveries}`)
  assert.ok(recoveries > 0)
  assert.ok(total.ok! > 100 && total.pending! > 20 && total.undo! > 10 && total.redo! > 0 && total.adopt! > 3 && total.reject! > 3 && total.revert! > 3 && total.offer! > 2, JSON.stringify(total))
})
