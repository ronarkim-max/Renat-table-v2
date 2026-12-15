/**
 * take@0.1.2 — archived 2026-12-15 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.take",
  "version": "0.1.2",
  "hash": "129b46e7f4f63f613b343f0a98f7bcc837bb450c8b705ef4b984e462c9728c1c",
  "title": "Recorded take"
 },
 "source": {
  "files": [
   {
    "path": "native/take.js",
    "sha256": "be86f2a4470a27db53b831e61a133b9deca408822015ce3a6acf2f83fcfca070"
   }
  ],
  "entrypoint": "native:Take",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.asset",
  "signal.source",
  "signal.domain-polymorphic"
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
   "id": "out",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  }
 ],
 "parameters": [
  {
   "id": "asset",
   "type": "string",
   "default": "",
   "update": "rebuild",
   "modulatable": false
  },
  {
   "id": "rate_hz",
   "type": "number",
   "default": 48000,
   "range": [
    1,
    384000
   ],
   "unit": "Hz",
   "update": "rebuild",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "gain",
   "type": "number",
   "default": 1,
   "range": [
    0,
    4
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "offset_s",
   "type": "number",
   "default": 0,
   "range": [
    0,
    3600
   ],
   "unit": "s",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "start_s",
   "type": "number",
   "default": 0,
   "range": [
    0,
    3600
   ],
   "unit": "s",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "length_s",
   "type": "number",
   "default": 0,
   "range": [
    0,
    3600
   ],
   "unit": "s",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "live",
   "type": "number",
   "default": 0,
   "range": [
    0,
    1
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  }
 ],
 "lifecycle": {
  "supports": [
   "init",
   "step",
   "reset",
   "snapshot",
   "restore"
  ],
  "modes": [
   "offline",
   "batch",
   "realtime"
  ],
  "deterministic": true,
  "seed": "unused",
  "state_migration": "reset",
  "state_schema": {
   "k": "samples played"
  }
 },
 "tests": [
  {
   "id": "test/primitives.test.ts",
   "kind": "unit"
  }
 ],
 "evidence": []
} as unknown as Manifest

export class Take implements Instance {
  p: any = {}
  d: Float32Array = new Float32Array(0)
  k = 0
  init(params: any) { this.p = params; this.d = params.__data instanceof Float32Array ? params.__data : new Float32Array(0); this.k = 0; return { ready: true } }
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(_inputs: any, n: number, rate_hz: number) {
    const o = new Float64Array(n), d = this.d, g = Number(this.p.gain), r = Number(this.p.rate_hz), off = Number(this.p.offset_s)
    // 0.1.1 trim: skip `start_s` into the recording, play `length_s` of it (0 = to its end)
    const skip = Number(this.p.start_s ?? 0) * r, len = Number(this.p.length_s ?? 0) * r
    const end = len > 0 ? Math.min(d.length, skip + len) : d.length
    for (let i = 0; i < n; i++) {
      const x = ((this.k + i) / rate_hz - off) * r + skip, j = Math.floor(x)
      if (x < skip || j < 0 || j >= end) continue
      const a = d[j]!, b = j + 1 < end ? d[j + 1]! : 0
      o[i] = g * (a + (b - a) * (x - j))
    }
    this.k += n
    return { out: o }
  }
  snapshot() { return { k: this.k } }
  restore(s: any) { this.k = Number(s?.k ?? 0); return { restored: true } }
  reset() { this.k = 0; return { reset: true } }
}

export const source = Take.toString()
export const realtime = false
export const kernel = Take
