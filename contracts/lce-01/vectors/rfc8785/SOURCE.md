# RFC 8785 (JCS) test vectors

Copied unmodified from https://github.com/cyberphone/json-canonicalization @ 32a48195b9b20fe67b1795e39e4509f14d860b45
(`testdata/input/*.json` → `*.input.json`, `testdata/output/*.json` → `*.output.json`).
Copyright 2018 Anders Rundgren, Apache License 2.0 (see LICENSE in this directory).

The ES6 number vector (`es6testfile100m.txt.gz`, release `es6testfile`) is not vendored (size); the
contract tests stream its first N lines when `RENAT_JCS_NUMBERS` points at a local copy.
