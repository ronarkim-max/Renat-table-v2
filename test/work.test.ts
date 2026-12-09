/**
 * First vertical: a stateful dynamic module (python3 worker, admitted at runtime) + direct editing +
 * undo/redo + save/reopen + state capture/restore + failure isolation — on real files and processes.
 */
import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, FIXTURES, makeModule, sig, tmp } from './helpers.ts'

function build(s: WorkStore): void {
  const spring = s.registry.admit(join(FIXTURES, 'damped_spring'))
  const osc = s.registry.native('renat.prim.oscillator')
  const tube = s.registry.native('renat.prim.sweep_tube')
  const pin = (h: string): Op => ({ op: 'pinModule', pin: s.registry.pinOf(h) })
  const node = (id: string, h: string, params = {}): Op => ({ op: 'addNode', node: { id, module: h, label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const r = s.commit(cmd(s, [
    pin(spring.manifest.module.hash), pin(osc.manifest.module.hash), pin(tube.manifest.module.hash),
    node('osc', osc.manifest.module.hash, { freq: 0.7, amp: 25 }), node('spring', spring.manifest.module.hash, { stiffness: 30 }), node('form', tube.manifest.module.hash),
    { op: 'connect', edge: { id: 'e1', from: { node: 'osc', port: 'out' }, to: { node: 'spring', port: 'force' } } },
    { op: 'connect', edge: { id: 'e2', from: { node: 'spring', port: 'position' }, to: { node: 'form', port: 'profile' } } },
  ], { label: 'build' }))
  assert.ok(r.ok, JSON.stringify(r))
}

const pos = (r: Awaited<ReturnType<Engine['render']>>) => Array.from(r.nodes.spring!.outputs.position as Float64Array)

test('direct edit, undo/redo and reopen reproduce the same outputs without AI', async t => {
  const dir = tmp(t)
  let s = WorkStore.create(dir, 'w1')
  build(s)
  let eng = new Engine(s.registry)
  const r1 = await eng.render(s.current.content)
  assert.equal(r1.nodes.spring!.status, 'ok')
  assert.equal(r1.nodes.form!.status, 'ok')
  assert.ok((r1.nodes.form!.outputs.mesh as any).vertices.length > 100)

  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'spring', param: 'stiffness', value: 120 }], { label: 'stiffer' })).ok)
  const r2 = await eng.render(s.current.content)
  assert.equal(r2.nodes.osc!.status, 'cached', 'unchanged upstream is not re-executed')
  assert.equal(r2.nodes.spring!.status, 'ok')
  assert.notDeepEqual(pos(r2), pos(r1))
  const editedHash = s.current.head.hash

  assert.ok(s.undo().ok)
  assert.deepEqual(pos(await eng.render(s.current.content)), pos(r1))
  assert.ok(s.redo().ok)
  assert.equal(s.current.head.hash, editedHash)
  assert.ok(s.undo().ok)
  eng.dispose()
  s.close()

  // reopen in a fresh store + engine: same head, history intact (redo still available), same output
  s = WorkStore.open(dir)
  t.after(() => s.close())
  eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  assert.equal(s.history().redo.length, 1)
  assert.deepEqual(pos(await eng.render(s.current.content)), pos(r1))
  assert.ok(s.redo().ok)
  assert.deepEqual(pos(await eng.render(s.current.content)), pos(r2))
})

test('commands are validated: stale, protected, range, unknown, type, cycle, idempotent retry', t => {
  const s = WorkStore.create(tmp(t), 'w2')
  t.after(() => s.close())
  build(s)
  const stale = cmd(s, [{ op: 'setParam', node: 'spring', param: 'mass', value: 2 }])
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'spring', param: 'mass', value: 3 }])).ok)
  assert.equal((s.commit(stale) as any).code, 'stale')
  const bad: [Op, string][] = [
    [{ op: 'setParam', node: 'spring', param: 'mass', value: 0 }, 'param-invalid'],
    [{ op: 'setParam', node: 'spring', param: 'mass', value: 'heavy' as any }, 'param-invalid'],
    [{ op: 'setParam', node: 'spring', param: 'execute', value: 1 }, 'unknown-param'],
    [{ op: 'setParam', node: 'ghost', param: 'mass', value: 1 }, 'unknown-node'],
    [{ op: 'connect', edge: { id: 'c', from: { node: 'form', port: 'mesh' }, to: { node: 'spring', port: 'force' } } }, 'port-type'],
    [{ op: 'connect', edge: { id: 'c', from: { node: 'osc', port: 'out' }, to: { node: 'spring', port: 'force' } } }, 'input-occupied'],
  ]
  for (const [op, code] of bad) assert.equal((s.commit(cmd(s, [op])) as any).code, code, JSON.stringify(op))
  const math = s.registry.native('renat.prim.math').manifest.module.hash
  assert.equal((s.commit(cmd(s, [
    { op: 'pinModule', pin: s.registry.pinOf(math) },
    { op: 'addNode', node: { id: 'gain', module: math, label: 'gain', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'c1', from: { node: 'spring', port: 'velocity' }, to: { node: 'gain', port: 'a' } } },
    { op: 'connect', edge: { id: 'c2', from: { node: 'gain', port: 'out' }, to: { node: 'osc', port: 'freq_mod' } } },
  ])) as any).code, 'cycle')
  // protection: a human protects; AI cannot change the value nor the protection
  assert.ok(s.commit(cmd(s, [{ op: 'setProtected', node: 'spring', params: ['damping'] }])).ok)
  assert.equal((s.commit(cmd(s, [{ op: 'setParam', node: 'spring', param: 'damping', value: 5 }], { origin: 'ai:renat' })) as any).code, 'protected')
  assert.equal((s.commit(cmd(s, [{ op: 'setProtected', node: 'spring', params: [] }], { origin: 'ai:renat' })) as any).code, 'forbidden')
  // a multi-op command is atomic: one bad op leaves no trace
  const before = s.current.head
  assert.equal(s.commit(cmd(s, [{ op: 'setParam', node: 'spring', param: 'mass', value: 4 }, { op: 'setParam', node: 'spring', param: 'mass', value: -1 }])).ok, false)
  assert.deepEqual(s.current.head, before)
  // retried delivery of the same command id is applied once
  const c = cmd(s, [{ op: 'setParam', node: 'spring', param: 'mass', value: 5 }])
  const a = s.commit(c), b = s.commit(c)
  assert.ok(a.ok && b.ok && b.reused)
  assert.equal(a.head.revision, b.head.revision)
})

