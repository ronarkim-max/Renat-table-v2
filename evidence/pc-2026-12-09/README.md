# PC measurement, 2026-12-09 (Windows, GTX 1660 SUPER)

Real hardware run of `scripts/windows/gpu-bench.ps1` → `scripts/gpu-bench.ts` + `src/ui/gpu-bench.ts`.

| Item | Value |
|---|---|
| Machine | i5-12400F, 16 GB, GTX 1660 SUPER 6 GB, driver 610.88 |
| Browser | Chrome 159.0.8154.58. Temporary profile `%TEMP%\renat-gpu-bench-profile`, deleted after the run (log: `profile removed: True`). The user's own profile was not used. |
| WebGPU adapter | vendor nvidia, architecture turing |
| Audio | default output device, 48 kHz, `latencyHint: interactive`. Production worklet (`dist/ui/worklet.js`, RtGraph + shared kernels), routed through a zero-gain node: the device path is real but silent. |
| Load graph | generic N × (bandlimited saw → biquad with LFO cutoff → soft clip) summed into `audio_out`. Built through WorkStore → buildRtPlan. A load fixture, not a product feature. |

Files:
- `run2-a8acf61.json` — the valid run.
- `run2-a8acf61-samples.csv` — nvidia-smi VRAM/GPU% and Windows CPU% every ~0.7 s, Unix ms, aligned to the JSON `marks`.
- `run1-2cb8933.*` — kept only as the failure record; its concurrent phase is not valid (see below).

## Measured (run2, commit a8acf61)

| Phase | Result |
|---|---|
| GPU compute, 1M × vec4 | GPU 17.1 ms median (including upload and readback) vs JS on the CPU 100.5 ms. Max abs diff 1.9e-4 (f32 vs f64). |
| GPU render, 1,023,488-triangle mesh | upload 98 ms; frame median 3.5 ms, p95 6.9 ms |
| DSP throughput, offline worklet | 16 voices / 96 nodes: 7.7% of real time · 64 / 384: 33.5% · 256 / 1536: 137.9% (does not fit in real time) |
| Realtime audio alone, 64 voices, 11 s | audio clock ÷ wall clock 1.00007; 111 of 111 expected worklet reports; report gap max 102 ms (nominal 99.6); baseLatency 10 ms, outputLatency 40 ms |
| Realtime audio + saturating GPU draws, 10 s | 2,795 draws of the 1M-triangle mesh back to back (median 3.3 ms, p95 6.5, max 14.1). Audio clock ratio 0.99965; 101 of 101 reports; report gap max 101 ms. |
| VRAM | idle (other apps) 1.92–1.96 GB; peak during the run 2.36 GB (+≈0.4 GB). |

## Not verified / caveats

- **Underruns are not measured.** `AudioContext.playbackStats` exists in Chrome 159 on Windows but stayed at 0 for every field, including `totalDuration`. Clock ratio and report gaps are indirect signs only: they do not rule out glitches.
- **GPU% barely rose above idle** (median about 32% → 37%) even under saturating draws. Other apps were already using the GPU, and the 960×540 canvas is small. Not explained yet; nvidia-smi utilisation is not evidence of GPU headroom.
- **The window was treated as background.** In run1, `requestAnimationFrame` was withheld and timers ran at 1 Hz, so the rAF-paced concurrent phase drew only 11 frames. Run2 paces draws by queue completion instead. Display-paced, visible-window frame pacing is still unmeasured.
- **Not measured:** load with a RENAT AI model running at the same time; real audible playback; the UI interactions.
- **Failures found by this run and fixed in the branch:**
  - `build-ui.ts` used `URL.pathname`, giving `/C:/...` on Windows.
  - `MeshRenderer.setMesh` spread a 6M-entry index array into `push()`, overflowing the stack.
  - The bench page could hang without saying where; it now writes a partial result per phase and has step timeouts.
  - The first launch passed a full path to `run-hidden.vbs`, which takes a file name relative to its own folder.

## Later runs the same evening (live view and A/V sync)

Added: Chrome flags `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling` (they stop Chrome from throttling a window it considers hidden; no security feature changes) and a **live-view phase**. The live-view phase follows the workspace's own path: `mesh_view` taps in a SharedArrayBuffer, read every display frame and drawn on the GPU. The mesh is a 511,872-triangle swept tube, turned by an LFO and swollen by the mix's RMS.

| | run3 `07ba7bf` | run4 `c0c5463` (with tap history) |
|---|---|---|
| playbackStats, audio alone 10 s | **1 underrun, 10 ms** | 0 underruns |
| playbackStats, audio + saturating GPU draws 10 s | 0 underruns | 0 underruns (draw max 58 ms once) |
| output latency (avg / max, playbackStats) | 46.6 / 51.3 ms | 46.6 / 51.3 ms |
| live view: frame interval median / p95 | 33.3 / 33.5 ms (**30 Hz**) | 33.3 / 33.6 ms (30 Hz), max 61.6 |
| frames that got new audio data | 100 % | 100 % |
| draw time median / p95 | 4.2 / 6.9 ms | 3.9 / 13.4 ms |
| newest audio block ahead of the speaker | **46.9 ms** median (p95 49.8) | 45.5 ms (p95 49.5) |
| drawn picture ahead of the speaker | = 46.9 ms (drew the newest block) | **0 ms**: drawn at the audible moment; 0 of 300 frames outside the 128-callback history |

