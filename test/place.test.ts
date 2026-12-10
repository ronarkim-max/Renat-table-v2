/**
 * Place (space in 3D): direction, distance and the time sound takes to arrive. Checked against physics, not
 * against itself: a sound 1.715 m away arrives 5 ms late at 1/1.715 level; hard left is all left; a source
 * receding at 20 m/s is heard at f·c/(c+v) (Doppler) with no clicks while its position is automated in steps;
 * realtime = batch.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Engine } from '../src/core/engine.ts'
import { RtGraph } from '../src/core/rtgraph.ts'
import { buildRtPlan } from '../src/core/rtplan.ts'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'
import { cmd, tmp } from './helpers.ts'

test('place: arrival time and level, direction, Doppler of a moving source, realtime = batch', async t => {
  const s = WorkStore.create(tmp(t), 'place'); t.after(() => s.close())
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const node = (id: string, m: string, params: Record<string, unknown>): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 0, protected: [], state: null, domain: 'audio', at: { x: 0, y: 0 } } })
  const wire = (a: string, b: string, port = 'in'): Op => ({ op: 'connect', edge: { id: `${a}-${b}`, from: { node: a, port: 'out' }, to: { node: b, port } } })
  assert.ok(s.commit(cmd(s, [...['oscillator', 'place'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op), { op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 48000 } as Op,
    node('lo', 'oscillator', { freq: 100 }), node('hi', 'oscillator', { freq: 1000 }),
    node('near', 'place', { x: 0, y: 1.715 }), node('left', 'place', { x: -5, y: 0 }), node('away', 'place', { y: 1, glide_s: 0.02 }),
    wire('lo', 'near'), wire('lo', 'left'), wire('hi', 'away'),
    { op: 'setRegions', node: 'away', param: 'y', regions: [{ from_s: 0, to_s: 1, mode: 'ramp', amount: 1, to: 21 }] }])).ok)
  const e = new Engine(s.registry); t.after(() => e.dispose())
  const r = await e.render(s.current.content)
  for (const [id, n] of Object.entries(r.nodes)) assert.equal(n.status, 'ok', `${id}: ${n.error}`)
  const o = (id: string, p: string) => r.nodes[id]!.outputs[p] as Float64Array, src = o('lo', 'out')
  // 1.715 m: 1.715 / 343 = 5 ms = 240 samples late, level 1/1.715, centre (equal power)
  let worst = 0
  for (let k = 1000; k < 4000; k++) {
    const want = src[k - 240]! / 1.715, got = Math.hypot(o('near', 'left')[k]!, o('near', 'right')[k]!) * Math.sign(o('near', 'left')[k]!)
    worst = Math.max(worst, Math.abs(got - want))
  }
  assert.ok(worst < 1e-9, `arrives 5 ms late at 1/d (${worst})`)
  assert.ok(o('left', 'right').every(x => Math.abs(x) < 1e-12) && Math.max(...o('left', 'left').slice(2000)) > 0.19, 'hard left: all in the left ear, 1/5 level')
  // Doppler: zero crossings of the receding 1 kHz tone between 0.3 and 0.9 s
  const a = o('away', 'left'), ups: number[] = []
  for (let k = 0.3 * 48000; k < 0.9 * 48000; k++) if (a[k - 1]! < 0 && a[k]! >= 0) ups.push(k - 1 + a[k - 1]! / (a[k - 1]! - a[k]!))
  const f = (ups.length - 1) / ((ups.at(-1)! - ups[0]!) / 48000), want = 1000 * 343 / (343 + 20)
  assert.ok(Math.abs(f - want) < 0.5, `receding at 20 m/s: ${f.toFixed(2)} Hz, physics ${want.toFixed(2)} Hz`)
  t.diagnostic(`doppler ${f.toFixed(3)} Hz vs ${want.toFixed(3)} Hz`)
  // no clicks: the period never jumps although the position is automated in 10 ms steps
  let jump = 0
  for (let i = 2; i < ups.length; i++) jump = Math.max(jump, Math.abs((ups[i]! - ups[i - 1]!) - (ups[i - 1]! - ups[i - 2]!)))
  assert.ok(jump < 0.05, `period change between cycles < 0.05 samples (${jump.toFixed(4)})`)
  t.diagnostic(`worst period change ${jump.toFixed(4)} samples; arrival error ${worst}`)
  // realtime = batch (the travel line and the glide continue across blocks)
  const g = new RtGraph(buildRtPlan(s.current.content, s.registry, r, false), 128), blk = [new Float32Array(128), new Float32Array(128)]
  g.monitor('away', 'left')
  let d = 0
  for (let i = 0; i < 48000; i += 128) { g.process(blk, 128); for (let j = 0; j < 128; j++) d = Math.max(d, Math.abs(blk[0]![j]! - a[i + j]!)) }
  assert.ok(d < 1e-6, `realtime = batch (${d})`)
  t.diagnostic(`realtime vs batch ${d}`)
})

test('place 0.1.1 room: each wall\'s first reflection arrives at its mirror image\'s distance, at (1 − absorb)/d; 0.1.0 has none', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const run = (p: Record<string, number>) => {
    const k = new KERNELS['Place']!(); k.init({ x: 0, y: 2, z: 0, glide_s: 0, speed_ms: 343, max_dist_m: 30, room_w: 0, room_d: 0, room_h: 0, absorb: 0.5, ...p }, 0, 48000, 2000)
    const x = new Float64Array(2000); x[0] = 1
    const L = new Float64Array(2000), R = new Float64Array(2000)
    k.process([x, null, null, null], [2000, 0, 0, 0], [L, R], 2000)
    return L
  }
  const around = (L: Float64Array, d: number) => { const c = (d / 343) * 48000; let s = 0; for (let i = Math.floor(c) - 1; i <= Math.ceil(c) + 1; i++) s += L[i]!; return s }
  const L = run({ room_d: 8 }), h = Math.SQRT1_2
  for (const [d, level, what] of [[2, 1 / 2, 'direct'], [6, 0.5 / 6, 'the wall ahead (y = 4)'], [10, 0.5 / 10, 'the wall behind (y = −4)']] as const)
    assert.ok(Math.abs(around(L, d) - level * h) < 1e-9, `${what}: ${around(L, d)} vs ${level * h}`)
  const total = L.reduce((a, b) => a + Math.abs(b), 0)
  assert.ok(Math.abs(total - (1 / 2 + 0.5 / 6 + 0.5 / 10) * h) < 1e-9, 'nothing else')
  assert.ok(Math.abs(run({}).reduce((a, b) => a + Math.abs(b), 0) - h / 2) < 1e-9, 'no room: only the direct sound')
  const { ARCHIVE } = await import('../src/core/primitives-archive/index.ts')
  assert.ok(ARCHIVE.some(a => a.manifest.module.id === 'renat.prim.place' && a.manifest.module.version === '0.1.0' && !a.manifest.parameters.some(p => p.id === 'room_w')), '0.1.0 kept as it was')
})

test('place 0.1.2 head: a source on the right — the far ear hears it later by the way around the head and duller; low notes stay near equal', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const N = 9600, R0 = 48000
  const run = (x: Float64Array) => {
    const k = new KERNELS['Place']!(); k.init({ x: 2, y: 0, z: 0, glide_s: 0, speed_ms: 343, max_dist_m: 30, room_w: 0, room_d: 0, room_h: 0, absorb: 0, head: 1 }, 0, R0, N)
    const L = new Float64Array(N), R = new Float64Array(N)
    k.process([x, null, null, null], [N, 0, 0, 0], [L, R], N)
    return { L, R }
  }
  const tone = (f: number) => { const { L, R } = run(Float64Array.from({ length: N }, (_, i) => Math.sin((2 * Math.PI * f * i) / R0))); const rms = (a: Float64Array) => Math.sqrt(a.slice(N / 2).reduce((s, v) => s + v * v, 0) / (N / 2)); return 20 * Math.log10(rms(R) / rms(L)) }
  const lo = tone(200), hi = tone(6000)
  assert.ok(lo > 0 && lo < 2, `200 Hz: near ear louder by ${lo.toFixed(2)} dB`)
  assert.ok(hi > 8, `6 kHz: the head shadows the far ear by ${hi.toFixed(1)} dB`)
  const click = new Float64Array(N); click[0] = 1
  const { L, R } = run(click)
  const peak = (a: Float64Array) => a.reduce((b, v, i) => (Math.abs(v) > Math.abs(a[b]!) ? i : b), 0)
  const lag = (peak(L) - peak(R)) / R0, want = (0.0875 / 343) * (1 + Math.PI / 2)
  assert.ok(Math.abs(lag - want) < 3e-5, `the far ear ${(lag * 1e3).toFixed(3)} ms later (way around the head ${(want * 1e3).toFixed(3)} ms)`)
})

test('place 0.1.3 tail: the room\'s diffuse tail dies in Sabine\'s time (T20 of the impulse response)', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const R0 = 48000, N = R0 * 2
  const rt = (absorb: number) => {
    const k = new KERNELS['Place']!(); k.init({ x: 0, y: 1, z: 0, glide_s: 0, speed_ms: 343, max_dist_m: 30, room_w: 6, room_d: 9, room_h: 3, absorb, head: 0, tail: 1 }, 0, R0, N)
    const x = new Float64Array(N); x[0] = 1
    const L = new Float64Array(N), R = new Float64Array(N)
    k.process([x, null, null, null], [N, 0, 0, 0], [L, R], N)
    // Schroeder backward integral of the energy, the −5 → −25 dB slope, ×3
    const e = new Float64Array(N); let acc = 0
    for (let i = N - 1; i >= 0; i--) { acc += L[i]! ** 2 + R[i]! ** 2; e[i] = acc }
    const db = (i: number) => 10 * Math.log10(e[i]! / e[0]!)
    const t5 = e.findIndex((_, i) => db(i) < -5), t25 = e.findIndex((_, i) => db(i) < -25)
    return (3 * (t25 - t5)) / R0
  }
  for (const a of [0.3, 0.6]) {
    const V = 6 * 9 * 3, S = 2 * (54 + 18 + 27), sabine = (0.161 * V) / (S * a), got = rt(a)
    assert.ok(Math.abs(got / sabine - 1) < 0.15, `absorb ${a}: T20 ${got.toFixed(3)} s, Sabine ${sabine.toFixed(3)} s`)
  }
})

test('place 0.1.4 (tail losses once per block) sounds bit for bit as 0.1.3; 0.1.5 (a line long enough for the room) the same to rounding', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const { ARCHIVE } = await import('../src/core/primitives-archive/index.ts')
  const old = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.place' && a.manifest.module.version === '0.1.3')!
  const v014 = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.place' && a.manifest.module.version === '0.1.4')!
  const mk = (C: any) => { const k = new C(); k.init({ x: 1, y: 2, z: 0.3, glide_s: 0.005, speed_ms: 343, max_dist_m: 20, room_w: 5, room_d: 7, room_h: 3, absorb: 0.4, head: 1, tail: 0.5 }, 0, 48000, 128); return k }
  const a = mk(v014.kernel), b = mk(old.kernel), cur = mk(KERNELS['Place']!) // 0.1.5: a longer line, the same sound (to rounding)
  const x = Float64Array.from({ length: 128 }, (_, i) => Math.sin(i / 3)), xm = Float64Array.from({ length: 128 }, (_, i) => Math.sin(i / 300))
  for (let blk = 0; blk < 200; blk++) {
    const [La, Ra, Lb, Rb] = [0, 0, 0, 0].map(() => new Float64Array(128))
    a.process([x, xm, null, null], [128, 128, 0, 0], [La, Ra], 128); b.process([x, xm, null, null], [128, 128, 0, 0], [Lb, Rb], 128)
    assert.deepEqual([...La!, ...Ra!], [...Lb!, ...Rb!], `block ${blk}`)
    const [Lc, Rc] = [new Float64Array(128), new Float64Array(128)]
    cur.process([x, xm, null, null], [128, 128, 0, 0], [Lc, Rc], 128)
    for (let i = 0; i < 128; i++) assert.ok(Math.abs(Lc[i]! - La![i]!) < 1e-11 && Math.abs(Rc[i]! - Ra![i]!) < 1e-11, `0.1.5 = 0.1.4 to rounding at ${blk}:${i}`)
  }
})

test('place 0.1.5: a large room\'s far reflection arrives at its distance even when max_dist_m is smaller', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const N = 8000
  const k = new KERNELS['Place']!(); k.init({ x: 0, y: 2, z: 0, glide_s: 0, speed_ms: 343, max_dist_m: 5, room_w: 0, room_d: 40, room_h: 0, absorb: 0, head: 0, tail: 0 }, 0, 48000, N)
  const x = new Float64Array(N); x[0] = 1
  const L = new Float64Array(N), R = new Float64Array(N)
  k.process([x, null, null, null], [N, 0, 0, 0], [L, R], N)
  const at = (d: number) => { const c = (d / 343) * 48000; let s = 0; for (let i = Math.floor(c) - 1; i <= Math.ceil(c) + 1; i++) s += L[i]!; return s }
  assert.ok(Math.abs(at(42) - Math.SQRT1_2 / 42) < 1e-9, `the wall behind (y = −20): image 42 m away (${at(42)})`)
  assert.ok(Math.abs(at(38) - Math.SQRT1_2 / 38) < 1e-9, 'the wall ahead (y = 20): 38 m')
})

test('place 0.1.6 pinna: a notch that rises with the height, a duller sound from behind; pinna 0 = 0.1.5 bit for bit', async () => {
  const { KERNELS } = await import('../src/core/kernels.ts')
  const { ARCHIVE } = await import('../src/core/primitives-archive/index.ts')
  const v015 = ARCHIVE.find(a => a.manifest.module.id === 'renat.prim.place' && a.manifest.module.version === '0.1.5')!
  const R0 = 48000, N = 1 << 15
  const base = { glide_s: 0, speed_ms: 343, max_dist_m: 30, room_w: 0, room_d: 0, room_h: 0, absorb: 0, head: 1, tail: 0 }
  // pinna 0: the same as the pin before it, moving source and all
  {
    const mk = (C: any, p: object) => { const k = new C(); k.init({ ...base, x: 1, y: 2, z: 0.3, glide_s: 0.005, ...p }, 0, R0, 128); return k }
    const a = mk(v015.kernel, {}), b = mk(KERNELS['Place']!, { pinna: 0 })
    const x = Float64Array.from({ length: 128 }, (_, i) => Math.sin(i / 3)), xm = Float64Array.from({ length: 128 }, (_, i) => Math.sin(i / 300))
    for (let blk = 0; blk < 100; blk++) {
      const [La, Ra, Lb, Rb] = [0, 0, 0, 0].map(() => new Float64Array(128))
      a.process([x, xm, null, null], [128, 128, 0, 0], [La, Ra], 128); b.process([x, xm, null, null], [128, 128, 0, 0], [Lb, Rb], 128)
      assert.deepEqual([...Lb!, ...Rb!], [...La!, ...Ra!], `block ${blk}`)
    }
  }
  // white noise from a direction: the left ear's level in a band (a 4096-point DFT, Hann, averaged)
  let seed = 3
  const noise = Float64Array.from({ length: N }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2147483648 - 1 })
  const band = (p: object, f0: number, f1: number) => {
    const k = new KERNELS['Place']!(); k.init({ ...base, pinna: 1, ...p }, 0, R0, N)
    const L = new Float64Array(N), R = new Float64Array(N)
    k.process([noise, null, null, null], [N, 0, 0, 0], [L, R], N)
    const M = 4096, b0 = Math.round((f0 * M) / R0), b1 = Math.round((f1 * M) / R0)
    let e = 0
    for (let s = 4096; s + M <= N; s += M) for (let b = b0; b <= b1; b++) {
      let re = 0, im = 0
      for (let i = 0; i < M; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / M), v = L[s + i]! * w; re += v * Math.cos((2 * Math.PI * b * i) / M); im -= v * Math.sin((2 * Math.PI * b * i) / M) }
      e += re * re + im * im
    }
    return e
  }
  // a source 45° up has its notch near 10 kHz, 45° down near 6 kHz: each band is quieter where its notch is
  const up = { x: 0, y: 1, z: 1 }, down = { x: 0, y: 1, z: -1 }
  const hiBand = (p: object) => band(p, 9800, 10000), loBand = (p: object) => band(p, 5950, 6150)
  const dbUp = 10 * Math.log10(hiBand(up) / hiBand(down)), dbDown = 10 * Math.log10(loBand(down) / loBand(up))
  assert.ok(dbUp < -6, `9.8–10 kHz: from above ${dbUp.toFixed(1)} dB against below`)
  assert.ok(dbDown < -6, `5.95–6.15 kHz: from below ${dbDown.toFixed(1)} dB against above`)
  // from behind duller: 8–12 kHz against 0.5–1 kHz, behind minus in front (same distance, straight ahead/behind)
  const tilt = (p: object) => 10 * Math.log10(band(p, 11000, 12000) / band(p, 500, 1000))
  const dark = tilt({ x: 0, y: -2, z: 0 }) - tilt({ x: 0, y: 2, z: 0 })
  assert.ok(dark < -4, `from behind ${dark.toFixed(1)} dB less treble`)
})
