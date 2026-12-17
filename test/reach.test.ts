import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cmaes, eigSym, goalDistance, scaleOf, featureAt, literalsOf, withLiterals, naturalNeighbour } from '../src/core/reach.ts'

test('eigSym recovers a symmetric matrix', () => {
  const C = [[4, 1, 0.5], [1, 3, 0.2], [0.5, 0.2, 2]]
  const { d, B } = eigSym(C)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const v = B[i]!.reduce((a, b, k) => a + b * d[k]! * B[j]![k]!, 0)
    assert.ok(Math.abs(v - C[i]![j]!) < 1e-9)
  }
})

test('CMA-ES finds a point inside the unit box, deterministically', async () => {
  const target = [0.2, 0.7, 0.45, 0.9]
  const f = async (x: number[]) => x.reduce((a, v, i) => a + (v - target[i]!) ** 2, 0)
  const r1 = await cmaes(f, [0.5, 0.5, 0.5, 0.5], { budget: 400, seed: 7 })
  const r2 = await cmaes(f, [0.5, 0.5, 0.5, 0.5], { budget: 400, seed: 7 })
  assert.ok(r1.f < 1e-4, `f = ${r1.f}`)
  assert.deepEqual(r1.x, r2.x)
  assert.ok(r1.evals <= 400)
})

test('CMA-ES handles a curved valley (Rosenbrock in the box) and a minimum on the edge', async () => {
  const rosen = async (x: number[]) => { const a = x[0]! * 2 - 0.5, b = x[1]! * 2 - 0.5; return 100 * (b - a * a) ** 2 + (1 - a) ** 2 }
  const r = await cmaes(rosen, [0.1, 0.9], { budget: 900, seed: 3 })
  assert.ok(r.f < 1e-3, `rosen f = ${r.f}`)
  const edge = async (x: number[]) => (x[0]! - 1.3) ** 2 + (x[1]! - 0.5) ** 2   // best inside the box is x0 = 1
  const e = await cmaes(edge, [0.5, 0.5], { budget: 300, seed: 1 })
  assert.ok(Math.abs(e.x[0]! - 1) < 1e-3 && Math.abs(e.x[1]! - 0.5) < 1e-2, JSON.stringify(e.x))
})

test('features, distances and scales', () => {
  const rate = 1000, v = new Float64Array(2000).map((_, i) => (i < 1000 ? 0.1 : 0.5))
  assert.ok(Math.abs(featureAt(v, rate, 0.5, 'value', () => null, () => null)! - 0.1) < 1e-9)
  assert.ok(Math.abs(featureAt(v, rate, 1.5, 'value', () => null, () => null)! - 0.5) < 1e-9)
  const lvl = featureAt(v, rate, 1.5, 'level', () => null, () => null)!
  assert.ok(Math.abs(lvl - 20 * Math.log10(0.5)) < 1e-6)
  assert.equal(goalDistance([[0, 1], [1, 3]], [1, 3], 9), 0)
  assert.equal(goalDistance([[0, 0], [1, 0]], [3, null], 4), Math.sqrt((9 + 16) / 2))
  const s = scaleOf(20, 20000)
  assert.ok(Math.abs(s.from01(s.to01(440)) - 440) < 1e-9 && Math.abs(s.to01(632.4555) - 0.5) < 1e-3)
  const l = scaleOf(0, 1); assert.equal(l.from01(0.25), 0.25)
  // a small value in a wide range from 0 (damping 0.5 in [0, 100]): offset log, ends kept, fine steps near it
  const o = scaleOf(0, 100, 0.5)
  assert.ok(Math.abs(o.from01(0)) < 1e-12 && Math.abs(o.from01(1) - 100) < 1e-9 && Math.abs(o.from01(o.to01(0.5)) - 0.5) < 1e-9)
  assert.ok(o.to01(0.5) > 0.2 && o.to01(0.5) < 0.3, `sits near 0.24: ${o.to01(0.5)}`)
  assert.equal(scaleOf(0, 1, 0.5).from01(0.25), 0.25)   // not small within its range: linear
})

test('the constants of a law or code can be found and replaced (V2-IMPL-126)', () => {
  const t = 'import("stdfaust.lib");\nv = hslider("level",0.5,0,1,0.0001) : si.smooth(0.99);\nprocess = os.osc(220) * vec3(s1 * 2.0, 0.0, -9.8) * 1e3;'
  // decimals only (integers and zeros are structure); quoted text skipped; the sign stays in the text
  assert.deepEqual(literalsOf(t).map(l => l.value), [0.5, 0.0001, 0.99, 2, 9.8])
  const u = withLiterals(t, new Map([[0, 0.7], [3, 3], [4, 12.25]]))
  assert.ok(u.includes('hslider("level",0.7,') && u.includes('s1 * 3.0') && u.includes('-12.25') && u.includes('osc(220)') && u.includes('"stdfaust.lib"'))
  assert.equal(literalsOf(u).length, literalsOf(t).length, 'the same constants, in the same places')
  assert.equal(withLiterals('vec3(0.0, 0.0, -9.8)', new Map()), 'vec3(0.0, 0.0, -9.8)')
})

test('natural-neighbour weights on a plane (V2-IMPL-130)', () => {
  const sites: [number, number][] = [[0.5, 0.5], [0.9, 0.5], [0.5, 0.9]]
  assert.deepEqual(naturalNeighbour(sites, [0.9, 0.5]), [0, 1, 0])   // on a site: all of it
  const mid = naturalNeighbour(sites, [0.7, 0.5])
  assert.ok(Math.abs(mid.reduce((a, b) => a + b, 0) - 1) < 1e-9, 'they sum to 1')
  assert.ok(mid[0]! > 0.2 && mid[1]! > 0.2 && Math.abs(mid[0]! - mid[1]!) < 0.15 && mid[2]! < mid[0]!, `halfway between two: about even, the third less: ${mid}`)
  const near = naturalNeighbour(sites, [0.55, 0.85])
  assert.ok(near[2]! > near[1]!, 'nearer the third: more of it')
})
