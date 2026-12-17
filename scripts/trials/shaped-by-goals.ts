/**
 * Shaped by Goals — a work whose controls were made from intentions (V2-IMPL-121..131), ready on the pad.
 * A voice glides (the "hum": a sung line stands in for one) and a synth plays through a filter into the speakers.
 * Three intentions were reached by Table and put on the work's intention pad:
 *   A  the synth follows the hum's pitch contour (goal taken from the hum's lane, 4 ramp segments)
 *   B  the synth falls a fifth and its brightness opens (two goals met by one search)
 *   C  the synth swells from quiet to loud (a drawn level goal)
 * Opening the work, the person drags the ring on the pad between "now", A, B and C and hears the blend; applying
 * keeps it as one edit. Every number is measured and printed.  node scripts/trials/shaped-by-goals.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const dir = process.argv[2]
if (!dir) { console.error('usage: node scripts/trials/shaped-by-goals.ts <dir>'); process.exit(2) }
const s = Session.create(dir, 'shaped-by-goals', 'Shaped by Goals')
const act = `title "Shaped by Goals"
clock rate=100 duration=8 audio=24000
glide = oscillator(freq=0.125, amp=90, offset=0) @audio
hum = oscillator(freq=294, amp=0.25) @audio
glide.out -> hum.freq_mod
wob = oscillator(freq=5, amp=4, offset=0) @audio
synth = oscillator(freq=196, amp=0.25, shape="saw") @audio
wob.out -> synth.freq_mod
tone = filter(type="lowpass", freq=900, q=0.8) @audio
synth.out -> tone.in
spk = audio_out(gain=0.6)
tone.out -> spk.left; tone.out -> spk.right
`
try {
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, act))
  if (!low.ok) throw new Error(JSON.stringify(low.errors))
  const h = s.store.current.head
  const c = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: shaped-by-goals', ops: low.ops })
  if (!c.ok) throw new Error(JSON.stringify(c))
  const t0 = Date.now(), out: Record<string, unknown> = {}
  const keep = async (key: string, label: string, spec: Parameters<Session['reach']>[0]) => {
    const r = await s.reach(spec, 'human')
    if (!r.ok) throw new Error(`${label}: ${r.message}`)
    const x = r.sweep.reach!
    out[key] = { label, distance: [Number(x.base_distance.toFixed(2)), Number(x.distance.toFixed(2))], unit: x.unit, ...(x.also ? { also: x.also.map(a => [a.feature, Number(a.base_distance.toFixed(2)), Number(a.distance.toFixed(2))]) } : {}), tries: x.evals + x.selection_renders }
    const p = s.editPad({ add: { id: r.sweep.id, label } }, 'human')
    if (!p.ok) throw new Error(`${label}: ${p.message}`)
  }
  await keep('A', '허밍을 따라가기', { output: { node: 'synth' }, feature: 'pitch', goal: [], goal_from: { node: 'hum' }, over_time: 4 })
  await keep('B', '다섯 음 내려가며 밝아지기', { output: { node: 'synth' }, feature: 'pitch', goal: [[0.3, 34], [4, 31], [7.7, 27]], over_time: 2,
    also: [{ output: { node: 'tone' }, feature: 'brightness', goal: [[0.3, 48], [4, 58], [7.7, 66]] }] })
  await keep('C', '작게 시작해 부풀기', { output: { node: 'tone' }, feature: 'level', goal: [[0.3, -40], [4, -24], [7.7, -10]], over_time: 2 })
  console.log(JSON.stringify({ ok: true, seconds: (Date.now() - t0) / 1000, ...out }))
} finally { s.close() }
