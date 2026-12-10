# Independent review: Renat Table V2 (branch claude/v2-p0-03, HEAD f8568b0), 2026-12-10

Reviewer: independent (did not write this code). Read-only: nothing in the repository was changed. All scratch
scripts are in `/tmp/rv/`. Each one runs from the repository root with `node /tmp/rv/<file>.ts` (Python scripts with `python3`).
Baseline: `node --test test/state-protect.test.ts test/pending.test.ts test/rust-store-restart.test.ts test/diff.test.ts test/override.test.ts`
gives 16/16 passing. The existing tests do not detect any of the defects below.

CONFIRMED means I reproduced it with a command that I ran. PLAUSIBLE means I reasoned it from the code but did not reproduce it.

## Summary table

| id | severity | status | where | one line |
|---|---|---|---|---|
| F1 | important | CONFIRMED | src/core/document.ts:317-338, rust/renat-core/src/document.rs:514-530 | An agent's `replaceModule` silently disables a person's overrides and time ranges. `removeNode` is blocked for the same reason, so this is a bypass of that block. |
| F2 | important | CONFIRMED | document.ts:64-74 + 348-358 (rs:226-240, 558) | An agent's `setClock` drops the captured state of a **pinned** node (pinning was documented as the way to protect a capture). |
| F3 | important | CONFIRMED | src/core/store.ts:468-475 + 572-576 (store.rs same) | An agent can pre-claim the predictable commandId `adopt-<pc-id>-<ops>`. After that, a human can no longer adopt that candidate (`command-id-reused`). |
| F4 | important | CONFIRMED | src/core/diff.ts:38-53 (Rust diff.rs mirrors it) | Bringing back a saved version loses the captured state when the seed or a rebuild-class value also differs. The result is not the version. |
| F5 | important | CONFIRMED | document.ts:298-309; rust/renat-dsp/src/kernels.rs:285-288, 680, 296, 644 | `captureState` accepts any state value. Rust kernels index buffers with it and panic (Delay `w`, Steps 0.1.0 `idx`). TypeScript silently outputs NaN. |
| F6 | important | CONFIRMED | src/host/rust-store.ts:66-77 | Engine restart and retry: `saveVersion` is applied twice; `rejectPending` reports failure after it succeeded; a commit that was applied is reported as an error. |
| F7 | minor | CONFIRMED | rust-store.ts:80-86 | If the reopen after an engine stop fails (old engine still alive, e.g. after a timeout), the store is left unusable for the whole session ("no such store handle"). |
| F8 | minor | CONFIRMED | document.ts:367-379 (rs:577-578) | An agent can overwrite or remove a human's surface, and can stamp `origin: "human"` on it. |
| F9 | minor | CONFIRMED | src/host/server.ts:131-139 | The "one-time" launch link works any number of times; human sessions never expire. |
| F10 | minor | CONFIRMED (f32 emulation) | rust/renat-ir/src/motion.rs:271-301 | `EXACT_WGSL` xdiv makes the result 6 ulp *worse* for divisors above about 8.3e34. The doc comment says out-of-range inputs keep the GPU's answer. |
| F11 | minor | CONFIRMED (simulated crash) | store.ts:572-578 (store.rs same) | A crash between the commit and the "resolve" record leaves an adopted candidate shown as `pending`. The journal's `adopts` field is never used to repair this. |
| P1 | perf | CONFIRMED (measured) | store.ts:478, 344-350 | Each knob-drag step writes a full snapshot (with 2 fsyncs) that is never collected. At 450 nodes the Rust store is 1.7x slower than TypeScript. |
| A1 | architecture | PLAUSIBLE | primitives.ts:369-400, engine.ts:187-216, renat-ir/motion.rs | `mesh_view` mixes physics, shape, colour, light, collision, observation and sound outputs in one primitive. Its physics runs in unpinned Rust code switched by version-string flags. |

No critical findings. All F1-F6 defects violate the "only a human changes a person's decisions" model or the
"bring back a version" promise. None corrupts the journal.

---

## Details

### F1 (important, CONFIRMED): an agent's `replaceModule` disables a person's overrides and time ranges