test('knob drags coalesce into one undo step; journal survives a torn write', t => {
  const dir = tmp(t)
  let s = WorkStore.create(dir, 'w3')
  build(s)
  const base = s.current.head.hash
  for (const v of [31, 32, 33, 34]) assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'spring', param: 'stiffness', value: v }], { coalesceKey: 'param:spring:stiffness' })).ok)
  assert.equal(s.history().undo.length, 2)
  assert.ok(s.undo().ok)
  assert.equal(s.current.head.hash, base)
  assert.ok(s.redo().ok)
  const head = s.current.head
  s.close()
  appendFileSync(join(dir, 'journal.jsonl'), '{"seq":99,"kind":"comm') // crash mid-append
  s = WorkStore.open(dir)
  t.after(() => s.close())
  assert.deepEqual(s.current.head, head)
})

test('tampered snapshots and modules are refused on reopen', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'w4')
  build(s)
  const h = s.current.head.hash
  s.close()
  const spring = JSON.parse(readFileSync(join(FIXTURES, 'damped_spring', 'module.json'), 'utf8')).module.hash
  const src = join(dir, 'modules', spring, 'module.py')
  const orig = readFileSync(src, 'utf8')
  writeFileSync(src, orig + '\n# changed\n')
  assert.throws(() => WorkStore.open(dir), /hash mismatch/)
  writeFileSync(src, orig)
  const snap = join(dir, 'snapshots', `${h}.json`)
  writeFileSync(snap, readFileSync(snap, 'utf8').replace('"stiffness":30', '"stiffness":31'))
  assert.throws(() => WorkStore.open(dir), /corrupt/)
})

test('captured module state is stored in the work and restored on reopen (resume == uninterrupted)', async t => {
  const dir = tmp(t)
  let s = WorkStore.create(dir, 'w5')
  build(s)
  let eng = new Engine(s.registry)
  const full = pos(await eng.render(s.current.content))
  const rate = s.current.content.clock.rate_hz
  const at = 3.0
  const cap = await eng.render(s.current.content, { capture: { node: 'spring', at_s: at } })
  assert.deepEqual(pos(cap), full, 'capturing does not change the run')
  const state = cap.nodes.spring!.captured!
  assert.ok(s.commit(cmd(s, [{ op: 'captureState', node: 'spring', state: { value: state.value, at_s: state.at_s, module: s.current.content.nodes.spring!.module } }])).ok)
  eng.dispose()
  s.close()

  s = WorkStore.open(dir)
  t.after(() => s.close())
  eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const content = s.current.content
  assert.equal(content.nodes.spring!.state!.at_s, at)
  // run from the captured state for the remaining span with the same force tail
  const k = Math.round(at * rate)
  const tail = await eng.render({ ...content, clock: { rate_hz: rate, duration_s: content.clock.duration_s - at }, nodes: { ...content.nodes, osc: { ...content.nodes.osc!, params: { ...content.nodes.osc!.params, phase: (0.7 * at) % 1 } } } })
  const resumed = pos(tail)
  const expect = full.slice(k)
  assert.equal(resumed.length, expect.length)
  for (let i = 0; i < expect.length; i++) assert.ok(Math.abs(resumed[i]! - expect[i]!) < 1e-6, `sample ${i}: ${resumed[i]} vs ${expect[i]}`)
  // a rebuild-class parameter starts a new run: the captured state is dropped
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'spring', param: 'x0', value: 0.5 }])).ok)
  assert.equal(s.current.content.nodes.spring!.state, null)
})

