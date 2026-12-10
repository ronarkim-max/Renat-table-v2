/**
 * The random graphs other tests run on must be works the store accepts: a generator bug (a wrong port name)
 * would otherwise make those tests skip graphs silently and test less than they say.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkStore } from '../src/core/store.ts'
import { fuzzOps } from './fuzz-graphs.ts'
import { cmd, tmp } from './helpers.ts'

test('every random graph (seeds 1..40) is a valid work, and the kinds the generator offers all occur', t => {
  const seen = new Set<string>()
  for (let seed = 1; seed <= 40; seed++) {
    const s = WorkStore.create(tmp(t), `fz${seed}`)
    const { ops } = fuzzOps(seed, s)
    const r = s.commit(cmd(s, ops))
    assert.ok(r.ok, `seed ${seed}: ${JSON.stringify(r)}`)
    for (const n of Object.values(s.current.content.nodes)) seen.add(s.registry.get(n.module)!.manifest.module.id.replace('renat.prim.', ''))
    s.close()
  }
  for (const k of ['place', 'pan', 'shaper', 'integrator', 'envelope', 'chance', 'steps', 'to_control', 'delay', 'slew', 'filter']) assert.ok(seen.has(k), `${k} occurs`)
})
