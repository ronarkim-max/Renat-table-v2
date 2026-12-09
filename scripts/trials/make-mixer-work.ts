/** A small work for the mixer/sequencer UI check: three oscillators into a mixer (in1, in4, in8) and a step sequencer. */
import { WorkStore } from '../../src/core/store.ts'
const s = WorkStore.create(process.argv[2]!, 'mixui', 'Mixer view')
const H = (m: string) => s.registry.native(`renat.prim.${m}`).manifest.module.hash
const n = (id: string, m: string, x: number, y: number, params: any = {}) => ({ op: 'addNode', node: { id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: { x, y } } })
const h = s.current.head
const r = s.commit({ commandId: 'c1', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'build', ops: [
  ...['oscillator', 'mix', 'steps', 'audio_out'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) })),
  n('a', 'oscillator', 40, 40), n('b', 'oscillator', 40, 200), n('c', 'oscillator', 40, 360), n('m', 'mix', 340, 120), n('seq', 'steps', 580, 40, { values: '55 - 73' }),
  { op: 'connect', edge: { id: 'e1', from: { node: 'a', port: 'out' }, to: { node: 'm', port: 'in1' } } },
  { op: 'connect', edge: { id: 'e2', from: { node: 'b', port: 'out' }, to: { node: 'm', port: 'in4' } } },
  { op: 'connect', edge: { id: 'e3', from: { node: 'c', port: 'out' }, to: { node: 'm', port: 'in8' } } },
] as any })
if (!r.ok) throw new Error(JSON.stringify(r))
s.close()