`removeNode` refuses an agent when the node carries a person's `overrides` or `regions` (document.ts:121-122,
added today as a fix). `replaceModule` has no such check. It only compares `protected` parameters (document.ts:324-326).
An agent can therefore replace an oscillator that has a human `freq` override with `noise`, which has no `freq`.
The override stays in the document, but it applies to a parameter that no longer exists. `validate()` does not
report it. The person's decision stops having any effect, with no warning. The same happens when the new module or
version makes a region's parameter non-live, which `setRegions` would refuse.

Reproduction (`/tmp/rv/protect.ts`, TypeScript and Rust stores):
```
TS 1 agent replaceModule over override+region: true -> module noise? true overrides {"freq":{"mode":"mul","amount":2}} ... issues {"errors":[],"warnings":[]}
Rust 1 agent replaceModule over override+region: true -> ...same
```
Fix: for a non-human origin, refuse `replaceModule` when the node has overrides or regions on a parameter that the
target lacks, or that the target does not accept (non-number type, or not `live` for regions). Simpler and
consistent with `removeNode`: refuse when the node has any override or region. Also make `validate` warn about an
override or region on an unknown parameter. Make both changes in document.rs too.

### F2 (important, CONFIRMED): an agent's `setClock` drops a pinned node's captured state

The Structural Pin guard (document.ts:64-74) computes `touched` from `o.node`, edges, or `removeNode`. `setClock`
touches no node id, so it passes the guard. Then `for (n of nodes) n.state = null` (line 357) clears every
captured state, including the state of pinned nodes. `keepState` only protects a state when `@state` is in the
node's protected list. HANDOFF 4-1 says pinning was "the only way to protect a capture", so before today's `@state`
change this was the only protection, and an agent could already bypass it. This is still true for works that rely
on pinning.

Reproduction (`/tmp/rv/protect.ts`): `TS 2 agent setClock with pinned p holding a state: true p.state now null`.
The Rust store gives the same result.

Fix: in the non-human guard, treat `setClock` as touching every node that has a non-null state, so a pinned one
with a state raises `pinned`. Alternatively, treat `pinned` like `@state` inside `keepState`.

### F3 (important, CONFIRMED): an agent can block a human's adoption by pre-claiming its commandId

