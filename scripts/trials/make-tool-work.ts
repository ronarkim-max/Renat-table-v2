/** Work A for the shared-tool UI check: a demonstrated "LFO into the filter cutoff" recorded and registered as a tool. */
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'
const s = Session.create(process.argv[2]!, 'toolsrc', 'Tool source')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
const node = (id: string, m: string, params = {}, at = { x: 40, y: 40 }): Op => ({ op: 'addNode', node: { id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at } })
const c = (ops: Op[], label: string) => { const h = s.store.current.head; const r = s.commit({ commandId: `c${h.revision}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label, ops }); if (!r.ok) throw new Error(JSON.stringify(r)); return s.store.current.head.revision }
c([...['oscillator', 'filter', 'noise'].map(m => ({ op: 'pinModule', pin: s.store.registry.pinOf(H(m)) }) as Op), node('src', 'noise'), node('f1', 'filter', {}, { x: 300, y: 40 })], 'build')
const a = c([node('lfo', 'oscillator', { freq: 0.5 }, { x: 40, y: 200 })], 'add LFO')
const b = c([{ op: 'connect', edge: { id: 'm1', from: { node: 'lfo', port: 'out' }, to: { node: 'f1', port: 'cutoff_mod' } } }, { op: 'setParam', node: 'f1', param: 'q', value: 6 }], 'wire LFO, resonance')
const r = s.recordTool(a, b, 'wobble filter', 'human')
if (!r.ok || !s.registerTool(r.tool.id, 'human').ok) throw new Error('tool not registered')
s.close()
