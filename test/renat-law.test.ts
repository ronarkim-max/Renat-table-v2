import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toTableLaw, stepRenat, type RenatLaw } from '../src/core/renat-law.ts'
import { Law } from '../src/core/kernels.ts'

// a law in RENAT's form, written here by hand (two states: a slow follower of the input and a ringing one it drives)
const L: RenatLaw = { n: 2, f: [['sub', ['mul', ['c', 2.0], ['tanh', ['sub', ['u'], ['var', 0]]]], ['mul', ['c', 0.5], ['var', 0]]],
  ['sub', ['mul', ['c', 1.5], ['tanh', ['add', ['var', 0], ['sin', ['mul', ['c', 3.0], ['var', 1]]]]]], ['mul', ['c', 0.8], ['var', 1]]]],
  out: ['add', ['mul', ['c', 0.6], ['var', 0]], ['sq', ['var', 1]]], scale: 3 }

test('a RENAT AI law runs in Table\'s law node as RENAT steps it (two states, u = s1; one control step later)', () => {
  const t = toTableLaw(L)
  assert.ok(t.ok, JSON.stringify(t))
  const n = 2000, u = Array.from({ length: n }, (_, i) => 0.5 + 0.5 * Math.sin(i / 37) * (i > 600 ? 1 : 0.2))
  const want = stepRenat(L, u)
  const k = new Law(); k.init({ law: t.law, r0x: 0, r0y: 0, r0z: 0 }, 0, 100, 4096)
  const a = new Float64Array(n), b = new Float64Array(n)
  k.process([Float64Array.from(u), new Float64Array(n), new Float64Array(n), new Float64Array(n)], [n, n, n, n], [a, b], n)
  const maxd = Math.max(...Array.from(a, (v, i) => (i === 0 ? 0 : Math.abs(v - want[i - 1]!))))
  assert.ok(maxd < 1e-4, `Table vs RENAT stepping: ${maxd}`)
  assert.ok(Math.max(...want) - Math.min(...want) > 0.05, 'it moves')
})
test('three states do not fit one node: said, not dropped', () => {
  const r = toTableLaw({ n: 3, f: [['c', 0], ['c', 0], ['c', 0]], out: ['var', 2], scale: 1 })
  assert.equal(r.ok, false)
})