`adoptPending` commits with `commandId = adopt-${id}-${chosen.join('.')}` (store.ts:573). The candidate id is
`pc-` + sha256(the proposer's own commandId)[:12] (store.ts:513), and it is also returned to the agent in the 409
response. `commitWith` treats an existing commandId with a different payload hash as `command-id-reused`
(store.ts:469-471). An agent that commits any harmless command (for example `setTitle`) under the id
`adopt-<pc>-0` makes the human's adoption of that single-op candidate fail permanently. A candidate with k ops
has 2^k − 1 possible subsets, so a few calls can cover a small candidate. The same pattern applies to `frag-${id}-${rev}`
(session.ts insertFragment).

Reproduction (`/tmp/rv/squat.ts`):
```
TS squat true -> human adopt: false command-id-reused
Rust squat true -> human adopt: false command-id-reused
```
Fix: reserve the internal prefixes (`adopt-`, `revert-`, `frag-`, `version-`) for internal callers by rejecting
them in `commit` / `commitOrQuarantine` from outside. Or give internal commits a separate key space, for example
`byCommand` keyed by `(origin, commandId)`.

### F4 (important, CONFIRMED): bringing back a version does not reach the version when the seed or a rebuild value also changed

`diffOps` tracks the node's state while it emits ops (diff.ts:38). `setSeed` (line 51) and a rebuild-class
`setParam` (line 48) both clear the state when applied (document.ts:143, 263), but `diffOps` does not update its
tracked `state` after them. When the source and the target have the *same* captured state, no `captureState`
is emitted, so the adopted result has `state: null`. This is common: an oscillator's phase does not depend on its
seed, so capturing again at the same time gives an identical state. The UI says "back to version X", but the
capture is lost. When `@state` is protected, the protection is lifted and put back, but the state is still gone.

Reproduction (`/tmp/rv/diff.ts`, `/tmp/rv/diff2.ts`):
```
seed ops ["setSeed"] reaches target? false state null
rebuild param ops ["setParam"] reaches target? false state null
TS adopt ok true back at version hash? false state null
Rust adopt ok true back at version hash? false state null
```
Why the tests missed it: test/rust-store.test.ts:115 compares the TypeScript diff with the Rust diff, and both
are wrong in the same way. Fix: set `state = null` after `setSeed` and after any changed rebuild-class value
(this needs the manifest, or a conservative "any param change on a stateful node"). Add a property test:
`applyOps(from, diffOps(from, to)) == to` over random works with states, seeds and rebuild values.

### F5 (important, CONFIRMED): captured state is not validated; Rust kernels panic on it, TypeScript outputs NaN

`captureState` checks only the module, `at_s` and the size (document.ts:298-309). `value` is otherwise arbitrary
and can come from any agent. The engines restore it without checking it:
- Rust `Delay::restore` accepts `w` when `buf` has the right length, then uses `self.buf[self.w]` (kernels.rs:285/288 to 296).
- Rust `Steps` 0.1.0 does not wrap `idx` (kernels.rs:673) and indexes `self.vals[k]` (680). The same out-of-bounds
  access is reachable through `copy_state` when a shorter `values` list is adopted during playback with steps@0.1.0 (PLAUSIBLE: the Rust LiveGraph is not exposed by the engine protocol today).
- `Place::set_fields` takes `w`/`fw` as `usize` from the value in the same way (kernels.rs:636-644).

Reproduction (the plan was sent straight to the engine, `python3` script shown in the transcript, using `/tmp/rv`):
```
delay    {"ok":false,"error":"engine panicked on this request"}  index out of bounds: the len is 404 but the index is 99920
steps010 {"ok":false,"error":"engine panicked on this request"}  index out of bounds: the len is 3 but the index is 7
```
The engine catches the panic per request, so the host survives today. But the planned native cpal playback and the
WASM audio thread have no per-request guard, and a panic there kills audio. The TypeScript worklet instead
computes `undefined`→NaN and is muted by the output guard. This is also a TypeScript/Rust divergence.
Fix: clamp or validate restored indices in every `restore`/`set_fields`/`copy_state` (`w < buf.len()`,
`idx < len`, finite numbers). Optionally validate the state against `state_schema` in `captureState`.

### F6 (important, CONFIRMED): engine restart and retry is not idempotent for writes that do not move the head

`RustWorkStore.call` sends a write again after a restart "only if the head is unchanged" (rust-store.ts:73).
That check is the wrong test for writes that do not change the head:
- `saveVersion`: if the engine dies after appending to versions.jsonl, the retry appends a **second** version (`v1-…`, `v2-…`).
- `rejectPending`: the retry answers `already-resolved` (ok:false) although the reject succeeded.
- `commit` / `adopt` / `revert` / `undo`: when the head moved, the code throws "check it before repeating", even
  though the commit was applied. The server turns that into a 500, and a UI that retries with a new commandId would apply it twice.
  `commit` is idempotent by commandId, so it could simply be retried.

Reproduction: `/tmp/rv/crash-engine.py` is a wrapper engine (set with `RENAT_ENGINE`). It lets the real engine
finish the armed call, then dies before forwarding the reply, which is a crash after a durable write.
```
RENAT_ENGINE=/tmp/rv/crash-engine.py node /tmp/rv/dupversion.test.ts
versions after: [ 'v1-40bec52e mix A', 'v2-40bec52e mix A' ]
RENAT_ENGINE=/tmp/rv/crash-engine.py node /tmp/rv/crash2.ts
reject after crash -> { ok: false, code: 'already-resolved', ... }
commit threw: the Rust engine stopped during "commit" and was restarted: the work is now at revision 3; ...  (title now T rev 3)
```
No write is lost, and nothing that changes the head is applied twice. In that respect the design holds.
Fix: give every write an idempotency key that the engine records, as `commit` already does: a version id
derived from the request, and `reject` answering ok when the candidate is already rejected. For `commit`/`adopt`,
retry after a restart and rely on the commandId dedupe instead of throwing.

### F7 (minor, CONFIRMED): a failed reopen leaves the store unusable

`reopen()` replaces `this.rs` before `store_open` succeeds (rust-store.ts:82-85). If `store_open` throws, for
example `work is open in process N` because a hung engine still holds the lock after the 120 s timeout,
`this.handle` is stale. Every later call then fails with `no such store handle`, which is not marked `stopped`,
so no further restart happens. I observed this with an early version of the wrapper whose inner engine was
still alive: `threw rust engine: work is open in process 1728` followed by `Error: rust engine: no such store handle`.
Note also that on timeout the old engine process is not killed: `rs.close()` only terminates the worker.
Fix: kill the child on timeout, and build the new `RustSync` in a local variable that is only committed after a successful open.

### F8 (minor, CONFIRMED): surfaces are not protected; origin can be forged

`putSurface` stores `origin: s.origin || origin` (document.ts:371), so an agent can write `origin: "human"`.
Any origin may also replace or remove a surface made by a person. `/tmp/rv/protect.ts` case 3:
`{"id":"s","title":"hijacked","origin":"human","controls":[]}` (TypeScript and Rust). Fix: always set the origin
from the caller for non-human callers. Decide whether a surface with `origin === 'human'` should go through the
pending path, as overrides do.

### F9 (minor, CONFIRMED): the launch link is not one-time

The header comment and the principal comment say "one-time launch link", but `launchKey` is never invalidated.
Each visit mints a new session cookie, and `humanSessions` never expires (server.ts:131-139).
`/tmp/rv/launch.ts`: three uses gave three `303`s with three cookies. The link sits in the terminal scrollback and
in the browser history. Any local process that can read either one becomes "human", and only a human can apply
modules or adopt candidates. Fix: delete the key on first use (or after N seconds), and add a session TTL.
Small related points: the token comparison is not constant-time, and `.table-session.json` keeps its old mode if
a stale file exists (`writeFileSync` mode only applies on create). It is removed only on a clean close.

### F10 (minor, CONFIRMED in f32 emulation): `xdiv` makes the result worse outside its range

The guard checks only that `|q|` is in [1e-30, 1e30] and that the operands are normal. `xsplit(b)` computes
`4097*b`, which overflows when |b| > ~8.3e34. Then `pe.y` and `r` are NaN, every comparison is false, and the loop
steps `q` six ulps in one direction. `/tmp/rv/xdiv.py` emulates the WGSL in numpy float32 with the GPU's first
guess set to the exact answer:
```
3e+38 / 1e+35  exact 3000.0  xdiv 2999.9985  ulps off -6
5e+36 / 5e+35  exact 10.0    xdiv 9.999994   ulps off -6
```
A similar problem exists at the other end. For |a| below roughly 1e-31, the Dekker error terms and `hb` become
subnormal, which WGSL allows to flush to zero. Rounding can then go wrong (PLAUSIBLE, not reproduced).
Positions this large are unlikely, but huge or tiny values are the documented edge case and the doc comment
promises a fallback. Fix: add `abs(b) < 1e30 && abs(a) > 1e-30` (or similar) to the guard, and return `q` when `r` is not finite.

### F11 (minor, CONFIRMED by simulated crash): an adopted candidate can stay `pending`

`adoptPending` appends the commit (with `adopts`) and then a separate `resolve` record. I removed the last line of
pending.jsonl to simulate a crash between the two (`/tmp/rv/adopt.ts`). After reopen the candidate is `pending`
again. A different subset of its ops can then be adopted, the history shows two "adopt" steps, and the UI offers
again a decision that was already made. Re-adopting the same subset is safely deduplicated by commandId. Fix: when
the store opens, mark the candidates named in the journal's `adopts` as resolved.

---

## Performance (measured)

P1. `/tmp/rv/perf.ts`: a work with 450 oscillator nodes, then 100 coalesced `setParam` commits (one knob drag, one undo step):
```
TypeScript store: 6.68 ms per commit; snapshots 102 files, 11.5 MB
Rust store:      11.58 ms per commit; same files
```
- Every drag step writes and fsyncs a full content snapshot, plus a directory fsync, plus work.json with another fsync.
  Coalescing merges the undo step, but every intermediate snapshot is kept forever. Nothing collects snapshots that
  no journal entry or version can reach again. A 5 s drag at 60 Hz on this work adds about 35 MB. Suggestion:
  for a commit that continues a coalesced run, keep only the last snapshot of the run on disk (the journal could
  record the run's previous `to` as superseded), or run a GC at open.
- The documented claim "Rust commit 3.50 ms vs TS 3.30 ms" does not hold for larger works. The Rust path is 1.7x
  slower here, most likely because of patch serialization plus JSON on both sides of the synchronous bridge.
  Measure it on a realistic work size before making Rust the default.
- Smaller items: `Grid::near` sorts its candidate list for every point and step (motion.rs:524). The coupled step
  spawns up to 16 threads with `std::thread::scope` for *every* motion step (motion.rs:452-458). A persistent pool
  would remove about 240×16 spawns per 4 s run. Not measured.

---

## Architecture

### A1. `mesh_view` is over-coupled; its physics is not covered by the version pin

One primitive (`primitives.ts:369-400`, about 25 parameters, 13 versions archived in one day) currently holds:
geometry input, view transform controls, shape, colour, light, a force-field motion, a solid, bounce, friction, a
crowd (spacing), collisions, and three kinds of observation outputs (hits, impact, centre) that are used as sound
sources. Consequences that I saw in the code:
- Behaviour per pin is chosen by version-string predicates scattered across files: `movingSolid`, `motionRev`
  (contract.ts:225-233), `atLeast014` (document.ts:218), and `rev`/`moving` flags passed to Rust. Each new feature
  adds another version and another branch.
- The pin is not really a pin. The archived TypeScript manifest and kernel are hash-locked
  (`primitives.lock.json`), but the motion, collision, crowd and `motion_probe` code lives in
  `rust/renat-ir/src/motion.rs`. That code is not in any lock or module hash, and there is no bit-exact golden test
  per `rev` (test/collisions.test.ts checks physical properties only). A refactor of `collide()` can silently change the
  sound and motion of old works pinned to 0.1.7-0.1.11. Cheapest mitigation (about half a day): add golden digests of
  `motion_probe` output (hits, impact, centre, final state) for each supported `(moving, rev)` combination.
- Sound depends on physics through a host round trip (`motionProbe`, engine.ts:187-216). That is why trial 17's
  sound took 7.8 s for a 4 s piece.

Minimal decomposition that keeps existing works:
1. Freeze `mesh_view@0.1.12` as is. It is the last version of the combined primitive, and old pins keep running unchanged.
2. Add `points_motion` (in: `geometry.mesh`, s1..s4; params: motion, damping, motion_hz, solid, bounce,
   friction, spacing; outs: `hits`, `impact`, `centre_*`, and a motion handle). It runs in Rust, and its revision
   is part of its own manifest, so the version flags go away for new works.
3. Add `mesh_render` (in: `geometry.mesh` and optionally the motion handle; params: shape, colour, light, turn,
   scale, swell, hue). It is view-only, with no outputs that feed sound.
4. Optionally, a converter `mesh_view_split` tool that turns a 0.1.12 node into the two new nodes, as an explicit,
   human-adopted candidate (diffOps-style). Do not migrate silently.

Cost: the real cost is the "motion handle" between the two nodes. Today geometry ports are `time_domain:
static`, so a time-varying point set is a new port type in the shared LCE contract (`01-draft.x`). That needs a
RENAT AI fixture update, a new realtime-plan edge kind, and a GPU path where the render node reads the motion
node's state buffer. My estimate is 1 to 2 weeks including parity tests. A cheaper intermediate step (2 to 3 days):
keep a single node but move collision, crowd and observation into a separate `points_motion` primitive that
re-simulates from the same mesh input, as engine.ts already does with `motionProbe`. The view stays drawing-only
and the duplicated simulation is accepted.

### A2. TypeScript and Rust duplication likely to drift

The pairs are document.ts/document.rs (applyOps, validate), store.ts/store.rs, diff.ts/diff.rs,
kernels.ts/kernels.rs (+ archived versions), and readJsonl/read_jsonl. Parity fuzzing exists for applyOps
(24 seeds × 120 steps), store, diff, and kernels (555 cases), which is good. But parity tests cannot find bugs that both
sides share. F1, F2, F3, F4 and F8 are all identical in both languages. Add property tests that do not compare one
language with the other:
(a) the round trip `applyOps(from, diffOps(from,to)) == to` (F4);
(b) for every op × non-human origin, an invariant check that no pinned node, override, region, protected value or
human surface changes (F1, F2, F8);
(c) the restart/crash matrix for every write call (F6, F11).
Divergence found: restoring out-of-range state gives NaN in TypeScript but a panic in Rust (F5).

---

## Areas reviewed with no findings

- Protection model, `@state`: all the drop paths named in the brief (seed, module, domain, clock, rebuild param,
  agent capture or clear) are guarded in both languages. `removeNode` with `@state` is blocked for agents. The pinned
  check covers `removeNode` neighbours and `disconnect`. Agent undo and redo are limited to its own top step and
  respect `moved`. Selective revert and adoption are human-only (store.ts:559, 603; server.ts checks principal).
  Constraint pins are rechecked after the whole op list, so an op sequence cannot break a relation in the middle.
- Journal: torn-tail truncation and the missing-newline repair in `readJsonl` and `appendLine`. Snapshot hashes are verified on load;
  recovery moves records to side files instead of deleting them. The commandId dedupe makes a retried `commit` idempotent.
- Rust store restart: writes that move the head are never applied twice (F6 covers the cases that do not move the head);
  the lock holds the engine's pid, so a crashed engine's lock is stale and is taken over correctly.
- Server: host-header allowlist (prevents DNS rebinding). Human POSTs need a SameSite=Strict cookie plus the custom
  header `x-renat-human`, so a CSRF needs a preflight, and CORS is not enabled. `/api/assets/<hash>` uses the regex `^[0-9a-f]{64}$`.
  Static files: `resolve` plus a prefix check. Module files: `verifyStored` blocks path escape and unlisted files.
  Proposal file paths: `SAFE_PATH`, no `..`, no absolute paths. Body caps are 8 MB for JSON and 64 MB for takes.
  Agents cannot record takes, apply modules, adopt or reject, revert, register, share or import tools.
- Module sandbox (python-worker.ts): user, net, pid and mount namespaces; tmpfs root; read-only binds; `env -i`;
  prlimit; fail-closed. On non-Linux only shipped modules run, chosen by hash. `lce_conformance.py plan` does not import module code.
- rtgraph adopt and exportState (TypeScript): `STATE_PAIRS` correctly keeps the new position when the buffer length
  changed. Plain arrays are copied, not shared. Steps 0.1.1 wraps idx. Time-range split positions are integers, so
  `m` cannot be 0 in `process` (no hang). The Rust `no_alloc.rs` test covers steady state, repeat and swap.
  Small note: `c.pairs?.find(x => …)` in `finishAdopt` creates a closure on the audio thread. V8 usually optimizes this away, but it is not guaranteed.
- CPU crowd grid (motion.rs:476-527): a cell margin of 1e-6 is above the f32 distance error, non-finite points are
  handled as in all-pairs, there is an all-pairs fallback beyond `GRID_REACH`, and each point is summed in index
  order, so the result is the same for any thread count. I agree with the bit-identity argument for finite, normal inputs.
- gpu.ts: I checked buffer re-creation on mesh change, crowd buffers re-made when n changes, and the ping-pong copy back.
  Not covered in depth: `stepMotion` racing with `setMesh` across the `await` (PLAUSIBLE harmless because WebGPU
  defers destroy). A mesh with n=0 creates size-0 buffers that are bound as storage, which is a WebGPU validation
  error (PLAUSIBLE, no GPU here).

Not reviewed: UI (main.ts), the seek worker, worklet/outguard internals, fragments.ts admission, and RENAT AI contract files.