- run3 showed that the picture led the sound by about 47 ms. The fix: a tap history keyed by the AudioContext time, and drawing at `getOutputTimestamp` advanced to now (`tapsAt`). run4 confirms it on the device. The "0 ms" is measured against Chrome's own output timestamp, not against a microphone or a photodiode.
- With background throttling off, `playbackStats` reports real values. The earlier zeros came from the throttled window, not a missing API.
- **30 Hz explained (run5 `4bb8bea`):** the display runs at **3840×2160 @ 30 Hz** (`run5-4bb8bea-env.txt`, power plan "최고의 성능"). The live view runs at the display rate, so this is not a Table limit. run5 again had 0 underruns in both audio phases; output latency averaged 69 ms (max 80) this time, against 46.6 ms in run3/run4, so it varies between runs. Drawn picture 0 ms ahead of the output, 0 frames outside the history.
- Underruns over 5 runs × 2 phases of 10 s, with throttling off from run3 on: 1 event (10 ms), in run3, audio alone.
- **run6 `37abc7d`** (after regional overrides, oscillator 0.1.1 and the realtime split changes): no regression. 0 underruns in both audio phases; output latency avg 69–75 ms; live view 289 frames at the 30 Hz display, 100 % with new audio data, drawn picture 0 ms ahead of the output; DSP offline 64 voices 32.8 %, 256 voices 136 %; mesh frame median 3.0 ms.
- **run7 `fb09df7`** (2026-12-10, after the realtime changes of 12-09~10: to_audio control rate, exact loop wrap, edge watch, LiveGraph swap logic in the worklet): no regression. Audio alone 0 underruns; audio + saturating GPU 1 underrun of 10 ms; output latency avg 69–74 ms; live view 290 frames at the 30 Hz display, 100 % with new audio data, drawn picture 0 ms ahead of the output; DSP offline 16/64/256 voices 8.3 / 29.2 / 118.6 % (run6: 9.1 / 32.8 / 136 %; not explained, may be run-to-run variation); mesh frame median 3.02 ms. The bench plays the example work; the new swap modes and 200 Hz works were not exercised on the device.
- **run8 `51c0b67`** (2026-12-10, adds the jump and repeat phases): 16 voices, 10 s each. Jumps: 8 sent, 8 arrived, 0 underruns; arrival after 1.2 s median (max 2.0 s); slowest callback during a fast-forward 1 ms median, 3 ms max (Date.now, 1 ms steps; one 128-frame callback is 2.67 ms). Repeat 2–3 s: 0 underruns; the start graph reached 2 s after 349 callbacks. Everything else as before: audio alone 0, audio + saturating GPU 1 underrun of 10 ms, live view 290 frames, 100 % with new audio data, drawn 0 ms ahead; DSP offline 16/64/256 voices 7.9 / 31.2 / 119.7 %. The same build in container Chrome before the fix (a repeat's fast-forward was not budgeted): 6/12/4 underruns while jumping and 14/13/14 while repeating; after: 0/0/0 and 0/0/0. Nothing was heard (zero gain): clicks and fades are still unchecked by ear.
- **run9 `adcba8e`** (2026-12-10, adds edits while playing): 64 voices, a new plan every 0.5 s cycling now / at the next 0.25 s boundary / held then fired: 20 sent, 20 taken over (13 scheduled, 6 held), 0 underruns. Jumps 8/8, 0 underruns (arrival 1.19 s median, max 2.21 s; one fast-forward callback took 5 ms, longer than the 2.67 ms period, without an underrun: the device buffer absorbed it). Repeat 0 underruns. Audio alone 0, audio + saturating GPU 0.
- **run10 `15727da`** (2026-12-10, jumps computed off the audio thread: seek worker + exported graph state; the in-worklet fast-forward now paced by `FfPacer`): workspace path, 16 voices: 19/19 jumps, arrival 249 ms median (max 440 ms; the worker's run 241 ms), 0 underruns; 64 voices: 9/9, arrival 976 ms (max 1.65 s), 0 underruns (the in-worklet path could not get there within 3 s in container Chrome). In-worklet path (fallback), 16 voices: 7/7, 1.15 s, 0 underruns. Repeat via the in-worklet path: 1 underrun of 10 ms (the bench's repeat does not use the worker; the workspace's does). Audio alone 0, audio + saturating GPU 0, edits while playing 20/20 and 0.
- **run11 `05b009b`** (2026-12-10, the seek worker keeps checkpoints every 5 s and runs long pieces through in the background): 0 underruns in all 9 audio phases. Jumps 16 voices 22/22, 169 ms median; 64 voices 13/13, 430 ms median (run10 976 ms: later jumps start from a checkpoint). Background run-through while 64 voices play (the same load stretched to 120 s, 12 s of sound): 0 underruns; the worker reached 23 s of the piece in those 12 s (about 1.9× realtime at half a core); a jump to 100 s right after took 20.6 s (77 s of piece still to run). So the first jump far into a long heavy piece is still slow until the run-through gets there.
- **run12 `37ea04e`** (2026-12-10, adds the pixel check): the GPU's mesh drawing against the CPU reference (`src/core/meshref.ts`), 320 × 200, a cube (12 triangles) and a twisted tube (5712), 3 views each: coverage differs on 0–1 pixel of 6000–15000, colour at most 1/255 (mean 0.09/255). So the GTX 1660 draws what the shader and camera say. (Container Chrome with SwiftShader WebGPU: 0–10 edge pixels and, on the tube, 5–12 pixels with large colour differences, likely depth ties: `container-swiftshader-37ea04e.json`.) Audio: 0 underruns in every phase except the long-piece phase: 1 event of 30 ms over its 32 s, which include the background run-through and then the 20 s full-speed jump computation (one core busy); which of the two is not known.
- **container, shaped meshes** (2026-12-10, `container-swiftshader-shaped-pixels.json`, `node scripts/gpu-bench.ts` + `/?pixels`): shape fields (`mesh_view` `shape`) drawn by the GPU (WGSL compiled by `rust/renat-ir`) against the CPU reference moved by the Rust engine's `field_eval` of the same expression. 4 shapes (normal swell by s1, sine ripple in t, noise, mix toward a sphere by s2) × 2 views on the tube: coverage differs on 3–12 pixels of 4,500–11,700; mean colour difference 0.17–0.37/255; 3–14 pixels with large colour differences, the same depth-tie pattern as the unshaped tube on SwiftShader (4–10 / up to 134). The shape itself moves 500–4,357 pixels of coverage, so the match is not trivial. Motions (`mesh_view` 0.1.3 `motion`, same file, `motions`): 5 force fields (the neighbour term `l`, one dispatch per step: at most 8.9e-7; spring to the rest position `r` with a burst by s1: at most 3.6e-7; spring with s1, swirl, noise with s2) on the tube, 120 steps then 120 more continued: GPU state = Rust CPU state bit for bit for the spring and swirl, at most 7.5e-6 for the noise force, while the points moved 1.3–2.7; the drawing of the moved mesh: 0–6 coverage pixels. Light fields (`mesh_view` 0.1.5 `light`, same file): a point light, a moving light, a light on a shaped tube × 2 views: coverage 4–11 px, mean colour difference ≤ 0.33/255, while the light moves the mean colour 21–78/255. Colour fields (`mesh_view` 0.1.2 `colour`, same file): 2 colours (one with a noise shape sharing the noise helper) × 2 views: coverage differs on 2–11 pixels, mean colour difference 0.27–0.33/255, while the colour field moves the mean colour by 84–115/255. Not yet measured on the PC GPU. The PC has no Rust build: the bench now answers those cases there from the Rust answers recorded in the container (`scripts/fixtures/gpu-bench-rust.json.gz`, written by `gpu-bench.ts --record`; a replay without the engine gives the same comparison numbers as the live run).
- **run13 `d7c4876`** (2026-12-10, the long-piece phase split in two): background run-through alone (12 s) 0 underruns; the far jump computed at full speed (100 s into the 120 s piece, 26.6 s with one core busy) while 64 voices play: 0 underruns. Audio alone had 1 event of 10 ms this time. So run12's 30 ms event did not come back in either part; with these few samples the underruns look sporadic rather than tied to one phase.
- **run14 `2d73583`** (2026-12-10, adds the expression-language pixel checks on the real GPU): the GTX 1660 SUPER (Chrome 159) draws the shape, colour and light fields as the Rust CPU reference says (recorded answers replayed, no Rust build on the PC): 18 cases (4 shapes, 2 colours, 3 lights × 2 views) — coverage 0–2 pixels, mean colour difference 0.087–0.104/255, max 1/255 except one noise-shape view (one pixel at 30/255). Unshaped cube and tube: coverage 0–1, max 1/255. Motions stepped by the GPU kernel against the Rust CPU reference over 120 + 120 steps: spring and swirl bit-identical, rest-spring and neighbour-term (one dispatch per step) at most 1.2e-6, noise at most 7.5e-6 (the same as SwiftShader); the moved mesh drawn: 0 coverage pixels, mean ≤ 0.19/255. Audio: 0 underruns in every phase except one 10 ms event in the 12 s background run-through and one in the 28 s far jump (each its own AudioContext). Far jump 100 s into the 120 s piece, 64 voices, browser worker: 28.2 s (the bench measures the page's worker, not the host's Rust path). The temporary Chrome profile was removed (`profile removed: True`).
- Underruns so far, with throttling off (run3–run14, 64 phases of 10–28 s): 8 events (seven of 10 ms: run3 and run13 audio alone, run7 and run8 audio + GPU, run10 repeat in the worklet, run14 background run-through and far jump; one of 30 ms: run12 long-piece phase).

