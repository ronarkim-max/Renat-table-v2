# RENAT Act compiler — standalone research preview

This is a pinned, source-level extraction of the actual RENAT Table Act compiler, not the earlier simplified codec. The eight production source files in `src/` are unmodified snapshots from commit `82c3ce53a2d6d4923788f303bbaa3a1d65c5c311`. The in-memory registry and Faust boundary are new adapters; the upstream Table remains the canonical implementation.

## Run locally

Requires Node 22.18 or newer. No npm dependencies, model, server or network are required after obtaining this directory.

```sh
cd public/act-compiler
npm test
npm run demo
```

The CLI emits typed operations, resulting graph and re-rendered Act text. An optional second argument supplies a JSON array of manifests. The fixtures are synthetic and do not identify real executable modules. Do not load untrusted manifests or input in an exposed service: this preview is not a security sandbox.

## Scope

The production parser, lowering, reconciliation, rendering, typed document operations, port/unit checks, and graph layout are present. The package contains tests of the actual lowerer and document operations using a manifest-only adapter.

No DSP, physics, rendering engine, model inference, device access, network access, stored-module loading, or Faust compilation. No full Table runtime or private AI weights are included. This is a standalone graph compiler, not a substitute creative engine. The upstream revision is recorded in PROVENANCE.json. Refresh from canonical sources instead of independently evolving these snapshots. The standalone tests and CLI demo passed on Node v22.23.5 in [GitHub Actions run 49800212981](https://github.com/ronarkim-max/Renat-table-v2/actions/runs/49800212981), tested commit `0339b68c3d0c133b9194d07308728438508e2030`. All eight extracted source blobs were verified identical to the recorded upstream revision. The original 20-work tokenizer measurement has not been rerun by this package. See [recorded evidence](../act-evidence/README.md).

## Licensing

MIT applies to the new adapters, fixtures, CLI, tests and RENAT-owned contributions to the eight listed source snapshots only. Original notices and upstream rights remain intact. The source review found the Act header explicitly credits Sculta and code-mode/HDSL ideas, and units.ts credits the owner's V1 implementation. No third-party runtime or binary is bundled. This is not an exhaustive authorship or dependency audit; third-party material, if any, remains subject to its original license. No licensing change is made to other repository paths or the private RENAT AI repository.

## Feedback

Run the tests and send the Node version, command, example input, actual result, and expected result in a GitHub issue. Distinguish compiler defects from unsupported runtime features.
