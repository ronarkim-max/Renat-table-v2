import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HandTracker, HAND_CHANNELS } from '../src/core/hand.ts'
import { hand } from './hand-fixture.ts'

const one = (h: ReturnType<typeof hand>[], t = 0, tr = new HandTracker()) => tr.frame(h.map(landmarks => ({ landmarks })), t)

test('a hand as signals: where, how big, open or a fist, the pinch, each finger', () => {
  assert.equal(HAND_CHANNELS.length, 43)
  const open = one([hand({ x: 0.3, y: 0.6 })]), fist = one([hand({ x: 0.3, y: 0.6, curl: 1 })]), pinch = one([hand({ x: 0.3, y: 0.6, pinch: true })])
  assert.equal(open['l.present'], 1, 'a hand on the left of the person is their left hand')
  assert.ok(Math.abs(open['l.x']! - 0.3) < 0.08 && Math.abs(open['l.y']! - 0.68) < 0.1, `place ${open['l.x']}, ${open['l.y']}`)
  assert.ok(Math.abs(open['l.size']! - 0.15) < 0.005)
  assert.ok(open['l.open']! > 0.6 && fist['l.open']! < 0.3, `open ${open['l.open']} fist ${fist['l.open']}`)
  for (const f of ['index', 'middle', 'ring', 'pinky']) assert.ok(open[`l.${f}`]! < 0.1 && fist[`l.${f}`]! > 0.4, `${f}: ${open[`l.${f}`]} / ${fist[`l.${f}`]}`)
  assert.ok(pinch['l.pinch']! < 0.1 && open['l.pinch']! > 0.5, `pinch ${pinch['l.pinch']} / ${open['l.pinch']}`)
  assert.ok(open['r.present'] === 0 && open['span'] === 0, 'one hand: no second, no span')
})

test('roll, facing, two hands together; speed; a lost hand holds its place (never thrown)', () => {
  const r0 = one([hand({ x: 0.35 })])['l.roll']!, r1 = one([hand({ x: 0.35, roll: 0.125 })])['l.roll']!
  assert.ok(Math.abs(r1 - r0 - 0.125) < 0.01, `roll ${r0} → ${r1}`)
  assert.ok(Math.sign(one([hand({ x: 0.35 })])['l.facing']!) === -Math.sign(one([hand({ x: 0.35, flip: true })])['l.facing']!), 'palm vs back')
  // two hands: left and right by place; span and tilt between them; twist from their rolls
  const two = one([hand({ x: 0.75, y: 0.5, roll: 0.05 }), hand({ x: 0.25, y: 0.3 })])
  assert.ok(two['l.x']! < 0.4 && two['r.x']! > 0.6)
  assert.ok(Math.abs(two['span']! - Math.hypot(0.5, 0.2)) < 0.05 && two['tilt']! > 0.02, `span ${two['span']} tilt ${two['tilt']}`)
  assert.ok(Math.abs(two['twist']! - 0.05) < 0.01, `twist ${two['twist']}`)
  // speed: moving right at 0.5 image widths per second
  const tr = new HandTracker(); let s: Record<string, number> = {}
  for (let k = 0; k < 30; k++) s = one([hand({ x: 0.2 + 0.5 * (k / 60) })], k / 60, tr)
  assert.ok(Math.abs(s['l.vx']! - 0.5) < 0.05 && s['l.speed']! > 0.45, `vx ${s['l.vx']}`)
  // gone: present fades, the place holds, the speed decays
  const at = s['l.x']!
  for (let k = 30; k < 60; k++) s = one([], k / 60, tr)
  assert.ok(s['l.present'] === 0 && Math.abs(s['l.x']! - at) < 1e-9 && Math.abs(s['l.vx']!) < 0.01)
})

test('the same landmarks give the same channels', () => {
  const seq = Array.from({ length: 40 }, (_, k) => [hand({ x: 0.4 + 0.1 * Math.sin(k / 5), curl: (k % 10) / 10 })])
  const run = () => { const tr = new HandTracker(); return seq.map((h, k) => one(h, k / 30, tr)) }
  assert.deepEqual(run(), run())
})
