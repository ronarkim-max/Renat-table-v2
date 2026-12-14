/**
 * mesh_view@0.1.34 — archived 2026-12-14 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.mesh_view",
  "version": "0.1.34",
  "hash": "9ef4c00b6fa92ee159f5aeb22be48828ee989bf678c0db1acc0d27f69cafe18b",
  "title": "Mesh view (live)"
 },
 "source": {
  "files": [
   {
    "path": "native/mesh_view.js",
    "sha256": "f763ecd6c7df38d0b07b9b7899efb18521b100509784d67dfd2815389d64837a"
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
   "id": "sun_elevation",
   "direction": "in",
   "type": "signal",
   "unit": "deg",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "sun_azimuth",
   "direction": "in",
   "type": "signal",
   "unit": "deg",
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
   "id": "sun_elevation_now",
   "direction": "out",
   "type": "signal",
   "unit": "deg",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "sun_azimuth_now",
   "direction": "out",
   "type": "signal",
   "unit": "deg",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "daylight_now",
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
  },
  {
   "id": "struck",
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
   "id": "bodies",
   "type": "enum",
   "default": "points",
   "choices": [
    "points",
    "pieces",
    "soft"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "joints",
   "type": "enum",
   "default": "none",
   "choices": [
    "none",
    "balls",
    "welds",
    "hinges"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "hinge_axis",
   "type": "enum",
   "default": "y",
   "choices": [
    "x",
    "y",
    "z"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "reach",
   "type": "number",
   "default": 0.05,
   "range": [
    0,
    1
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
    "sky",
    "stage"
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
  },
  {
   "id": "aperture",
   "type": "number",
   "default": 0,
   "range": [
    0,
    10
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "focus",
   "type": "number",
   "default": 0,
   "range": [
    -100,
    100
   ],
   "unit": "m",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "tone",
   "type": "enum",
   "default": "agx",
   "choices": [
    "agx",
    "neutral",
    "aces"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "gi",
   "type": "number",
   "default": 0,
   "range": [
    0,
    40
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "orbit",
   "type": "number",
   "default": 0,
   "range": [
    -3600,
    3600
   ],
   "unit": "deg",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "tilt",
   "type": "number",
   "default": 0,
   "range": [
    -80,
    80
   ],
   "unit": "deg",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "reflect",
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
   "id": "surface",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "bump",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "solid_surface",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "solid_bump",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "bloom",
   "type": "number",
   "default": 0,
   "range": [
    0,
    3
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "vignette",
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
   "id": "film_grain",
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
   "id": "pin",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "stretch",
   "type": "number",
   "default": 0,
   "range": [
    0,
    100
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "limp",
   "type": "number",
   "default": 0.5,
   "range": [
    0,
    100
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "pressure",
   "type": "number",
   "default": 0,
   "range": [
    0,
    100000
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "floor_surface",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "floor_bump",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "fog",
   "type": "number",
   "default": 0,
   "range": [
    0,
    10
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "godrays",
   "type": "number",
   "default": 0,
   "range": [
    0,
    4
   ],
   "unit": "1",
   "update": "live",
   "modulatable": false,
   "smoothing_s": 0
  },
  {
   "id": "path_samples",
   "type": "integer",
   "default": 0,
   "range": [
    0,
    4096
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "transmission",
   "type": "number",
   "default": 0,
   "range": [
    0,
    1
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "ior",
   "type": "number",
   "default": 1.5,
   "range": [
    1,
    3
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "thickness",
   "type": "number",
   "default": 0.1,
   "range": [
    0,
    10
   ],
   "unit": "m",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "sheen",
   "type": "number",
   "default": 0,
   "range": [
    0,
    1
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "iridescence",
   "type": "number",
   "default": 0,
   "range": [
    0,
    1
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "aim",
   "type": "number",
   "default": 0,
   "range": [
    -100,
    100
   ],
   "unit": "m",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "zoom",
   "type": "number",
   "default": 1,
   "range": [
    0.05,
    20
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
    // 0.1.18: the sun as signals, both ways: inputs add to it (an envelope, an LFO moves the light), outputs give it
    // to the rest of the work (a sound follows the light); daylight = the sun's direct light, as the studio's key light
    const el = ctl('sun_elevation'), az = ctl('sun_azimuth'), day = new Float64Array(n)
    for (let i = 0; i < n; i++) day[i] = Math.max(0, Math.min(1, Math.sin((el[i]! * Math.PI) / 180) * 3))
    return { shown: inputs.mesh ?? { vertices: [], faces: [] }, turn_now: ctl('turn'), scale_now: ctl('scale'), swell_now: ctl('swell'), hue_now: ctl('hue'), s1_now: ctl('s1'), s2_now: ctl('s2'), s3_now: ctl('s3'), s4_now: ctl('s4'),
      sun_elevation_now: el, sun_azimuth_now: az, daylight_now: day }
  }
}

export const source = MeshView.toString()
export const realtime = false
export const kernel = MeshView
