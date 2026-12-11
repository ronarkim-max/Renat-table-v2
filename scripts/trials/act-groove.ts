/**
 * Creative trial 21 (a test case, not a product feature): an 8-bar groove written only in Act, as an agent would
 * write it — kick, hat, a bass line, a three-voice pad written with a loop, and a form that swells with the
 * kick — then listened to through probes and changed by a two-line edit. Prints the text's size against the
 * typed commands for the same work, what each probe says, and what Act could not say.
 *   node scripts/trials/act-groove.ts <dir>
 */
import { lowerAct, renderAct } from '../../src/core/act.ts'
import { diffOps } from '../../src/core/diff.ts'
import { emptyWork } from '../../src/core/document.ts'
import { Session } from '../../src/host/session.ts'

const dir = process.argv[2] ?? 'trial-act-groove'
const s = Session.create(dir, 'groove', 'Act groove')
const PIECE = `title "Act groove"
clock rate=200 duration=16 audio=48000
# time: quarter notes for the kick, eighths for the hat, one step per bar for the bass
beat = oscillator(freq=2, shape=square, amp=0.5, offset=0.5)
eighth = oscillator(freq=4, shape=square, amp=0.5, offset=0.5, phase=0.5)
bar = oscillator(freq=0.5, shape=square, amp=0.5, offset=0.5)
# kick: an envelope drops the pitch of a sine and shapes its level
kEnv = envelope(attack_s=0.001, decay_s=0.18, sustain=0, release_s=0.05)
kPitch = math(op=mul, b=120)
kPitchA = to_audio()
kOsc = oscillator(freq=45, amp=0.9)
kAmpA = to_audio()
kVca = math(op=mul)
beat -> kEnv.gate
kEnv -> kPitch.a; kPitch -> kPitchA; kPitchA -> kOsc.freq_mod
kEnv -> kAmpA; kOsc -> kVca.a; kAmpA -> kVca.b
# hat: noise through a high-pass, a short envelope
hEnv = envelope(attack_s=0.001, decay_s=0.04, sustain=0, release_s=0.02)
hNoise = noise(kind=white, amp=0.3)
hHp = filter(type=highpass, freq=7000, q=0.7)
hAmpA = to_audio()
hVca = math(op=mul)
eighth -> hEnv.gate; hNoise -> hHp.in; hEnv -> hAmpA; hHp -> hVca.a; hAmpA -> hVca.b
# bass: a step per bar into a saw's frequency, low-passed
bSeq = steps(values="55 65.41 73.42 49")
bFreqA = to_audio()
bOsc = oscillator(freq=0, shape=saw, bandlimit=true, amp=0.35)
bLp = filter(freq=600, q=2)
bar -> bSeq.clock; bSeq.value -> bFreqA; bFreqA -> bOsc.freq_mod; bOsc -> bLp.in
# pad: three voices of an A minor chord, quiet
for i, f in [220, 261.63, 329.63]:
  pad{i} = oscillator(freq={f}, amp=0.08, shape=triangle)
mix = mix(g1=1, g2=0.8, g3=1, g4=1, g5=1, g6=1)
kVca -> mix.in1; hVca -> mix.in2; bLp -> mix.in3
for i in 1..3: pad{i}.out -> mix.in{i + 3}
soft = shaper(drive=1.2)
spk = audio_out(gain=0.5)
mix -> soft.in; soft -> spk.left, spk.right
# the form: swells with the kick
kLevel = to_control(mode=rms)
swellAmt = math(op=mul, b=0.4)
form = sweep_tube(segments=400, sides=24, turns=3)
show = mesh_view()
kVca -> kLevel; kLevel -> swellAmt.a; swellAmt -> show.swell; form -> show.mesh
`
const text = PIECE
const h = s.store.current.head
const low = lowerAct(s.store.current.content, s.store.registry, text)
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const r = s.commit({ commandId: 'groove', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: groove', ops: low.ops })
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const c = s.store.current.content
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok').map(([id, n]) => `${id}: ${n.error}`)
const probes = []
for (const [n, p] of [['kVca', 'out'], ['hVca', 'out'], ['bLp', 'out'], ['spk', 'out_left']] as const) { const q = await s.probe(n, p, 8); probes.push(q.ok ? q.line : `${n}: ${q.message}`) }
// a two-line edit: a brighter bass and a new line, then the bass probed again
const h2 = s.store.current.head
const edit = lowerAct(c, s.store.registry, 'bLp.freq = 1100\nbSeq.values = "55 82.41 73.42 61.74"')
if (!edit.ok) { console.log(JSON.stringify(edit.errors)); process.exit(1) }
s.commit({ commandId: 'edit', expectedRevision: h2.revision, expectedHash: h2.hash, origin: 'human', label: 'act: brighter bass', ops: edit.ops })
const after = await s.probe('bLp', 'out', 8)
const empty = { ...emptyWork(c.workId, c.title), clock: c.clock }
console.log(JSON.stringify({
  nodes: Object.keys(c.nodes).length, edges: Object.keys(c.edges).length, failed,
  written_chars: text.length, typed_commands_chars: JSON.stringify(diffOps(empty, c)).length, read_back_chars: renderAct(c, s.store.registry).length,
  audio_nodes: Object.values(c.nodes).filter(n => n.domain === 'audio').map(n => n.id),
  probes, bass_after_edit: after.ok ? after.line : after.message,
}, null, 1))
s.close()
