/**
 * A world of things inside a feedback loop of the graph (V2-IMPL-51): the world's strikes ring a Faust voice, the
 * voice's loudness comes back as the world's s2 one control sample later (a delayed edge), and the balls' own force
 * reads s2 — sound lifts the things that make it. Any part of the graph can close such a loop with any world (its
 * pieces or soft things), with the graph's own edges: no new system. With the loop's gain at 0 the world is the same,
 * bit for bit, as without the loop; with gain the balls leap and strike more.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('a world of things in a feedback loop across sound and motion', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'wl'), 'world-loop', 'World loop'); t.after(() => s.close())
  const VOICE = 'import("stdfaust.lib");\nd = hslider("density",0,0,10000,0.01);\nprocess = ((no.noise : abs) > (1 - d * 0.004)) : pm.modalModel(3, (420, 975, 1790), (0.6, 0.4, 0.3), (1, 0.6, 0.4)) * 0.2 <: _, _;'
  const piece = `clock rate=200 duration=3 audio=48000
platem = field_mesh(field="max(max(abs(p.x) - 0.4, abs(p.y) - 0.4), abs(p.z) - 0.01)", size=0.5, res=32)
plate = mesh_view(motion_hz=200)
platem -> plate.mesh
ballsm = field_mesh(field="min(length(p - vec3(0.1, 0.0, 0.2)) - 0.03, length(p - vec3(-0.1, 0.05, 0.35)) - 0.03)", size=0.45, res=40)
balls = mesh_view(motion="vec3(0.0, 0.0, -9.8 + s2 * 0.0)", bodies=pieces, bounce=0.4, friction=0.3)
ballsm -> balls.mesh
balls.thing -> plate.with1
voice = faust(code=${JSON.stringify(VOICE)})
plate.hits -> voice.density
loud = to_control(mode=rms)
voice.out1 -> loud
spk = audio_out(gain=1)
voice.out1 -> spk.left`
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, piece))
  assert.ok(low.ok, JSON.stringify((low as any).errors))
  let h = s.store.current.head
  assert.ok(s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'p', ops: low.ops }).ok)
  const hitsOf = async () => { const r = await s.render(); for (const [id, n] of Object.entries(r.nodes)) assert.ok(n.status === 'ok' || n.status === 'cached', `${id}: ${n.error}`); return Array.from(r.nodes['plate']!.outputs['hits'] as Float64Array) }
  const open = await hitsOf()
  assert.ok(open.reduce((a, b) => a + b, 0) >= 2, 'the balls land')
  // close the loop: the voice's loudness back into the world, one control sample later (the force still multiplies by 0)
  const loop = lowerAct(s.store.current.content, s.store.registry, 'loud -> plate.s2 delay=1')
  assert.ok(loop.ok, JSON.stringify((loop as any).errors))
  h = s.store.current.head
  assert.ok(s.commit({ commandId: 'l', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'loop', ops: loop.ops }).ok)
  const closed0 = await hitsOf()
  assert.deepEqual(closed0, open, 'gain 0: the world in the loop is the world without it, sample for sample')
  // the sound lifts the balls
  h = s.store.current.head
  assert.ok(s.commit({ commandId: 'g', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'gain', ops: [{ op: 'setParam', node: 'balls', param: 'motion', value: 'vec3(0.0, 0.0, -9.8 + s2 * 100.0)' } as Op] }).ok)
  const lifted = await hitsOf()
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  assert.notDeepEqual(lifted, open, 'with gain the world changes')
  assert.ok(sum(lifted.slice(200)) > sum(open.slice(200)), `the sound keeps the balls striking after the first second: ${sum(lifted.slice(200))} vs ${sum(open.slice(200))}`)
})
