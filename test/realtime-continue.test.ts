/**
 * Editing during playback: when the realtime plan is rebuilt (a structural edit), the running graph is
 * continued (RtGraph.adopt) — timeline position, kernel state and delay-line history of unchanged nodes
 * carry over — so the sound goes on exactly as if the graph had never been reloaded.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RtGraph, STATE_FIELDS, type RtPlan } from '../src/core/rtgraph.ts'
import { KERNELS } from '../src/core/kernels.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function setup(t: any) {
  const s = WorkStore.create(tmp(t), 'rtc')
  t.after(() => s.close())
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 3, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string, delay?: number): Op =>
    ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
  const mods = ['oscillator', 'math', 'filter', 'to_audio', 'envelope', 'shaper', 'audio_out', 'noise']
  assert.ok(s.commit(cmd(s, [
    ...mods.map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 4, audio_hz: 16000 },
    node('gate', 'oscillator', { freq: 3, shape: 'square', amp: 0.5, offset: 0.5 }), node('env', 'envelope', { attack_s: 0.005, decay_s: 0.1, sustain: 0.3, release_s: 0.2 }),
    edge('g1', 'gate', 'out', 'env', 'gate'), node('envA', 'to_audio'), edge('a1', 'env', 'out', 'envA', 'in'),
    node('saw', 'oscillator', { freq: 110, shape: 'saw', bandlimit: true, amp: 0.4 }, 'audio'), node('lp', 'filter', { freq: 900, q: 5 }, 'audio'),
    edge('l1', 'saw', 'out', 'lp', 'in'), node('vca', 'math', { op: 'mul' }, 'audio'), edge('v1', 'lp', 'out', 'vca', 'a'), edge('v2', 'envA', 'out', 'vca', 'b'),
    node('fb', 'math', { op: 'add' }, 'audio'), node('fbg', 'math', { op: 'mul', b: 0.5 }, 'audio'),
    edge('k1', 'vca', 'out', 'fb', 'a'), edge('k2', 'fb', 'out', 'fbg', 'a'), edge('k3', 'fbg', 'out', 'fb', 'b', 1600),
    node('sh', 'shaper', { mode: 'soft', drive: 2 }, 'audio'), edge('s1', 'fb', 'out', 'sh', 'in'),
    node('out', 'audio_out', { gain: 0.8 }), edge('o1', 'sh', 'out', 'out', 'left'),
  ])).ok)
  const plan = () => buildRtPlan(s.current.content, s.registry, null, true)
  const edit = (ops: Op[]) => assert.ok(s.commit(cmd(s, ops)).ok)
  return { plan, edit, node, edge }
}

/** Run `total` frames in 128-frame callbacks; at frame `at` swap to `next` (continued unless fresh). */
function run(first: RtPlan, total: number, at?: number, next?: RtPlan, fresh = false) {
  let g = new RtGraph(first, 128)
  const L = new Float32Array(total), blk = [new Float32Array(128), new Float32Array(128)]
  let carried = { nodes: 0, rings: 0 }
  for (let i = 0; i < total; i += 128) {
    if (next && i === at) { const n = new RtGraph(next, 128); if (!fresh) carried = n.adopt(g); g = n }
    g.process(blk, 128)
    L.set(blk[0]!, i)
  }
  return { L, carried }
}

const maxDiff = (a: Float32Array, b: Float32Array, from: number, scale = 1) => { let d = 0; for (let i = from; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]! * scale)); return d }

test('reloading the same plan mid-playback continues bit-exactly (feedback history included)', t => {
  const { plan } = setup(t)
  const p = plan()
  const ref = run(p, 48000).L
  const at = 128 * 150 // 1.2 s: inside a gate and with the echo line full
  const cont = run(p, 48000, at, plan())
  assert.equal(maxDiff(cont.L, ref, 0), 0)
  assert.equal(cont.carried.rings, 1)
  assert.equal(cont.carried.nodes, 5, 'stateful kernels: gate, env, envA, saw, lp')
  const fresh = run(p, 48000, at, plan(), true)
  assert.ok(maxDiff(fresh.L, ref, at) > 0.05, 'without adopt the reload audibly restarts (the test can fail)')
})

test('structural edits during playback: unrelated node added → identical; gain stage inserted → same sound × gain', t => {
  const { plan, edit, node, edge } = setup(t)
  const p0 = plan()
  const ref = run(p0, 48000).L
  const at = 128 * 200
  edit([node('extra', 'noise', { kind: 'white', amp: 0.3 }, 'audio'), node('lfo', 'oscillator', { freq: 0.3 })])
  const p1 = plan()
  assert.equal(maxDiff(run(p0, 48000, at, p1).L, ref, 0), 0, 'adding nodes that do not reach the output changes nothing')
  edit([{ op: 'disconnect', id: 'o1' }, node('trim', 'math', { op: 'mul', b: 0.5 }, 'audio'), edge('t1', 'sh', 'out', 'trim', 'a'), edge('t2', 'trim', 'out', 'out', 'left')])
  const p2 = plan()
  const c = run(p0, 48000, at, p2)
  assert.ok(maxDiff(c.L.subarray(0, at), ref.subarray(0, at), 0) === 0)
  assert.ok(maxDiff(c.L, ref, at, 0.5) < 1e-6, `after the edit the output is the uninterrupted sound × 0.5 (diff ${maxDiff(c.L, ref, at, 0.5)})`)
  // changing the echo length: that delay line starts empty (history of another length is not reused), no throw
  edit([{ op: 'disconnect', id: 'k3' }, edge('k4', 'fbg', 'out', 'fb', 'b', 800)])
  const c3 = run(p0, 16000, 128 * 50, plan())
  assert.equal(c3.carried.rings, 0)
  assert.ok(c3.L.every(Number.isFinite))
})

