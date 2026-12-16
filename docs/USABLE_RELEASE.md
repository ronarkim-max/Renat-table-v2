# RENAT Table — usable-release check (started 2026-12-16)

The user's 12-16 16:32 decision: finish Table to the point where a person can make real works with it, then freeze
new features (the user decides when) and move both sessions to RENAT AI. This file is the record of that check. It
is updated as checks are run. It says what is **verified, by whom and how**; nothing here is a plan dressed as a
result.

## 1. Start
**Since 12-17 (V2-IMPL-115):** double-click **`RENAT Table 시작.cmd`** at the top of the folder. It opens the **start page**:
- the six examples as cards (made in `Documents\RENAT Works\예제` on the first run, ~6 s);
- your own works, newest first;
- a box to make a new work by name.

A card opens its work. "작품" at the top left of the workspace goes back to the start page. A new work opens with five starters (a sound, a form, a sound that moves a form, from a recording, by writing). Closing the start page window stops everything it started.

Checked in real Chrome by `scripts/verify-home-ui.py`:
- all six examples open and render with no failed node;
- a starter makes five connected nodes in one undo step;
- the hosts stop when the start page closes.

Not yet run on the owner's PC: the start page itself. The script it starts (`start-table.ps1`) was verified there on 12-16 for a single work.

Any OS: `npm run home` (or `node src/host/home.ts [folder]`), then open the printed link.

