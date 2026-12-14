/**
 * What every sound study shares (V2-IMPL-58): Faust helpers for control programs, a layer's space, the master, and the
 * export of a work's mix and stems through the Rust engine's realtime plan (streams block by block; the batch render
 * keeps every part's whole output).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import type { Session } from '../../src/host/session.ts'

export const Q = (x: string) => JSON.stringify(x)

/** time in seconds, smooth ramps, a hash, a slow sine */
export const H = `import("stdfaust.lib");
t = ba.time / ma.SR;
ss(a, b, x) = u * u * (3 - 2 * u) with { u = min(1, max(0, (x - a) / (b - a))); };
hash(n) = ma.frac(sin(n * 12.9898 + 78.233) * 43758.5453);
slow(f, ph) = 0.5 + 0.5 * sin(2 * ma.PI * f * t + ph);`

/** A layer's space: tone, width, a level (`env`, a Faust expression of t) as a VCA, a greyhole wet; ms: the pair is mid
 *  and side (a voice's out and aux: out ± aux), otherwise left and right. Greyhole's damping must be above 0 (this
 *  Faust's compiler asserts at exactly 0). */
export const SPACE = (wet: number, size: number, damp: number, hp: number, lp: number, width: number, gain: number, env: string, ms = true) => `${H}
w = ${width};
dry(l, r) = ${ms ? 'l * 0.5 + r * 0.5 * w, l * 0.5 - r * 0.5 * w' : '(l + r) * 0.5 + (l - r) * 0.5 * w, (l + r) * 0.5 - (l - r) * 0.5 * w'};
tone = fi.highpass(2, ${hp}) : fi.lowpass(2, ${lp});
verb = re.greyhole(${size}, ${Math.max(0.02, damp)}, 0.5, 0.75, 0.1, 0.15, 2.0);
vca = ${env} : si.smooth(0.9995);
process = (tone, tone) : dry : (*(vca), *(vca)) <: (_, _), (verb : *(${wet}), *(${wet})) :> *(${gain}), *(${gain});`

/** The master: high-pass, a gentle stereo glue, soft saturation, a lookahead limiter under −1 dBFS */
export const MASTER = (ratio = 1.5, thresh = -14) => `import("stdfaust.lib");
glue = co.compressor_stereo(${ratio}, ${thresh}, 0.01, 0.25);
sat = ma.tanh(_ * 1.2) / 1.2;
process = fi.highpass(2, 28), fi.highpass(2, 28) : glue : sat, sat : co.limiter_lad_stereo(0.01, 0.89, 0.001, 0.003, 0.08);`

/** Sum stereo layers (each with out1/out2) into master.in1/in2 through add chains; returns the Act lines */
export function mixLines(layers: string[], into = 'master'): string {
  const L: string[] = []
  for (const side of ['l', 'r']) {
    const port = side === 'l' ? 'out1' : 'out2'
    let prev = `${layers[0]}.${port}`
    layers.slice(1).forEach((x, i) => { L.push(`${side}${i} = math(op=add)`, `${prev} -> ${side}${i}.a`, `${x}.${port} -> ${side}${i}.b`); prev = `${side}${i}` })
    L.push(`${prev} -> ${into}.${side === 'l' ? 'in1' : 'in2'}`)
  }
  return L.join('\n')
}

/** Commit a piece written in Act; exit on any error */
export async function commitPiece(s: Session, piece: string, label: string) {
  const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, piece))
  if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
  const h = s.store.current.head
  const r = s.commit({ commandId: label.replace(/[^a-z0-9]+/gi, '-'), expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops: low.ops }) as any
  if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
}

/** The mix, then each layer alone straight to the speaker (before the master: stems), as 32-bit float WAV; the work's
 *  revision hash with them (the state that made them) */
export async function exportSound(s: Session, outDir: string, name: string, stems: string[]) {
  mkdirSync(outDir, { recursive: true })
  const t0 = performance.now()
  const w = await s.exportWav({ bits: 32 }) as any
  if (!w.ok) { console.log(w.message); process.exit(1) }
  writeFileSync(join(outDir, `${name} - mix.wav`), w.bytes)
  const report: Record<string, unknown> = { mix_s: +((performance.now() - t0) / 1000).toFixed(1), engine: (s as any).lastAudioEngine?.engine, revision: s.store.current.head.hash }
  for (const layer of process.env.STEMS === '0' ? [] : stems) {
    const h = s.store.current.head
    const low = lowerAct(s.store.current.content, s.store.registry, `${layer}.out1 -> spk.left\n${layer}.out2 -> spk.right`)
    if (!low.ok) { console.log(JSON.stringify(low.errors)); process.exit(1) }
    const c = s.commit({ commandId: 'stem-' + layer, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'stem ' + layer, ops: low.ops }) as any
    if (!c.ok) { console.log(JSON.stringify(c)); process.exit(1) }
    const sw = await s.exportWav({ bits: 32 }) as any
    if (sw.ok) writeFileSync(join(outDir, `${name} - stem ${layer.replace(/sp$/, '')}.wav`), sw.bytes)
    s.undo('human')
  }
  writeFileSync(join(outDir, `${name} - state.json`), JSON.stringify({ ...report, work: s.store.current.head }, null, 1))
  return report
}
