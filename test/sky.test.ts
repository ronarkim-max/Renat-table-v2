import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '../src/host/session.ts'
import type { Op } from '../src/core/types.ts'

// mesh_view 0.1.18: the sun as signals, both ways. Its time ranges come out as signals the rest of the work can
// use (a tone gated by the daylight), and a signal into it moves it (an LFO swings the sun).
test('the sun as signals: ranges out as sun_*_now and daylight_now; a signal in moves it; a sound follows the light', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sky-'))
  const s = Session.create(dir, 'sky', 'Sky signals')
  try {
    const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
    const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
      ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 1, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
    const edge = (k: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: k, from: { node: a, port: ap }, to: { node: b, port: bp } } })
    const ops: Op[] = [...['sweep_tube', 'mesh_view', 'oscillator', 'to_audio', 'math', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
      { op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 8000 } as Op,
      node('form', 'sweep_tube', {}), node('show', 'mesh_view', { render: 'studio', environment: 'sky' }), edge('e0', 'form', 'mesh', 'show', 'mesh'),
      { op: 'setRegions', node: 'show', param: 'sun_elevation', regions: [{ from_s: 0, to_s: 2, mode: 'ramp', amount: 40, to: 0 }] } as Op,
      // an LFO swings the sun around (degrees added to sun_azimuth)
      node('swing', 'oscillator', { freq: 1, amp: 30 }), edge('e1', 'swing', 'out', 'show', 'sun_azimuth'),
      // a tone as loud as the daylight
      node('tone', 'oscillator', { freq: 220, amp: 1 }, 'audio'), node('dayA', 'to_audio'), edge('e2', 'show', 'daylight_now', 'dayA', 'in'),
      node('lit', 'math', { op: 'mul' }, 'audio'), edge('e3', 'tone', 'out', 'lit', 'a'), edge('e4', 'dayA', 'out', 'lit', 'b'),
      node('spk', 'audio_out', { gain: 0.5 }), edge('e5', 'lit', 'out', 'spk', 'left'), edge('e6', 'lit', 'out', 'spk', 'right')]
    const h = s.store.current.head
    const r = s.commit({ commandId: 'c0', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'sky signals', ops }) as any
    assert.ok(r.ok, r.message)
    const out = await s.render()
    for (const [id, n] of Object.entries(out.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
    const o = out.nodes.show!.outputs
    const el = o.sun_elevation_now as Float64Array, az = o.sun_azimuth_now as Float64Array, day = o.daylight_now as Float64Array
    assert.ok(Math.abs(el[0]! - 40) < 0.5 && el[el.length - 1]! < 1, `elevation ramps 40 -> 0: ${el[0]} ${el[el.length - 1]}`)
    const azMax = Math.max(...az), azMin = Math.min(...az)
    assert.ok(azMax > -40 + 25 && azMin < -40 - 25, `the LFO swings the azimuth around -40 by 30: ${azMin}..${azMax}`)
    assert.equal(day[0], 1, 'a high sun: full daylight')
    assert.ok(day[day.length - 1]! < 0.1, 'the sun set: little daylight')
    // the sound follows the light: loud at the start, nearly silent at the end
    const L = out.nodes.spk!.outputs.out_left as Float64Array, q = Math.floor(L.length / 8)
    const rms = (a: number, b: number) => Math.sqrt(L.subarray(a, b).reduce((p, x) => p + x * x, 0) / (b - a))
    assert.ok(rms(0, q) > 5 * rms(L.length - q, L.length), `louder in daylight than at dusk: ${rms(0, q)} vs ${rms(L.length - q, L.length)}`)
  } finally { s.close(); rmSync(dir, { recursive: true, force: true }) }
})
