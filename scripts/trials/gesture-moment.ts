/**
 * Gesture Moment — a percussion gesture invented from a demonstration (V2-IMPL-81). The person performs with their
 * right hand — it rises and falls, now and then pinches — and taps when a bell should ring (the demonstration: hand
 * takes + a tap take). Hidden intent: a pinch made while the hand is high, and only then (a pinch low, or a hand high
 * without a pinch, is not it). The learner is not told; it finds the pose from the taps, writes it as a `law` node
 * that fires once on each arrival (hysteresis: a trembling pinch does not ring twice), and the taps are no longer
 * needed. A second performance, never seen, rings the bell through the learned moment alone.
 *   node scripts/trials/gesture-moment.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { HandTracker, HAND_CHANNELS, type Landmark } from '../../src/core/hand.ts'
import { matchEvents, onsets } from '../../src/core/learn.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 60, CR = 60, AR = 48000
function hand(x: number, y: number, curl: number, pinch: boolean): Landmark[] {
  const base: [number, number][] = [[0, 0], [-0.3, 0.25], [-0.45, 0.45], [-0.55, 0.65], [-0.6, 0.85], [-0.25, 0.9], [0, 0], [0, 0], [0, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0.22, 0.95], [0, 0], [0, 0], [0, 0], [0.42, 0.85], [0, 0], [0, 0], [0, 0]]
  const pts = base.map(p => [...p] as [number, number])
  for (const m of [5, 9, 13, 17]) { let [px, py] = pts[m]!, a = Math.PI / 2; for (let j = 1; j <= 3; j++) { a -= curl * 1.45; px += 0.33 * Math.cos(a); py += 0.33 * Math.sin(a); pts[m + j] = [px, py] } }
  pts[4] = pinch ? [pts[8]![0] + 0.01, pts[8]![1]] : [pts[3]![0] + 0.2 * (1 - curl), pts[3]![1] + 0.1 * (1 - curl)]
  return pts.map(([u, v]) => ({ x: 1 - (x + 0.15 * u), y: 1 - (y + 0.15 * v), z: 0 }))
}
/** a performance (seeded): the right hand drifts up and down, pinches now and then; the moments the person meant */
function perform(seed: number) {
  let s = seed; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32)
  const tr = new HandTracker(), ch: Record<string, number[]> = Object.fromEntries(HAND_CHANNELS.map(n => [n, []]))
  const meant: number[] = []; let y = 0.5, yT = 0.5, pinchUntil = -1, curl = 0.1, was = false
  for (let k = 0; k < DUR * CR; k++) {
    if (k % 70 === 0) { yT = rnd() < 0.5 ? 0.25 + 0.15 * rnd() : 0.62 + 0.18 * rnd(); if (rnd() < 0.65) pinchUntil = k + 25 + Math.floor(rnd() * 25) }
    y += (yT - y) * 0.12; curl = Math.min(0.3, Math.max(0, curl + (rnd() - 0.5) * 0.03))
    const pinch = k < pinchUntil && k % 70 > 15
    // a trembling pinch: the fingers part for a frame now and then
    const tremble = pinch && rnd() < 0.04
    const o = tr.frame([{ landmarks: hand(0.7 + 0.03 * Math.sin(k / 40), y, curl, pinch && !tremble) }], k / CR)
    for (const n of HAND_CHANNELS) ch[n]!.push(o[n]!)
    const it = pinch && y > 0.6
    if (it && !was) meant.push(k)
    was = it
  }
  return { ch, meant }
}
const s = Session.create(process.argv[2] ?? 'trial-gesture-moment', 'gesture-moment', 'Gesture Moment')
const keep = (v: number[]) => s.saveAsset(Buffer.from(new Float32Array(v).buffer)).hash
const demo = perform(5)
const used = HAND_CHANNELS.filter(n => Math.max(...demo.ch[n]!) - Math.min(...demo.ch[n]!) > 1e-3)
// the person's taps: one control sample at each meant moment, give or take their own timing (±50 ms)
let sj = 3; const jit = () => Math.round((((sj = (sj * 1103515245 + 12345) >>> 0) / 2 ** 32) - 0.5) * 6)
const taps = new Array<number>(DUR * CR).fill(0); for (const m of demo.meant) taps[Math.max(0, m + jit())] = 1
const BELL = `import("stdfaust.lib");
g = hslider("gate",0,0,1,1);
e = en.ar(0.001, 1.6, g > 0.5);
process = (os.osc(880) * 0.5 + os.osc(880 * 2.76) * 0.25 + os.osc(880 * 5.4) * 0.12 * e) * e * 0.3 <: _, _;`
const takeLine = (n: string) => `${n.replace(/\./g, '_')} = take(asset="${keep(demo.ch[n]!)}", rate_hz=${CR}, source="hand.${n}") @control`
const PIECE = `title "Gesture Moment"
clock rate=${CR} duration=${DUR} audio=${AR}
${used.map(takeLine).join('\n')}
tap = take(asset="${keep(taps)}", rate_hz=${CR}) @control
bell = faust(code=${JSON.stringify(BELL)})
spk = audio_out(gain=0.8)
bell.out1 -> spk.left; bell.out2 -> spk.right`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
let h = s.store.current.head
if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: gesture moment', ops: low.ops }).ok) process.exit(1)
const t0 = performance.now()
const L = await s.learnRule('tap.out', { into: 'bell.gate' }) as any
const ms = performance.now() - t0
if (!L.ok) { console.log(JSON.stringify(L)); process.exit(1) }
const low2 = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, L.act))
if (!low2.ok) { console.log(JSON.stringify(low2.errors)); process.exit(1) }
h = s.store.current.head
const applied = s.commit({ commandId: 'rule', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'learned moment', ops: low2.ops })
const id = L.act.split(' ')[0]
// a new performance, never seen: its takes in place of the demonstration's; the taps silenced
const fresh = perform(41)
h = s.store.current.head
s.commit({ commandId: 'fresh', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'a new performance', ops: [...used.map(n => ({ op: 'setParam', node: n.replace(/\./g, '_'), param: 'asset', value: keep(fresh.ch[n]!) })), { op: 'setParam', node: 'tap', param: 'asset', value: keep(new Array(DUR * CR).fill(0)) }] as any })
const r2 = await s.render()
const rang = onsets(r2.nodes[id]!.outputs['out'] as Float64Array)
const m = matchEvents(rang, fresh.meant, Math.round(0.15 * CR))
const spk = (await s.probe('spk', 'out_left', 8) as any).line
console.log(JSON.stringify({
  learn_ms: Math.round(ms), ranked: L.ranked.slice(0, 4).map((r: any) => `${r.channel} ${r.explains.toFixed(2)}`),
  moment: { family: L.moment.family, conditions: L.moment.conditions.map((c: any) => `${c.channel} ${c.above ? '≥' : '≤'} ${c.on.toFixed(3)} (off ${c.off.toFixed(3)})`), heldout: L.moment.heldout, as_run: L.moment.checked },
  applied: applied.ok, demo_moments: demo.meant.length,
  new_performance: { meant: fresh.meant.length, rang: rang.length, precision: +m.precision.toFixed(3), recall: +m.recall.toFixed(3), f1: +m.f1.toFixed(3), timing_ms: +((m.timing / CR) * 1000).toFixed(1) },
  spk, act: L.act.split('\n')[0]!.slice(0, 200),
}, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
