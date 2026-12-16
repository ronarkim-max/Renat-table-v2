/**
 * Gesture Rule — an instrument invented from a demonstration (V2-IMPL-77). The person performs with their hands while
 * turning a brightness knob the way they want the sound to follow (the demonstration: hand takes + a knob take). The
 * learner finds which of their hand's signals carry it and writes a law (a `law` node) that does it; the knob is
 * then no longer needed. A second performance, never seen, plays the drone through the learned rule alone.
 *
 * The hands are replayed (synthetic landmarks through the hand tracker the camera uses): the same path as a camera,
 * reproducible. Hidden intent of the demonstration: brightness opens as the right hand opens, past half-open,
 * quickly, and fades slowly when it closes — the learner is not told any of this.
 *   node scripts/trials/gesture-rule.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { HandTracker, HAND_CHANNELS, type Landmark } from '../../src/core/hand.ts'
import { Session } from '../../src/host/session.ts'

const DUR = 30, CR = 60, AR = 48000
/** a hand in the camera image (as test/hand.test.ts): place, roll, how curled */
function hand(x: number, y: number, curl: number, roll = 0): Landmark[] {
  const base: [number, number][] = [[0, 0], [-0.3, 0.25], [-0.45, 0.45], [-0.55, 0.65], [-0.6, 0.85], [-0.25, 0.9], [0, 0], [0, 0], [0, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0.22, 0.95], [0, 0], [0, 0], [0, 0], [0.42, 0.85], [0, 0], [0, 0], [0, 0]]
  const pts = base.map(p => [...p] as [number, number])
  for (const m of [5, 9, 13, 17]) { let [px, py] = pts[m]!, a = Math.PI / 2; for (let j = 1; j <= 3; j++) { a -= curl * 1.45; px += 0.33 * Math.cos(a); py += 0.33 * Math.sin(a); pts[m + j] = [px, py] } }
  pts[4] = [pts[3]![0] + 0.2 * (1 - curl), pts[3]![1] + 0.1 * (1 - curl)]
  const c = Math.cos(2 * Math.PI * roll), s = Math.sin(2 * Math.PI * roll)
  return pts.map(([u, v]) => ({ x: 1 - (x + 0.15 * (u * c - v * s)), y: 1 - (y + 0.15 * (u * s + v * c)), z: 0 }))
}
/** a performance: two hands wandering, the right one opening and closing at its own pace (seeded) */
function perform(seed: number) {
  let s = seed; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32)
  const tr = new HandTracker(), ch: Record<string, number[]> = Object.fromEntries(HAND_CHANNELS.map(n => [n, []]))
  let lx = 0.3, ly = 0.5, rx = 0.7, ry = 0.5, lc = 0.5, rc = 0.5, rcT = 0.5, roll = 0
  for (let k = 0; k < DUR * CR; k++) {
    if (k % 45 === 0) rcT = rnd()
    lx = Math.min(0.42, Math.max(0.15, lx + (rnd() - 0.5) * 0.01)); ly = Math.min(0.8, Math.max(0.2, ly + (rnd() - 0.5) * 0.01))
    rx = Math.min(0.85, Math.max(0.58, rx + (rnd() - 0.5) * 0.01)); ry = Math.min(0.8, Math.max(0.2, ry + (rnd() - 0.5) * 0.01))
    lc = Math.min(1, Math.max(0, lc + (rnd() - 0.5) * 0.04)); rc += (rcT - rc) * 0.08; roll += (rnd() - 0.5) * 0.004
    const o = tr.frame([{ landmarks: hand(lx, ly, lc) }, { landmarks: hand(rx, ry, rc, roll) }], k / CR)
    for (const n of HAND_CHANNELS) ch[n]!.push(o[n]!)
  }
  return ch
}
/** the hidden intent: brightness from how open the right hand is (a curve past half-open), fast up, slow down */
function intent(open: number[]) {
  let r = 0
  return open.map(v => { const u = Math.min(1, Math.max(0, (v - 0.45) / 0.4)), w = u * u * (3 - 2 * u); return (r = r + (w - r) * (w > r ? 0.3 : 0.03)) })
}

