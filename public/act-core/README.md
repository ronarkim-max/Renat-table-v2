# RENAT Act Core — source-derived release preview

This is a standalone packaging candidate for the actual Act compiler, not the small illustrative codec in [act-evidence](../act-evidence). It includes the original parser, lowering, scoped rendering, reconciliation, GBNF generation, typed operation application, contract validation, and graph layout source files. Eight files match the recorded upstream Git blob identities exactly; see SOURCE.json. The release adapters intentionally omit executable kernels, Faust compilation, disk-backed module admission, and the Table host.

## Run locally

Requires Node.js >=22.18. No npm dependencies or model downloads.

```sh
cd public/act-core
npm test
npm run demo
```

The examples use synthetic module manifests. The compiler generates typed graph edits; it does not render sound or execute modules. Callers supply trusted manifest metadata, apply commands under their own authorized origin, and persist revisions in their own host. This is not an authenticated public service, sandbox, or full manifest-sealing implementation. Do not expose it to untrusted network inputs without a security review.

## Evidence and limits

The historical [20-case Act results](../act-evidence/README.md) are from the upstream Table implementation, not a new benchmark of this extracted package. The standalone regression suite and demo passed in GitHub Actions on 2026-12-16 (Node.js v24.22.3, 5 tests passed, 0 failed). [Verification run](https://github.com/ronarkim-max/Renat-table-v2/actions/runs/49796235004); tested commit `a3a2e1d16401b2939e60ca94ea48ab0615449f2c`. The checks cover graph lowering/rendering, loop expansion, selectors, scoped rendering, grammar, invalid edits without mutation, reconciliation and rejection of unsupported Faust/duplicate manifests. They are not a rerun of the historical 20-case experiment or independent human validation.

The compiler source credits ideas from Sculta (statement form, selectors, transactions, loops), code-mode research and HDSL-style retrieval; the unit table identifies adaptation from RENAT Table V1; canonicalization follows RFC 8785. Those original comments are preserved. Source-level screening identified no bundled external libraries in the eight-file set. Full historical authorship and license audit has not been performed. The MIT permission covers RENAT's own rights in this directory only, not third-party rights, the entire Table repository, or RENAT AI. No npm registry publication is enabled.

## Maintenance

This is a frozen, source-traceable release snapshot, not a second live engine or document store. Upstream Table remains canonical. Future releases should regenerate the allowlisted snapshots against reviewed source identities and rerun compatibility tests. No private AI code or weights are copied here.
