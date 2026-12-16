# RENAT Act | Public evidence and reference codec

Release preview · 2026-12-16

RENAT is investigating compact, typed representations for AI interaction with executable creative worlds. This package makes one narrow piece of that research inspectable without exposing the independent RENAT AI development repository.

## What is here

- `measurements.json`: anonymized per-case numeric measurements from the recorded 2026-12-12 internal Act experiment, preserving the original aggregate and source blob identity.
- `codec.mjs`: a newly authored dependency-free reference subset that encodes and decodes simple node/port graphs in Act-inspired text. It is **not** the production Act compiler and does not execute DSP or physics.
- `test.mjs`: runnable codec and aggregate checks.
- `LICENSE`: MIT permission for the newly authored code in this directory only; no change to the rights or license of the upstream RENAT code, weights, assets or dependencies.

## Run

Use Node.js 22 or newer. No installation or network access is required.

```sh
cd public/act-evidence
node test.mjs
```

Example input:

```text
osc = oscillator(freq=220, amp=0.5)
spk = speaker()
osc.out -> spk.left
```

The reference codec validates graph structure, scalar parameters and explicit connections. It does not check actual module port types, ownership rules, DSP semantics, or the full Act grammar. It does not execute supplied text.

## Recorded evidence

| Operation | Typed JSON | Act | Ratio |
|---|---:|---:|---:|
| Read entire graph | 55,065 | 7,930 | 6.94x |
| Construct graph | 51,040 | 7,930 | 6.44x |
| Partial edit | 2,692 | 563 | 4.78x |

20/20 original trials reconstructed their nodes and connections. Nine human-only items in three trials were intentionally not transferred. Counts used cl100k_base as a proxy tokenizer. These are historical internal measurements, not independent reproduction, not an end-to-end model benchmark, and not evidence of equivalent neural capability. The reference subset here has not been used to obtain those numbers.

Original recorded evidence: [Act experiment](https://github.com/ronarkim-max/Renat-table-v2/tree/claude/v2-p0-03/evidence/act-2026-12-12). Original measurement script: [act-measure.ts](https://github.com/ronarkim-max/Renat-table-v2/blob/claude/v2-p0-03/scripts/act-measure.ts). The original implementation depends on Table's registry, document state, typed operations, layout and kernels; it has not been extracted as a separately licensed reusable production package.

## Independent feedback

Contributors can open an issue with the Node version, test output, an input example and an expected versus observed result. Reproducing the arithmetic here is not reproducing the original tokenizer experiment. Full independent reproduction requires the original fixtures, code and environment; check their rights and dependencies before redistribution.

## Release boundary

This is an inspectable research preview and working reference utility, not a finished public RENAT AI model or full Table release. Full production Act extraction and dependency/rights review remain pending. No private model weights, private evaluation prompts, credentials, or internal AI repository files are included.
