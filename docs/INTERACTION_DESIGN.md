# Interaction design — RENAT Table (from 2026-12-16)

The design grammar of the workspace: what every screen, word and generated control follows, why, and how it is
measured. Decisions are recorded in [DECISIONS](DECISIONS.md) (V2-IMPL-106…). This file is the reference; it is short on purpose.

## 1. Aims, in order
1. **Freedom stays whole.** Nothing is removed to make the screen easier.
   - Every parameter, law, piece of code and structure stays directly reachable, and Act text and the inspector stay complete.
   - Ease comes from where and when things appear, never from taking them away.
2. **Low floor, high ceiling, wide walls** (Resnick, Myers et al., *Design principles for tools to support creative thinking*, 2005; Shneiderman et al., NSF workshop on creativity support tools, 2006).
   - A first sound or image within a minute.
   - No limit on depth.
   - Many kinds of work.
3. **Exploration is cheap.** The creativity-support principles above ask for many alternatives, comparison and free return to an earlier state. Table already has single-step undo, versions with A/B listening, captures, candidates, the sensitivity view and sweeps; the design brings them to hand.
4. **The person decides the aesthetics.** AI offers, it never imposes. Offers are lilac and reversible, and the person's edits and protections are amber.
5. **Light and fast.** No UI framework. The page is plain DOM, canvas and WebGPU; every addition is measured (§6).

## 2. Visual language
- **Tokens** (`src/ui/tokens.json`, Design Tokens Format Module 2025.10, the first stable DTCG release) are the one source.
  - `scripts/build-ui.ts` writes them as CSS custom properties.
  - Module views receive them as MCP Apps style variables (§5).
  - No colour, size or duration is written outside the tokens in new code.
- **Colour has one meaning each:**
  - human amber: the person's edits and protections;
  - AI lilac: offers and AI changes;
  - signal aqua: live signal, playhead, focus;
  - danger red: failure, clipping, destructive actions.
  - Neutrals are one blue-grey hue (OKLCH 255) at rising lightness: ground < surface < raised < overlay.
  - Every text colour on every surface reaches **WCAG 2.2 AA 4.5:1** (`test/tokens.test.ts` computes it from OKLCH).
- **Type:** Pretendard Variable (OFL-1.1, Korean and Latin together), served with the page in dynamic subsets: only the ranges a screen shows are loaded (440 KB for the workspace in Korean).
  - Six sizes: 10.5 / 11.5 / 12.5 / 13.5 / 15.5 / 19 px. Three weights: 420 / 520 / 640.
  - Numbers are tabular wherever they change (values, time, revision).
- **Controls** share one height (30 px; 26 in tool groups), one radius and one set of states: hover, pressed (`aria-pressed`: aqua tint), disabled, focus ring.
- **Hierarchy by role, not by decoration.** The deck (play, sound, time) is the only strong row. Tools sit below in named groups. Section titles in side panels are quiet labels, while the selected node's name is the largest text on screen.

