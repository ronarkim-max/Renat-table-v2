/**
 * Fragments (V1 Capture/Closure, adapted): cut part of a work out with what it needs, keep it in a library
 * shared by works, put it into another work as one undoable command — where it runs exactly as it did.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { FragmentLibrary } from '../src/core/fragments.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { FIXTURES, tmp } from './helpers.ts'

function open(t: any, dir: string, workId: string, lib: string) {
  const s = Session.create(dir, workId, workId)
  s.library = new FragmentLibrary(lib)
  t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, at = { x: 0, y: 0 }, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 4, protected: [], state: null, at, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  const commit = (ops: Op[], origin = 'human') => { const h = s.store.current.head; return s.commit({ commandId: `c${h.revision}-${origin}`, expectedRevision: h.revision, expectedHash: h.hash, origin, label: 'edit', ops }) }
  const pins = (...ms: string[]): Op[] => ms.map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op)
  return { s, H, node, edge, commit, pins }
}
const BELL = ['ping', 'pitchA', 'bell', 'bEnv', 'bEnvA', 'bVca', 'echo']

function source(t: any, root: string, lib: string) {
  const w = open(t, join(root, 'src'), 'drone', lib)
  const { node, edge, commit, pins } = w
  assert.ok(commit([...pins('chance', 'to_audio', 'oscillator', 'envelope', 'math', 'delay', 'mix', 'audio_out'),
    { op: 'setClock', rate_hz: 200, duration_s: 3, audio_hz: 8000 },
    node('ping', 'chance', { rate_hz: 2, min_gap_s: 0.2, values: '440 660' }, { x: 100, y: 100 }),
    node('pitchA', 'to_audio', {}, { x: 300, y: 80 }), edge('f', 'ping', 'value', 'pitchA', 'in'),
    node('bell', 'oscillator', { freq: 0, amp: 0.25 }, { x: 500, y: 80 }, 'audio'), edge('fm', 'pitchA', 'out', 'bell', 'freq_mod'),
    node('bEnv', 'envelope', { attack_s: 0.002, decay_s: 0.4, sustain: 0, release_s: 0.1 }, { x: 300, y: 200 }), edge('g', 'ping', 'gate', 'bEnv', 'gate'),
    node('bEnvA', 'to_audio', {}, { x: 500, y: 200 }), edge('ea', 'bEnv', 'out', 'bEnvA', 'in'),
    node('bVca', 'math', { op: 'mul' }, { x: 700, y: 140 }, 'audio'), edge('v1', 'bell', 'out', 'bVca', 'a'), edge('v2', 'bEnvA', 'out', 'bVca', 'b'),
    node('echo', 'delay', { delay_s: 0.3, feedback: 0.5, mix: 0.4 }, { x: 900, y: 140 }, 'audio'), edge('ec', 'bVca', 'out', 'echo', 'in'),
    node('drone', 'oscillator', { freq: 55, shape: 'saw' }, { x: 700, y: 400 }, 'audio'),
    node('out', 'mix', { g1: 0.5, g2: 0.8 }, { x: 1100, y: 200 }, 'audio'), edge('o1', 'drone', 'out', 'out', 'in1'), edge('o2', 'echo', 'out', 'out', 'in2'),
    node('spk', 'audio_out', {}, { x: 1300, y: 200 }), edge('sp', 'out', 'out', 'spk', 'left'),
  ]).ok)
  // a human's intent that must travel: protection, a time range, a relation inside, and one that is cut
  assert.ok(commit([
    { op: 'setProtected', node: 'echo', params: ['feedback'] },
    { op: 'setRegions', node: 'bell', param: 'amp', regions: [{ from_s: 1, to_s: 2, mode: 'mul', amount: 0.5 }] },
    { op: 'putConstraint', constraint: { id: 'k1', a: { node: 'bEnv', param: 'decay_s' }, b: { node: 'echo', param: 'delay_s' }, rel: 'order', tolerance: 0 } },
    { op: 'putConstraint', constraint: { id: 'k2', a: { node: 'echo', param: 'mix' }, b: { node: 'out', param: 'g2' }, rel: 'order', tolerance: 0 } },
  ] as Op[]).ok)
  return w
}

test('cut out: closure lists what was cut; the library keeps it once; the work is unchanged', async t => {
  const root = tmp(t), lib = join(root, 'lib')
  const { s } = source(t, root, lib)
  const head = { ...s.store.current.head }
  const r = s.saveFragment(BELL, 'random bell')
  assert.ok(r.ok, (r as any).message)
  const f = r.fragment
  assert.equal(f.verdict, 'runnable')
  assert.deepEqual(f.source, { workId: 'drone', title: 'drone', revision: head.revision, hash: head.hash })
  assert.equal(f.nodes.length, 7); assert.equal(f.edges.length, 7, 'f, fm, g, ea, v1, v2, ec are inside; o2 (echo → out) is cut')
  assert.deepEqual(f.cut.inputs, [])
  assert.deepEqual(f.cut.outputs, [{ node: 'echo', port: 'out', to: [{ node: 'out', port: 'in2' }] }])
  assert.deepEqual(f.constraints.map(c => c.id), ['k1']); assert.deepEqual(f.cut.constraints, ['k2'])
  assert.deepEqual(f.nodes.find(n => n.id === 'echo')!.protected, ['feedback'])
  assert.equal(f.nodes.find(n => n.id === 'bell')!.regions!['amp']!.length, 1)
  assert.deepEqual(f.state.filter(x => x.stateful).map(x => x.node).sort(), ['bEnv', 'bEnvA', 'bell', 'echo', 'pitchA', 'ping'].sort())
  assert.equal(s.saveFragment(BELL, 'random bell').ok && (s.saveFragment(BELL, 'random bell') as any).id, r.id, 'same cut, same id')
  assert.deepEqual(s.library.list().map(x => [x.id, x.title, x.verdict, x.nodes, x.cut_inputs]), [[r.id, 'random bell', 'runnable', 7, []]])
  assert.deepEqual(s.store.current.head, head, 'cutting out changes nothing in the work')
  // a part with a cut input reports it (optional here: native inputs are all optional)
  const g = s.saveFragment(['bEnv', 'bEnvA', 'bVca'], 'gated vca')
  assert.ok(g.ok)
  assert.deepEqual(g.fragment.cut.inputs.map(i => [i.node, i.port, i.required, `${i.was.node}.${i.was.port}`]), [['bEnv', 'gate', false, 'ping.gate'], ['bVca', 'a', false, 'bell.out']])
  assert.equal(g.fragment.verdict, 'runnable')
  assert.equal(s.saveFragment(['nope'], 'x').ok, false)
})

test('put into another work: fresh ids, placed at a point, one undo step, and it sounds the same there', async t => {
  const root = tmp(t), lib = join(root, 'lib')
  const src = source(t, root, lib)
  const id = (src.s.saveFragment(BELL, 'random bell') as any).id
  const srcRender = await src.s.render()
  const dst = open(t, join(root, 'dst'), 'pulse', lib)
  // the target already has an `echo` and its own timeline; the fragment must not collide
  assert.ok(dst.commit([...dst.pins('delay', 'chance'), { op: 'setClock', rate_hz: 200, duration_s: 3, audio_hz: 8000 },
    dst.node('echo', 'delay', {}, { x: 0, y: 0 }, 'audio'), dst.node('clk', 'chance', { rate_hz: 4 })]).ok)
  const before = { ...dst.s.store.current.head }
  assert.deepEqual(dst.s.library.list().map(x => x.id), [id], 'the library is shared by works')
  const r = dst.s.insertFragment(id, { x: 400, y: 300 }, {}, 'human', before)
  assert.ok(r.ok, (r as any).message)
  const c = dst.s.store.current.content
  assert.ok(c.nodes['echo_2'] && c.nodes['echo']!.params['delay_s'] === 0.25, 'the existing echo is untouched; the fragment one is echo_2')
  assert.deepEqual(c.nodes['ping']!.at, { x: 400, y: 320 }, 'top-left of the fragment (100, 80) lands at (400, 300)')
  assert.deepEqual(c.nodes['echo_2']!.protected, ['feedback'])
  assert.equal(c.edges['ec'] ? c.edges['ec'].to.node : '', 'echo_2')
  assert.deepEqual(Object.values(c.constraints ?? {}).map(k => [k.a.node, k.b.node]), [['bEnv', 'echo_2']])
  assert.equal(dst.s.store.current.head.revision, before.revision + 1, 'one command')
  // same nodes, same seeds, same clock → the same sound as in the source work
  const out = await dst.s.render()
  const a = srcRender.nodes['echo']!.outputs['out'] as Float64Array, b = out.nodes['echo_2']!.outputs['out'] as Float64Array
  assert.equal(a.length, b.length)
  let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!))
  assert.equal(d, 0)
  // one undo removes all of it; redo brings it back; it survives reopen
  assert.ok(dst.s.undo().ok)
  assert.deepEqual(Object.keys(dst.s.store.current.content.nodes).sort(), ['clk', 'echo'])
  assert.ok(dst.s.redo().ok)
  const head = { ...dst.s.store.current.head }
  dst.s.close()
  const again = Session.open(join(root, 'dst'))
  t.after(() => again.close())
  assert.deepEqual(again.store.current.head, head)
  assert.ok(again.store.current.content.nodes['echo_2'])
})

test('bind a cut input to the target; agents go through the usual checks', async t => {
  const root = tmp(t), lib = join(root, 'lib')
  const src = source(t, root, lib)
  const gid = (src.s.saveFragment(['bEnv', 'bEnvA', 'bVca'], 'gated vca') as any).id
  const dst = open(t, join(root, 'dst'), 'other', lib)
  assert.ok(dst.commit([...dst.pins('chance'), dst.node('trig', 'chance', { rate_hz: 3 })]).ok)
  const h = { ...dst.s.store.current.head }
  assert.equal(dst.s.insertFragment(gid, { x: 0, y: 0 }, { 'bEnv.nope': { node: 'trig', port: 'gate' } }, 'human', h).ok, false)
  assert.equal(dst.s.insertFragment(gid, { x: 0, y: 0 }, { 'bEnv.gate': { node: 'ghost', port: 'gate' } }, 'human', h).ok, false)
  const r = dst.s.insertFragment(gid, { x: 0, y: 0 }, { 'bEnv.gate': { node: 'trig', port: 'gate' } }, 'human', h)
  assert.ok(r.ok, (r as any).message)
  assert.ok(Object.values(dst.s.store.current.content.edges).some(e => e.from.node === 'trig' && e.to.node === 'bEnv' && e.to.port === 'gate'))
  // an agent inserting a fragment that carries a human's protection does not apply it: it waits for a person
  const bid = (src.s.saveFragment(BELL, 'random bell') as any).id
  const h2 = { ...dst.s.store.current.head }
  const ag = dst.s.insertFragment(bid, { x: 0, y: 500 }, {}, 'ai:test', h2) as any
  assert.equal(ag.ok, false)
  assert.equal(ag.code, 'conflict-pending')
  assert.deepEqual(dst.s.store.current.head, h2, 'nothing applied')
})

test('a stored (non-native) module travels with the fragment; only a person brings it into another work, through validation', async t => {
  const root = tmp(t), lib = join(root, 'lib')
  const src = source(t, root, lib)
  const spring = src.s.store.registry.admit(join(FIXTURES, 'damped_spring')).manifest.module.hash
  assert.ok(src.commit([{ op: 'pinModule', pin: src.s.store.registry.pinOf(spring) }, { op: 'addNode', node: { id: 'spr', module: spring, label: 'spring', params: { stiffness: 20 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'push', module: src.H('oscillator'), label: 'push', params: { freq: 0.7, shape: 'square', amp: 3 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    src.edge('pf', 'push', 'out', 'spr', 'force')]).ok)
  const sf = src.s.saveFragment(['push', 'spr'], 'pushed spring')
  assert.ok(sf.ok)
  assert.deepEqual(sf.fragment.carried, [spring])
  assert.equal(sf.fragment.verdict, 'runnable')
  assert.match(sf.fragment.reasons[0]!, /travels with the fragment; a person admits it/)
  const srcOut = (await src.s.render()).nodes['spr']!.outputs['position'] as Float64Array
  const dst = open(t, join(root, 'dst'), 'other', lib)
  assert.ok(dst.commit([{ op: 'setClock', rate_hz: 200, duration_s: 3, audio_hz: 8000 }]).ok)
  assert.equal(dst.s.store.registry.get(spring), undefined, 'the other work does not hold the module')
  const ag = dst.s.insertFragment(sf.id, { x: 0, y: 0 }, {}, 'ai:test', { ...dst.s.store.current.head }) as any
  assert.equal(ag.code, 'needs-person'); assert.equal(dst.s.store.registry.get(spring), undefined, 'an agent does not bring a module in')
  const ok = dst.s.insertFragment(sf.id, { x: 0, y: 0 }, {}, 'human', { ...dst.s.store.current.head })
  assert.ok(ok.ok, (ok as any).message)
  assert.ok(dst.s.store.registry.get(spring)?.kind === 'stored', 'admitted into this work after validation')
  const out = (await dst.s.render()).nodes['spr']!.outputs['position'] as Float64Array
  let d = 0; for (let i = 0; i < out.length; i++) d = Math.max(d, Math.abs(out[i]! - srcOut[i]!))
  assert.equal(d, 0, 'the carried module runs the same in the other work')
  // a tampered copy in the library does not get in
  const { appendFileSync } = await import('node:fs')
  appendFileSync(join(lib, 'modules', spring, 'module.py'), '\n# changed\n')
  const third = open(t, join(root, 'third'), 'third', lib)
  const x = third.s.insertFragment(sf.id, { x: 0, y: 0 }, {}, 'human', { ...third.s.store.current.head }) as any
  assert.equal(x.ok, false); assert.equal(x.code, 'cannot-insert'); assert.equal(third.s.store.registry.get(spring), undefined)
})
