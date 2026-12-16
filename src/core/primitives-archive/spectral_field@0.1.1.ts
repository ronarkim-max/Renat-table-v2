/**
 * spectral_field@0.1.1 — archived 2026-12-16 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.spectral_field",
  "version": "0.1.1",
  "hash": "9e645a397264dbb15f7035fa077fe8bbb313f10492b2f7a279818f8091edd205",
  "title": "Spectral field"
 },
 "source": {
  "files": [
   {
    "path": "native/spectral_field.js",
    "sha256": "4eb8def62d95c7fb205c0e46bfbbae804b786790a3781ef1959b8f0bdce59f18"
   }
  ],
  "entrypoint": "native:SpectralField",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.process",
  "dsp.native"
 ],
 "project_revision": null,
 "dependencies": {
  "lock": []
 },
 "rights": {
  "license": "LicenseRef-owner-pending",
  "author": "Renat Table V2",
  "provenance": "Table built-in primitive",
  "trust": "first-party"
 },
 "permissions": {
  "network": false,
  "filesystem": "none",
  "subprocess": false,
  "devices": []
 },
 "resources": {
  "cpu_s": 10,
  "mem_mb": 64,
  "wall_s": 10
 },
 "side_effects": [],
 "ports": [
  {
   "id": "in1",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "in2",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "s1",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "s2",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "s3",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "s4",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "out",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0.042666666666666665,
   "buffering": "block"
  },
  {
   "id": "aux",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0.042666666666666665,
   "buffering": "block"
  }
 ],
 "parameters": [
  {
   "id": "law",
   "type": "string",
   "default": "vec3(p.x, p.x, 0.0)",
   "update": "rebuild",
   "modulatable": false
  },
  {
   "id": "start",
   "type": "string",
   "default": "vec3(0.0, 0.0, 0.0)",
   "update": "rebuild",
   "modulatable": false
  },
  {
   "id": "size",
   "type": "integer",
   "default": 2048,
   "range": [
    256,
    16384
   ],
   "update": "rebuild",
   "modulatable": false
  },
  {
   "id": "frequency",
   "type": "enum",
   "default": "kept",
   "choices": [
    "kept",
    "law"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "space",
   "type": "enum",
   "default": "stereo",
   "choices": [
    "stereo",
    "binaural"
   ],
   "update": "live",
   "modulatable": false
  }
 ],
 "lifecycle": {
  "supports": [
   "init",
   "step"
  ],
  "modes": [
   "offline",
   "batch",
   "realtime"
  ],
  "deterministic": true,
  "seed": "unused",
  "state_migration": "none"
 },
 "tests": [
  {
   "id": "test/primitives.test.ts",
   "kind": "unit"
  }
 ],
 "evidence": []
} as unknown as Manifest

// the kernel lives in the Rust plan; this stub is what the TypeScript side holds (as primitives.ts NativeVoice)
class NativeVoice implements Instance {
  init() { return { ready: true } }
  setParam() {}
  step(_inputs: any, n: number) { return { out: new Float64Array(n), aux: new Float64Array(n) } }
}
export class SpectralField extends NativeVoice {}

export const source = SpectralField.toString()
export const realtime = false
export const kernel = SpectralField