test('STATE_FIELDS = exactly what each kernel snapshot()s (so a field copy at a boundary = snapshot/restore)', () => {
  const rnd = (n: number) => Float64Array.from({ length: n }, (_, i) => Math.sin(i * 1.7) * 2)
  for (const [name, Ctor] of Object.entries(KERNELS)) {
    const a = new Ctor(), b = new Ctor()
    if (!a.snapshot) { assert.equal(STATE_FIELDS[name], undefined, `${name} has no state but is listed`); continue }
    assert.ok(STATE_FIELDS[name], `${name} has snapshot() but no STATE_FIELDS entry: a scheduled swap would reset it`)
    const params = { freq: 3, amp: 1, offset: 0, phase: 0, shape: 'saw', bandlimit: false, rate: 5, kind: 'smooth', time_s: 0.05, q: 2, feedback: 0.3, mix: 0.5,
      attack_s: 0.01, decay_s: 0.05, sustain: 0.5, release_s: 0.1, gain: 1, leak: 0.5, initial: 0, mode: 'rms', op: 'mul', b: 1, scale_a: 1, drive: 1, level: 1, mute: false }
    for (const k of [a, b]) k.init({ ...params }, 3, 1000, 64, 4000)
    a.process([rnd(64), rnd(64)], [64, 64], [new Float64Array(64), new Float64Array(64)], 37)
    for (const f of STATE_FIELDS[name]!) { const v = (a as any)[f]; if (v instanceof Float64Array) (b as any)[f].set(v); else (b as any)[f] = v }
    assert.deepEqual(b.snapshot!(), a.snapshot!(), `${name}: copying STATE_FIELDS reproduces the snapshot`)
  }
})

test('a swap prepared earlier and applied later at a boundary inside a callback: before = old plan, from it = continued new plan', t => {
  const { plan, edit, node, edge } = setup(t)
  const p0 = plan()
  const ref = run(p0, 48000).L
  edit([{ op: 'disconnect', id: 'o1' }, node('trim', 'math', { op: 'mul', b: 0.5 }, 'audio'), edge('t1', 'sh', 'out', 'trim', 'a'), edge('t2', 'trim', 'out', 'out', 'left')])
  const p1 = plan()
  const g = new RtGraph(p0, 128)
  const out = new Float32Array(48000), blk = [new Float32Array(128), new Float32Array(128)]
  const boundary = 16050 // not a multiple of 128: the swap splits a callback
  let next: RtGraph | null = null, prep: ReturnType<RtGraph['prepareAdopt']> | null = null
  let cur = g
  for (let i = 0; i < 48000; i += 128) {
    if (i === 128 * 40) { next = new RtGraph(p1, 128); prep = next.prepareAdopt(cur) } // the edit arrives early
    if (next && boundary < i + 128) {
      const first = boundary - i
      if (first > 0) cur.process(blk, first, undefined, 0)
      next.finishAdopt(prep!)
      cur = next; next = null
      cur.process(blk, 128 - first, undefined, first)
    } else cur.process(blk, 128)
    out.set(blk[0]!, i)
  }
  let before = 0, after = 0
  for (let i = 0; i < boundary; i++) before = Math.max(before, Math.abs(out[i]! - ref[i]!))
  for (let i = boundary; i < 48000; i++) after = Math.max(after, Math.abs(out[i]! - 0.5 * ref[i]!))
  assert.equal(before, 0, 'until the boundary the old plan plays unchanged (state kept moving after prepare)')
  assert.ok(after < 1e-6, `from the boundary sample: the uninterrupted sound × 0.5 (diff ${after})`)
})

test('a plan whose delay line changed size: the write position is not carried past the new end (no NaN)', () => {
  const plan = (max: number) => ({ audio_hz: 8000, control_hz: 100, duration_s: 1, loop: false, externals: [], outputs: [{ node: 'o', port: 'out_left', channel: 0, gain: 1 }],
    edges: [{ from: 's', fromPort: 'out', to: 'd', toPort: 'in', delay: 0 }, { from: 'd', fromPort: 'out', to: 'o', toPort: 'left', delay: 0 }],
    nodes: [{ id: 's', kernel: 'Oscillator', params: { freq: 200, amp: 1, offset: 0, phase: 0, shape: 'sine', bandlimit: false }, seed: 0, state: null, domain: 'audio', ins: ['freq_mod', 'phase_mod'], outs: ['out'], live: [] },
      { id: 'd', kernel: 'Delay', params: { delay_s: 0.004, max_delay_s: max, feedback: 0.3, mix: 0.5 }, seed: 0, state: null, domain: 'audio', ins: ['in', 'time'], outs: ['out'], live: [] },
      { id: 'o', kernel: 'AudioOut', params: { gain: 1, mute: false }, seed: 0, state: null, domain: 'audio', ins: ['left', 'right'], outs: ['out_left', 'out_right'], live: [] }] } as any)
  const g = new RtGraph(plan(0.05), 128), o = [new Float32Array(128), new Float32Array(128)]
  for (let i = 0; i < 20; i++) g.process(o, 128)
  const g2 = new RtGraph(plan(0.005), 128); g2.adopt(g)
  let bad = 0
  for (let i = 0; i < 20; i++) { g2.process(o, 128); for (const x of o[0]!) if (!Number.isFinite(x)) bad++ }
  assert.equal(bad, 0)
  assert.ok((g2 as any).n[1].k.w < (g2 as any).n[1].k.buf.length)
})