test('a crashing or hanging module is isolated; the rest keeps playing and recovers after a fix', async t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'w6')
  t.after(() => s.close())
  const mk = (name: string, body: string) => makeModule(join(tmp(t), name), {
    id: `test.${name}`, cls: 'M', ports: [sig('in', 'in', '1', { optional: true }), sig('out', 'out')], params: [{ id: 'mode', type: 'integer', default: 0, range: [0, 2], update: 'live' }],
    code: `import numpy as np, os, time\nclass M:\n    def init(self, p, seed):\n        self.p = p\n        return {}\n    def step(self, inputs, n, rate_hz):\n${body}\n        return {"out": np.asarray(inputs.get("in", np.zeros(n))) * 2}\n`,
    fixture: { id: `t.${name}`, cases: [{ id: 'ok', params: { mode: 0 }, n: 4, rate_hz: 10, expect: { out: [{ check: 'finite' }] } }] },
  })
  const flaky = s.registry.admit(mk('flaky', '        if self.p["mode"] == 1:\n            os._exit(3)\n        if self.p["mode"] == 2:\n            time.sleep(60)'))
  const osc = s.registry.native('renat.prim.oscillator'), math = s.registry.native('renat.prim.math')
  const node = (id: string, h: string): Op => ({ op: 'addNode', node: { id, module: h, label: id, params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const H = (e: typeof osc) => e.manifest.module.hash
  assert.ok(s.commit(cmd(s, [
    { op: 'pinModule', pin: s.registry.pinOf(H(flaky)) }, { op: 'pinModule', pin: s.registry.pinOf(H(osc)) }, { op: 'pinModule', pin: s.registry.pinOf(H(math)) },
    node('osc', H(osc)), node('flaky', H(flaky)), node('after', H(math)), node('other', H(math)),
    { op: 'connect', edge: { id: 'a', from: { node: 'osc', port: 'out' }, to: { node: 'flaky', port: 'in' } } },
    { op: 'connect', edge: { id: 'b', from: { node: 'flaky', port: 'out' }, to: { node: 'after', port: 'a' } } },
    { op: 'connect', edge: { id: 'c', from: { node: 'osc', port: 'out' }, to: { node: 'other', port: 'a' } } },
  ])).ok)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const good = await eng.render(s.current.content)
  assert.equal(good.nodes.flaky!.status, 'ok')
  const goodOut = Array.from(good.nodes.flaky!.outputs.out as Float64Array)

  for (const mode of [1, 2]) {
    assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'flaky', param: 'mode', value: mode }])).ok)
    const t0 = performance.now()
    const bad = await eng.render(s.current.content)
    assert.equal(bad.nodes.flaky!.status, 'failed', `mode ${mode}`)
    assert.match(bad.nodes.flaky!.error!, mode === 1 ? /exited|crash/ : /exceeded/)
    assert.ok(bad.nodes.flaky!.stale, 'last good output kept')
    assert.deepEqual(Array.from(bad.nodes.flaky!.outputs.out as Float64Array), goodOut)
    assert.ok(['ok', 'cached'].includes(bad.nodes.after!.status), 'dependant keeps running on the last good output')
    assert.equal(bad.nodes.other!.status, 'cached', 'independent branch unaffected')
    if (mode === 2) assert.ok(performance.now() - t0 < 6000, 'timeout enforced by wall_s')
  }
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'flaky', param: 'mode', value: 0 }])).ok)
  const fixed = await eng.render(s.current.content)
  assert.ok(['ok', 'cached'].includes(fixed.nodes.flaky!.status))
  assert.equal(fixed.nodes.flaky!.stale, false)
  // new input forces execution: a fresh worker replaces the dead one
  assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'osc', param: 'amp', value: 3 }])).ok)
  const rerun = await eng.render(s.current.content)
  assert.equal(rerun.nodes.flaky!.status, 'ok')
})

// A long session (thousands of small edits) must not keep every revision in memory: the snapshot cache is
// bounded; older revisions are read back (and verified) from disk when undo or a version needs them.
test('snapshot cache is bounded; old revisions still load and undo walks back past the cache', t => {
  const dir = tmp(t)
  const s = WorkStore.create(dir, 'cache')
  t.after(() => s.close())
  const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
  assert.ok(s.commit(cmd(s, [{ op: 'pinModule', pin: s.registry.pinOf(H) }, { op: 'addNode', node: { id: 'o', module: H, label: 'o', params: {}, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } }])).ok)
  const first = s.current.head.hash
  for (let i = 0; i < 400; i++) assert.ok(s.commit(cmd(s, [{ op: 'setParam', node: 'o', param: 'freq', value: 1 + i / 1000 }])).ok)
  assert.ok(s.cachedSnapshots <= WorkStore.CACHE_SIZE, `${s.cachedSnapshots} cached`)
  assert.equal(s.load(first).nodes['o']!.params['freq'], 0.5, 'an old revision (the default value) is read back from disk')
  for (let i = 0; i < 300; i++) assert.ok(s.undo().ok)
  assert.equal(s.current.content.nodes['o']!.params['freq'], 1 + 99 / 1000)
})
