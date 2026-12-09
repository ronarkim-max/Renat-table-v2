/** diffOps(from, to) applied to `from` as a human gives `to` (parameters compared resolved). */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffOps } from '../src/core/diff.ts'
import { applyOps } from '../src/core/document.ts'
import { canonical } from '../src/core/jcs.ts'
import { resolveParams } from '../src/core/contract.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op, WorkContent } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('diffOps reproduces the target: params, protection, structure, modules, state, layout, clock, title, surfaces', t => {
  const s = WorkStore.create(tmp(t), 'diff')
  t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params = {}): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const c = (ops: Op[]) => { const r = s.commit(cmd(s, ops)); assert.ok(r.ok, JSON.stringify(r)) }
  c([...['oscillator', 'math', 'filter', 'slew'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op),
    node('a', 'oscillator', { freq: 2, amp: 0.5 }), node('b', 'math'), node('c', 'slew'),
    { op: 'connect', edge: { id: 'e1', from: { node: 'a', port: 'out' }, to: { node: 'b', port: 'a' } } },
    { op: 'setProtected', node: 'a', params: ['freq'] }])
  const v1 = structuredClone(s.current.content)
  c([{ op: 'setProtected', node: 'a', params: [] }, { op: 'setParam', node: 'a', param: 'freq', value: 7 }, { op: 'setProtected', node: 'a', params: ['amp'] },
    { op: 'removeNode', id: 'c' }, node('d', 'filter', { freq: 300 }),
    { op: 'disconnect', id: 'e1' }, { op: 'connect', edge: { id: 'e2', from: { node: 'a', port: 'out' }, to: { node: 'd', port: 'in' } } },
    { op: 'setNodeMeta', node: 'b', label: 'Bee', at: { x: 50, y: 9 } }, { op: 'setSeed', node: 'a', seed: 4 },
    { op: 'setClock', rate_hz: 200, duration_s: 3 }, { op: 'setTitle', title: 'Later' },
    { op: 'putSurface', surface: { id: 'p', title: 'Panel', origin: 'human', controls: [{ kind: 'slider', id: 's', bind: { node: 'a', param: 'amp' } }] } },
    { op: 'setRegions', node: 'a', param: 'amp', regions: [{ from_s: 1, to_s: 2, mode: 'set', amount: 0.1 }] },
    { op: 'setOverride', node: 'b', param: 'b', mode: 'map', fn: 'map-linear/1', points: [[0, 0], [1, 2]] },
    { op: 'putConstraint', constraint: { id: 'k1', a: { node: 'a', param: 'freq' }, b: { node: 'd', param: 'freq' }, rel: 'order' } }])
  const v2 = structuredClone(s.current.content)
  const norm = (w: WorkContent) => {
    const x = structuredClone(w)
    for (const n of Object.values(x.nodes)) { n.params = resolveParams(s.registry.get(n.module)!.manifest, n.params) as any; n.protected.sort() }
    return canonical(x as any)
  }
  for (const [from, to] of [[v1, v2], [v2, v1]] as const) {
    const ops = diffOps(from, to)
    const { next } = applyOps(from, ops, s.registry, 'human')
    assert.equal(norm(next), norm(to), JSON.stringify(ops))
  }
  assert.deepEqual(diffOps(v2, v2), [])
})
