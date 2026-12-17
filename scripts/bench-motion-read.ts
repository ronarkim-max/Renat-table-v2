/**
 * CPU study. The same stone rain and the same membrane before and after a
 * lighting-only edit, a change of physics and Undo. A new work per run.
 * node scripts/bench-motion-read.ts <fresh directory> [cells] [seconds]
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'

const origin = 'ai:dev-external(codex)'
const root = resolve(process.argv[2]!)
const cells = Number(process.argv[3] ?? 48)
const duration = Number(process.argv[4] ?? 6)
assert.ok(Number.isInteger(cells) && cells >= 4 && cells <= 128)
assert.ok(duration > 0 && duration <= 20)
const H = (input: unknown) => createHash('sha256').update(ArrayBuffer.isView(input)
  ? Buffer.from(input.buffer, input.byteOffset, input.byteLength) : JSON.stringify(input)).digest('hex')
const now = () => performance.now()
const dt = (start: number) => +(now() - start).toFixed(3)
const tree = (a: string[]): string => a.length === 1 ? a[0]! :
  'min(' + tree(a.slice(0, a.length >> 1)) + ',' + tree(a.slice(a.length >> 1)) + ')'
const drops = tree(Array.from({ length: 12 }, (_, i) => {
  const r = 0.125 + 0.018 * i
  const p = [r * Math.cos(i * 2.4), r * Math.sin(i * 2.4), 0.1 + 0.035 * i]
  return 'length(p-vec3(' + p.map(x => x.toFixed(4)).join(',') + ')) - 0.037'
}))
const piece = [
  'title "Rain on a drum skin"',
  'clock rate=120 duration=' + duration + ' audio=48000 frame=24',
  'stones = field_mesh(size=0.6, res=60, field=' + JSON.stringify(drops) + ')',
  'rain = mesh_view(bodies=pieces, motion="vec3(-3.1*p.x-0.5*p.y, -3.1*p.y+0.5*p.x, -1.6)", solid="p.z", motion_hz=120, bounce=0.54, friction=0.42, damping=0.16, sound="stone", ground_sound="slate")',
  'stones -> rain.mesh',
  'room = world_sound(gain=0.7)',
  'rain.sounds -> room.sounds',
  'speaker = audio_out(gain=0.5)',
  'room.left -> speaker.left',
  'room.right -> speaker.right',
  'cloth = sheet(width=1.4, length=1, height=0, cells=' + cells + ')',
  'skin = mesh_view(bodies=field, motion_hz=60, field_sub=3, field_height=0.08, field_start="vec3(0.0, exp(-300.0 * dot(p,p)), 0.0)", motion="vec3(52.0*r.y, 60.0*l.x-1.9*r.y, 1.8*abs(r.x)-0.35*r.z)", render=studio)',
  'cloth -> skin.mesh',
].join('\n')

assert.ok(RustEngine.locate(), RustEngine.whyNot ?? 'build renat-engine first')
mkdirSync(root)
process.env.RENAT_TABLE_LIBRARY = join(root, 'library')
const session = Session.create(join(root, 'work'), 'rain-study')
try {
  let runs = 0, readbacks = 0
  const probe = session.engine.motionProbe!
  session.engine.motionProbe = req => {
    if (req.cmd === 'motion_probe') runs++
    return probe(req)
  }
  const request = RustEngine.prototype.request
  RustEngine.prototype.request = function (req) {
    if (req.cmd === 'motion_probe' && req.poses) readbacks++
    return request.call(this, req)
  }
  async function edit(text: string, name: string) {
    const { head, content } = session.store.current
    const low = await lowerActReady(() => lowerAct(content, session.store.registry, text))
    if (!low.ok) throw Error(JSON.stringify(low.errors))
    const a = session.commit({ commandId: name, label: name, origin, expectedRevision: head.revision, expectedHash: head.hash, ops: low.ops })
    assert.ok(a.ok, JSON.stringify(a).slice(0, 400))
  }
  const rows = []
  for (const [step, act] of [
    ['first', piece], ['light', 'rain.hue = 0.23\nskin.hue = 0.41'],
    ['physics', 'rain.bounce = 0.21'], ['restore', ''],
  ] as const) {
    if (act) await edit(act, step)
    else assert.ok(session.undo(origin).ok)
    const t = now()
    runs = readbacks = 0
    const r = await session.render()
    for (const [id, result] of Object.entries(r.nodes)) {
      assert.ok((result.status === 'ok' || result.status === 'cached') && !result.stale, id + ' ' + result.error)
    }
    const render = dt(t)
    const t1 = now()
    const R = await session.motionPoses('rain')
    const poses = dt(t1)
    const t2 = now()
    const F = await session.motionPoses('skin')
    const field = dt(t2)
    const t3 = now()
    const E = await session.worldEvents('rain', {limit: 200000})
    const events = dt(t3)
    const total = dt(t)
    assert.ok(R && F?.field && E && E.total > 0 && E.total === E.events.length)
    assert.equal(R.hash, r.hash)
    assert.equal(F.hash, r.hash)
    assert.equal(E.hash, r.hash)
    const signals = Object.fromEntries(['rain', 'skin', 'speaker'].flatMap(id =>
      Object.entries(r.nodes[id]!.outputs).filter(([, v]) => v instanceof Float64Array).map(([k, v]) => [id + '.' + k, H(v)])))
    const tint = H([signals['rain.hue_now'], signals['skin.hue_now']])
    delete signals['rain.hue_now']
    delete signals['skin.hue_now']
    const hashes = { channels: H(signals), poses: H(R.poses), origin: H(R.origin), owner: H(R.owner),
      fields: H(F.field.state), normals: H(F.field.normals), events: H(E.events) }
    rows.push({ step, tint, render, poses, field, events, total, runs, readbacks, contacts: E.total, bodies: R.bodies,
      points: F.bodies, plate_bytes: F.field.state.byteLength, pose_bytes: R.poses.byteLength,
      node_peak_kib: process.resourceUsage().maxRSS, hashes })
    console.log(step, { render, poses, field, events, total, runs, readbacks, contacts: E.total })
  }
  assert.notEqual(rows[0]!.tint, rows[1]!.tint)
  assert.equal(rows[1]!.tint, rows[3]!.tint)
  assert.deepEqual(rows[0]!.hashes, rows[1]!.hashes)
  assert.deepEqual(rows[0]!.hashes, rows[3]!.hashes)
  assert.notEqual(rows[2]!.hashes.poses, rows[0]!.hashes.poses)
  assert.notEqual(rows[2]!.hashes.events, rows[0]!.hashes.events)
  assert.equal(rows[2]!.hashes.fields, rows[0]!.hashes.fields)
  writeFileSync(join(root, 'result.json'), JSON.stringify({ cells, duration, piece: H(piece), rows }, null, 2) + '\n', { flag: 'wx' })
} finally {
  session.close()
}
