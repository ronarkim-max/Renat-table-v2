/**
 * A small world to point at (V2-IMPL-78 checks): a slate slab and a brass ball standing on it, one world of two
 * things (mesh_view 0.1.35), in the studio. Still: no motion, no sound — light enough for software rendering.
 *   node scripts/trials/point-world.ts <dir>
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const s = Session.create(process.argv[2] ?? 'trial-point-world', 'point-world', 'Point World')
const PIECE = `title "Point World"
clock rate=100 duration=4 audio=48000
slabm = field_mesh(field="length(vec3(max(abs(p.x) - 0.4, 0.0), max(abs(p.y) - 0.4, 0.0), max(abs(p.z + 0.1) - 0.08, 0.0))) - 0.02", size=0.5, res=48)
ballm = field_mesh(field="length(p - vec3(0.15, 0.1, 0.16)) - 0.14", size=0.35, res=48)
ball = mesh_view(render="studio", roughness=0.3, metalness=1, hue=0.1)
ballm -> ball.mesh
show = mesh_view(render="studio", roughness=0.7, metalness=0, tilt=-20)
slabm -> show.mesh
ball.thing -> show.with1`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: point world', ops: low.ops }) as { ok: boolean }
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const failed = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
const shown = out.nodes['show']?.outputs['shown'] as { vertices: unknown[]; parts?: unknown[] } | undefined
console.log(JSON.stringify({ failed, vertices: shown?.vertices?.length, parts: shown?.parts?.length }))
process.exit(failed.length ? 1 : 0)
