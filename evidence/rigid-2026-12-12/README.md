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
