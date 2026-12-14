/**
 * Render Faust programs exactly as a work plays them (the faust node in the Table's engine: libfaust WebAssembly), for
 * research outside the Table that must be checked against it (V2-IMPL-47: differentiable inverse design checks its
 * JAX forward and its fitted programs here).
 *   node scripts/research/faust-render.ts <jobs.json> <out-dir>
 * jobs.json: { "rate": 48000, "seconds": 1, "jobs": [{ "id": "a", "code": "<faust>" }, …] } → <out-dir>/<id>.f32 (out1,
 * f32 LE). One session; each job a revision of one node's code (what a person's or the AI's edit would be).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Session } from '../../src/host/session.ts'
import type { Op } from '../../src/core/types.ts'

const spec = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { rate?: number; seconds?: number; jobs: { id: string; code: string }[] }
const out = process.argv[3]!; mkdirSync(out, { recursive: true })
const s = Session.create(join(tmpdir(), `faust-render-${process.pid}`), 'faust-render', 'Faust render')
const H = (m: string) => s.store.registry.native(`renat.prim.${m}`).manifest.module.hash
let h = s.store.current.head
let r = s.commit({ commandId: 'setup', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'setup', ops: [
  { op: 'pinModule', pin: s.store.registry.pinOf(H('faust')) } as Op,
  { op: 'setClock', rate_hz: spec.rate ?? 48000, duration_s: spec.seconds ?? 1, audio_hz: spec.rate ?? 48000 } as Op,
  { op: 'addNode', node: { id: 'f', module: H('faust'), label: 'f', params: { code: spec.jobs[0]!.code } as any, seed: 0, protected: [], state: null, at: { x: 0, y: 0 } } } as Op] })
if (!r.ok) { console.error(JSON.stringify(r)); process.exit(1) }
for (const [i, j] of spec.jobs.entries()) {
  if (i > 0) {
    h = s.store.current.head
    r = s.commit({ commandId: `j${i}`, expectedRevision: h.revision, expectedHash: h.hash, origin: 'ai', label: `code ${j.id}`, ops: [{ op: 'setParam', node: 'f', param: 'code', value: j.code } as Op] })
    if (!r.ok) { console.error(JSON.stringify(r)); process.exit(1) }
  }
  const t0 = performance.now()
  const res = await s.render()
  const n = res.nodes['f']!
  if (n.status !== 'ok' && n.status !== 'cached') { console.error(j.id, n.error); process.exit(1) }
  const y = n.outputs['out1'] as Float64Array
  writeFileSync(join(out, `${j.id}.f32`), Buffer.from(Float32Array.from(y).buffer))
  console.log(JSON.stringify({ id: j.id, samples: y.length, ms: Math.round(performance.now() - t0) }))
}
s.close()
