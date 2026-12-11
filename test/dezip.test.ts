/**
 * Dezippering (oscillator 0.1.3, `smooth_s`): a ramp drawn in a time range reaches the kernel one control sample
 * at a time; 0.1.3 goes to each new amp/offset in a straight line over smooth_s, so a fast swell has no 200 Hz
 * staircase. Works pinned to 0.1.2 keep the staircase (their sound does not change); smooth_s 0 is 0.1.2's
 * behaviour; a jump into the middle of a glide (a captured state) continues it exactly.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { ARCHIVE } from '../src/core/primitives-archive/index.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

/** dB of the band 200 Hz below and above a 1 kHz carrier, relative to it, over [a, a+n) (Goertzel, Hann). */
function sidebands(x: Float64Array, a: number, n: number): number {
  const g = (f: number) => { const w = 2 * Math.PI * f / 48000, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = 0; i < n; i++) { const v = x[a + i]! * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)) + c * s1 - s2; s2 = s1; s1 = v } return Math.sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) }
  return 20 * Math.log10(Math.max(g(800), g(1200)) / g(1000))
}

async function swell(t: any, module: 'current' | '0.1.2', smooth?: number): Promise<Float64Array> {
  const s = Session.create(join(tmp(t), 'w'), 'z', 'Z'); t.after(() => s.close())
  const H = module === 'current' ? s.store.registry.native('renat.prim.oscillator').manifest.module.hash
    : ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.oscillator' && a.manifest.module.version === '0.1.2')!.manifest.module.hash
  const h = s.store.current.head
  const r = s.commit({ commandId: 'z', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'swell', ops: [
    { op: 'pinModule', pin: s.store.registry.pinOf(H) }, { op: 'setClock', rate_hz: 200, duration_s: 1, audio_hz: 48000 },
    { op: 'addNode', node: { id: 'o', module: H, label: 'o', params: { freq: 1000, amp: 0, ...(smooth !== undefined ? { smooth_s: smooth } : {}) }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
    { op: 'setRegions', node: 'o', param: 'amp', regions: [{ from_s: 0.5, to_s: 0.7, mode: 'ramp', amount: 0, to: 1 }] }] as Op[] }) as any
  assert.ok(r.ok, r.message)
  return (await s.render()).nodes['o']!.outputs['out'] as Float64Array
}

test('oscillator 0.1.3: a 0.2 s swell has no staircase (sidebands below -90 dB); 0.1.2 pins keep theirs (-41 dB); smooth_s 0 is 0.1.2', async t => {
  const now = await swell(t, 'current'), old = await swell(t, '0.1.2'), off = await swell(t, 'current', 0)
  const sNow = sidebands(now, 24000, 9600), sOld = sidebands(old, 24000, 9600)
  assert.ok(sNow < -90, `0.1.3: ${sNow.toFixed(1)} dB`)
  assert.ok(sOld > -45 && sOld < -35, `0.1.2: ${sOld.toFixed(1)} dB`)
  assert.deepEqual(Array.from(off), Array.from(old), 'smooth_s 0 = 0.1.2, sample for sample')
  // the glide follows the drawn ramp, one control sample (5 ms) behind: at 0.6 s the amplitude is the ramp's at 0.595 s
  let peak = 0; for (let i = 28800 - 48; i < 28800 + 48; i++) peak = Math.max(peak, Math.abs(now[i]!))
  assert.ok(Math.abs(peak - 0.475) < 0.01, `amplitude at 0.6 s ${peak.toFixed(4)}`)
})

test('oscillator 0.1.3: a captured state in the middle of a glide continues it exactly (kernel restore)', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const K = KERNELS['Oscillator'] as unknown as new () => { init: Function; set: Function; process: Function; snapshot: () => any; restore: (s: any) => void }
  const p = { freq: 440, amp: 0, offset: 0, phase: 0, shape: 'sine', bandlimit: false, smooth_s: 0.005 }
  const a = new K(); a.init(p, 0, 48000, 128)
  const buf = [new Float64Array(128)]
  a.set('amp', 1); a.process([null], [0], buf, 100)
  const st = JSON.parse(JSON.stringify(a.snapshot()))
  const b = new K(); b.init({ ...p, amp: 1 }, 0, 48000, 128); b.restore(st)
  const x = [new Float64Array(128)], y = [new Float64Array(128)]
  a.process([null], [0], x, 128); b.process([null], [0], y, 128)
  assert.deepEqual(Array.from(y[0]!), Array.from(x[0]!))
  // a state from before 0.1.3 (phase only): the value stands where it is set
  const c = new K(); c.init({ ...p, amp: 1 }, 0, 48000, 128); c.restore({ phase: st.phase })
  const z = [new Float64Array(128)]; c.process([null], [0], z, 1)
  assert.ok(Math.abs(z[0]![0]! - Math.sin(2 * Math.PI * st.phase)) < 1e-12)
})
