/**
 * Trial 9 (a test case, not a product feature): sidechain ducking — the kick pushes a sustained pad down
 * and lets it back up, a staple of dance production. Built from current primitives: kick → to_control
 * (rms) → map_range (loud kick → low gain) → slew (smoothing) → to_audio → × pad. Measures how deep the
 * pad ducks, how fast it goes down after each kick (attack) and how long it takes to come back (release),
 * for two symmetric slew times and for a fast fall / slow rise (slew 0.1.1 `fall_s`): a compressor-style
 * sidechain has separate attack and release times.
 *   node scripts/trials/sidechain.ts <dir>
 */
import { Session } from '../../src/host/session.ts'
import { buildRtPlan } from '../../src/core/rtplan.ts'
import { RtGraph } from '../../src/core/rtgraph.ts'
import type { Op } from '../../src/core/types.ts'

const SR = 48000, CR = 1000
const s = Session.create(process.argv[2] ?? 'trial-sidechain', 'sc', 'Sidechain trial')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params: Record<string, unknown> = {}, domain?: 'audio'): Op =>
  ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed: 2, protected: [], state: null, at: { x: 0, y: 0 }, ...(domain ? { domain } : {}) } })
let k = 0
const edge = (a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id: `e${k++}`, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const commit = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: label.replace(/\W/g, ''), expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); if (!r.ok) throw new Error((r as any).message) }
commit([...['oscillator', 'envelope', 'to_audio', 'to_control', 'math', 'map_range', 'slew', 'mix', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op),
  { op: 'setClock', rate_hz: CR, duration_s: 4, audio_hz: SR },
  // kick: 2 Hz gate → short envelope → 55 Hz sine
  node('clk', 'oscillator', { freq: 2, shape: 'square', amp: 0.5, offset: 0.5 }), node('kenv', 'envelope', { attack_s: 0.001, decay_s: 0.15, sustain: 0, release_s: 0.01 }), edge('clk', 'out', 'kenv', 'gate'),
  node('kenvA', 'to_audio'), edge('kenv', 'out', 'kenvA', 'in'), node('kosc', 'oscillator', { freq: 55 }, 'audio'), node('kick', 'math', { op: 'mul' }, 'audio'), edge('kosc', 'out', 'kick', 'a'), edge('kenvA', 'out', 'kick', 'b'),
  // pad: two detuned saws, steady level
  node('p1', 'oscillator', { freq: 220, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'), node('p2', 'oscillator', { freq: 221.3, shape: 'saw', bandlimit: true, amp: 0.3 }, 'audio'),
  node('pad', 'mix', { g1: 1, g2: 1 }, 'audio'), edge('p1', 'out', 'pad', 'in1'), edge('p2', 'out', 'pad', 'in2'),
  // sidechain: kick level → gain (0.25 when the kick is loud, 1 when quiet) → smoothing → audio rate → × pad
  node('lvl', 'to_control', { mode: 'rms' }), edge('kick', 'out', 'lvl', 'in'),
  node('gain', 'map_range', { in_min: 0, in_max: 0.5, out_min: 1, out_max: 0.25 }), edge('lvl', 'out', 'gain', 'in'),
  node('sm', 'slew', { time_s: 0.05 }), edge('gain', 'out', 'sm', 'in'), node('smA', 'to_audio'), edge('sm', 'out', 'smA', 'in'),
  node('duck', 'math', { op: 'mul' }, 'audio'), edge('pad', 'out', 'duck', 'a'), edge('smA', 'out', 'duck', 'b'),
  node('out', 'mix', { g1: 1, g2: 1, gain: 0.7 }, 'audio'), edge('kick', 'out', 'out', 'in1'), edge('duck', 'out', 'out', 'in2'),
  node('spk', 'audio_out', { gain: 1 }), edge('out', 'out', 'spk', 'left'), edge('out', 'out', 'spk', 'right')], 'build')

const rows = []
// symmetric smoothing (slew 0.1.0 behaviour: fall_s 0) at two times, then fast down / slow up (slew 0.1.1 fall_s)
for (const [time_s, fall_s] of [[0.05, 0], [0.2, 0], [0.2, 0.003]] as const) {
  commit([{ op: 'setParam', node: 'sm', param: 'time_s', value: time_s }, { op: 'setParam', node: 'sm', param: 'fall_s', value: fall_s }], `slew ${time_s} fall ${fall_s}`)
  const r = await s.render()
  const g = r.nodes['sm']!.outputs['out'] as Float64Array // the gain applied to the pad, control rate
  const clk = r.nodes['clk']!.outputs['out'] as Float64Array
  const hits: number[] = []; for (let i = 1; i < clk.length; i++) if (clk[i]! > 0.5 && clk[i - 1]! <= 0.5) hits.push(i)
  // per hit (ignore the first): minimum gain in the next 400 ms, time to fall halfway (attack), time from the minimum back to 90 % (release)
  const per = hits.slice(1, 6).map(h => {
    let mi = h, mv = Infinity
    for (let i = h; i < h + 400 && i < g.length; i++) if (g[i]! < mv) { mv = g[i]!; mi = i }
    const start = g[h]!, half = start - (start - mv) / 2
    let a = h; while (a < mi && g[a]! > half) a++
    let rr = mi; while (rr < g.length && g[rr]! < 0.9) rr++
    return { depth_db: +(20 * Math.log10(mv / start)).toFixed(1), attack_half_ms: +((a - h) * 1000 / CR).toFixed(1), min_at_ms: +((mi - h) * 1000 / CR).toFixed(1), release_to_90pct_ms: rr < g.length ? +((rr - mi) * 1000 / CR).toFixed(1) : null }
  })
  const plan = buildRtPlan(s.store.current.content, s.store.registry, r, true), rg = new RtGraph(plan, 128), blk = [new Float32Array(128), new Float32Array(128)]
  const t = performance.now(); for (let i = 0; i < SR * 4; i += 128) rg.process(blk, 128)
  rows.push({ slew_s: time_s, fall_s, hits: per, realtime_load_pct: +(((performance.now() - t) / 4000) * 100).toFixed(2) })
}
console.log(JSON.stringify(rows, null, 1))
s.close()
