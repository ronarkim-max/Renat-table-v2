/**
 * A target sound from a Table world (V2-IMPL-47): one glass marble dropped on a still brass plate, rung by the world's
 * own contact sound (mesh_view 0.1.41 → world_sound). Writes the left channel (f32 LE, 48 kHz) and its contacts (<out>.events.json).
 *   node scripts/research/strike-target.ts <out.f32> [material of the plate] [material of the marble]
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const [outPath, plate = 'brass', marble = 'glass'] = process.argv.slice(2)
// scene variations (V2-IMPL-52: independent targets): drop height, ball radius, sideways speed (rolling), physics rate
const H0 = Number(process.env.HEIGHT ?? 0.25), RB = Number(process.env.RADIUS ?? 0.02), VX = Number(process.env.VX ?? 0), HZ = Number(process.env.HZ ?? 60)
const s = Session.create(join(tmpdir(), `strike-${process.pid}`), 'strike', 'Strike')
const PIECE = `title "Strike"
clock rate=200 duration=1.5 audio=48000
platem = field_mesh(field="max(max(abs(p.x) - 0.15, abs(p.y) - 0.15), abs(p.z) - 0.01)", size=0.2, res=48)
plate = mesh_view(sound="${plate}", resonance=1, motion_hz=${HZ})
platem -> plate.mesh
ballm = field_mesh(field="length(p - vec3(0.0, 0.0, ${H0})) - ${RB}", size=${Math.max(0.3, H0 + RB + 0.05)}, res=48)
ball = mesh_view(motion="vec3(${VX} * (1.0 - step(0.05, t)) * 20.0, 0.0, -9.8)", bodies=pieces, bounce=0.2, friction=0.5, sound="${marble}")
ballm -> ball.mesh
ball.thing -> plate.with1
w = world_sound(gain=1)
plate.sounds -> w.sounds
o = audio_out(gain=1)
w.left -> o.left; w.right -> o.right`
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE))
if (!low.ok) { console.log(JSON.stringify(low.errors)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'p', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'strike', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
const out = await s.render()
const bad = Object.entries(out.nodes).filter(([, n]) => n.status !== 'ok' && n.status !== 'cached').map(([id, n]) => `${id}: ${n.error}`)
if (bad.length) { console.log(bad); process.exit(1) }
const L = out.nodes['w']!.outputs['left'] as Float64Array
writeFileSync(outPath!, Buffer.from(Float32Array.from(L).buffer))
const ev = await s.worldEvents('plate')
writeFileSync(outPath!.replace(/\.f32$/, '') + '.events.json', JSON.stringify(ev?.events ?? []))
console.log(JSON.stringify({ samples: L.length, strikes: ev?.events.filter(e => e.kind === 'strike').slice(0, 4) }))
if (process.env.TRACE) { const P = (await s.motionPoses('plate'))!; const z: number[] = []; for (let k = 0; k < Math.min(P.steps, 120); k++) z.push(+P.poses[(k * P.bodies + 1) * 7 + 2]!.toFixed(4)); console.log('hz', P.hz, 'z', JSON.stringify(z.slice(0, 24))) }
s.close()