const s = Session.create(process.argv[2] ?? 'trial-gesture-rule', 'gesture-rule', 'Gesture Rule')
const keep = (v: number[]) => s.saveAsset(Buffer.from(new Float32Array(v).buffer)).hash
const demo = perform(11)
const used = HAND_CHANNELS.filter(n => Math.max(...demo[n]!) - Math.min(...demo[n]!) > 1e-3)
const DRONE = `import("stdfaust.lib");
b = hslider("bright",0,0,1,0.0001) : si.smooth(0.995);
f = 82.4;
process = (os.sawtooth(f) + os.sawtooth(f * 1.004) * 0.7 + os.square(f * 2.003) * 0.3 * b) : fi.resonlp(120 + 5000 * b * b, 1.2 + 2 * b, 1) * (0.05 + 0.25 * b) <: _, _;`
const takeLine = (n: string) => `${n.replace(/\./g, '_')} = take(asset="${keep(demo[n]!)}", rate_hz=${CR}, source="hand.${n}") @control`
const PIECE = `title "Gesture Rule"
clock rate=${CR} duration=${DUR} audio=${AR}
${used.map(takeLine).join('\n')}
knob = take(asset="${keep(intent(demo['r.open']!))}", rate_hz=${CR}) @control
drone = faust(code=${JSON.stringify(DRONE)})
spk = audio_out(gain=0.8)
drone.out1 -> spk.left; drone.out2 -> spk.right`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
let h = s.store.current.head
if (!s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: gesture rule', ops: low.ops }).ok) process.exit(1)

// 1. learn from the demonstration: the knob as what should follow; the rule goes to the drone's brightness
const t0 = performance.now()
const L = await s.learnRule('knob.out', { into: 'drone.bright' })
const ms = performance.now() - t0
if (!L.ok) { console.log(JSON.stringify(L)); process.exit(1) }
// 2. apply it like any edit (Act → the ordinary commands), and remove the knob: the rule plays the drone now
const low2 = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, L.act))
if (!low2.ok) { console.log(JSON.stringify(low2.errors)); process.exit(1) }
h = s.store.current.head
const applied = s.commit({ commandId: 'rule', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'learned rule', ops: low2.ops })
const r1 = await s.render()
const ruleOut = r1.nodes['rule']!.outputs['out'] as Float64Array, knob = intent(demo['r.open']!)
const err = (a: ArrayLike<number>, b: ArrayLike<number>) => { let e = 0; for (let i = 0; i < a.length; i++) e += (a[i]! - b[i]!) ** 2; return Math.sqrt(e / a.length) }
// 3. a new performance, never seen: its hand takes in place of the demonstration's (same nodes), no knob
const fresh = perform(97)
const ops = used.map(n => ({ op: 'setParam', node: n.replace(/\./g, '_'), param: 'asset', value: keep(fresh[n]!) }))
h = s.store.current.head
s.commit({ commandId: 'fresh', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'a new performance', ops: ops as any })
const r2 = await s.render()
const live = r2.nodes['rule']!.outputs['out'] as Float64Array, wanted = intent(fresh['r.open']!)
const spk = (await s.probe('spk', 'out_left', 8) as any).line
console.log(JSON.stringify({
  learn_ms: Math.round(ms), channels_ranked: L.ranked.slice(0, 4).map(r => `${r.channel} ${r.explains.toFixed(2)}`),
  rule: { family: L.best.family, channels: L.best.channels, params: L.best.params, held_out_error: +L.best.error.toFixed(4), as_run: +(L.best.checked ?? NaN).toFixed(4) },
  simpler: L.front.map(c => `${c.family}(${c.channels.join(',')}) size ${c.nodes} err ${c.error.toFixed(3)}`),
  applied: applied.ok, rule_vs_knob_whole_demo: +err(ruleOut, knob).toFixed(4),
  new_performance_rule_vs_intent: +err(live, wanted).toFixed(4), new_performance_intent_spread: +Math.sqrt(wanted.reduce((a, v) => a + (v - wanted.reduce((x, y) => x + y, 0) / wanted.length) ** 2, 0) / wanted.length).toFixed(4),
  spk, act: L.act.split('\n')[0]!.slice(0, 160),
}, null, 1))
console.log('ok', s.store.current.head.hash)
s.close()
