/**
 * Recall — a work of sound alone (V2-IMPL-61), 90 s: time itself as the material. One line is played once; three
 * time lenses read its own past at other speeds, so it becomes its own canons — mensuration canons as Nancarrow wrote
 * them for player pianos, here made of the sound's memory instead of a score:
 *  - the line: a Plaits modal voice, phrases from a hash (a pentatonic over two octaves, rests, accents); it falls
 *    silent from 40 to 54 s — only its memory plays — and ends at 78 s while its canons go on;
 *  - lens ¾: the line at three-quarter speed, a fourth lower — it falls behind, 22 s late by the end;
 *  - lens ½: half speed, an octave lower — 45 s late by the end: the opening returns under the close;
 *  - rewind: runs backwards (−1: deeper into the memory) for six seconds, then catches up (+2.5) for four, a fifth
 *    higher — the present torn back and forth;
 *  - haze: a spectral field holding and blurring the canons' sum (r.x' = 0.97 r.x + 0.25 l.x + 0.3 |X|): the memory's
 *    after-image.
 *   node scripts/trials/recall.ts <dir> <sound folder>      STEMS=0: the mix only
 */
import { Session } from '../../src/host/session.ts'
import { H, MASTER, Q, SPACE, commitPiece, exportSound, mixLines } from './sound-kit.ts'

const DUR = 90
const s = Session.create(process.argv[2] ?? 'trial-recall', 'recall', 'Recall')
// the line: eighths at 96 BPM; a phrase of 8 with rests by hash; degree and accent by hash; it thins after 70 s
const LINE = `${H}
steps = t * 96 / 60 * 2; st = int(steps); ph = steps - st;
phrase = int(st / 8);
on = (hash(st * 3 + phrase) < 0.45 - 0.3 * ss(66, 76, t)) * (phrase % 4 != 3) * ((t < 40) | (t > 54)) * (ph < 0.03) * (t < 78);
deg = int(hash(st * 7 + 11 * phrase) * 9);
note = 57 + (waveform{0, 2, 4, 7, 9, 12, 14, 16, 19}, deg : rdtable);
process = on, note;`
const LINECTL = `${H}
steps = t * 96 / 60 * 2; st = int(steps);
process = 0.25 + 0.5 * hash(st * 5), 0.35 + 0.45 * slow(0.03, 0);`
// the rewind's speed: −1 for six seconds, +2.5 for four (from 12 s; before, it listens at 1)
const REWIND = `${H}
c = ma.frac(max(0, t - 12) / 10);
process = select2(t < 12, select2(c < 0.6, 2.5, -1.0), 1.0), 7;`
const HAZE = 'vec3(0.97 * r.x + 0.25 * l.x + 0.3 * p.x, 0.95 * r.y + 0.25 * l.y + 0.3 * p.x, 0.0)'
const FORM = {
  line: 'ss(0, 1, t) * (1 - 0.3 * ss(30, 38, t)) * (1 - ss(78, 84, t))',
  three: 'ss(10, 18, t) * (1 + 0.4 * ss(40, 44, t) * (1 - ss(54, 58, t))) * (1 - ss(85, 90, t))',
  half: 'ss(22, 32, t) * (1 + 0.5 * ss(40, 44, t) * (1 - ss(54, 58, t))) * (1 - ss(86, 90, t))',
  rewind: 'ss(30, 36, t) * (1 - 0.6 * ss(56, 62, t)) * (1 - ss(78, 84, t))',
  haze: 'ss(24, 44, t) * (1 + 1.5 * ss(72, 84, t)) * (1 - ss(88, 90, t))',
}
const PIECE = `title "Recall"
clock rate=100 duration=${DUR} audio=48000
line = faust(code=${Q(LINE)})
linectl = faust(code=${Q(LINECTL)})
voice = macro_voice(engine=modal, note=57, harmonics=0.4, timbre=0.5, morph=0.45, decay=0.55)
line.out1 -> voice.trigger; line.out2 -> voice.note; linectl.out1 -> voice.timbre; linectl.out2 -> voice.morph
linesp = faust(code=${Q(SPACE(0.3, 1.6, 0.2, 80, 16000, 0.6, 1.0, FORM.line))})
voice.out -> linesp.in1; voice.aux -> linesp.in2
three = time_lens(rate=0.75, pitch=-5, memory_s=90)
voice.out -> three.in1; voice.aux -> three.in2
threesp = faust(code=${Q(SPACE(0.35, 2.0, 0.2, 80, 14000, 1.2, 0.5, FORM.three, false))})
three.out1 -> threesp.in1; three.out2 -> threesp.in2
half = time_lens(rate=0.5, pitch=-12, memory_s=90)
voice.out -> half.in1; voice.aux -> half.in2
halfsp = faust(code=${Q(SPACE(0.4, 2.4, 0.15, 40, 9000, 0.8, 0.5, FORM.half, false))})
half.out1 -> halfsp.in1; half.out2 -> halfsp.in2
rew = faust(code=${Q(REWIND)})
rewind = time_lens(rate=1, pitch=7, memory_s=90)
voice.out -> rewind.in1; voice.aux -> rewind.in2; rew.out1 -> rewind.rate; rew.out2 -> rewind.pitch
rewindsp = faust(code=${Q(SPACE(0.45, 2.2, 0.2, 200, 16000, 1.5, 0.4, FORM.rewind, false))})
rewind.out1 -> rewindsp.in1; rewind.out2 -> rewindsp.in2
canons = math(op=add)
three.out1 -> canons.a; half.out1 -> canons.b
haze = spectral_field(law=${Q(HAZE)}, size=4096)
canons -> haze.in1
hazesp = faust(code=${Q(SPACE(0.6, 3.0, 0.1, 100, 12000, 1.0, 0.05, FORM.haze, false))})
haze.out -> hazesp.in1; haze.aux -> hazesp.in2
master = faust(code=${Q(MASTER(1.5, -16))})
${mixLines(['linesp', 'threesp', 'halfsp', 'rewindsp', 'hazesp'])}
spk = audio_out(gain=1)
master.out1 -> spk.left; master.out2 -> spk.right`

await commitPiece(s, PIECE, 'act: recall')
const rep = await exportSound(s, process.argv[3] ?? 'recall-sound', 'Recall', ['linesp', 'threesp', 'halfsp', 'rewindsp', 'hazesp'])
console.log(JSON.stringify(rep))
s.close()
