/**
 * Pan (space): a sound's place left–right and its distance. Equal power (L² + R² = input² at distance ≤ 1),
 * hard left / centre / hard right where they should be, 1/d beyond 1 m, a position input moves it.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('pan: equal power across positions, distance level, a moving position', async t => {
  const s = WorkStore.create(tmp(t), 'pan'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown>): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const one = (id: string, pos: number, dist: number): Op[] => [node(id, 'pan', { pos, dist }), { op: 'connect', edge: { id: `e${id}`, from: { node: 'src', port: 'out' }, to: { node: id, port: 'in' } } }]
  assert.ok(s.commit(cmd(s, [...['oscillator', 'pan'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 1 },
    node('src', 'oscillator', { freq: 0, amp: 0, offset: 1 }), ...one('l', -1, 1), ...one('c', 0, 1), ...one('r', 1, 1), ...one('far', 0.5, 4),
    node('lfo', 'oscillator', { freq: 1, amp: 1 }), node('mov', 'pan', {}), { op: 'connect', edge: { id: 'em', from: { node: 'src', port: 'out' }, to: { node: 'mov', port: 'in' } } },
    { op: 'connect', edge: { id: 'ep', from: { node: 'lfo', port: 'out' }, to: { node: 'mov', port: 'pos' } } }])).ok)
  const e = new Engine(s.registry); t.after(() => e.dispose())
  const r = await e.render(s.current.content)
  const at = (id: string, k: number) => [(r.nodes[id]!.outputs['left'] as Float64Array)[k]!, (r.nodes[id]!.outputs['right'] as Float64Array)[k]!]
  const close = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a} vs ${b}`)
  close(at('l', 5)[0]!, 1, 'hard left: all left'); close(at('l', 5)[1]!, 0, 'hard left: nothing right')
  close(at('c', 5)[0]!, Math.SQRT1_2, 'centre: −3 dB left'); close(at('c', 5)[1]!, Math.SQRT1_2, 'centre: −3 dB right')
  close(at('r', 5)[1]!, 1, 'hard right')
  const [fl, fr] = at('far', 5)
  close(fl! ** 2 + fr! ** 2, 1 / 16, 'at 4 m: power 1/16 (level 1/4)')
  for (let k = 0; k < 100; k++) { const [a, b] = at('mov', k); close(a! ** 2 + b! ** 2, 1, `moving: equal power at ${k}`) }
  const [ql, qr] = at('mov', 25) // the LFO at its top (sine, 1 Hz): right
  assert.ok(qr! > 0.99 && ql! < 0.01, `a quarter period in: right (${ql}, ${qr})`)
})
