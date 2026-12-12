/**
 * mesh_view@0.1.17 — archived 2026-12-12 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.mesh_view",
  "version": "0.1.17",
  "hash": "fee5b49c2e2d8601385bb8c761d3a4d7eb2ac68e7f216f7c1b434b1e03bde43d",
  "title": "Mesh view (live)"
 },
 "source": {
  "files": [
   {
    "path": "native/mesh_view.js",
    "sha256": "bf1a469c54f5573378f03f54279424a3dba7deb5e8ab4263153fae51e59af666"
   }
  ],
  "entrypoint": "native:MeshView",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "view.mesh",
  "map.signal-to-view",
  "motion.collisions"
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
   "id": "turn",
   "direction": "in",
   "type": "signal",
   "unit": "turn",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "scale",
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
   "id": "swell",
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
   "id": "hue",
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
   "id": "shown",
   "direction": "out",
   "type": "geometry.mesh",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole"
  },
  {
   "id": "turn_now",
   "direction": "out",
   "type": "signal",
   "unit": "turn",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "scale_now",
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
   "id": "swell_now",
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
   "id": "hue_now",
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
   "id": "turn",
   "type": "number",
   "default": 0,
   "range": [
    null,
    null
   ],
   "unit": "turn",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "scale",
   "type": "number",
   "default": 1,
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
   "id": "swell",
   "type": "number",
   "default": 0,
   "range": [
    -10,
    10
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "hue",
   "type": "number",
   "default": 0.47,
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
   "id": "shape",
   "type": "string",
   "default": "p",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "colour",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "motion",
   "type": "string",
   "default": "",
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
   "default": 60,
   "range": [
    1,
    1000
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "light",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "solid",
   "type": "string",
   "default": "",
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
    10
   ],
   "unit": "m",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "render",
   "type": "enum",
   "default": "plain",
   "choices": [
    "plain",
    "studio"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "roughness",
   "type": "number",
   "default": 0.38,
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
   "id": "metalness",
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
   "id": "clearcoat",
   "type": "number",
   "default": 0.35,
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
   "id": "exposure",
   "type": "number",
   "default": 1,
   "range": [
    0.05,
    8
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "grain",
   "type": "number",
   "default": 0,
   "range": [
    0,
    10
   ],
   "unit": "m",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "environment",
   "type": "enum",
   "default": "room",
   "choices": [
    "room",
    "sky"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "sun_elevation",
   "type": "number",
   "default": 35,
   "range": [
    -10,
    90
   ],
   "unit": "deg",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "sun_azimuth",
   "type": "number",
   "default": -40,
   "range": [
    -180,
    180
   ],
   "unit": "deg",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "clouds",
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
   "id": "haze",
   "type": "number",
   "default": 4,
   "range": [
    1,
    20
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

export class MeshView implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  /** 0.1.4: a view control over the timeline (time ranges, ramps): the engine sets it before each piece */
  setParam(id: string, v: unknown) { this.p = { ...this.p, [id]: v } }
  step(inputs: any, n: number) {
    const ctl = (id: string) => {
      const base = Number(this.p[id]), x: ArrayLike<number> | undefined = inputs[id], o = new Float64Array(n)
      for (let i = 0; i < n; i++) o[i] = base + (x && i < x.length ? x[i]! : 0)
      return o
    }
    // 0.1.1: `shape` (a field expression, drawn by the GPU) and its four live values s1..s4
    return { shown: inputs.mesh ?? { vertices: [], faces: [] }, turn_now: ctl('turn'), scale_now: ctl('scale'), swell_now: ctl('swell'), hue_now: ctl('hue'), s1_now: ctl('s1'), s2_now: ctl('s2'), s3_now: ctl('s3'), s4_now: ctl('s4') }
  }
}

export const source = MeshView.toString()
export const realtime = false
export const kernel = MeshView