**Before (12-16, verified on the owner's PC), still available:**
- **Windows:** `scripts\windows\start-table.cmd "<folder>"` opens one work directly.
  - The first run installs packages, builds the page and the native engine (needs Node.js LTS; Rust optional but
    much faster).
  - To open another work: `start-table.cmd "D:\작품\밤"`. An empty or new folder becomes a new work named after it.
  - Unattended check on the PC (`-NoBrowser -StopAfter 5`): a new work with a Korean folder name was created, and
    the page answered 200, in 7 s with the engine already built.
- **Any OS:** `npm install`, then `npm start -- <folder>`. The same rule applies: an empty folder becomes a new work.
  Open the printed link with `node scripts/open-workspace.ts "<link>"` for the workspace window with no outside network (as on Windows).
- Close the window to stop. The work is saved at every step: the journal plus snapshots, reopened as it was.

## 2. What a person can do today, and how it was checked
"UI-verified" = driven through the real page in Chrome (headless, `scripts/verify-*.py`).
"Script-verified" = the same commands the page sends, from a trial script.
"Owner-verified" = the owner did it by hand. **Nothing is owner-verified yet: that is the main open check.**

| Ability | Where | Checked by |
|---|---|---|
| Add nodes from the palette, connect by dragging, edit values in the inspector, auto layout | page | UI-verified (`verify-workspace-ui.py`, `verify-layout-ui.py`, `verify-live-params-ui.py`) |
| Controls invented for a module: a floor plan, one handle for many values, and the module's own page (a decay curve you drag) in a sandbox that can only ask for its declared values | inspector / work panel | UI-verified (`verify-panels-ui.py`, 12 steps, incl. the guard: undeclared value ignored, out-of-range clamped, network blocked) |
| Write or replace parts of the work as text (Act), with preview and digest | Act panel | UI-verified (`verify-act-ui.py`) |
| Undo / redo, selective revert, versions and A/B listening | page | UI-verified (`verify-revert-ui.py`, `verify-versions-ui.py`, `verify-version-listen-ui.py`) |
| Sound on, play, seek, loop, edit while playing (plan reloads keep state) | page | UI-verified (`verify-seek-ui.py`, `verify-worklet-edit.py`, `verify-sound-out-ui.py`) |
| Faust code nodes, laws (field language), sequencer, mixer, feedback loops with delays | page / Act | UI- and script-verified (`verify-sequencer-ui.py`, `verify-feedback-ui.py`, trials) |
| 3D forms from fields, studio and path-traced looks, glass/emission/sheen, worlds of rigid and soft things, world sound | page / Act | script-verified (trials). GPU view UI-verified (`verify-gpu-view-ui.py`, `verify-studio-ui.py`). Path-traced films on the PC GPU (Lanterns, 12-16) |
| Spectral Field (bins / peak-locked phase), grains, spatial sound (binaural) | Act | script-verified (Rust tests, trials) |
| Final output: WAV of the whole piece or a captured moment; MP4 film of a view with sound | page | UI-verified (`verify-film-ui.py`, `verify-record-ui.py`); films on the PC GPU |
| Camera hands, pointing at parts, voice in and out (local models, nothing leaves the PC) | page | UI-verified with replayed camera and recorded voice (`verify-hands-ui.py`, `verify-point-ui.py`, `verify-voice-ui.py`). **Not with a live camera or microphone on the PC.** |
| New nodes and tools: generated modules (Python, validated), shared tools, fragments | page / API | UI-verified (`verify-tools-ui.py`, `verify-shared-tools-ui.py`, `verify-fragments-ui.py`) |
| Laws learned from a demonstration (moments, rules, dynamics up to cubic terms) | API / trial | script-verified (Gesture Moment, Spiral Growth, Two Hands, Shown Material) |
| AI co-creation: point + speak → AI changes the work or offers; the person adopts, rejects or cuts in | page / API | real models on the PC (V2-IMPL-85/88); offers with a mock model (V2-IMPL-89) |
| Protection, pins, overrides, conflict candidates: a person's edit is never lost to an agent | page / API | UI-verified (`verify-pending-ui.py`, `verify-guard-ui.py`) + store tests (TS = Rust) |

Regression suite: `npm run check` (369 pass at `cef6493`).

## 3. Works to make before declaring it usable (the user's criterion: whole making process, not tests)
For each work type: make → edit by hand → add a new law, node or tool → play live → save → reopen → change →
render → final file.

| Work type | Closest existing trial | Status |
|---|---|---|
| Experimental electronic music | build-drop, fm-feedback, pluck-piece, sidechain | **made in the page (12-16)**: `scripts/verify-make-music-ui.py` takes an empty folder through the Act panel (*Pulse Lattice*: a Faust kick, a hat through a native delay with feedback, a sample-and-hold bass whose filter sweeps), sound on, play, WAV, a person's edit, a new WAV, reopen — same sound. Evidence `evidence/usable-2026-12-16/make-music-ui.json`. **Not yet listened to by a person.** |
| High-quality visual / spatial film | lanterns-pt, quicksilver-pt, still-life-pt | **a piece written as Act and filmed on the PC GPU (12-16)**: *Lumen Drift* (a rippled glass form, turning, breathing, the sun arcing over it, a hum) → `scripts/act-to-work.ts` → `film.ps1` → 288 frames at 1280×720, 24 fps, with sound, in 40 s (median 100 ms a frame), GPU taken and released through the hold. Evidence `evidence/usable-2026-12-16/lumen-drift-film.json`, still `lumen-drift-6s.jpg`. **Looked at (one still):** the glass reads, but the ripples barely show, the dark stage gives the glass little to refract, and the reflections show a fine pattern. The look needs work before it is "high quality". **Second take the same day**, path traced at 32 samples, a room to refract, stronger ripples: 288 frames in 13 min (median 2.5 s a frame). The glass now refracts the room and its own folds, with highlights along the ripples (`lumen-drift-traced-6s.jpg`). A fine pixel pattern remains in the reflections. |
| Sound + vision + physics + time | Two Hands, struck-pile-film | **made in the page (12-16)**: *Struck Pile* (`scripts/pieces/struck-pile.act`: 2880 points of a coiled tube fall and are pushed sideways; each contact strikes a Faust marimba bar pitched by the pile's height and placed where it is; the same pile seen) through `scripts/verify-make-music-ui.py --piece … --look pile`: every node renders, the motion seen at six times, sound on (audio thread), WAV, the person's edit (friction 0.08 → 0.6) changes the sound, reopen — same. Evidence `evidence/usable-2026-12-16/make-struck-pile-ui.json`, `struck-pile-motion.png`. **Not yet listened to or watched by a person.** |
| A new physical or mathematical law | Shown Material, Spiral Growth | script; **filmed on the PC GPU (12-16)**: *Shown Material* (a law found from a shown motion, on every point of a glass body, with its voice and its world of pebbles in the sound), 8 s, 24 fps, 1280×720, median 101 ms a frame (`shown-material-film.json`, still `shown-material-2s.jpg`). Raster studio look: the glass reflects the stage, but the law's motion is subtle on a dark ground. Like Lumen Drift, it needs the traced look and a lit ground. |
| Interactive, sensor-driven | Two Hands (replayed hands), gesture-moment | **made in the page with Chrome's microphone (12-16)**: *Listening Glass* (`scripts/verify-make-interactive-ui.py`): the glass and hum written in Act → the audience recorded ("녹음") → in the Act text the take goes live, its level through a hold into the glass's swell, and rings through a narrow filter mixed with the hum → live input on: the swell the view reads from the audio thread rises to ~1.1 with each beep, and falls away when off → the performance kept (live 0, offset 0) → the WAV rings (peak 0.13 → 0.24) and the rendered swell moves → reopened, same. Evidence `evidence/usable-2026-12-16/make-listening-glass-ui.json`. A real microphone and camera remain the owner's check. Headless software rendering of the studio glass is ~1.5 fps (the PC GPU measures in §5). |
| Hard to classify | — | **made in the page with an agent (12-16)**: *Murmur* (`scripts/verify-make-hybrid-ui.py`): a drone, a slab and pebbles written in Act → an agent (its token, no human cookie) proposes a flock of birds on Mesa, open source Table has no counterpart for (adapter by the development session) → validated in the sandbox in 1.7 s, shown in the page's proposals live; the agent's own apply is refused (403) → the person measures it, applies it → in Act: togetherness → the drone's brightness, crowding → the push on the pebbles → every node renders, WAV → the person calms the flock (alignment 0.3), the sound changes → reopened with no agent, same. Evidence `evidence/usable-2026-12-16/make-murmur-ui.json`. |

**Found while making them (12-16):** writing a second connection into an input that already had one in the same Act text silently replaced the first (the hum vanished from *Listening Glass*, shown only as `-hum.out1->spk.left` in the result line). Fixed: Act now refuses it and says how to mix (`test/act.test.ts`).

**Next step of this check:** make each of these in the page itself, driven like a person (headless Chrome), from an
empty folder to the final file. Then write down every place it was awkward, slow or impossible. Those findings,
fixed, are the rest of the work before a freeze.

## 4. What only the owner can check (please)

- Double-click `start-table.cmd`: Table now opens in its own Edge/Chrome window (a Table-only profile with no outside network, V2-IMPL-100). Does it open, and do the microphone and camera prompts work there?

1. Double-click `start-table.cmd`. Does the page open? How long did the first run take?
2. Turn sound on and play `scripts/trials/drone-piece.ts` (or any trial). **Nobody has listened yet:** is the sound
   clean (no clicks, no dropouts)?
3. With a real camera: hands and pointing (the camera button). Does the mark follow your finger? What delay do you feel?
4. With a real microphone: voice (the voice button). Is Korean recognised? Does your speech cut the AI's voice off?
5. Make anything small from an empty work: add, connect, change, undo, save a version, close, reopen. Where did you
   get stuck?

## 5. Hardware (GTX 1660 SUPER 6 GB, i5-12400F, 16 GB)
Measured values are in `docs/IMPLEMENTATION_STATUS.md` §2–3 and in the DECISIONS entries cited there. Known from
those:
- path-traced 720p films take about 4 s a frame (Lanterns: 22 min);
- the co-creation model server fits beside Table on the GPU (deep answer 9.8 s).

**Measured 12-16 (`scripts/windows/work-perf.ps1`, evidence `evidence/pc-perf-2026-12-16/shown-material.log`).**
The work was *Shown Material*: a glass body carrying a law on every point, a voice, and a world of twenty pebbles
on a slate with its own sound (11 nodes, 68 lanes). The workspace page ran in Chrome, sound on, playing for 20 s,
measured by the page itself.
- **Frames:** 27.9 fps, p50 33.3 ms, p95 33.4 ms. This monitor runs at 30 Hz (IMPLEMENTATION_STATUS §3), so this
  is the display's own pace. 28 frames late, one stall of 0.9 s.
- **Audio:** 1 underrun of 10 ms, in the first second while starting; none during the 20 s of play. Output latency
  46 ms.
- **GPU:** 37–39% while playing. VRAM 2.8 GB of 6 GB, of which 2.0 GB was used before the page opened (other
  programs).
- **CPU:** 1–3.6 cores of 12 (page + host). **RAM:** 1.6–2.1 GB (page + host). JS heap 100 MB.
- **Re-measured 12-16 at `32e2309`** (evidence `evidence/pc-perf-2026-12-16/work-perf-32e2309.log`; the GPU hold given; the same work and PC):
  - frames 29.6 fps; the longest stall went from 0.9 s to **0.2 s**; 31 late frames;
  - **no underrun at all**, the start included (was 1);
  - JS heap 84 MB (was 100). GPU 32–38%, VRAM 2.6–3.1 GB, CPU 1.1–3.7 cores, RAM 1.4–2.2 GB.
  - What changed: the render view no longer carries the world's sound buffers (39.7 → 8.1 MB; V2-IMPL-103 addendum), and the world itself renders faster (surfaces by FFT: `show` 2.36 → 1.54 s).
  - The page's timeline shows the render view arriving 3.7 s after the page opened, the lanes drawn in 69 ms, and then long tasks of 72–166 ms. No GPU pipeline compile was over 8 ms on the main thread. The remaining 0.2 s stall is not attributed: it may be GPU-side.
- Not yet measured: live hand tracking on this PC, and a heavier work.

## 6. Known limits (for the release notes; to be completed by the works in §3)
- Owner listening, live camera and live microphone are unverified (§4).
- Live 3D form changes: only `mesh_view`'s live controls change during play; a field's shape is recomputed per frame
  through its own path, not every parameter live.
- A deep AI answer needs the local model (CPU 42 s, GPU 9.8 s). Without the AI, everything else works.
- Contract branches with RENAT AI (LCE draft.1 / draft.2) are recorded in IMPLEMENTATION_STATUS §4.

## 7. AI contract (stable surface)
`docs/AGENT_API.md` is the reference.
- Read: `/api/context`, `/api/work`, `/api/probe`, `/api/presence`, SSE events.
- Change: `/api/act`, `/api/commit` with `expected`, `fence`, `rebase`, `offer`.
- Laws: `/api/renat-law`.
- Speech: `/api/utterance`.
- Modules: `/api/proposals` (LCE); `/api/capabilities/report` (per claimed author).
- Module views: the widget dialect, or MCP Apps (`io.modelcontextprotocol/ui` 2026-01-26), under the same rules.
- What an agent can never do: act as a person, resolve candidates, change protection.

## 8. Stable version
Not declared. It is proposed after §3 is done and §4 is answered; the user decides the freeze.

### Freeze readiness (12-16 20:xx; the user's criteria from the 16:53 and 19:28 directives)
| Criterion | Where it stands | Evidence | What still blocks |
|---|---|---|---|
| Independent professional environment (no AI, no outside app) | Every work type in §3 made in the page from an empty folder and reopened with no agent; the workspace window has no outside network | §3; V2-IMPL-100 | **Owner checks (§4): nobody has listened, watched or used a real camera or microphone** |
| Multimedia fusion | sound ↔ physics ↔ light ↔ law ↔ ALife in one graph (Struck Pile, Shown Material, Murmur, Listening Glass) | §3 | taste: unjudged by a person |
| Stable save and recover | the journal replays; a new host reopens to the same bytes in every §3 check | §3; recovery tests in `npm run check` | a crash mid-write on the PC not tried by hand |
| Human–AI co-creation | offers, sovereignty, fast/deep paths; **re-checked 12-16 20:57 with the real local model on the PC's CPU through RENAT AI's current bridge: 9/9** (the fast answer applied in 0.44 s; the second wish offered in 0.06 s, listened to and adopted; the deep answer 43.7 s later stayed an offer; the person's cut-in law stood) | V2-IMPL-89; `evidence/cocreation-2026-12-16/real-model-a62224e.json` | the deep answer's speed on the CPU (the GPU path measured 9.8 s earlier) |
| Real LCE | four first-seen open-source packages to a usable node in 1.9–11.8 s, reopened without AI | V2-IMPL-91…97 | the intelligence was the development session's, not RENAT AI's |
| Dynamic algorithms, nodes, parameters, UIs | modules, panels, sandboxed views (own dialect + MCP Apps) | V2-IMPL-92, 98, 99, 101 | no view yet invented by RENAT AI at run time |
| A future AI extends Table without changing its core | LCE-01 modules + MCP Apps views + Act + capability report, all without a Table rebuild | V2-IMPL-101, 102 | per-agent keys if authorship must be proven |
| Safety of what is generated | red team in real Chrome: no route out, no change without a hand | V2-IMPL-99 | one self-navigation request in an ordinary browser (closed only in the workspace window) |
| Efficiency | PC: 29.6 fps on a 30 Hz monitor, no underrun, longest stall 0.2 s | §5 | a heavier work; physics on more cores (determinism first) |

The development session's view: the core blocker to everyday use is now the owner's own checks (§4). The freeze is the user's decision.
