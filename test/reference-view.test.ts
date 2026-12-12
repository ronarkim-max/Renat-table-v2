import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { lowerAct } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { referenceView } from '../src/host/reference-view.ts'
import { tmp } from './helpers.ts'

const mesh = `clock rate=200 duration=1 audio=48000
form = sweep_tube(segments=28, sides=8)
show = mesh_view()
form -> show.mesh
show.scale @ 0.5..0.505 = 0.52`
const sound = `
l = oscillator(freq=198, amp=0.17)
r = oscillator(freq=330, amp=0.15)
speaker = audio_out(gain=1)
l -> speaker.left
r -> speaker.right`
const cam = { width: 120, height: 84 }

function act(s: Session, text: string) {
  const { head: h, content } = s.store.current
  const a = lowerAct(content, s.store.registry, text)
  assert.ok(a.ok, JSON.stringify(a))
  const r = s.commit({ commandId: 'c' + h.revision, expectedRevision: h.revision,
    expectedHash: h.hash, origin: 'human', label: 'test', ops: a.ops })
  assert.ok(r.ok, JSON.stringify(r))
}
function scene(t: TestContext, text = mesh + sound) {
  const s = Session.create(tmp(t), 'study')
  t.after(() => s.close())
  act(s, text)
  return s
}

test('one 5 ms control step is visible, survives a seek and matches its stereo interval', async t => {
  const s = scene(t), h = s.store.current.head
  const v = await referenceView(s, 'show', h)
  const a = await v.frame(0.499, cam), b = await v.frame(0.5, cam), c = await v.frame(0.505, cam)
  assert.equal(b.stamp.hash, h.hash)
  assert.deepEqual([a.tick,b.tick,c.tick], [99,100,101])
  assert.deepEqual(a.rgba,c.rgba)
  const covered = (px: Uint8Array) => px.filter((x,i) => i % 4 === 3 && x === 255).length
  assert.ok(covered(b.rgba) > 0 && covered(b.rgba) < covered(a.rgba)/2)
  assert.deepEqual((await v.frame(0.5,cam)).rgba,b.rgba)
  const full = v.stereo(), part = v.stereo(24000,24240)
  assert.equal(part.stamp, b.stamp)
  assert.deepEqual(part.left,full.left.slice(24000,24240))
  assert.deepEqual(part.right,full.right.slice(24000,24240))
  assert.notDeepEqual(part.left,part.right)
  part.left.fill(1)
  assert.deepEqual(v.stereo().left,full.left)
  assert.deepEqual(s.store.current.head,h)
})

test('a changed head interrupts the whole observation, even after undo to the original content', async t => {
  const s = scene(t), h = s.store.current.head
  const v = await referenceView(s, 'show', h)
  act(s, 'l.amp = 0.09')
  assert.throws(() => v.stereo(), /stale/)
  await assert.rejects(v.frame(0,cam), /stale/)
  await assert.rejects(referenceView(s,'show',h), /stale/)
  assert.ok(s.undo('human').ok)
  assert.throws(() => v.stereo(), /stale/)
  const fresh = await referenceView(s, 'show', s.store.current.head)
  assert.equal(fresh.stereo().left.length,48000)
})

test('no speaker, invalid requests or stale cached output cannot pass as silence or a good picture', async t => {
  const s = scene(t, mesh)
  const v = await referenceView(s,'show',s.store.current.head)
  assert.throws(() => v.stereo(), /missing speaker/)
  for (const at of [NaN,-1,1]) await assert.rejects(v.frame(at,cam),RangeError)
  await assert.rejects(v.frame(0,{width:1e6,height:1e6}), RangeError)
  await assert.rejects(referenceView(s,'form',s.store.current.head), /expected mesh_view/)
  const rendered = await s.render()
  rendered.nodes.show!.stale = true
  await assert.rejects(referenceView(s,'show',s.store.current.head), /incomplete render/)
})

test('sum speakers and reject a truncated or non-finite channel', async t => {
  const s = scene(t,mesh+sound+'\nother = audio_out(gain=0.5)\nr -> other.left\nl -> other.right')
  const v = await referenceView(s,'show',s.store.current.head)
  for (const start of [-1,1.2,50]) assert.throws(() => v.stereo(start,50), RangeError)
  const r = await s.render()
  const left = (id: string) => (r.nodes[id]!.outputs.out_left as Float64Array)
  const a = v.stereo(200,201)
  assert.equal(a.left[0],left('speaker')[200]! + left('other')[200]!)
  left('other')[200] = NaN
  assert.throws(() => v.stereo(200,201), /invalid speaker/)
  r.nodes.speaker!.outputs.out_right = new Float64Array(12)
  assert.throws(() => v.stereo(0,2), /incomplete/)
})

test('the reference refuses stepped motion rather than returning a mesh frozen at zero', async t => {
  const s = scene(t,mesh+'\nshow.motion = "vec3(0.0,0.0,-9.8)"')
  await assert.rejects(referenceView(s,'show',s.store.current.head),/motion replay/)
})

test('view fields use the real clock and an edit during evaluation invalidates the whole frame',
  { skip: process.env.RENAT_RUST === '0' || !RustEngine.locate() }, async t => {
    const s = scene(t,mesh+sound+`
show.shape = "p + n * (t * 0.1)"
show.colour = "vec3(t,0.1,1.0 - t)"
show.light = "vec3(0.0,0.0,1.0)"`)
    const v = await referenceView(s, 'show', s.store.current.head)
    const a = await v.frame(0,cam), b = await v.frame(0.9,cam)
    const sum = (x: Uint8Array,k: number) => x.reduce((s,v,i) => i%4 === k ? s+v : s,0)
    assert.ok(sum(a.rgba,2)>0 && sum(a.rgba,0)===0 && sum(b.rgba,0)>sum(b.rgba,2))
    const pending = v.frame(0.25,cam)
    act(s, 'l.freq = 220')
    await assert.rejects(pending,/stale/)
  })
