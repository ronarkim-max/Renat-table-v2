/**
 * Fixes from the second independent review (docs/reviews/2026-12-11-independent-review.md). The live-input ones
 * (R1 split callbacks, R6 delayed edge over a swap, R10 short input) are in test/take.test.ts and
 * rust/renat-dsp/tests/live_input.rs.
 *  R2  an agent's setClock with an extra `node` field still touches every node holding a captured state
 *      (TypeScript and Rust): a pinned one refuses it;
 *  R3  a version saved after the engine had already stopped is saved (not the previous one reported);
 *  R4  a fragment keeps its nodes' captured state when inserted, protection included (an agent cannot bring in
 *      a protected state: protection is the person's);
 *  R5  the realtime graph does not take a captured state whose positions are outside its buffers.
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyOps, emptyWork } from '../src/core/document.ts'
import { closure, insertOps } from '../src/core/fragments.ts'
import { Registry } from '../src/core/registry.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { RustWorkStore } from '../src/host/rust-store.ts'

const reg = new Registry(null), H = (m: string) => reg.native(`renat.prim.${m}`).manifest.module.hash
const osc = (id: string, protect: string[] = []) => ({ op: 'addNode', node: { id, module: H('oscillator'), label: id, params: {}, seed: 0, protected: protect, state: null, at: { x: 0, y: 0 } } }) as any
const cap = (node: string, phase: number) => ({ op: 'captureState', node, state: { module: H('oscillator'), at_s: 1, value: { phase } } }) as any

test('R2: an extra `node` on an agent setClock does not hide the pinned node it would clear (TS and Rust)', async () => {
  let c = applyOps(emptyWork('w'), [{ op: 'pinModule', pin: reg.pinOf(H('oscillator')) } as any, osc('p'), osc('q')], reg, 'human').next
  c = applyOps(c, [cap('p', 0.3), { op: 'setPinned', node: 'p', pinned: true } as any], reg, 'human').next
  const plain = { op: 'setClock', rate_hz: 250, duration_s: 5 }, sneaky = { ...plain, node: 'q' }
  for (const op of [plain, sneaky]) assert.throws(() => applyOps(c, [op as any], reg, 'ai:x'), (e: any) => e.code === 'pinned', JSON.stringify(op))
  if (!RustEngine.locate()) return
  const rust = RustEngine.find()!, registry: any = {}
  for (const e of reg.list()) registry[e.manifest.module.hash] = { manifest: e.manifest, native: e.kind === 'native' }
  try {
    const res = (await rust.request({ cmd: 'apply_many', registry, cases: [plain, sneaky].map(op => ({ content: c, ops: [op], origin: 'ai:x', return_content: true })) })).results as any[]
    for (const r of res) assert.equal(r.error?.code, 'pinned', JSON.stringify(r).slice(0, 200))
  } finally { rust.close() }
})

test('R3: a version saved after the engine stopped while idle is saved', { skip: !RustWorkStore.available() && 'needs the Rust engine' }, async () => {
  const s = RustWorkStore.create(mkdtempSync(join(tmpdir(), 'renat-r3-')), 'w', 'W')
  try {
    assert.equal(s.saveVersion('mix A', 'human').label, 'mix A')
    s.killEngineForTest(); await new Promise(r => setTimeout(r, 300))
    assert.equal(s.saveVersion('mix B', 'human').label, 'mix B')
    assert.deepEqual(s.versions().map(v => v.label), ['mix A', 'mix B'])
    assert.equal(s.restarts, 1)
  } finally { s.close() }
})

test('R4: a fragment inserted keeps its captured state and its protection', () => {
  let c = applyOps(emptyWork('w'), [{ op: 'pinModule', pin: reg.pinOf(H('oscillator')) } as any, osc('a', ['@state']), osc('b')], reg, 'human').next
  c = applyOps(c, [cap('a', 0.42), cap('b', 0.7)], reg, 'human').next
  const f = closure(c, { revision: 2, hash: 'x' }, ['a', 'b'], reg, 'frag')
  const target = applyOps(emptyWork('t'), [], reg, 'human').next
  const r = insertOps(f, target, reg, { x: 0, y: 0 })
  assert.ok(r.ok)
  const t = applyOps(target, r.ops, reg, 'human').next
  assert.deepEqual(t.nodes.a!.state?.value, { phase: 0.42 }); assert.deepEqual(t.nodes.a!.protected, ['@state'])
  assert.deepEqual(t.nodes.b!.state?.value, { phase: 0.7 })
  // an agent cannot set protection, so it cannot bring in a protected state (the person inserts it); without
  // that protection an agent's insert keeps the state too
  assert.throws(() => applyOps(target, r.ops, reg, 'ai:x'), (e: any) => e.code === 'forbidden')
  const f2 = closure(c, { revision: 2, hash: 'x' }, ['b'], reg, 'frag'), r2 = insertOps(f2, target, reg, { x: 0, y: 0 })
  assert.ok(r2.ok)
  assert.deepEqual(applyOps(target, r2.ops, reg, 'ai:x').next.nodes.b!.state?.value, { phase: 0.7 })
})

test('R5: the realtime graph does not take a captured state with positions outside its buffers', () => {
  const rate = 8000, L = Math.max(4, Math.ceil(0.05 * rate) + 4)
  const plan = (w: number) => ({ audio_hz: rate, control_hz: 100, duration_s: 1, loop: false,
    nodes: [{ id: 'd', kernel: 'Delay', params: { max_delay_s: 0.05, delay_s: 0.01, feedback: 0.5, mix: 0.5 }, seed: 0, state: { w, buf: new Array(L).fill(0.25) }, domain: 'audio', ins: ['in', 'time'], outs: ['out'], live: [] }],
    edges: [], externals: [], outputs: [{ node: 'd', port: 'out', channel: 0, gain: 1 }] })
  for (const w of [99920, 2.5, -1]) {
    const g = new RtGraph(plan(w) as any, 128), l = new Float32Array(128), r = new Float32Array(128)
    g.process([l, r], 128)
    assert.equal(l.filter(x => !Number.isFinite(x)).length, 0, `w ${w}`)
  }
})
