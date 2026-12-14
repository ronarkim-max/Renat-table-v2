/**
 * The world's ringing as a force (mesh_view 0.1.42 ring_field, V2-IMPL-49): a law no physical world has. A brass ball
 * rests on a stone plate; a glass ball falls beside it. Without the law the resting ball stays; with
 * `ring_field = r * k` the world's ringing (the settling strike rings the brass and the stone) pushes it away.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('mesh_view ring_field — what rings pushes the world', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'r'), 'ring', 'Ring'); t.after(() => s.close())
  const piece = `clock rate=200 duration=2 audio=48000
platem = field_mesh(field="max(max(abs(p.x) - 0.5, abs(p.y) - 0.5), abs(p.z) - 0.01)", size=0.6, res=40)
plate = mesh_view(sound="stone", motion_hz=240)
platem -> plate.mesh
restm = field_mesh(field="length(p - vec3(0.12, 0.0, 0.035)) - 0.025", size=0.3, res=32)
rest = mesh_view(motion="vec3(0.0, 0.0, -9.8)", bodies=pieces, bounce=0.1, friction=0.05, sound="brass")
restm -> rest.mesh
fallm = field_mesh(field="length(p - vec3(0.0, 0.0, 0.3)) - 0.02", size=0.4, res=32)
fall = mesh_view(motion="vec3(0.0, 0.0, -9.8)", bodies=pieces, bounce=0.3, friction=0.3, sound="glass")
fallm -> fall.mesh
rest.thing -> plate.with1
fall.thing -> plate.with2`
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, piece))
  assert.ok(low.ok, JSON.stringify((low as any).errors))
  let h = s.store.current.head
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: low.ops }).ok)
  await s.render()
  const where = async () => {
    const P = (await s.motionPoses('plate'))!
    const shown = (await s.render()).nodes['plate']!.outputs['shown'] as { parts: { from: number }[] }
    const b = P.owner[shown.parts[1]!.from]!, k = P.steps - 1
    return [0, 1, 2].map(j => P.poses[(k * P.bodies + b) * 7 + j]!)
  }
  const still = await where()
  assert.ok(Math.abs(still[0]! - 0.12) < 0.03, `without the law the resting ball stays: ${still}`)
  h = s.store.current.head
  assert.ok(s.commit({ commandId: 'l', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'law', ops: [{ op: 'setParam', node: 'plate', param: 'ring_field', value: 'r * 400.0' } as Op] }).ok)
  const pushed = await where()
  assert.ok(pushed[0]! > still[0]! + 0.05, `the glass ball's ringing pushes the brass ball away: ${pushed} vs ${still}`)
  const ev = (await s.worldEvents('plate', { kind: 'strike' }))!
  // (a still thing rings too: the stone plate, struck as the brass ball settles, pushes what is above it — here even the
  // falling glass ball, which no longer lands; the law is the world's, still things included)
  assert.ok(ev.events.some(e => e.a === 1 || e.b === 1) && ev.things[0]!.sound === 'stone', JSON.stringify(ev.events.slice(0, 4)))
})
