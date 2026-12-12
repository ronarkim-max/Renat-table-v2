/**
 * Trial 22 (struck pile) as a film: the same piece, its view drawn in the studio as grains (mesh_view 0.1.15),
 * copper on the floor; the sound is the Faust marimba the pile plays. For filming on a machine with WebGPU
 * (scripts/windows/film.ps1). Written in Act.
 * With `dusk`: under the studio's sky (0.1.16), the sun sinking from 30 to 4 degrees as the pile settles.
 * With `dusk lens` also a lens: aperture 2, focus racking from behind the pile to its front.
 *   node scripts/trials/struck-pile-film.ts <dir> [dusk [lens]]
 */
import { lowerAct, lowerActReady } from '../../src/core/act.ts'
import { Session } from '../../src/host/session.ts'

const CR = 200, AR = 48000, DUR = 6
const s = Session.create(process.argv[2] ?? 'trial-struck-film', 'struck', 'Struck pile (film)')
const WOOD = `import("stdfaust.lib");
f = hslider("freq",220,40,2000,0.01);
d = hslider("density",0,0,10000,0.01);
v = hslider("vel",0.5,0,1,0.001);
strike = (no.noise : abs) > (1 - d * ${CR / AR});
process = strike * v : pm.modalModel(4, (f*1, f*3.99, f*10.65, f*2.05), (0.25,0.12,0.06,0.1), (1,0.4,0.15,0.2)) * 0.02 <: _, _;`
const PIECE = `title "Struck pile (film)"
clock rate=${CR} duration=${DUR} audio=${AR}
form = sweep_tube(segments=120, sides=24, radius=1, turns=2, height=1.5, tube=0.25, depth=0)
push = oscillator(freq=0.5, amp=1)
pile = points_motion(motion="vec3(s1 * 2.0, 0.0, -9.8)", solid="p.z + 0.4", bounce=0, friction=0.08, damping=0.5, motion_hz=240, spacing=0.25)
form -> pile.mesh; push -> pile.s1
show = mesh_view(motion="vec3(s1 * 2.0, 0.0, -9.8)", solid="p.z + 0.4", bounce=0, friction=0.08, damping=0.5, motion_hz=240, spacing=0.25, render="studio", grain=0.06, metalness=0.85, roughness=0.28, clearcoat=0.2, hue=0.07)
form -> show.mesh; push -> show.s1
bar = faust(code=${JSON.stringify(WOOD)})
pitch = map_range(in_min=-0.4, in_max=1.5, out_min=110, out_max=660)
hard = map_range(in_min=0, in_max=4, out_min=0.2, out_max=1, clamp=true)
pile.centre_z -> pitch.in; pitch -> bar.freq
pile.hits -> bar.density
pile.impact -> hard.in; hard -> bar.vel
at = place(x=0, y=1.5, z=0, glide_s=0.005, head=1, max_dist_m=30)
cx = to_audio()
pile.centre_x -> cx; cx -> at.x; bar.out1 -> at.in
spk = audio_out(gain=0.5)
at.left -> spk.left; at.right -> spk.right
`
const LENS = process.argv[4] === 'lens' ? `show.aperture = 2
show.focus @ 0..${DUR} ramp 0.8..-0.6
` : ''
const DUSK = process.argv[3] === 'dusk' ? `show.environment = sky
show.sun_elevation @ 0..${DUR} ramp 30..4
show.sun_azimuth @ 0..${DUR} ramp -60..-120
` : ''
const low = await lowerActReady(() => lowerAct(s.store.current.content, s.store.registry, PIECE + DUSK + LENS))
if (!low.ok) { console.log(JSON.stringify(low.errors, null, 1)); process.exit(1) }
const h = s.store.current.head
const r = s.commit({ commandId: 'piece', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'act: struck pile (film)', ops: low.ops }) as any
if (!r.ok) { console.log(JSON.stringify(r)); process.exit(1) }
console.log('ok', s.store.current.head.hash)
