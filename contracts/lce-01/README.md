# LCE-01 Module Protocol — executable draft `01-draft.2`

Shared by **Renat Table V2** and **RENAT AI**. The prose contract is `docs/LIVE_CREATIVE_EXTENSIBILITY.md` (Table V2, §4); this directory is its executable form. Neither project keeps a separate spec: both use these exact files, and a copy in either repository must match the file hashes in `UPSTREAM.json`.

Status: **draft, not pinned.** First joint measurement (2026-12-05, Linux container): all four fixtures pass in Table V2's runtime (isolated worker) and output digests match the reference host on every comparable case (`evidence/lce01-conformance-linux.json`). Pinning still needs the owner's decision and a Windows run.

## Contents
| Path | Purpose |
|---|---|
| `module.schema.json` | Manifest schema (module id/version/hash, source files, dependency lock, rights, permissions, resources, typed ports, parameters, lifecycle, tests, evidence) |
| `tools/lce_conformance.py` | Hash rule, manifest validation, sealed-file verification, parameter contract, batch session protocol, checks, digests, CLI. Depends on Python ≥3.10, numpy and jsonschema |
| `tools/modhost.py` | Reference batch host (stdlib + numpy). One session per process |
| `fixtures/*/` | Synthetic first-party fixtures: `module.json` (sealed), `module.py`, `fixture.json` |

Fixtures: `helix_mesh` is static geometry with knob-like parameters. `damped_spring` is a stateful step with snapshot, restore and reset. `undeclared_output` and `network_denied` are negative and isolation cases.

## Changes in `01-draft.2` (2026-12-05, Table V2 core vertical 01)
- **Canonical encoding is RFC 8785 (JCS)**, not Python `json.dumps`. `01-draft.1` hashes could not be reproduced by a non-Python runtime (`1e-06`, `1000000.0` spellings are lost after parsing). Table's TypeScript `canonical()` and this tool now produce identical bytes (randomised cross-check in Table `test/contract.test.ts`; 25k-number check against Node). Numbers are IEEE-754 doubles; integers beyond 2^53 are not contract data.
- **`modhost.py --serve`**: persistent session over JSON lines (same op semantics as the batch session). `init` may be called again on the same instance to start a new run and must fully re-initialise.
- **`lce_conformance.py plan` / `score`**: a foreign runtime executes the planned ops with its own process model and isolation, and is judged by the single shared scorer (checks + digests are never re-implemented).
- Fixtures resealed with `lce: 01-draft.2`.

## Rules (draft)
- `module.hash = sha256(JCS(manifest without module.hash and evidence))`. Every source file is pinned by sha256. Any change requires re-sealing.
- Port and parameter IDs are stable and case-sensitive: `^[A-Za-z][A-Za-z0-9_]*$`. *Direction: adopt.*
- `time_domain` includes `static` for outputs without a time axis. *Direction: adopt.*
- **Pending joint verification:**
  - geometry payload: `geometry.mesh = {vertices:[[x,y,z]], faces:[[i,j,k]]}`, units and coordinates declared on the port
  - state restore: `restore.from_op` within a session
  - serialization: `.npy` handles for arrays of 4096 elements or more
  - numeric comparison: 1e-9 quantized digest plus per-fixture `atol`
- Isolation is the runner's job. The reference CLI runs unisolated and reports `isolation: none`. `network_denied` must fail in that mode and pass only under real OS isolation. Its probe sends no packets: it attempts a UDP route lookup to 192.0.2.1.

## Run
```bash
# Table runtime vs reference host on every fixture (Table repo root)
npm run conformance
python tools/lce_conformance.py plan fixtures/damped_spring     # ops a foreign runtime must execute
python tools/lce_conformance.py score fixtures/damped_spring runs.json --host my-runtime
python tools/lce_conformance.py                 # all fixtures, reference host, unisolated
python tools/lce_conformance.py fixtures/damped_spring --out report.json
```
A Table runtime should replace the reference executor with its own runtime and isolation, run the same `fixture.json` cases, and publish the report. The two reports are compared by `passed`, per-case `fails` and `digest`.

## Rights
The fixtures and tools are synthetic code written for this contract: they contain no model weights, training data, private research or evaluation sets. Copyright belongs to the repository owner, and **no open-source license has been granted yet** (`LicenseRef-owner-pending`). The owner decides the license before any reuse outside these two projects.
