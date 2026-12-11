/**
 * How loud a work is (GET /api/loudness, src/core/loudness.ts): BS.1770 integrated loudness of the speaker output,
 * its true peak, and the output gain toward a target that keeps the true peak at -1 dBTP or below. Nothing changes.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { startServer } from '../src/host/server.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('loudness: a 1 kHz sine at -20 dBFS reads -20 LUFS; the gain toward -16 LUFS, and toward 0 LUFS held by the peak', async t => {
  const s = Session.create(join(tmp(t), 'w'), 'loud', 'Loud'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'l', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'sine', ops: [
    ...['oscillator', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 3, audio_hz: 48000 } as Op,
    { op: 'addNode', node: { id: 'o', module: H('oscillator'), label: 'o', params: { freq: 1000, amp: 0.1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'a', from: { node: 'o', port: 'out' }, to: { node: 'spk', port: 'left' } } },
    { op: 'connect', edge: { id: 'b', from: { node: 'o', port: 'out' }, to: { node: 'spk', port: 'right' } } }] }).ok)
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => server.close())
  const get = async (q = '') => (await fetch(`${base}/api/loudness${q}`, { headers: { 'x-renat-token': token } })).json()
  const r = await get()
  assert.ok(Math.abs(r.integrated_lufs + 20) < 0.15, `${r.integrated_lufs} LUFS`)
  assert.ok(Math.abs(r.true_peak_dbtp + 20) < 0.1); assert.equal(r.samples_at_or_over_full_scale, 0); assert.equal(r.lr_correlation, 1)
  assert.ok(Math.abs(r.suggested_gain_db - (-16 - r.integrated_lufs)) < 0.01, 'toward -16 LUFS')
  const r0 = await get('?target=0')
  assert.ok(Math.abs(r0.suggested_gain_db - (-1 - r0.true_peak_dbtp)) < 0.01, 'toward 0 LUFS: held so the true peak stays at -1 dBTP')
  assert.equal(s.store.current.head.revision, h.revision + 1, 'nothing changed')
})
