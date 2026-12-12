/**
 * A view's physics as sound: mesh_view 0.1.7 `hits` / `impact` come from the same steps the view draws
 * (the Rust CPU reference of the GPU kernel), so a sound made from them follows what is seen. A point dropped
 * from 1 m onto the floor: its first contact at √(2h/g), at √(2gh) into the floor; later bounces weaker; no
 * contact counted while it rests; the realtime plan gets them as the batch side's outputs. Without a solid:
 * silence. An old pin (0.1.6) has no such outputs.
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../src/host/session.ts'
import { RustEngine } from '../src/host/rust-engine.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { motionRequest, motionSignals } from '../src/core/engine.ts'
import { startServer } from '../src/host/server.ts'
import type { Op } from '../src/core/types.ts'
import { tmp } from './helpers.ts'

test('mesh_view hits and impact: collisions of the drawn motion, as signals', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'col', 'Collisions'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  // a tube of 1 segment (two rings of 3) lifted so its lowest point is 1 m above the floor at z = 0
  const ops: Op[] = [...['sweep_tube', 'mesh_view', 'envelope'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 4 } as Op,
    { op: 'addNode', node: { id: 'form', module: H('sweep_tube'), label: 'form', params: { segments: 2, sides: 3, radius: 0, turns: 0, height: 0, tube: 0.1, depth: 0 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'addNode', node: { id: 'show', module: H('mesh_view'), label: 'show', params: { motion: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 1.0', bounce: 0.5, damping: 0, motion_hz: 240 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'm', from: { node: 'form', port: 'mesh' }, to: { node: 'show', port: 'mesh' } } },
    { op: 'addNode', node: { id: 'env', module: H('envelope'), label: 'env', params: { attack_s: 0.001, decay_s: 0.05, sustain: 0, release_s: 0.01 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } },
    { op: 'connect', edge: { id: 'g', from: { node: 'show', port: 'hits' }, to: { node: 'env', port: 'gate' } } }]
  const r0 = s.commit({ commandId: 'c1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'drop', ops })
  assert.ok(r0.ok, JSON.stringify(r0))
  const r = await s.render()
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const hits = r.nodes['show']!.outputs['hits'] as Float64Array, impact = r.nodes['show']!.outputs['impact'] as Float64Array
  const verts = (r.nodes['form']!.outputs['mesh'] as { vertices: number[][] }).vertices, N = verts.length
  const zs = verts.map(v => v[2]!)
  // the points sit at z = 0 (the floor is at −1): all fall 1 m and land together
  assert.ok(zs.every(z => Math.abs(z) < 1e-6), `the tube lies flat at z = 0: ${zs}`)
  const first = hits.findIndex(x => x > 0)
  assert.ok(Math.abs(first / 200 - Math.sqrt(2 / 9.8)) < 0.01, `first contact at ${first / 200} s (physics ${Math.sqrt(2 / 9.8).toFixed(3)})`)
  assert.equal(hits[first], N, 'every point lands at once')
  assert.ok(Math.abs(impact[first]! / N - Math.sqrt(2 * 9.8)) < 0.1, `into the floor at ${(impact[first]! / N).toFixed(2)} m/s (physics ${Math.sqrt(2 * 9.8).toFixed(2)})`)
  const contacts = [...hits.keys()].filter(k => hits[k]! > 0)
  const strengths = contacts.map(k => impact[k]! / hits[k]!)
  assert.ok(contacts.length >= 4 && strengths.slice(1, 4).every((x, i) => x < strengths[i]!), `bounces get weaker: ${strengths.map(x => x.toFixed(2))}`)
  assert.equal(hits.slice(3.5 * 200).reduce((a, b) => a + b, 0), 0, 'resting on the floor: no new contacts')
  // 0.1.10: the centre follows the falling form (z 0 → the floor at −1), and is still while it rests; control
  // sample 60 holds the centre after its last step (step 73, 74 steps of semi-implicit Euler: g·dt²·m(m+1)/2)
  const cz = r.nodes['show']!.outputs['centre_z'] as Float64Array
  assert.ok(Math.abs(cz[0]!) < 0.01 && Math.abs(cz[60]! + (9.8 / 240 ** 2) * 74 * 75 / 2) < 1e-4, `falling: ${cz[0]} → ${cz[Math.round(0.3 * 200)]} at 0.3 s`)
  assert.ok(Math.abs(cz[799]! + 1) < 1e-3, `at rest on the floor: ${cz[799]}`)
  // the envelope follows the contacts
  const env = r.nodes['env']!.outputs['out'] as Float64Array
  assert.ok(env[first]! > 0.5 && env[first - 1]! === 0, `the sound starts at the first contact (${env[first - 1]}, ${env[first]})`)
  // realtime: the batch side's outputs reach the audio thread as externals
  const plan = buildRtPlan(s.store.current.content, s.store.registry, r, false)
  assert.ok(plan.externals.some(x => x.node === 'show' && x.port === 'hits'), 'hits reach the realtime graph')
  // the workspace draws the motion with the same per-step signals the collisions used (/api/motion-signals)
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => server.close())
  const got = new Float32Array(await (await fetch(`${base}/api/motion-signals?node=show&hz=240`, { headers: { 'x-renat-token': token } })).arrayBuffer())
  const want = motionSignals(r.nodes['show']!.outputs, 800, 200, 240, true)
  assert.equal(got.length, 4 * 960); assert.deepEqual(got, want)
  // no solid: silence (and no Rust call needed)
  const h2 = s.store.current.head
  assert.ok(s.commit({ commandId: 'c2', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'no solid', ops: [{ op: 'setParam', node: 'show', param: 'solid', value: '' }] }).ok)
  const r2 = await s.render()
  assert.ok((r2.nodes['show']!.outputs['hits'] as Float64Array).every(x => x === 0))
  assert.ok(Math.abs((r2.nodes['show']!.outputs['centre_z'] as Float64Array)[799]! + 9.8 * 8) < 1, 'no solid: it keeps falling, and the centre says so')
})

test('points_motion: mesh_view\'s physics without a view — the same hits, impact and centre as mesh_view 0.1.13', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'pm', 'Points'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  const phys = { motion: 'vec3(s1, 0.0, -9.8)', solid: 'p.z + 0.6 - 0.6 * (p.x * p.x + p.y * p.y) - s2 * 0.2', bounce: 0.4, friction: 0.1, spacing: 0.12, damping: 0.4, motion_hz: 240 }
  const node = (id: string, m: string, params: object): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const e = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  const ops: Op[] = [...['sweep_tube', 'mesh_view', 'points_motion', 'oscillator'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
    { op: 'setClock', rate_hz: 200, duration_s: 2 } as Op,
    node('form', 'sweep_tube', { segments: 12, sides: 8, radius: 0.6, turns: 1, height: 0.8, tube: 0.15, depth: 0 }), node('lfo', 'oscillator', { freq: 0.7, amp: 0.5 }),
    node('view', 'mesh_view', phys), node('pts', 'points_motion', phys),
    e('a', 'form', 'mesh', 'view', 'mesh'), e('b', 'form', 'mesh', 'pts', 'mesh'), e('c', 'lfo', 'out', 'view', 's1'), e('d', 'lfo', 'out', 'pts', 's1'), e('f', 'lfo', 'out', 'view', 's2'), e('g', 'lfo', 'out', 'pts', 's2')]
  const r0 = s.commit({ commandId: 'pm', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'points', ops })
  assert.ok(r0.ok, JSON.stringify(r0))
  const r = await s.render()
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const hits = r.nodes['pts']!.outputs['hits'] as Float64Array
  assert.ok(hits.reduce((a, b) => a + b, 0) > 10, 'the points hit the bowl')
  for (const p of ['hits', 'impact', 'centre_x', 'centre_y', 'centre_z']) assert.deepEqual(Array.from(r.nodes['pts']!.outputs[p] as Float64Array), Array.from(r.nodes['view']!.outputs[p] as Float64Array), p)
})

test('live motion: stepped as the signals come (a live take moving the form), the host answers what the batch run gives for the same steps', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'lm', 'Live motion'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  const phys = { motion: 'vec3(s1, 0.0, -9.8)', solid: 'p.z + 0.6 - 0.6 * (p.x * p.x + p.y * p.y) - s2 * 0.2', bounce: 0.4, friction: 0.1, spacing: 0.12, damping: 0.4, motion_hz: 240 }
  const node = (id: string, m: string, params: object): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  const e = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
  assert.ok(s.commit({ commandId: 'lm', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'live', ops: [
    ...['sweep_tube', 'points_motion', 'oscillator'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 200, duration_s: 2 } as Op,
    node('form', 'sweep_tube', { segments: 12, sides: 8, radius: 0.6, turns: 1, height: 0.8, tube: 0.15, depth: 0 }), node('lfo', 'oscillator', { freq: 0.7, amp: 0.5 }), node('pts', 'points_motion', phys),
    e('a', 'form', 'mesh', 'pts', 'mesh'), e('c', 'lfo', 'out', 'pts', 's1'), e('f', 'lfo', 'out', 'pts', 's2')] }).ok)
  const r = await s.render(), out = r.nodes['pts']!.outputs
  // the batch run's steps and their signals (what the live run is fed here, piece by piece as frames would)
  const sig = Array.from(motionSignals(out, 400, 200, 240, true)), steps = sig.length / 4
  const eng = RustEngine.find()!; t.after(() => eng.close())
  const man = s.store.registry.get(H('points_motion'))!.manifest, mesh = r.nodes['form']!.outputs['mesh'] as any
  const whole = await eng.request({ cmd: 'motion_probe', ...motionRequest(man, s.store.current.content.nodes['pts']!, mesh)!, from: 0, sig })
  const got: { hits: number[]; impact: number[]; centre: number[] } = { hits: [], impact: [], centre: [] }
  for (let k = 0; k < steps; k += 4) { const a = (await s.liveMotion('pts', k, sig.slice(k * 4, Math.min(steps, k + 4) * 4)))!; got.hits.push(...a.hits); got.impact.push(...a.impact); got.centre.push(...a.centre) }
  assert.ok(whole.hits.reduce((x: number, y: number) => x + y, 0) > 10, 'the points hit the bowl')
  assert.deepEqual(got.hits, whole.hits); assert.deepEqual(got.impact, whole.impact); assert.deepEqual(got.centre, whole.centre)
  // a run that does not continue (a jump to step 300): started again, through the rendered signals to there
  const late = (await s.liveMotion('pts', 300, sig.slice(300 * 4, 320 * 4)))!
  assert.equal(late.at, 320)
  assert.deepEqual(late.hits, whole.hits.slice(300, 320)); assert.deepEqual(late.centre, whole.centre.slice(300 * 3, 320 * 3))
  // different live signals: a different motion (the audience moves it)
  const pushed = (await s.liveMotion('pts', 320, sig.slice(320 * 4, 360 * 4).map((v, i) => (i % 4 === 0 ? v + 3 : v))))!
  assert.notDeepEqual(pushed.centre, whole.centre.slice(320 * 3, 360 * 3))
  // a start past the piece is refused (it would run that many rendered steps first)
  assert.equal(await s.liveMotion('pts', 1e9, []), null)
  // the person's performance only: an agent's token is refused (it would restart or read the person's run)
  const { server, token, ready } = startServer(s, 0)
  const { url: base } = await ready
  t.after(() => server.close())
  const res = await fetch(`${base}/api/live-motion`, { method: 'POST', headers: { 'x-renat-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ node: 'pts', from: 0, sig: [0, 0, 0, 0] }) })
  assert.equal(res.status, 403)
})

test('live motion in the audio thread: pushed collisions replace the rendered ones while the live input is on', async () => {
  const { RtGraph, TAP_HEADER, tapBufferSize } = await import('../src/core/rtgraph.ts')
  const rendered = Float64Array.from({ length: 100 }, (_, i) => (i % 10 === 0 ? 9 : 0)), centre = Float64Array.from({ length: 100 }, (_, i) => -i / 100)
  const plan: any = { audio_hz: 8000, control_hz: 100, duration_s: 1, loop: false,
    nodes: ['h', 'c'].map(id => ({ id, kernel: 'MapRange', params: { in_min: -100, in_max: 100, out_min: -100, out_max: 100, curve: 1, clamp: false }, seed: 0, state: null, domain: 'control', ins: ['in'], outs: ['out'], live: [] })),
    edges: [{ from: 'pts', fromPort: 'hits', to: 'h', toPort: 'in', delay: 0 }, { from: 'pts', fromPort: 'centre_z', to: 'c', toPort: 'in', delay: 0 }],
    externals: [{ node: 'pts', port: 'hits', domain: 'control', data: rendered }, { node: 'pts', port: 'centre_z', domain: 'control', data: centre }], outputs: [],
    live_motion: [{ node: 'pts', hz: 240, outs: ['hits', 'centre_z'] }],
    taps: [{ view: 'v', input: 'a', node: 'h', port: 'out', domain: 'control' }, { view: 'v', input: 'b', node: 'c', port: 'out', domain: 'control' }] }
  const g = new RtGraph(plan, 128), tb = new Float64Array(tapBufferSize(2)), L = new Float32Array(80), R = new Float32Array(80), mic = new Float32Array(80)
  g.setTapBuffer(tb)
  const step = (live: boolean) => { g.setLiveInput(live ? mic : null); g.process([L, R], 80); return [+tb[TAP_HEADER]!.toFixed(6), +tb[TAP_HEADER + 1]!.toFixed(6)] }
  assert.deepEqual(step(false), [9, 0], 'no live input: the rendered collisions')
  assert.ok(g.pushLiveExt('pts', 'hits', [2, 0, 3]) && g.pushLiveExt('pts', 'centre_z', [0.5, 0.6, 0.7]))
  assert.equal(g.pushLiveExt('pts', 'other', [1]), false, 'only a live motion\'s outputs')
  assert.deepEqual([step(true), step(true), step(true)], [[2, 0.5], [0, 0.6], [3, 0.7]], 'pushed values, one control sample each, from now')
  assert.deepEqual(step(true), [0, -0.04], 'none pushed: no collision, the rendered centre')
  assert.deepEqual(step(false), [0, -0.05], 'live input off: the rendered values again')
  // a looping piece: after the wrap the values pushed in the last pass are not played again, and new ones play now
  const gl = new RtGraph({ ...plan, loop: true, duration_s: 0.1 }, 128); gl.setTapBuffer(tb)
  const lstep = (live: boolean) => { gl.setLiveInput(live ? mic : null); gl.process([L, R], 80); return +tb[TAP_HEADER]!.toFixed(6) }
  assert.ok(gl.pushLiveExt('pts', 'hits', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
  assert.deepEqual(Array.from({ length: 10 }, () => lstep(true)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.equal(lstep(true), 0, 'after the wrap: none pushed, nothing from the last pass')
  gl.pushLiveExt('pts', 'hits', [42]); assert.equal(lstep(true), 42, 'pushed after the wrap: from now')
})

test('live motion far into a long piece: the run restarts there in pieces the engine takes', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const s = Session.create(join(tmp(t), 'w'), 'lmlong', 'Long'); t.after(() => s.close())
  const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
  const h = s.store.current.head
  const node = (id: string, m: string, params: object): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  assert.ok(s.commit({ commandId: 'l', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'long', ops: [
    ...['sweep_tube', 'points_motion'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 50, duration_s: 600 } as Op,
    node('form', 'sweep_tube', { segments: 2, sides: 3, radius: 0, turns: 0, height: 0, tube: 0.1, depth: 0 }),
    node('pts', 'points_motion', { motion: 'vec3(0.0, 0.0, -9.8)', solid: 'p.z + 1.0', bounce: 0.5, motion_hz: 240 }),
    { op: 'connect', edge: { id: 'a', from: { node: 'form', port: 'mesh' }, to: { node: 'pts', port: 'mesh' } } } as Op] }).ok)
  const a = await s.liveMotion('pts', 120_000, [0, 0, 0, 0])
  assert.ok(a, 'past 100,000 steps (the engine takes at most that many at once)')
  assert.equal(a!.at, 120_001)
})

test('a view and a points_motion part of the same form and forces: the steps run once, both get them', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const { lowerAct } = await import('../src/core/act.ts')
  const s = Session.create(join(tmp(t), 'w'), 'twice', 'Twice'); t.after(() => s.close())
  const h = s.store.current.head
  const f = 'motion="vec3(0.0, 0.0, -9.8)", solid="p.z + 1.0", bounce=0.5, damping=0, motion_hz=240'
  const r = lowerAct(s.store.current.content, s.store.registry, `clock rate=200 duration=2\nform = sweep_tube(segments=4, sides=3, radius=0.5, turns=1, height=0.2, tube=0.1, depth=0)\nshow = mesh_view(${f})\npart = points_motion(${f})\nform -> show.mesh; form -> part.mesh`)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'c', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'c', ops: r.ops }).ok)
  const eng = (s as any).engine, real = eng.motionProbe
  let calls = 0
  eng.motionProbe = (req: Record<string, unknown>) => { calls++; return real(req) }
  const out = await s.render()
  assert.equal(calls, 1, 'one run of the steps')
  const a = out.nodes['show']!.outputs['hits'] as Float64Array, b = out.nodes['part']!.outputs['hits'] as Float64Array
  assert.ok(a.some(x => x > 0) && a.every((x, i) => x === b[i]), 'the same contacts')
})

test('a loop across media: a body\'s sound pushes the pile that strikes it (control ↔ audio, stepped together)', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const { lowerAct, lowerActReady } = await import('../src/core/act.ts')
  const BODY = 'import("stdfaust.lib");\nf = hslider("freq",220,40,2000,0.01);\nd = hslider("density",0,0,10000,0.01);\nstrike = (no.noise : abs) > (1 - d / 240);\nprocess = strike : pm.modalModel(3, (f, f*2.3, f*4.2), (1.5,1,0.6), (1,0.5,0.3)) * 0.02 <: _, _;'
  const piece = (gain: number, loop: boolean) => `clock rate=200 duration=1.5 audio=48000
form = sweep_tube(segments=24, sides=8, radius=1, turns=1, height=0.4, tube=0.2, depth=0)
pile = points_motion(motion="vec3(s1 * 40.0, 0.0, -9.8)", solid="p.z + 0.4", bounce=0.2, damping=0.5, motion_hz=240, spacing=0.2)
form -> pile.mesh
body = faust(code=${JSON.stringify(BODY)})
pile.hits -> body.density
loud = to_control(mode=rms)
amt = math(op=mul, b=${gain})
body.out1 -> loud; loud -> amt.a${loop ? '\namt -> pile.s1 delay=1' : ''}
spk = audio_out(gain=1)
body.out1 -> spk.left`
  let last: Session | null = null
  const run = async (gain: number, loop: boolean) => {
    const s = Session.create(join(tmp(t), 'w'), 'loop'); t.after(() => s.close()); last = s
    const h = s.store.current.head
    const r = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, piece(gain, loop)))
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(s.commit({ commandId: 'c', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'c', ops: r.ops }).ok)
    const out = await s.render()
    for (const [id, n] of Object.entries(out.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
    return out
  }
  // open loop vs the loop with no feedback: the same contacts and the same sound (stepping as the loop goes = the whole run)
  const open = await run(0, false), closed0 = await run(0, true)
  const same = (a: Float64Array, b: Float64Array) => a.length === b.length && a.every((x, i) => x === b[i])
  assert.ok(same(open.nodes['pile']!.outputs['hits'] as Float64Array, closed0.nodes['pile']!.outputs['hits'] as Float64Array), 'contacts')
  assert.ok(same(open.nodes['body']!.outputs['out1'] as Float64Array, closed0.nodes['body']!.outputs['out1'] as Float64Array), 'sound')
  assert.match(closed0.nodes['pile']!.runtime, /across domains/)
  // with feedback the sound moves the pile sideways: its centre departs from the open loop's
  const fed = await run(1, true)
  const cx0 = open.nodes['pile']!.outputs['centre_x'] as Float64Array, cx1 = fed.nodes['pile']!.outputs['centre_x'] as Float64Array
  assert.ok(Math.abs(cx1[cx1.length - 1]! - cx0[cx0.length - 1]!) > 0.01, `centre ${cx0[cx0.length - 1]} vs ${cx1[cx1.length - 1]}`)
  // live: the loop's batch part (the pile) is played as rendered, the body runs live on it — the same samples
  const { RtGraph } = await import('../src/core/rtgraph.ts')
  const lastS = last as unknown as Session
  const plan = buildRtPlan(lastS.store.current.content, lastS.store.registry, fed, false)
  assert.equal(plan.problems, undefined, JSON.stringify(plan.problems))
  const g = new RtGraph(plan, 128), L = new Float32Array(128), R = new Float32Array(128), body = fed.nodes['body']!.outputs['out1'] as Float64Array
  let worst = 0
  for (let i = 0; i + 128 <= body.length; i += 128) { g.process([L, R], 128); for (let j = 0; j < 128; j++) worst = Math.max(worst, Math.abs(L[j]! - Math.fround(body[i + j]!))) }
  assert.equal(worst, 0, 'live = batch')
})

test('look at a moving form: its points at a few times (front and above) as a picture', { skip: RustEngine.locate() === null && 'renat-engine not built' }, async t => {
  const { lowerAct } = await import('../src/core/act.ts')
  const s = Session.create(join(tmp(t), 'w'), 'lookm'); t.after(() => s.close())
  const h = s.store.current.head
  const r = lowerAct(s.store.current.content, s.store.registry, `clock rate=200 duration=1
form = sweep_tube(segments=8, sides=6, radius=0.5, turns=1, height=0.3, tube=0.1, depth=0)
pile = points_motion(motion="vec3(0.0, 0.0, -9.8)", solid="p.z + 0.5", bounce=0.5)
form -> pile.mesh
tone = oscillator(freq=3)`)
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(s.commit({ commandId: 'c', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'c', ops: r.ops }).ok)
  const m = await s.senseMotion('pile', 0, 1, 4)
  assert.ok(m.ok, JSON.stringify(m))
  if (!m.ok) return
  assert.deepEqual(m.times, [0, 0.3333333333333333, 0.6666666666666666, 1].map(x => Math.round(x * 60) / 60))
  assert.equal(m.points, 48)
  assert.deepEqual([...m.png.subarray(1, 4)], [80, 78, 71])
  const bad = await s.senseMotion('tone')
  assert.ok(!bad.ok && bad.code === 'not-motion')
})