## 3. Structure and disclosure
- **One screen, four regions:**
  - the stage (what the work produces, in time);
  - the inspector (the one thing selected, all of it);
  - the structure (the graph);
  - the side (the work's history, versions, proposals, Act text).
- **The command palette (Ctrl/⌘+K, also the "찾기" button)** is how everything stays reachable while the screen stays quiet.
  - It holds every button of the page, every module to add, every node to select and every panel to go to.
  - It finds by Korean words, by Korean initial consonants (ㄴㅇ → 녹음), by English, and by the other language's word (필터 → Filter).
  - It presses the real buttons, so their rules, guards and undo apply unchanged.
- **Insertion where you are.** With a node selected, a new node goes in after it, in its signal path, as one undoable edit (the "insert on wire" of node tools).
- **Secondary tools appear where they are used.** A parameter row shows its name, its value and its slider. Its tools (보호, 비율, 구간, 곡선) sit in one quiet group after the value and show:
  - always, when in use (a protected value, an override, ranges);
  - on hover or keyboard focus of the row otherwise; on touch screens always.
  - A tool that cannot apply now stays, greyed, with the reason in its tooltip: a disabled item teaches that it exists, a missing one does not.
  - Before, four boxed buttons on every row were the loudest thing in the inspector, louder than the values they modify. The values now line up in one column (the tool column has one width), which makes comparing them a vertical scan.
- **Nodes with many ports are compact by default.** Past 8 ports on a side, a node shows the ports in use and "+N" (Blender's "hide unused sockets", made the default past a threshold).
  - Selecting the node, pressing "+N", or bringing a wire over it shows every port. The drop then works on a port that was hidden.
  - Murmur's two mesh views had 25 and 37 ports and were the tallest things in the graph; now they take the height of what they use.
  - Port names longer than 8 letters are cut in the middle ("cent…e_a"), so siblings stay apart. The full name is in the tooltip.
- **A gesture that starts on the graph is never taken over by the browser.** Wire and node drags prevent the native drag and listen on the window, so a stray text selection or a redraw cannot cancel them (this lost every second wire before).
- **The domain follows the signal.** Wiring sound into a node that can run at either rate makes it run at audio rate, as Act does, instead of refusing in the language of rates.

## 4. Language
- **Korean first, with words a creator uses.** Use 녹음, 되돌리기, 소리 켜기, not system terms. A technical term appears only where the person needs it to act, and then once, in the hint.
- **Name the action by its result** (붙잡기, 버전으로 저장).
- **Hints say what happens and what does not.** For example: "작품은 바뀌지 않음".
- **Errors say what happened, why, and what to do.** Connection refusals now say it in Korean, in the creator's terms, with the next step (for example "빠르기가 다른 신호입니다(소리와 제어). 받는 노드를 소리 빠르기로 바꾸거나, 사이에 바꾸는 노드를 넣으세요"). The engine's own sentence follows in brackets for whoever wants it.
- **Empty states are one sentence that says how to fill them.** The longer explanation goes in the tooltip.
- **Errors, the rule:** One sentence each, no codes. An internal message (for example the English rate refusal) is a defect to fix, not to translate.
- **Icons never stand alone** for actions that change the work. A word goes with them; an icon alone is used only for universal transport (▶).
- **English names of modules stay** (they are names), and Korean words find them (§3). Showing Korean display names in the graph is planned with the glossary (`src/ui/palette.ts` `ALSO`), so one word list serves search and display.

## 5. Generated interfaces in the same grammar
- A module's own view (sandboxed, V2-IMPL-98–104) receives Table's tokens twice:
  - as **MCP Apps style variables** in `hostContext.styles.variables`, under the standard names (`--color-text-primary`, `--font-sans`, `--border-radius-md`…), so any view written for MCP Apps hosts adopts Table's look;
  - as Table's own names in the frame's `:root` (`--color-human`, `--color-ai`, `--size-*`), with a base style for text, buttons and focus.
- A view needs no styling to look like Table and is free to invent any control. Its safety rules stay the same: hand-in-frame, declared values, ranges, no network.
- Fonts are not sent into frames (the frame has no origin to load them from); views fall back to the system's sans.

## 6. Measuring (what a machine can, and what only people can)
- `scripts/ux-measure.py <checkout> <work>` (real Chrome, 1500×950):
  - first-glance controls, distinct type sizes and weights;
  - WCAG contrast of every visible text;
  - reach of 24 stated intents (visible at once; in the palette's top 3);
  - bytes loaded and time to first render.
- `scripts/ux-tasks.py <checkout>`: the same creation tasks done the shortest way each build offers, by a script. It counts actions and time, and checks the resulting graph.
- **Not measured by these:** human time on task, errors, felt load, discoverability by people who do not know the words. Those need the owner's sessions (USABLE_RELEASE §4). The protocol: the same three tasks, think-aloud, before and after builds, NASA-TLX short form.

### 6.1 First results, 2026-12-16 (automated, not people)

Real Chrome, 1500×950, the same fresh work in both builds. The "before" build is `15cc20c`.

| Measure | Before | After |
|---|---|---|
| Controls visible at first glance | 28 | 29 |
| Text below WCAG 4.5:1 | 0 | 0 |
| Of 24 stated intents: reachable on screen / in the palette's top 3 | 24 / none (no palette) | 24 / 23 |
| Script bytes (app.js) | 5.55 MB | 2.77 MB (minified; 672 KB gzip) |
| Font bytes on first load | 0 (system font) | 440 KB (Pretendard subsets, only the ones the page uses) |
| Seconds to the first drawn lanes | ~~1.24~~ | ~~0.97~~ (**withdrawn**; see the correction below) |

**Correction (12-17).** The "before" checkout had no Rust engine built, so its page rendered by the slower or faster fallback path depending on the work. The time comparison above is not valid and is withdrawn. Measured again on Murmur, with the same engine in both builds, three runs each:

| Measure (Murmur, 1500×950, same engine) | Before | After (`e1be1e1`) |
|---|---|---|
| Seconds to the first drawn lanes | 1.44 · 1.29 · 1.36 | 1.43 · 1.36 · 1.39 |
| Text items visible at first glance | 146 | 90 |
| Controls visible | 34 | 35 |
| Distinct type sizes / weights | 6 / 3 | 7 / 4 |

- Startup time is unchanged; the smaller script is offset by the fonts.
- What changed is density: 38% fewer text items on the first screen, mostly the parameter tools and port names. Every function is still reachable.

Tasks done by script (`ux-tasks.py`): actions / seconds / done.

| Task | Before, menus | After, menus | After, palette |
|---|---|---|---|
| T1 put a filter between the oscillator and the speaker | 5 / 5.7 / **failed** | 5 / 5.9 / done | 4 / 2.8 / done |
| T2 start recording | 1 / 2.4 / done | 1 / 2.4 / done | 3 / 2.5 / done |
| T3 save a version | 2 / 1.6 / done | 2 / 1.6 / done | 4 / 1.7 / done |

Keyboard only (12-17, after V2-IMPL-110): T1 5 / 2.8 / done (focus the graph, → to the oscillator, ⌘K, "필터", Enter); T2 3 / 2.5 / done; T3 4 / 1.7 / done. Before, T1 could not be done without a mouse.

What this says, and what it does not:
- **T1 failed in the old UI for two real reasons**, both fixed:
  - wiring sound into a filter was refused in the language of rates ("time domain audio cannot feed control"). Now the filter follows the signal and runs at audio rate, as the same wire written in Act does;
  - the second wire of a session was lost: a selection left by the first gesture let the browser start its own drag and cancel the pointer. A wire now starts with no native drag and survives anything laid over the graph.
- With a node selected, "Filter" from the palette goes in **after** it and takes over its wires. One step instead of add, place and two drags.
- For T2 and T3 the palette is slower than a known button. It is a way to find, not a replacement for buttons that are on screen.
- A script knows where everything is. It says nothing about discoverability, errors or felt load for people; that needs the owner's sessions (protocol above).

### 6.2 The owner's session (people, not scripts)

Run twice: on the before build (`15cc20c`, started with `start-table.ps1` from that checkout) and on the current build. Use a different order of builds for each person, if more than one person takes part. About 30 minutes each.

**Setup.**
- A fresh copy of `scripts/pieces/murmur.act` turned into a work (`node scripts/act-to-work.ts`).
- Screen recording on; say thoughts aloud.
- No hints from the observer, except "say what you are looking for".

**Tasks.** Each ends when the person says "done" or after 4 minutes.
1. Put a filter between the drone and the speakers, and make it darker.
2. Make the pebbles fall harder for the last two seconds only.
3. Protect the drone's brightness, so the AI cannot change it.
4. Keep the current state as a version, change something, then go back to the version.
5. Find any feature you have not used yet, and say what you think it does before trying it.

**Record per task.** Done or not; time; wrong turns (a click that did not move toward the goal); where the person looked first; the words they searched for.

**After each build.**
- NASA-TLX short form (raw, six 0–100 scales).
- One question: "What could you make here that you could not before?"

**Read the results against.**
- The automated numbers in 6.1. Where people and scripts disagree, people win.
- Every word searched for and not found goes into the palette glossary (`ALSO` in `src/ui/palette.ts`) or into a button's name.

## 7. The structure, reviewed against what a person does (12-17)

The directive asks whether the present structure (graph, lanes, result, inspector, palette, AI line, text) is the right one, without assuming it is.

**What a person does, and where it happens now.**

| Act | Where | Since |
|---|---|---|
| Express an idea at once | starters in an empty work; the palette ("필터" + Enter puts it after the selection); Act text; voice; the AI line when RENAT AI is connected | 116, 106, earlier |
| Understand structure and cause | the graph with the selected node's chain lit and the rest stepped back; the node's lanes marked; ports as a table with what each is wired to; AI changes glowing where they happen | 119, 117, 109 |
| Explore possibilities | "값 탐색 · 영향 보기" (a value swept, its effect heard and seen); relations fixed between values; fragments | earlier |
| Compare results | versions A/B by ear at the same point in time; captured moments | earlier |
| Combine laws and media | wires across sound, form, motion and law; the rate follows the signal | 106 |
| Step into the AI's work | the AI's changes glow; candidates wait when they meet protected values; "AI 멈춤"; protection per value and per node | 109, earlier |
| Go back without cost | undo and redo; selective revert of one step; versions; starters undone in one step | earlier |

**Alternatives considered.**
- **Timeline first** (Logic, Ableton's arrangement): time is the main axis. Table's lanes already are a timeline of every output. Making the timeline the main surface would bury structure, which is what most of Table's works are about (laws, physics, cross-media wiring).
- **One spatial canvas** (Figma, TouchDesigner's network with viewers inside the nodes): results inside the graph. It is attractive for small works. With a mesh view of 37 ports and 300 px renders it crowds the graph, and Table already has the views.
- **Notebook** (Observable, Jupyter): text and results interleaved. Act text gives text-first editing, and a notebook would be a second canon.

**Decision.** Keep one canonical work with three representations (graph, lanes and views, text), because each serves a different act. What was missing was the link between them and the right thing first in each:
- one selection seen everywhere (V2-IMPL-119);
- views before the forms they are made from, and steps on the way folded (117);
- the work's own properties when nothing is selected (117);
- the side columns folded away for focus (117).

No new per-medium editor was added.

**Not done.**
- Linking the selection into the Act text (the selected node's lines) and into the views (pointing at a node's output in a studio view).
- A side-by-side visual comparison of two versions (it is by ear today).

## 8. Status (12-17 08:21)

By the user's decision, design research stops here. What was built is kept and maintained; new design work happens only where a core feature needs it. Open items, kept for later:
- people's usability sessions (§6.2);
- linking the selection into the Act text and the views;
- visual comparison of versions;
- the AI stop control's visibility rules.
