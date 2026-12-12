/**
 * sweep_tube@0.1.0 — archived 2026-12-12 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.sweep_tube",
  "version": "0.1.0",
  "hash": "d2cf0dad16e516bcbd4a9b63b0d6fc36fc5dfd67091979fc5935f244772defe2",
  "title": "Sweep tube"
 },
 "source": {
  "files": [
   {
    "path": "native/sweep_tube.js",
    "sha256": "7a2ca7a2bb3222109213dd10c0083f1a1a49a98a282bc6d829d3dcfc48abcb5a"
   }
  ],
  "entrypoint": "native:SweepTube",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "geometry.mesh",
  "geometry.sweep",
  "map.time-to-form"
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
   "id": "profile",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "static",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "whole",
   "optional": true
  },
  {
   "id": "mesh",
   "direction": "out",
   "type": "geometry.mesh",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole"
  }
 ],
 "parameters": [
  {
   "id": "segments",
   "type": "integer",
   "default": 160,
   "range": [
    2,
    4000
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "sides",
   "type": "integer",
   "default": 10,
   "range": [
    3,
    64
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "radius",
   "type": "number",
   "default": 1,
   "range": [
    0,
    1000
   ],
   "unit": "m",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "turns",
   "type": "number",
   "default": 3,
   "range": [
    0,
    1000
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "height",
   "type": "number",
   "default": 2,
   "range": [
    -1000,
    1000
   ],
   "unit": "m",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "tube",
   "type": "number",
   "default": 0.15,
   "range": [
    0,
    100
   ],
   "unit": "m",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "depth",
   "type": "number",
   "default": 0.8,
   "range": [
    -10,
    10
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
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

export class SweepTube implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step(inputs: any) {
    const { segments: seg, sides, radius, turns, height, tube, depth } = this.p
    const prof: ArrayLike<number> | undefined = inputs.profile
    const sample = (u: number) => {
      if (!prof || prof.length === 0) return 0
      const x = u * (prof.length - 1), k = Math.floor(x), f = x - k
      const a = prof[k]!, b = prof[Math.min(prof.length - 1, k + 1)]!
      return a + (b - a) * f
    }
    const vertices: number[][] = []
    const faces: number[][] = []
    for (let i = 0; i < seg; i++) {
      const u = seg === 1 ? 0 : i / (seg - 1)
      const th = 2 * Math.PI * turns * u
      const c = [radius * Math.cos(th), radius * Math.sin(th), height * u]
      const t = [-radius * Math.sin(th) * 2 * Math.PI * turns, radius * Math.cos(th) * 2 * Math.PI * turns, height]
      const tl = Math.hypot(t[0]!, t[1]!, t[2]!) || 1
      const T = t.map(v => v / tl)
      let N = [-Math.cos(th), -Math.sin(th), 0]
      if (radius === 0) N = [1, 0, 0]
      const B = [T[1]! * N[2]! - T[2]! * N[1]!, T[2]! * N[0]! - T[0]! * N[2]!, T[0]! * N[1]! - T[1]! * N[0]!]
      const r = Math.max(0, tube * (1 + depth * sample(u)))
      for (let j = 0; j < sides; j++) {
        const a = 2 * Math.PI * j / sides
        vertices.push([0, 1, 2].map(d => c[d]! + r * (Math.cos(a) * N[d]! + Math.sin(a) * B[d]!)))
      }
    }
    for (let i = 0; i < seg - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const a0 = i * sides + j, a1 = i * sides + (j + 1) % sides
        faces.push([a0, a0 + sides, a1], [a1, a0 + sides, a1 + sides])
      }
    }
    return { mesh: { vertices, faces } }
  }
}

export const source = SweepTube.toString()
export const realtime = false
export const kernel = SweepTube
