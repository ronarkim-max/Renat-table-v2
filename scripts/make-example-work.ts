/**
 * Create an example work for trying the workspace: a periodic force drives the shared stateful
 * damped-spring module (python3 worker), whose motion history is swept into a tube mesh.
 * It is an example document, not built-in product behaviour.   node scripts/make-example-work.ts <dir>
 */
import { fileURLToPath } from 'node:url'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'

const dir = process.argv[2] ?? 'work-example'
const s = WorkStore.create(dir, 'spring_form', 'Spring into form')
const spring = s.registry.admit(fileURLToPath(new URL('../contracts/lce-01/fixtures/damped_spring', import.meta.url)))
const osc = s.registry.native('renat.prim.oscillator'), tube = s.registry.native('renat.prim.sweep_tube'), noise = s.registry.native('renat.prim.noise'), math = s.registry.native('renat.prim.math')
const pin = (e: typeof osc): Op => ({ op: 'pinModule', pin: s.registry.pinOf(e.manifest.module.hash) })
const node = (id: string, e: typeof osc, label: string, at: [number, number], params = {}): Op => ({ op: 'addNode', node: { id, module: e.manifest.module.hash, label, params, seed: 7, protected: [], state: null, at: { x: at[0], y: at[1] } } })
const edge = (id: string, a: string, ap: string, b: string, bp: string): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp } } })
const h = s.current.head
const r = s.commit({
  commandId: 'example-build', expectedRevision: h.revision, expectedHash: h.hash, origin: 'tool:example', label: 'example work',
  ops: [pin(spring), pin(osc), pin(tube), pin(noise), pin(math),
    node('push', osc, 'Push', [30, 20], { freq: 0.6, amp: 30, shape: 'square' }),
    node('wind', noise, 'Gust', [30, 110], { rate: 1.5, amp: 12 }),
    node('sum', math, 'Push + gust', [240, 60], { op: 'add', b: 0 }),
    node('spring', spring, 'Spring', [450, 60], { stiffness: 30, damping: 1.2 }),
    node('form', tube, 'Form', [660, 60], { turns: 4, depth: 0.9 }),
    edge('e1', 'push', 'out', 'sum', 'a'), edge('e2', 'wind', 'out', 'sum', 'b'),
    edge('e3', 'sum', 'out', 'spring', 'force'), edge('e4', 'spring', 'position', 'form', 'profile')],
})
if (!r.ok) throw new Error(r.message)
s.close()
console.log(`example work at ${dir} (r${r.head.revision})`)
