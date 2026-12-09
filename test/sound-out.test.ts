/** Sound out: WAV export of the speaker output, and captured moments that keep their revision's sound after the work moves on. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeWav, encodeWav } from '../src/core/wav.ts'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('WAV: 32-bit float round-trips exactly (as float32); 16-bit clips and counts what it clipped', () => {
  const L = Float64Array.from([0, 0.5, -0.25, 1.5, -2]), R = Float64Array.from([0.1, 0.2, 0.3, 0.4, 0.5])
  const f = encodeWav([L, R], 8000, 32)
  const d = decodeWav(f.bytes)
  assert.equal(d.rate, 8000); assert.equal(d.bits, 32); assert.equal(f.clipped, 2)
  assert.deepEqual([...d.channels[0]!], [...L].map(x => Math.fround(x)))
  assert.deepEqual([...d.channels[1]!], [...R].map(x => Math.fround(x)))
  const i = decodeWav(encodeWav([L, R], 8000, 16).bytes)
  assert.equal(i.bits, 16); assert.equal(i.channels[0]![3], 1); assert.equal(i.channels[0]![4], -1)
  assert.ok(Math.abs(i.channels[0]![1]! - 0.5) < 1 / 32767)
})

test('export = the speaker output (all audio_out nodes summed); a capture keeps its revision after edits and reopen', async t => {
  const dir = tmp(t)
  const s = Session.create(dir, 'snd', 'Sound')
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
  const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  const commit = (ops: Op[]) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'edit', ops }); assert.ok(r.ok, JSON.stringify(r)) }
  commit([...['oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 8000 },
    node('a', 'oscillator', { freq: 220, amp: 0.5 }, 'audio'), node('b', 'oscillator', { freq: 330, amp: 0.25 }, 'audio'),
    node('s1', 'audio_out', { gain: 1 }), node('s2', 'audio_out', { gain: 0.5 }), edge('e1', 'a', 'out', 's1', 'left'), edge('e2', 'b', 'out', 's2', 'right')])
  const r = await s.render()
  const A = r.nodes['a']!.outputs['out'] as Float64Array, B = r.nodes['b']!.outputs['out'] as Float64Array
  const full = await s.exportWav()
  assert.ok(full.ok)
  const w = decodeWav(full.bytes)
  assert.equal(w.channels[0]!.length, 16000); assert.equal(full.seconds, 2)
  // audio_out copies left into right when right is unconnected: s1 gives a to both sides; s2 gives b × 0.5 to the right only
  // the Rust engine renders what the speakers get: each audio_out added into the f32 device channel in
  // turn; the TypeScript fallback sums the batch outputs in f64 (one f32 rounding at the end)
  const rust = s.lastAudioEngine.engine === 'rust'
  for (let i = 0; i < 16000; i += 37) {
    assert.equal(w.channels[0]![i], Math.fround(A[i]!))
    assert.equal(w.channels[1]![i], rust ? Math.fround(Math.fround(A[i]!) + 0.5 * B[i]!) : Math.fround(A[i]! + 0.5 * B[i]!))
  }
  const part = await s.exportWav({ from_s: 0.5, to_s: 0.75 })
  assert.ok(part.ok); assert.equal(decodeWav(part.bytes).channels[0]!.length, 2000)
  assert.equal((await s.exportWav({ from_s: 1, to_s: 1 })).ok, false)
  // capture this moment, then change the sound; the capture still sounds like the revision it was taken from
  const c = s.capture(0.5, 1.0, 'nice bit', 'human')
  assert.ok(c.ok)
  assert.equal(s.capture(1, 3, 'x', 'human').ok, false, 'past the end')
  const before = decodeWav((await s.exportWav({ from_s: 0.5, to_s: 1.0 }) as any).bytes).channels[0]!
  commit([{ op: 'setParam', node: 'a', param: 'freq', value: 440 }])
  const now = decodeWav((await s.exportWav({ from_s: 0.5, to_s: 1.0 }) as any).bytes).channels[0]!
  assert.ok(now.some((x, i) => x !== before[i]), 'the work sounds different now')
  const cap = (c as any).capture
  const then = decodeWav((await s.exportWav({ hash: cap.hash, from_s: cap.from_s, to_s: cap.to_s }) as any).bytes).channels[0]!
  assert.deepEqual([...then], [...before], 'the capture is the sound of its revision')
  s.close()
  const again = Session.open(dir)
  t.after(() => again.close())
  assert.deepEqual(again.captures().map(x => [x.label, x.revision, x.from_s, x.to_s, x.sound]), [['nice bit', 1, 0.5, 1.0, 'recomputed from the revision']])
  const after = decodeWav((await again.exportWav({ hash: cap.hash, from_s: 0.5, to_s: 1.0 }) as any).bytes).channels[0]!
  assert.deepEqual([...after], [...before], 'and after reopen')
})
