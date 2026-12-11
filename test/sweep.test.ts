/** Exploration sweep (ACS S1): candidates for one value rendered on the same engine; nothing committed; recorded and replayable. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

function work(t: any) {
  const s = Session.create(tmp(t), 'sw', 'Sweep')
  t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  const ops: Op[] = [...['oscillator', 'filter', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 16000 },
    { op: 'addNode', node: { id: 'osc', module: H('oscillator'), label: 'osc', params: { freq: 220, shape: 'saw', amp: 0.5 } as any, seed: 0, protected: ['amp'], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'addNode', node: { id: 'lp', module: H('filter'), label: 'lp', params: { freq: 800 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'connect', edge: { id: 'e', from: { node: 'osc', port: 'out' }, to: { node: 'lp', port: 'in' } } }]
  assert.ok(s.commit({ commandId: 'b', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'b', ops }).ok)
  return s
}

test('sweep: each candidate measured on the real engine; the work is unchanged; the run is recorded', async t => {
  const s = work(t)
  const head = s.store.current.head
  const r = await s.sweep({ node: 'osc', param: 'freq', values: [110, 220, 440] }, 'human')
  assert.ok(r.ok, JSON.stringify(r))
  if (!r.ok) return
  assert.deepEqual(s.store.current.head, head, 'nothing committed')
  const hz = r.sweep.candidates.map(c => c.features!.pitch_hz!)
  hz.forEach((x, i) => assert.ok(Math.abs(1200 * Math.log2(x / [110, 220, 440][i]!)) < 5, `pitch ${x}`))
  assert.deepEqual(r.sweep.candidates.map(c => c.ops), [110, 220, 440].map(v => [{ op: 'setParam', node: 'osc', param: 'freq', value: v }]), 'each candidate is a typed command to adopt')
  assert.equal(r.sweep.candidates[0]!.preview!.lo.length, 160)
  // another output: the filter's level falls as the saw moves up past its cutoff
  const f = await s.sweep({ node: 'osc', param: 'freq', values: [100, 3000], output: { node: 'lp', port: 'out' } }, 'human')
  assert.ok(f.ok && f.sweep.candidates[1]!.features!.rms_db! < f.sweep.candidates[0]!.features!.rms_db! - 10, JSON.stringify(f.ok && f.sweep.candidates.map(c => c.features!.rms_db)))
  // recorded, and replaying the record gives the same numbers (deterministic engine)
  assert.equal(s.sweeps().length, 2)
  const again = await s.sweep({ node: 'osc', param: 'freq', values: [110, 220, 440] }, 'human')
  assert.ok(again.ok && JSON.stringify(again.sweep.candidates.map(c => c.features)) === JSON.stringify(r.sweep.candidates.map(c => c.features)))
  // adopting a candidate is a normal human command (Undo works)
  const c = r.sweep.candidates[2]!
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'adopt', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: '탐색: freq 440', ops: c.ops }).ok)
  assert.equal(s.store.current.content.nodes['osc']!.params['freq'], 440)
  assert.ok(s.undo('human').ok); assert.equal(s.store.current.content.nodes['osc']!.params['freq'], 220)
})

test('sweep refuses what it cannot explore', async t => {
  const s = work(t)
  assert.equal((await s.sweep({ node: 'nope', param: 'freq', values: [1, 2] }, 'human') as any).code, 'unknown-node')
  assert.equal((await s.sweep({ node: 'osc', param: 'shape', values: [1, 2] }, 'human') as any).code, 'unknown-param')
  assert.equal((await s.sweep({ node: 'osc', param: 'freq', values: [1] }, 'human') as any).code, 'invalid-command')
  assert.equal((await s.sweep({ node: 'osc', param: 'amp', values: [0.1, 0.2] }, 'human') as any).code, 'protected')
})

test('sensitivity: each numeric value nudged ±5 %, the change in level and pitch measured; nothing committed', async t => {
  const s = work(t)
  const head = s.store.current.head
  const r = await s.sensitivity({ node: 'osc' })
  assert.ok(r.ok, JSON.stringify(r)); if (!r.ok) return
  assert.deepEqual(s.store.current.head, head)
  const by = Object.fromEntries(r.values.map(v => [v.param, v]))
  // ±5 % of 220 Hz is about ±85 cent; amp ±5 % is about ±0.42 dB of level and no pitch change
  assert.ok(Math.abs(by.freq!.d_pitch_cents! - 1200 * Math.log2(1.05)) < 5, JSON.stringify(by.freq))
  assert.equal(by.amp!.protected, true, 'a protected value is not nudged')
  assert.ok(Math.abs(by.offset!.d_rms_db!) < 3 && (by.offset!.d_pitch_cents ?? 0) < 1, JSON.stringify(by.offset))
  assert.equal(r.values[0]!.param, 'freq', 'strongest first')
  assert.ok(r.values.every(v => ['freq', 'amp', 'offset', 'phase', 'smooth_s'].includes(v.param)), 'numbers only (not shape, bandlimit)')
})

test('a grid of two values: every pair rendered; the interaction is measurable (filter cutoff × resonance)', async t => {
  const s = work(t)
  const r = await s.sweep({ node: 'lp', param: 'freq', values: [300, 3000], param2: 'q', values2: [0.5, 8], output: { node: 'lp', port: 'out' } }, 'human')
  assert.ok(r.ok, JSON.stringify(r)); if (!r.ok) return
  assert.equal(r.sweep.candidates.length, 4)
  assert.deepEqual(r.sweep.candidates.map(c => [c.value, c.value2]), [[300, 0.5], [300, 8], [3000, 0.5], [3000, 8]])
  assert.deepEqual(r.sweep.candidates[3]!.ops, [{ op: 'setParam', node: 'lp', param: 'freq', value: 3000 }, { op: 'setParam', node: 'lp', param: 'q', value: 8 }])
  const f = r.sweep.candidates.map(c => c.features!.rms_db!)
  const interaction = f[3]! - f[2]! - f[1]! + f[0]!
  assert.ok(Math.abs(interaction) > 0.5, `resonance matters differently at the two cutoffs: ${interaction} dB (${f})`)
  assert.equal((await s.sweep({ node: 'lp', param: 'freq', values: [1, 2, 3, 4, 5, 6, 7], param2: 'q', values2: [1, 2, 3, 4, 5, 6] }, 'human') as any).code, 'invalid-command', 'at most 36 pairs')
  // values of two different nodes: the saw's pitch × the filter's cutoff
  const x = await s.sweep({ node: 'osc', param: 'freq', values: [110, 880], node2: 'lp', param2: 'freq', values2: [300, 3000], output: { node: 'lp', port: 'out' } }, 'human')
  assert.ok(x.ok && x.sweep.node2 === 'lp' && x.sweep.current2 === 800)
  if (x.ok) assert.deepEqual(x.sweep.candidates[1]!.ops, [{ op: 'setParam', node: 'osc', param: 'freq', value: 110 }, { op: 'setParam', node: 'lp', param: 'freq', value: 3000 }])
})

test('the visual side: a sweep measured on a mesh (counts, size, area, a small picture)', async t => {
  const s = Session.create(tmp(t), 'swm', 'Sweep mesh'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'b', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'b', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(H('sweep_tube')) },
    { op: 'addNode', node: { id: 'tube', module: H('sweep_tube'), label: 'tube', params: { segments: 40, sides: 8 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }] }).ok)
  const r = await s.sweep({ node: 'tube', param: 'radius', values: [0.5, 1, 2] }, 'human')
  assert.ok(r.ok, JSON.stringify(r)); if (!r.ok) return
  const m = r.sweep.candidates.map(c => c.mesh!)
  assert.ok(m.every(x => x && x.vertices === m[0]!.vertices && x.vertices > 0), 'the same structure')
  assert.ok(m[0]!.size[0] < m[1]!.size[0] && m[1]!.size[0] < m[2]!.size[0], `wider with the radius: ${m.map(x => x.size[0])}`)
  assert.ok(m[2]!.area > m[0]!.area * 2, `more surface: ${m.map(x => x.area)}`)
  assert.ok(r.sweep.candidates[0]!.meshPreview!.points.length > 10)
  // which values change the shape: radius (width and surface) and height (size)
  const se = await s.sensitivity({ node: 'tube' })
  assert.ok(se.ok, JSON.stringify(se)); if (!se.ok) return
  const by = Object.fromEntries(se.values.map(v => [v.param, v]))
  assert.ok(by.radius!.d_area_pct! > 1 && by.radius!.d_size_pct! > 1, JSON.stringify(by.radius))
  assert.ok(by.height!.d_size_pct! > 1, JSON.stringify(by.height))
})

test('sweep records survive reopening and a torn last record (the next record reads back)', async t => {
  const { readFileSync, truncateSync } = await import('node:fs')
  const { join } = await import('node:path')
  const s = work(t)
  const dir = s.store.dir
  assert.ok((await s.sweep({ node: 'osc', param: 'freq', values: [110, 220] }, 'human')).ok)
  assert.ok((await s.sweep({ node: 'osc', param: 'freq', values: [330, 440] }, 'human')).ok)
  s.close()
  const again = Session.open(dir); t.after(() => again.close())
  assert.equal(again.sweeps().length, 2, 'kept across reopening')
  again.close()
  const f = join(dir, 'sweeps.jsonl'), text = readFileSync(f, 'utf8'), last = text.trimEnd().lastIndexOf('\n') + 1
  truncateSync(f, Math.floor((last + Buffer.byteLength(text)) / 2)) // a crash in the middle of writing the second record
  const torn = Session.open(dir); t.after(() => torn.close())
  assert.deepEqual(torn.sweeps().map(x => x.values), [[110, 220]], 'the torn record is dropped, the first kept')
  assert.ok((await torn.sweep({ node: 'osc', param: 'freq', values: [550, 660] }, 'human')).ok)
  torn.close()
  const after = Session.open(dir); t.after(() => after.close())
  assert.deepEqual(after.sweeps().map(x => x.values), [[110, 220], [550, 660]], 'the next record reads back')
})
