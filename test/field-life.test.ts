/**
 * A field living on a surface (mesh_view 0.1.43 bodies=field, V2-IMPL-56): Gray–Scott written as a law of the field
 * language on a sheet; the pattern spreads from a seeded square, the channel means come out as signals, and the sheet
 * rises where the first channel is (the per-vertex frames the studio draws).
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { tmp } from './helpers.ts'

test('a living field on a sheet: reaction-diffusion as a law', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'f'), 'field', 'Field'); t.after(() => s.close())
  const LAW = 'vec3(0.64 * l.x - r.x * r.y * r.y + 0.035 * (1.0 - r.x), 0.32 * l.y + r.x * r.y * r.y - 0.1 * r.y, 0.0) * 480.0' // (a step is 1/60 s; ×480 with 8 substeps: one Gray–Scott time unit a substep)
  const START = 'vec3(1.0 - 0.5 * step(length(vec3(p.x, p.y, 0.0)), 0.08), 0.25 * step(length(vec3(p.x, p.y, 0.0)), 0.08), 0.0)'
  const piece = `clock rate=100 duration=4
skin = sheet(width=1, length=1, cells=48, height=0)
life = mesh_view(bodies=field, motion=${JSON.stringify(LAW)}, field_start=${JSON.stringify(START)}, field_height=-0.05, field_sub=8, motion_hz=60)
skin -> life.mesh`
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, piece))
  assert.ok(low.ok, JSON.stringify((low as any).errors))
  const h = s.store.current.head
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: low.ops }).ok)
  const r = await s.render()
  for (const [id, n] of Object.entries(r.nodes)) assert.ok(n.status === 'ok' || n.status === 'cached', `${id}: ${n.error}`)
  const b = r.nodes['life']!.outputs['field_b'] as Float64Array
  assert.ok(b[b.length - 1]! > b[0]! * 2, `the pattern spreads: mean b ${b[0]} -> ${b[b.length - 1]}`)
  const P = (await s.motionPoses('life'))!
  assert.ok(P && P.steps > 10 && P.field, 'frames to draw')
  // the field's state is what is sent (3 per vertex per frame; no 7-float poses): the form is rest + normal·height·r.x
  const F = P.field!, nv = P.bodies
  assert.equal(P.poses.length, 0); assert.equal(F.state.length, P.steps * nv * 3); assert.equal(F.normals.length, nv * 3); assert.ok(Math.abs(F.height + 0.05) < 1e-6)
  const k = P.steps - 1, z = Array.from({ length: nv }, (_, i) => P.origin[3 * i + 2]! + F.normals[3 * i + 2]! * F.height * F.state[(k * nv + i) * 3]!)
  assert.ok(Math.max(...z) - Math.min(...z) > 0.005, 'the sheet rises where the field is')
  // the last frame's mean of r.x is the signal field_a carries at that time (one state: form and sound)
  const a = r.nodes['life']!.outputs['field_a'] as Float64Array
  let m = 0; for (let i = 0; i < nv; i++) m += F.state[(k * nv + i) * 3]!; m /= nv
  const at = Math.min(a.length - 1, Math.round((k / P.hz) * (a.length / 4)))
  assert.ok(Math.abs(m - a[at]!) < 0.05, `form and sound read one state: mean r.x ${m} vs field_a ${a[at]}`)
})
