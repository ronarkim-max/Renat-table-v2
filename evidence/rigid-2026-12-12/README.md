# Rigid pieces — Slate tower (2026-12-12)

`mesh_view` 0.1.20 `bodies: pieces` (V2-IMPL-32): each connected part of a form is one rigid body. Rapier
(`rapier3d` 0.36.1, Apache-2.0, `enhanced-determinism`) runs in the Rust engine, inside the motion path the
point motion already used.

## The work

`scripts/trials/slate-tower.ts`: 18 slate blocks stacked crosswise in 6 layers. They come from one field, so
the field decides the pieces. A tremor whose force grows with height (`s1 · (p.z + 1)`, amplitude ramped 0 → 6
over 8 s) rocks the tower until it falls. Each contact rings a Faust stone voice:

- pitch follows `centre_z` (how high the stones still stand);
- strike strength follows `impact`;
- position follows `centre_x`.

A low rumble follows the sway. One physics run feeds the picture, the strikes and the sound.

## Measured

| What | Result |
|---|---|
| Linux container and Windows PC (GTX 1660 SUPER) | The same work hash `b8aa4218…` and the same answers: hits per second `48 0 0 0 0 9 39 32`, centre z `-0.126 -0.279 -0.278 -0.268 -0.448`, and an identical sound probe line |
| Rust test of the pose bits | Digest pinned on Linux (`cf377c97561accfb`). Passes on the PC run (1137bc5: all steps exit 0; TS tests 326 pass, 0 fail, 2 skipped) |
| PC film at f9d614f (1280×720, 30 fps, 240 frames) | Two independent runs give a byte-identical MP4 (`20c8e14e…`) and WAV (`6766ee2d…`); about 45 s each |
| Render cost | 3.5–4 s for the whole 8 s piece (about 60k vertices, 18 bodies, 240 steps/s, including the 72³ field) |

![sheet](slate-tower-pc-f9d614f-sheet.jpg)

Frames at 0.1, 0.6, 4.8, 5.6, 6.3 and 7.9 s: the stack settles into its 6 cm gaps, holds, sways, loses its top
layers, and its blocks tumble and fly off.

## A defect found by filming

The first PC film (6415f0a) stood still from start to end, although the sound and answers were right
(`slate-tower-pc-6415f0a-still-bug.jpg`). The cause: the pose pass's entry point had the same name as its pose
buffer. WGSL refused the shader, and the error showed only in the browser console. A Rust test now runs every
fixed shader in `src/ui/gpu.ts` through naga.

## Still open

- Joints (chains and hinges).
- Moving solids (kinematic bodies).
- The opening clatter as the 6 cm gaps close. The field needs a gap of at least two cells, so the blocks start apart.
- Throws at the top are strong. Stone should feel heavier.
- A person's judgement of the look and sound.

## Wind chimes (0.1.21: joints and `struck`)

`scripts/trials/wind-chimes.ts`: six brass tubes and a clapper (a rod and a disc as one piece). Each hangs from
the ceiling (the solid `1 − p.z`) by a ball at the middle of its top. The wind is drag,
`k · (wind − v)`, and the clapper's drag is larger (`k` depends on the rest position `r`). Each contact rings the
struck tube at its own pitch: `struck` selects one of seven notes in Faust.

The time structure is weather: silence, a breeze, gusts, then easing.

| What | Result |
|---|---|
| Linux and Windows | The same work hash `01f02f21…`. Hits per second `0 0 3 8 10 14 19 21 15 16 8 13` on both. Pieces struck: 0, 2, 3, 4, 5 and 6. The sound probe line is the same |
| PC film at a95343d (1280×720, 30 fps, 360 frames) | Two runs give a byte-identical MP4 (`686fedc2…`) and WAV (`0d66e9a0…`); about 48 s each |
| Render | Under 1 s for the 12 s piece (7 pieces at 240 steps/s) |

![chimes](wind-chimes-pc-a95343d-sheet.jpg)

Frames at 1, 4, 6, 7.5, 9 and 11.5 s.

Found while making it:

- **Forces sampled at surface vertices spun thin tubes without end.** The force is now read at six points that
  carry the piece's mass, centre and second moments. The smallest moment of inertia is kept at no less than a
  tenth of the largest.
- **A force field with strong spatial change pumps hung pieces (parametric).** This is a creative rule, not a
  defect: wind as drag is stable.
- **Pieces leaning on each other chattered.** A meeting slower than 5 cm/s is no longer counted as a strike.

Still open:

- The ceiling is not drawn, so the chimes hang from nothing visible.
- The tubes can swing wide.
- A person's judgement of the sound.

## Pebble tray (a moving solid; the field language on libm)

