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
- **The domain follows the signal.** Wiring sound into a node that can run at either rate makes it run at audio rate, as Act does, instead of refusing in the language of rates.

## 4. Language
- **Korean first, with words a creator uses.** Use 녹음, 되돌리기, 소리 켜기, not system terms. A technical term appears only where the person needs it to act, and then once, in the hint.
- **Name the action by its result** (붙잡기, 버전으로 저장).
- **Hints say what happens and what does not.** For example: "작품은 바뀌지 않음".
- **Errors say what happened, why, and what to do.** One sentence each, no codes. An internal message (for example the English rate refusal) is a defect to fix, not to translate.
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
| Seconds to the first drawn lanes | 1.24 | 0.97 |

Tasks done by script (`ux-tasks.py`): actions / seconds / done.

| Task | Before, menus | After, menus | After, palette |
|---|---|---|---|
| T1 put a filter between the oscillator and the speaker | 5 / 5.7 / **failed** | 5 / 5.9 / done | 4 / 2.8 / done |
| T2 start recording | 1 / 2.4 / done | 1 / 2.4 / done | 3 / 2.5 / done |
| T3 save a version | 2 / 1.6 / done | 2 / 1.6 / done | 4 / 1.7 / done |

What this says, and what it does not:
- **T1 failed in the old UI for two real reasons**, both fixed:
  - wiring sound into a filter was refused in the language of rates ("time domain audio cannot feed control"). Now the filter follows the signal and runs at audio rate, as the same wire written in Act does;
  - the second wire of a session was lost: a selection left by the first gesture let the browser start its own drag and cancel the pointer. A wire now starts with no native drag and survives anything laid over the graph.
- With a node selected, "Filter" from the palette goes in **after** it and takes over its wires. One step instead of add, place and two drags.
- For T2 and T3 the palette is slower than a known button. It is a way to find, not a replacement for buttons that are on screen.
- A script knows where everything is. It says nothing about discoverability, errors or felt load for people; that needs the owner's sessions (protocol above).
