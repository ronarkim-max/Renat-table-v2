/**
 * Audio → visual link: a mesh_view node in the work takes a mesh and control signals. The batch run
 * resolves its view controls on the timeline (playback without sound); in realtime the audio thread
 * publishes the same inputs as taps after every block, matching the batch values at that time.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph, TAP_HEADER, TAP_HISTORY, tapBufferSize, tapsAt } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import { startServer } from '../src/host/server.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

function build(s: WorkStore) {
  const H = (id: string) => s.registry.native(`renat.prim.${id}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit(cmd(s, [
    ...['oscillator', 'to_control', 'sweep_tube', 'mesh_view', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 16000 },
    node('lfo', 'oscillator', { freq: 0.7, amp: 0.25 }),
    node('tone', 'oscillator', { freq: 220, shape: 'saw', amp: 0.6 }, 'audio'), node('level', 'to_control', { mode: 'rms' }), edge('e0', 'tone', 'out', 'level', 'in'),
    node('form', 'sweep_tube', { segments: 40, sides: 6 }),
    node('show', 'mesh_view', { turn: 0.1, swell: 0, scale: 1 }),
    edge('e1', 'form', 'mesh', 'show', 'mesh'), edge('e2', 'lfo', 'out', 'show', 'turn'), edge('e3', 'level', 'out', 'show', 'swell'),
    node('spk', 'audio_out', { gain: 0.5 }), edge('e4', 'tone', 'out', 'spk', 'left'),
  ])).ok)
}

test('mesh_view batch: mesh passes through, view controls = parameter + connected signal', async t => {
  const s = WorkStore.create(tmp(t), 'lv1')
  t.after(() => s.close())
  build(s)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const show = r.nodes['show']!.outputs, lfo = r.nodes['lfo']!.outputs['out'] as Float64Array, level = r.nodes['level']!.outputs['out'] as Float64Array
  assert.equal((show['shown'] as any).vertices.length, 240)
  const turn = show['turn_now'] as Float64Array, swell = show['swell_now'] as Float64Array, scale = show['scale_now'] as Float64Array
  assert.equal(turn.length, 200)
  for (let i = 0; i < 200; i += 17) {
    assert.ok(Math.abs(turn[i]! - (0.1 + lfo[i]!)) < 1e-12)
    assert.ok(Math.abs(swell[i]! - level[i]!) < 1e-12)
    assert.equal(scale[i], 1)
  }
})

test('realtime taps: after every block the audio thread publishes the mesh_view inputs = batch values at that time', async t => {
  const s = WorkStore.create(tmp(t), 'lv2')
  t.after(() => s.close())
  build(s)
  const eng = new Engine(s.registry)
  t.after(() => eng.dispose())
  const r = await eng.render(s.current.content)
  const plan = buildRtPlan(s.current.content, s.registry, r, false)
  assert.deepEqual(plan.taps!.map(x => `${x.view}.${x.input}<-${x.node}.${x.port}`).sort(), ['show.swell<-level.out', 'show.turn<-lfo.out'])
  const g = new RtGraph(plan, 128)
  const buf = new Float64Array(tapBufferSize(2))
  g.setTapBuffer(buf)
  const blk = [new Float32Array(128), new Float32Array(128)]
  const lfo = r.nodes['lfo']!.outputs['out'] as Float64Array, level = r.nodes['level']!.outputs['out'] as Float64Array
  const iTurn = plan.taps!.findIndex(x => x.input === 'turn'), iSwell = plan.taps!.findIndex(x => x.input === 'swell')
  let checked = 0, worst = 0
  for (let b = 0; b < 240; b++) {
    g.process(blk, 128)
    assert.equal(buf[0], b + 1, 'sequence advances once per block')
    const T = (b + 1) * 128
    assert.ok(Math.abs(buf[1]! - T / 16000) < 1e-12, 'timeline position of the block end')
    const k = Math.ceil((T * 100) / 16000 - 1e-9) - 1 // last control sample inside this block
    if (k < 0 || k >= 200) continue
    worst = Math.max(worst, Math.abs(buf[TAP_HEADER + iTurn]! - lfo[k]!), Math.abs(buf[TAP_HEADER + iSwell]! - level[k]!))
    checked++
  }
  assert.ok(checked > 200)
  assert.ok(worst < 1e-9, `tap vs batch max diff ${worst}`)
  // history: look up by device clock (here the timeline stands in for it: no clock given)
  const out = new Float64Array(2)
  const T = 230 * 128 / 16000 // end of callback 230 (inside the last TAP_HISTORY callbacks)
  assert.ok(240 - 230 < TAP_HISTORY)
  const pos = tapsAt(buf, 2, T, out)
  assert.ok(Math.abs(pos - T) < 1e-12)
  const kk = Math.ceil(230 * 128 * 100 / 16000 - 1e-9) - 1
  assert.ok(Math.abs(out[iTurn]! - lfo[kk]!) < 1e-9, 'value recorded for that moment, not the newest')
  // between two records: linear interpolation of the two
  const a = new Float64Array(2), b = new Float64Array(2), mid = new Float64Array(2)
  tapsAt(buf, 2, 229 * 128 / 16000, a); tapsAt(buf, 2, 230 * 128 / 16000, b); tapsAt(buf, 2, 229.5 * 128 / 16000, mid)
  for (let i = 0; i < 2; i++) assert.ok(Math.abs(mid[i]! - (a[i]! + b[i]!) / 2) < 1e-12)
  // beyond the newest / older than the history: nearest record
  tapsAt(buf, 2, 1e9, out); assert.equal(out[iTurn], buf[TAP_HEADER + iTurn])
  // a continued graph (structural edit during playback) keeps publishing into the same buffer
  const g2 = new RtGraph(plan, 128)
  g2.adopt(g)
  const seq = buf[0]!
  g2.process(blk, 128)
  assert.equal(buf[0], seq + 1)
})

test('host serves the workspace cross-origin isolated (needed to share the tap buffer with the audio thread)', async t => {
  const s = Session.create(tmp(t), 'lv3')
  const { server, ready } = startServer(s, 0)
  const { launch } = await ready
  t.after(() => { server.close(); s.close() })
  const l = await fetch(launch, { redirect: 'manual' })
  const cookie = l.headers.get('set-cookie')!.split(';')[0]!
  const page = await fetch(new URL('/', launch), { headers: { cookie } })
  assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(page.headers.get('cross-origin-embedder-policy'), 'require-corp')
})

test('tap history is keyed by the device clock: the reader gets the values of the moment being heard', () => {
  // a tiny plan: one control oscillator tapped, audio at 16 kHz, control 100 Hz
  const plan = {
    audio_hz: 16000, control_hz: 100, duration_s: 10, loop: false, externals: [], outputs: [], edges: [],
    nodes: [{ id: 'o', kernel: 'Oscillator', params: { freq: 1, amp: 1, offset: 0, phase: 0, shape: 'saw', bandlimit: false }, seed: 0, state: null, domain: 'control' as const, ins: ['freq_mod'], outs: ['out'] }],
    taps: [{ view: 'v', input: 'turn', node: 'o', port: 'out', domain: 'control' as const }],
  }
  const g = new RtGraph(plan, 128)
  const buf = new Float64Array(tapBufferSize(1))
  g.setTapBuffer(buf)
  const blk = [new Float32Array(128)]
  const start = 37.5 // the AudioContext had been running for a while when playback began
  const seen: { clock: number; v: number; pos: number }[] = []
  for (let b = 0; b < 100; b++) {
    g.process(blk, 128, start + b * 128 / 16000)
    seen.push({ clock: start + (b + 1) * 128 / 16000, v: buf[TAP_HEADER]!, pos: buf[1]! })
  }
  const out = new Float64Array(1)
  // the listener hears 47 ms behind the newest callback
  const heard = seen.at(-1)!.clock - 0.047
  const pos = tapsAt(buf, 1, heard, out)
  const j = seen.findIndex(s => s.clock >= heard)
  assert.ok(Math.abs(pos - (seen[j]!.pos - (seen[j]!.clock - heard))) < 1e-9, 'timeline position of the heard moment')
  assert.ok(out[0]! >= Math.min(seen[j - 1]!.v, seen[j]!.v) - 1e-12 && out[0]! <= Math.max(seen[j - 1]!.v, seen[j]!.v) + 1e-12)
  assert.notEqual(out[0], seen.at(-1)!.v, 'not simply the newest value')
})