`scripts/trials/pebble-tray.ts` uses twelve pebbles in a round dish. Two swells tip the dish and also tune a low
drone. A knock now and then lifts the dish 1.2 cm. Each pebble knocks at its own pitch (`struck`).

The dish is one shape that turns. The engine follows its pose each step by fitting the start surface to the
solid's distance. The studio draws the dish at that pose.

| What | Result |
|---|---|
| 31a97b5, Windows against Linux | The same work hash, but different hits: Windows `31 0 0 2 1 4 3 1 …`, Linux `31 2 0 3 1 1 1 3 …`. glibc and MSVC `sinf` differ in the last place, and the rigid run magnifies the difference |
| 7f12c74: field language sin, cos, tan, exp, log and pow from libm | Windows and Linux give the same hits, `34 2 1 7 1 0 2 2 2 3 2 5 0 1 1 1`. Two PC films give a byte-identical MP4 (`939cff7d…`) and WAV (`5e1a9b7c…`); 480 frames, about 66 s |
| Render cost | First 12 s for the 16 s piece. The cost was the hulls of round pieces, with hundreds of faces, meeting a moving surface. With hulls of at most 96 corners it takes 3.1–4.8 s |

![tray](pebble-tray-pc-0f21aba-sheet.jpg)

Frames at 0.5, 3, 5.5, 8, 11 and 15 s. The dish tips under the pebbles.

The rim is jagged: the solid's surface was 48 cells across a 5 m cube. From 661dc8f it is 64 cells across about
2 m. The earlier open dish ran to the edge of the cube (`pebble-tray-pc-31a97b5-open-dish.jpg`).

Still open:

- Knocks are sparse, about two a second.
- The dish's material is a fixed matte stone; the work does not set it.
- The background is dark from this camera.

## Bounced light (0.1.22 `gi`) on Pebble tray

`evidence/rigid-2026-12-12/pebble-tray-gi-4488b66-vs-0f21aba.jpg`: on the left, 0f21aba (48 cells, ambient occlusion only); on the right, 4488b66 (64 cells, `gi = 8`).

- Two PC films at 4488b66 give a byte-identical MP4 (`1430117e…`). SSGI without temporal filtering is deterministic per frame.
- One film takes 102 s, against 66 s without `gi`.
- The first `gi` film (27a9418) stood at the plain view and gave no film. The SSGI node is itself the result, and calling `getTextureNode` threw. The container's studio check (`scripts/verify-studio-ui.py`, WebGL2) caught it. That check is not part of `npm run check`, because it needs Chrome.
- The page now titles itself `film failed: <reason>`, and `film.ps1` logs the page's title.
- The rim's saw is a sharp edge sampled on the grid. The trial now rounds its edges by 2 cm.

## The dish drawn well (cd15924 → ad2580d → 9bcb561)

`pebble-tray-dish-cd15924-ad2580d-9bcb561.jpg` shows the same frames (3 s and 9 s) at three commits, top to
bottom:

1. cd15924: a 64-cell surface. The rim has a saw and the bowl has rings.
2. ad2580d: the surface is drawn at 128 cells. Faint fluting remains.
3. 9bcb561: each drawn vertex is moved onto the surface by two Newton steps (`renat_ir::polygon::refine`). The
   sides and the bowl are smooth.

The colliding surface stays at 64 cells, so the physics is unchanged: Linux and Windows give the same hits.

Two PC films at 9bcb561 give a byte-identical MP4 (`4581a571…`) and WAV (`94fef81a…`); 156–159 s each.

Still open:

- A faint saw on the rounded rim.
- The film's time varies from 102 to 351 s between runs and commits. Its cause has not been measured.
- `field_mesh` itself does not yet refine its vertices. Doing so would need a new version, because the shapes would change.

## Mobile, and the last cross-machine difference

`scripts/trials/mobile.ts` is a jointed hanging sculpture. A top arm hangs by its stem. A plate hangs at the
arm's left end and a second arm at its right end, with two plates on that arm. A draught drags the plates harder
than the arms, so the sculpture turns. A soft chord follows the sculpture's centre, and the plates ring when they
meet, which is rare.

PC film at bfe5dce, 20 s, 600 frames: `mobile-pc-bfe5dce-sheet.jpg`. The film's pace (now in `film.json`) is
208 ms per frame, steady. The composition is weak: pale on pale, a camera that reads the sculpture badly, and no
work-level camera.

Linux and Windows gave the same work hash and the same yaw at the end, but the lowest point differed in the
fifth decimal. The search went as follows:

- Pinned Rust digests of a small mobile (two pieces) matched.
- The trial's own form did not. Hull corners matched; the run differed.
- Without continuous collision the run was the same, so continuous collision was not the cause.
- parry's 3×3 eigen solver, used for the principal axes of a piece whose inertia is not diagonal, calls the
  platform's `acos` and `cos`. Cubes and chains have diagonal inertia, so they never reached that branch.

The fix, 2aac247: `hull_mass` computes the mass, centre and principal axes here. It uses tetrahedra, Jacobi
rotations in f64 with square roots only, and Shepperd's quaternion. It agrees with parry to 1e-5 (tested). On
Windows, all five pinned rigid digests now pass, the Mobile trial's included.

Checked afterwards: parry's triangle-mesh pseudo-normals, which use the platform's `acos`, are only computed
with the ORIENTED or FIX_INTERNAL_EDGES flags. The curved solids here are built without flags, so that path is
never taken.

## Mobile with the work's camera (0.1.23 `orbit` and `tilt`)

PC film at 780062e: `mobile-pc-780062e-orbit-sheet.jpg`. The camera starts low (tilt −22°) and orbits from −40°
to +50°. It first sees the sculpture edge-on, then the whole balance of arms and plates. The copper is light.

After `hull_mass`, the lowest point at the end matches between Windows and Linux to every printed digit
(0.20340439677238464).

Still open:

- Nothing marks where the mobile hangs from (the ceiling solid is not drawn).
- The copper is pale against the sky.
- Plates rarely meet, so the piece is almost silent except for the chord.

## Balance (0.1.24 hinges)

`scripts/trials/balance.ts`: a plank lies across a stone ridge and is hinged where it rests, turning about y. Five
stones hang above it. The force reads each stone's rest height, so each one is let go at its own time and the
higher stones fall later. Each landing tips the plank: it throws or rolls the stones on it, and the next stone
finds it changed. Each struck piece sounds at its own pitch, the plank low.

| What | Result |
|---|---|
| PC film at 3baafc5 (1280×720, 6 s) | The plank's tilt each second is the same as on Linux: −3.2, 26.8, 27.6, −32.4, −32.4, −32.4°. 42 s to film |

![balance](balance-pc-3baafc5-sheet.jpg)

Frames at 0.5, 1.3, 1.9, 2.4, 3.2 and 5.5 s.

Still open:

- The ground is drawn as a square patch, the extent of the solid's surface, and stones roll off its edge.
- Everything happens in the first three seconds.

## Quicksilver (cfcf10f, PC GTX 1660 SUPER, WebGPU film 1280×720 30 fps)

`quicksilver-pc-cfcf10f.png`: 0.5, 2.5, 4.5, 6.5, 8 and 11 s. Seven mirror-steel balls let go tier by tier gather at the bottom of a stone bowl and show each other (room light, `reflect` 1, SSR).
- Same as the container: knocks per second 0,2,5,4,6,8,7,8,2,0,0,0; all gathered (mean radius 0.208 m, PC and container).
- Pace: median 181 ms a frame (SSR + SSGI at 720p).
- Before this, the film was black (360 frames): five half-float MRT images passed WebGPU's 32-byte limit (812ca86). Container Chrome with SwiftShader WebGPU (`--enable-unsafe-webgpu --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader`) now shows WebGPU-only errors and draws the studio (read with `capture`).
- Open: the camera frames the pieces' rest bounds, so the bowl is cut off at the bottom; the outer wall of the drawn bowl is still slightly stepped.

## Quicksilver with surface laws and finish (83b312f, PC film)

`quicksilver-pc-83b312f-surface-finish.png`: travertine bowl and hammered steel (mesh_view 0.1.26 surface laws), bloom, vignette and grain (0.1.27), the whole bowl framed, a zita-rev1 stone hall in the sound. Same physics as before (mean radius 0.208 m). Pace median 178 ms a frame. On the PC the bloom of 0.35 spread over the pale stone: lowered to 0.12 after this film.

## Veil (74442ba, PC film; soft forms, Jolt Physics)

`veil-pc-74442ba-sheet.png`: 0.4, 1.5, 3.3, 5.5, 9.8, 13 s. Silk dropped over a stone drapes, is lifted by the first gust, falls beside the stone, rises with the second and leaves the picture. The cloth's numbers (height by second, touches, sound) are the same on the PC (MSVC) as on Linux (GCC): Jolt built cross-platform deterministic. Pace median 202 ms a frame.
- Fixed on the way: the poses of a soft form were indexed at the motion rate (4 times too fast; the cloth vanished after 1 s), and the film waited at that rate (it crawled).
- Open: the stone shows through the silk where it first lands (contact thickness); the silk reads stiff (more cells, a little stretch); the end leaves the frame (keep the cloth in view, or let it go as the close).
