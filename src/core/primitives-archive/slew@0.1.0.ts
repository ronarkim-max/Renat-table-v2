/**
 * slew@0.1.0 — archived 2026-12-09 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { RtKernel } from '../kernels.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.slew",
  "version": "0.1.0",
  "hash": "33f6cce3d1f789c0e16c99a709ed652bc8365451f3aea4b909b217b3e9cac93d",
  "title": "Slew / lag"
 },
 "source": {
  "files": [
   {
    "path": "native/slew.js",
    "sha256": "f5ab61b089412e94ac1b3b5bbaca9ad68f7ff0fb6fa8a02dc2d4ccd023611020"
   }
  ],
  "entrypoint": "native:Slew",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.smooth",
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
   "id": "in",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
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
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  }
 ],
 "parameters": [
  {
   "id": "time_s",
   "type": "number",
   "default": 0.05,
   "range": [
    0,
    60
   ],
   "unit": "s",
   "update": "live",
   "modulatable": true,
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
   "y": "output units"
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

const TAU = 2 * Math.PI

export function blep(t: number, dt: number): number {
  if (t < dt) { const x = t / dt; return x + x - x * x - 1 }
  if (t > 1 - dt) { const x = (t - 1) / dt; return x * x + x + x + 1 }
  return 0
}

export class Slew implements RtKernel {
  p: any = {}
  y = 0
  dt = 1
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.y = 0; this.dt = 1 / rate }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], out = outs[0]!
    const k = 1 - Math.exp(-this.dt / Math.max(this.p.time_s, 1e-9))
    for (let i = 0; i < n; i++) { this.y += ((x ? x[i]! : 0) - this.y) * k; out[i] = this.y }
  }
  snapshot() { return { y: this.y } }
  restore(s: any) { this.y = Number(s.y) }
  reset() { this.y = 0 }
}

export const source = blep.toString() + '\n' + Slew.toString()
export const realtime = true
export const kernel = Slew
