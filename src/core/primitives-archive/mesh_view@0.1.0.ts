/**
 * mesh_view@0.1.0 — archived 2026-12-09 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.mesh_view",
  "version": "0.1.0",
  "hash": "886cc2ea4edab699fcdb82e85d6b7dfe982533bf05dffcd0d28464cf2f910373",
  "title": "Mesh view (live)"
 },
 "source": {
  "files": [
   {
    "path": "native/mesh_view.js",
    "sha256": "003ab62c507a28c8dd59f8ef2edc0af6eec49f743a91af30095949a2b5e30ef6"
   }
  ],
  "entrypoint": "native:MeshView",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "view.mesh",
  "map.signal-to-view"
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
  step(inputs: any, n: number) {
    const ctl = (id: string) => {
      const base = Number(this.p[id]), x: ArrayLike<number> | undefined = inputs[id], o = new Float64Array(n)
      for (let i = 0; i < n; i++) o[i] = base + (x && i < x.length ? x[i]! : 0)
      return o
    }
    return { shown: inputs.mesh ?? { vertices: [], faces: [] }, turn_now: ctl('turn'), scale_now: ctl('scale'), swell_now: ctl('swell'), hue_now: ctl('hue') }
  }
}

export const source = MeshView.toString()
export const realtime = false
export const kernel = MeshView
