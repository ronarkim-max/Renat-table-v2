/**
 * mesh_view@0.1.43 — archived 2026-12-14 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.mesh_view",
  "version": "0.1.43",
  "hash": "1e1caef8910b16d4ce44a5ea776bd0c175b05ab8ec5330737cc5474184e2e3d1",
  "title": "Mesh view (live)"
 },
 "source": {
  "files": [
   {
    "path": "native/mesh_view.js",
    "sha256": "0c1cd9830fb6a37a170bd907aa788929db30a4a33a852718d80c41aa575e3fd3"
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
   "id": "with1",
   "direction": "in",
   "type": "world.thing",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole",
   "optional": true
  },
  {
   "id": "with2",
   "direction": "in",
   "type": "world.thing",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole",
   "optional": true
  },
  {
   "id": "with3",
   "direction": "in",
   "type": "world.thing",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole",
   "optional": true
  },
  {
   "id": "with4",
   "direction": "in",
   "type": "world.thing",
   "unit": "m",
   "coordinate": "right-handed z-up",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole",
   "optional": true
  },
  {
   "id": "thing",
   "direction": "out",
   "type": "world.thing",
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
  },
  {
   "id": "struck_part",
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
   "id": "sounds",
   "direction": "out",
   "type": "world.sound",
   "unit": "1",
   "time_domain": "static",
   "latency_s": 0,
   "buffering": "whole"
  },
  {
   "id": "field_a",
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
   "id": "field_b",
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
   "id": "field_c",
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
    "soft",
    "whole",
    "field"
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
   "id": "emission",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "world_field",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "sound",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "resonance",
   "type": "number",
   "default": 1,
   "range": [
    0.05,
    8
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "sound_gain",
   "type": "number",
   "default": 1,
   "range": [
    0,
    8
   ],
   "unit": "1",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "ground_sound",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "ring_field",
   "type": "string",
   "default": "",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "field_start",
   "type": "string",
   "default": "vec3(1.0, 0.0, 0.0)",
   "update": "live",
   "modulatable": false
  },
  {
   "id": "field_reach",
   "type": "number",
   "default": 0,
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
   "id": "field_height",
   "type": "number",
   "default": 0.05,
   "range": [
    -10,
    10
   ],
   "unit": "m",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "field_sub",
   "type": "integer",
   "default": 4,
   "range": [
    1,
    64
   ],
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
  init(params: any) { this.p = params; this.made = null; return { ready: true } }
  /**
   * 0.1.35: one world of things. A view's own form and every view joined to it (`with1`..`with4`, each another
   * mesh_view's `thing`, itself perhaps a world) are one mesh, in that order; `parts` says which vertices and faces
   * are whose: `at` is the path of `with` numbers from this view ([] its own form, [2, 1]: with2's with1). Each part
   * keeps its own view's material, surface laws, motion and bodies (the workspace and the engine read them from
   * that node), and they all move in one physical world. No other view joined: the form as it is (no `parts`).
   */
  private made: { key: unknown[]; mesh: any } | null = null
  /** this view as a thing for another world: its world, and how its own form moves (when it is alone) */
  private thingMade: { key: unknown; mesh: any } | null = null
  private thing(inputs: any): any {
    const w = this.world(inputs)
    if (Array.isArray(w.parts)) return w
    const had = this.thingMade; if (had && had.key === w) return had.mesh
    const mesh = { vertices: w.vertices, faces: w.faces, body: this.body() }
    this.thingMade = { key: w, mesh }
    return mesh
  }
  /** how this view's own form moves, for a world it is in (0.1.36: a soft form's matter too) */
  private body() {
    const p = this.p
    return { bodies: String(p.bodies ?? 'points'), motion: String(p.motion ?? ''), bounce: Number(p.bounce ?? 0.5), friction: Number(p.friction ?? 0),
      ...(String(p.sound ?? '').trim() ? { sound: String(p.sound).trim(), resonance: Number(p.resonance ?? 1), sound_gain: Number(p.sound_gain ?? 1) } : {}),
      ...(p.bodies === 'soft' ? { pin: String(p.pin ?? ''), stretch: Number(p.stretch ?? 0), limp: Number(p.limp ?? 0.5), pressure: Number(p.pressure ?? 0) } : {}) }
  }
  private world(inputs: any): any {
    const own = inputs.mesh ?? { vertices: [], faces: [] }
    const withs = [1, 2, 3, 4].map(k => inputs[`with${k}`] as any)
    // how this view's own form moves, for the world it is in (its own static values: what the engine needs)
    const body = this.body()
    if (withs.every(w => !w)) return own
    const key = [own, ...withs]
    if (this.made && this.made.key.every((x, i) => x === key[i])) return this.made.mesh
    const vertices: number[][] = [...own.vertices], faces: number[][] = [...own.faces]
    const parts: { at: number[]; from: number; count: number; faces_from: number; faces_count: number; body?: typeof body }[] = [{ at: [], from: 0, count: own.vertices.length, faces_from: 0, faces_count: own.faces.length, body }]
    withs.forEach((w, i) => {
      if (!w?.vertices?.length) return
      const v0 = vertices.length, f0 = faces.length
      for (const v of w.vertices) vertices.push(v)
      for (const f of w.faces) faces.push(f.map((j: number) => j + v0))
      const sub = Array.isArray(w.parts) ? w.parts : [{ at: [], from: 0, count: w.vertices.length, faces_from: 0, faces_count: w.faces.length, body: w.body }]
      for (const q of sub) parts.push({ at: [i + 1, ...q.at], from: q.from + v0, count: q.count, faces_from: q.faces_from + f0, faces_count: q.faces_count, body: q.body })
    })
    const mesh = { vertices, faces, parts }
    this.made = { key, mesh }
    return mesh
  }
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
    return { shown: this.world(inputs), thing: this.thing(inputs), turn_now: ctl('turn'), scale_now: ctl('scale'), swell_now: ctl('swell'), hue_now: ctl('hue'), s1_now: ctl('s1'), s2_now: ctl('s2'), s3_now: ctl('s3'), s4_now: ctl('s4'),
      sun_elevation_now: el, sun_azimuth_now: az, daylight_now: day }
  }
}

export const source = MeshView.toString()
export const realtime = false
export const kernel = MeshView
