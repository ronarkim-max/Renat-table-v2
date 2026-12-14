/**
 * Targets for timbre inverse design (V2-IMPL-59): one-shot notes of the Table's own macro_voice (Plaits) engines,
 * struck at t = 0, rendered by the Rust engine's kernel (kernel_render — what the plan plays). Each is a complex
 * electronic timbre made by an algorithm outside the search's grammar (six-operator FM banks, wavefolding, phase
 * distortion, wave terrains …); the search sees only the sound.
 *   node scripts/research/voice-targets.ts <out-dir> [seconds=0.6]   → <name>.f32 (mono, 48 kHz) and targets.json
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RustEngine } from '../../src/host/rust-engine.ts'
import { RustSync } from '../../src/host/rust-sync.ts'

const out = process.argv[2] ?? 'voice-targets'
const seconds = Number(process.argv[3] ?? 0.6)
mkdirSync(out, { recursive: true })
const rs = new RustSync(RustEngine.locate()!)
const n = Math.round(seconds * 48000)
// a 0.25 s gate: the six-operator engines read the trigger as a key held down (a DX envelope), the rest strike on its edge
const trig = new Float32Array(n); for (let i = 0; i < 12000; i++) trig[i] = 1
const b64 = (x: Float32Array) => Buffer.from(x.buffer).toString('base64')
// engine, note, harmonics, timbre, morph, decay: chosen so each is a distinct, rich, non-trivial timbre
const SET_A: [string, number, number, number, number, number][] = [
  ['six_op_fm_1', 48, 0.30, 0.55, 0.40, 0.55],
  ['six_op_fm_2', 55, 0.70, 0.45, 0.60, 0.50],
  ['waveshaping', 45, 0.65, 0.70, 0.35, 0.50],
  ['phase_distortion', 50, 0.40, 0.75, 0.55, 0.50],
  ['wave_terrain', 52, 0.55, 0.60, 0.50, 0.55],
  ['virtual_analog_vcf', 43, 0.60, 0.45, 0.70, 0.50],
  ['fm', 57, 0.45, 0.65, 0.40, 0.45],
  ['chiptune', 60, 0.50, 0.50, 0.30, 0.45],
]
// a held-out set (other engines) for validating what was learned on SET_A (V2-IMPL-63)
const SET_B: [string, number, number, number, number, number][] = [
  ['additive', 50, 0.55, 0.60, 0.45, 0.50],
  ['wavetable', 48, 0.40, 0.55, 0.60, 0.50],
  ['grain', 55, 0.50, 0.45, 0.55, 0.50],
  ['swarm', 45, 0.60, 0.50, 0.50, 0.55],
  ['string', 52, 0.45, 0.60, 0.40, 0.55],
  ['modal', 57, 0.35, 0.55, 0.50, 0.55],
  ['virtual_analog', 47, 0.60, 0.40, 0.65, 0.50],
  ['phase_distortion', 62, 0.75, 0.35, 0.80, 0.45],
]
const T = process.env.SET === 'B' ? SET_B : SET_A
const meta: Record<string, unknown>[] = []
for (const [engine, note, h, tb, m, d] of T) {
  const r = rs.call({ cmd: 'kernel_render', kernel: 'MacroVoice', params: { engine, note, harmonics: h, timbre: tb, morph: m, decay: d, colour: 0.6, fm_amount: 0, timbre_amount: 0, morph_amount: 0 },
    seed: 1, rate: 48000, n, inputs: [null, null, null, null, b64(trig), null], outputs: 2 }) as { outs: string[] }
  const x = new Float32Array(Buffer.from(r.outs[0]!, 'base64').buffer.slice(0))
  // the voice answers 24 samples late (its block): start at the sound
  writeFileSync(join(out, `${engine}.f32`), Buffer.from(x.buffer))
  let e = 0; for (const v of x) e += v * v
  meta.push({ name: engine, note, harmonics: h, timbre: tb, morph: m, decay: d, rms: Math.sqrt(e / n) })
}
writeFileSync(join(out, 'targets.json'), JSON.stringify({ seconds, rate: 48000, targets: meta }, null, 1))
console.log(JSON.stringify(meta.map(m => [m.name, (m.rms as number).toFixed(3)])))
process.exit(0)
