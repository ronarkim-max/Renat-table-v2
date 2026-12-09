/**
 * Create an example work for trying the workspace: a periodic force drives the shared stateful
 * damped-spring module (python3 worker), whose motion history is swept into a tube mesh; a live
 * mesh view turns the form with the spring and swells it with the sound's loudness.
 * It is an example document, not built-in product behaviour.   node scripts/make-example-work.ts <dir>
 */
import { fileURLToPath } from 'node:url'
import { WorkStore } from '../src/core/store.ts'
import type { Op } from '../src/core/types.ts'

const dir = process.argv[2] ?? 'work-example'
const s = WorkStore.create(dir, 'spring_form', 'Spring into form')
const spring = s.registry.admit(fileURLToPath(new URL('../contracts/lce-01/fixtures/damped_spring', import.meta.url)))
const P = (id: string) => s.registry.native(`renat.prim.${id}`)
const osc = P('oscillator'), tube = P('sweep_tube'), noise = P('noise'), math = P('math')
const filter = P('filter'), toAudio = P('to_audio'), env = P('envelope'), out = P('audio_out'), shaper = P('shaper')
const toControl = P('to_control'), view = P('mesh_view')
const pin = (e: typeof osc): Op => ({ op: 'pinModule', pin: s.registry.pinOf(e.manifest.module.hash) })
const node = (id: string, e: typeof osc, label: string, at: [number, number], params = {}, domain?: 'audio'): Op => ({ op: 'addNode', node: { id, module: e.manifest.module.hash, label, params, seed: 7, protected: [], state: null, at: { x: at[0], y: at[1] }, ...(domain ? { domain } : {}) } })
const edge = (id: string, a: string, ap: string, b: string, bp: string, delay?: number): Op => ({ op: 'connect', edge: { id, from: { node: a, port: ap }, to: { node: b, port: bp }, ...(delay ? { delay } : {}) } })
const h = s.current.head
const r = s.commit({
  commandId: 'example-build', expectedRevision: h.revision, expectedHash: h.hash, origin: 'tool:example', label: 'example work',
  ops: [pin(spring), pin(osc), pin(tube), pin(noise), pin(math), pin(filter), pin(toAudio), pin(env), pin(out), pin(shaper), pin(toControl), pin(view),
    { op: 'setClock', rate_hz: 100, duration_s: 8, audio_hz: 48000 },
    node('push', osc, 'Push', [30, 20], { freq: 0.6, amp: 30, shape: 'square' }),
    node('wind', noise, 'Gust', [30, 110], { rate: 1.5, amp: 12 }),
    node('sum', math, 'Push + gust', [240, 60], { op: 'add', b: 0 }),
    node('spring', spring, 'Spring', [450, 60], { stiffness: 30, damping: 1.2 }),
    node('form', tube, 'Form', [660, 60], { turns: 4, depth: 0.9 }),
    edge('e1', 'push', 'out', 'sum', 'a'), edge('e2', 'wind', 'out', 'sum', 'b'),
    edge('e3', 'sum', 'out', 'spring', 'force'), edge('e4', 'spring', 'position', 'form', 'profile'),
    // sound: the spring's motion bends a filtered saw; the push gates it; a delayed feedback edge adds echoes
    node('bend', toAudio, 'Spring → audio', [660, 170]), edge('a1', 'spring', 'position', 'bend', 'in'),
    node('gate', toAudio, 'Push → audio', [240, 260]), edge('a2', 'push', 'out', 'gate', 'in'),
    node('saw', osc, 'Saw', [30, 340], { freq: 55, shape: 'saw', bandlimit: true, amp: 0.5 }, 'audio'),
    node('tone', filter, 'Filter', [450, 340], { freq: 600, q: 6 }, 'audio'), edge('a3', 'saw', 'out', 'tone', 'in'), edge('a4', 'bend', 'out', 'tone', 'cutoff_mod'),
    node('vca', math, 'Gate × tone', [660, 300], { op: 'mul', scale_a: 1 }, 'audio'), edge('a5', 'tone', 'out', 'vca', 'a'), edge('a6', 'gate', 'out', 'vca', 'b'),
    node('echo', math, 'Echo sum', [870, 300], { op: 'add' }, 'audio'), node('echo_g', math, 'Echo level', [870, 400], { op: 'mul', b: 0.4 }, 'audio'),
    edge('a7', 'vca', 'out', 'echo', 'a'), edge('a8', 'echo', 'out', 'echo_g', 'a'), edge('a9', 'echo_g', 'out', 'echo', 'b', 9600),
    node('soft', shaper, 'Soft clip', [1080, 300], { drive: 1.5 }, 'audio'), edge('a10', 'echo', 'out', 'soft', 'in'),
    node('speaker', out, 'Speaker', [1280, 300], { gain: 0.3 }), edge('a11', 'soft', 'out', 'speaker', 'left'),
    // live view: the form turns with the spring and swells with the sound's loudness (audio → control → GPU)
    node('loud', toControl, 'Loudness', [1080, 420], { mode: 'rms' }), edge('v1', 'soft', 'out', 'loud', 'in'),
    node('show', view, 'Form (live)', [870, 60], { turn: 0, swell: 0, scale: 1 }),
    node('swellAmt', math, 'Swell amount', [1080, 520], { op: 'mul', b: 0.12 }), node('turnAmt', math, 'Turn amount', [660, 120], { op: 'mul', b: 0.08 }),
    edge('v2', 'form', 'mesh', 'show', 'mesh'), edge('v3', 'loud', 'out', 'swellAmt', 'a'), edge('v5', 'swellAmt', 'out', 'show', 'swell'),
    edge('v4', 'spring', 'position', 'turnAmt', 'a'), edge('v6', 'turnAmt', 'out', 'show', 'turn')],
})
if (!r.ok) throw new Error(r.message)
s.close()
console.log(`example work at ${dir} (r${r.head.revision})`)
