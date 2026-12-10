/**
 * The random feedback graphs of test/rt-cluster-fuzz.test.ts (seeded): shared with scripts/rust-golden.ts,
 * so the Rust port is compared on the very same graphs.
 */
import type { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'

export function rng(seed: number) { let x = seed >>> 0 || 1; return () => ((x ^= x << 13, x ^= x >>> 17, x ^= x << 5) >>> 0) / 2 ** 32 }

/** The commands of fuzz graph `seed` for store `s` (its speaker is `spk`, the summed signal `mx.out`), and the random stream, continued by the caller. */
export function fuzzOps(seed: number, s: WorkStore): { ops: Op[]; r: () => number } {
  const r = rng(seed * 7919)
  const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
  const ops: Op[] = ['oscillator', 'noise', 'math', 'filter', 'mix', 'audio_out', 'to_audio', 'delay', 'slew', 'place', 'pan', 'shaper', 'integrator', 'envelope', 'chance', 'steps', 'to_control'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) }) as Op)
  ops.push({ op: 'setClock', rate_hz: [100, 441, 1000][Math.floor(r() * 3)]!, duration_s: 0.25, audio_hz: 8000 })
  const node = (id: string, m: string, params: Record<string, unknown>, audio = true): Op =>
    ({ op: 'addNode', node: { id, module: H(m), label: id, params: params as any, seed, protected: [], state: null, at: { x: 0, y: 0 }, ...(audio ? { domain: 'audio' } : {}) } })
  let ek = 0
  const taken = new Set<string>(), outPort: Record<string, string> = {}
  const edge = (a: string, b: string, bp: string, delay?: number): Op | null => {
    if (taken.has(`${b}.${bp}`)) return null
    taken.add(`${b}.${bp}`)
    return { op: 'connect', edge: { id: `e${ek++}`, from: { node: a, port: outPort[a] ?? 'out' }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } }
  }
  const push = (o: Op | null) => { if (o) ops.push(o) }
  ops.push(node('src0', 'oscillator', { freq: 50 + r() * 400, shape: ['sine', 'saw', 'square'][Math.floor(r() * 3)] }), node('src1', 'noise', { kind: 'white', amp: 0.5 }))
  const N = 4 + Math.floor(r() * 7), ids: string[] = [], ports: Record<string, [string, string | null]> = {}
  for (let i = 0; i < N; i++) {
    const id = `n${i}`; ids.push(id)
    const kind = r()
    // [first input, second input or null]; the second is where feedback usually lands
    if (kind < 0.3) { ops.push(node(id, 'math', { op: 'add' })); ports[id] = ['a', 'b'] }
    else if (kind < 0.5) { ops.push(node(id, 'math', { op: 'mul', b: 0.2 + r() * 0.3 })); ports[id] = ['a', 'b'] }
    else if (kind < 0.65) { ops.push(node(id, 'filter', { freq: 200 + r() * 3000, q: 0.5 + r() })); ports[id] = ['in', null] }
    else if (kind < 0.75) { ops.push(node(id, 'oscillator', { freq: 100 + r() * 300, amp: 0.3, shape: ['sine', 'saw', 'triangle'][Math.floor(r() * 3)] })); ports[id] = [r() < 0.5 ? 'phase_mod' : 'freq_mod', null] } // self-modulating oscillators
    else if (kind < 0.85) { ops.push(node(id, 'delay', { delay_s: 0.001 + r() * 0.01, max_delay_s: 0.05, feedback: r() * 0.5, mix: 0.5 })); ports[id] = ['in', null] }
    else if (kind < 0.92) {
      // a sound in space (its travel line, glide and histories are state), sometimes in a room with a head and tail
      const room = r() < 0.5 ? { room_w: 4 + r() * 4, room_d: 5 + r() * 4, room_h: 3, absorb: 0.3 + r() * 0.4, tail: r() < 0.5 ? 0.5 : 0, head: r() < 0.5 ? 1 : 0 } : {}
      ops.push(node(id, 'place', { x: r() * 4 - 2, y: 0.5 + r() * 3, z: 0, max_dist_m: 20, ...room })); ports[id] = ['in', 'x']; outPort[id] = r() < 0.5 ? 'left' : 'right'
    }
    else if (kind < 0.935) { ops.push(node(id, 'pan', { pos: r() * 2 - 1, dist: 1 + r() * 3 })); ports[id] = ['in', 'pos']; outPort[id] = r() < 0.5 ? 'left' : 'right' }
    else if (kind < 0.95) { ops.push(node(id, 'shaper', { mode: ['soft', 'hard', 'fold'][Math.floor(r() * 3)], drive: 0.5 + r() * 4, level: 0.5 })); ports[id] = ['in', null] }
    else if (kind < 0.965) { ops.push(node(id, 'integrator', { gain: 50 + r() * 200, leak: 20 + r() * 200 })); ports[id] = ['in', null] }
    else if (kind < 0.98) { ops.push(node(id, 'envelope', { attack_s: 0.001 + r() * 0.01, decay_s: 0.01 + r() * 0.05, sustain: r(), release_s: 0.01 + r() * 0.05 })); ports[id] = ['gate', null] }
    else { ops.push(node(id, 'slew', { time_s: 0.001 + r() * 0.02, fall_s: r() < 0.5 ? 0 : 0.0005 + r() * 0.005 })); ports[id] = ['in', null] }
  }
  for (let i = 0; i < N; i++) {
    const [p0, p1] = ports[ids[i]!]!
    // first input: a source or an earlier node (zero delay) — or, for a self-modulating oscillator, any node back through a delay
    const from = i === 0 || r() < 0.3 ? (r() < 0.5 ? 'src0' : 'src1') : ids[Math.floor(r() * i)]!
    if (p0 === 'phase_mod' || p0 === 'freq_mod') { const j = Math.floor(r() * N); push(j >= i ? edge(ids[j]!, ids[i]!, p0, 1 + Math.floor(r() * 30)) : edge(ids[j]!, ids[i]!, p0)) }
    else push(edge(from, ids[i]!, p0))
    // second input: maybe a backward (delayed) or forward connection
    if (p1 && r() < 0.6) {
      const j = Math.floor(r() * N)
      if (j >= i) push(edge(ids[j]!, ids[i]!, p1, 1 + Math.floor(r() < 0.5 ? r() * 8 : r() * 200)))
      else push(edge(ids[j]!, ids[i]!, p1, r() < 0.3 ? 1 + Math.floor(r() * 50) : undefined))
    }
  }
  // time-range overrides on some gains (they split blocks in realtime and take the batch loop's general path)
  for (const id of ids) {
    const o = ops.find(x => x.op === 'addNode' && (x as any).node.id === id) as any
    if (o?.node.params.op === 'mul' && r() < 0.4) { const f = r() * 0.15; ops.push({ op: 'setRegions', node: id, param: 'b', regions: [{ from_s: f, to_s: f + 0.02 + r() * 0.08, mode: 'mul', amount: 0.3 + r() }] } as Op) }
  }
  // keep loops stable: every feedback path goes through at least one ×(≤0.5) or a filter; add/sum nodes can grow, so scale the output
  if (r() < 0.3) {
    ops.push(node('ca', 'math', { op: 'add' }, false), node('cb', 'math', { op: 'mul', b: 0.5 }, false), node('cosc', 'oscillator', { freq: 3 }, false))
    push(edge('cosc', 'ca', 'a')); push(edge('ca', 'cb', 'a')); push(edge('cb', 'ca', 'b', 1 + Math.floor(r() * 3)))
    ops.push(node('cA', 'to_audio', {}, false)); push(edge('cb', 'cA', 'in')); ids.push('cA')
  }
  // control-rate events and sequences (seeded random, steps on a clock), heard through a rate converter, and the
  // audio measured back to control (to_control) driving them
  if (r() < 0.4) {
    ops.push(node('ch', 'chance', { rate_hz: 4 + r() * 20, probability: 0.3 + r() * 0.7, length_s: 0.02, lo: 0, hi: 1 }, false))
    ops.push(node('sq', 'steps', { values: '0.2 0.5 - 0.9 0.1' }, false), node('sqc', 'oscillator', { freq: 8, shape: 'square', amp: 0.5, offset: 0.5 }, false))
    push(edge('sqc', 'sq', 'clock')); outPort['sq'] = 'value'
    ops.push(node('eA', 'to_audio', {}, false), node('vA', 'to_audio', {}, false))
    push({ op: 'connect', edge: { id: `e${ek++}`, from: { node: 'ch', port: 'gate' }, to: { node: 'eA', port: 'in' } } }); push(edge('sq', 'vA', 'in'))
    ids.push('eA', 'vA')
    if (r() < 0.5) { ops.push(node('meas', 'to_control', {}, false)); push(edge(ids[0]!, 'meas', 'in')); push(edge('meas', 'ch', 'clock')) }
  }
  ops.push(node('mx', 'mix', { gain: 0.05 }))
  ids.slice(-8).forEach((id, k) => push(edge(id, 'mx', `in${k + 1}`)))
  ops.push({ op: 'addNode', node: { id: 'spk', module: H('audio_out'), label: 'spk', params: { gain: 1 } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } })
  push(edge('mx', 'spk', 'left'))
  return { ops, r }
}
