/**
 * points_motion@0.1.0 — archived 2026-12-11 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.points_motion",
  "version": "0.1.0",
  "hash": "9a2d1bd20d85c96814dcf138c3e75aad56245b739c7f62f017bf83bdd76eaf8c",
  "title": "Points in motion"
 },
 "source": {
  "files": [
   {
    "path": "native/points_motion.js",
    "sha256": "63a4b2e1c4100cee682089b15e7f1969c219b99c29da0d98d1c857431f20c53f"
   }
  ],
  "entrypoint": "native:PointsMotion",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "motion.collisions",
  "motion.rev1"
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
   "id": "mesh",
   "direction": "in",
   "type": "geometry.mesh",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole",
   "optional": true
  },
  {
   "id": "s1",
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
   "id": "s2",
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
   "id": "s3",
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
   "id": "s4",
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
   "id": "s1_now",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "s2_now",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "s3_now",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "s4_now",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "hits",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "impact",
   "direction": "out",
   "type": "signal",
   "unit": "m/s",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "centre_x",
   "direction": "out",
   "type": "signal",
   "unit": "m",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "centre_y",
   "direction": "out",
   "type": "signal",
   "unit": "m",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "centre_z",
   "direction": "out",
   "type": "signal",
   "unit": "m",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  }
 ],
 "parameters": [
  {
   "id": "s1",
   "type": "number",
   "default": 0,
   "range": [
    null,
    null
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "s2",
   "type": "number",
   "default": 0,
   "range": [
    null,
    null
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "s3",
   "type": "number",
   "default": 0,
   "range": [
    null,
    null
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "s4",
   "type": "number",
   "default": 0,
   "range": [
    null,
    null
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "motion",
   "type": "string",
   "default": "vec3(0.0, 0.0, -9.8)",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "damping",
   "type": "number",
   "default": 0.5,
   "range": [
    0,
    100
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "motion_hz",
   "type": "integer",
   "default": 240,
   "range": [
    1,
    1000
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "solid",
   "type": "string",
   "default": "p.z + 1.0",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "bounce",
   "type": "number",
   "default": 0.5,
   "range": [
    0,
    1
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "friction",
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
  },
  {
   "id": "spacing",
   "type": "number",
   "default": 0,
   "range": [
    0,
    100
   ],
   "unit": "m",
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

export class PointsMotion implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(inputs: any, n: number) {
    const ctl = (id: string) => { const base = Number(this.p[id]), x: ArrayLike<number> | undefined = inputs[id], o = new Float64Array(n); for (let i = 0; i < n; i++) o[i] = base + (x && i < x.length ? x[i]! : 0); return o }
    return { s1_now: ctl('s1'), s2_now: ctl('s2'), s3_now: ctl('s3'), s4_now: ctl('s4') }
  }
}

export const source = PointsMotion.toString()
export const realtime = false
export const kernel = PointsMotion
