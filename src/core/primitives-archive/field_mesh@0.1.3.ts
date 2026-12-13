/**
 * field_mesh@0.1.3 — archived 2026-12-13 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { Instance } from '../primitives.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.field_mesh",
  "version": "0.1.3",
  "hash": "564ded5dfc27b076c643693fed1537beccf3ae7daa1033a4e219278c5fd23548",
  "title": "Shape from a field"
 },
 "source": {
  "files": [
   {
    "path": "native/field_mesh.js",
    "sha256": "4890295e6169feecc6e55cc8f33a994ebe9b91c2e6e0b2e0386622c8fc4c37d5"
   }
  ],
  "entrypoint": "native:FieldMesh",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "geometry.mesh",
  "geometry.field"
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
   "id": "field",
   "type": "string",
   "default": "length(p) - 1",
   "update": "rebuild",
   "modulatable": false
  },
  {
   "id": "size",
   "type": "number",
   "default": 1.5,
   "range": [
    0.001,
    1000
   ],
   "unit": "m",
   "update": "rebuild",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "res",
   "type": "integer",
   "default": 32,
   "range": [
    2,
    128
   ],
   "update": "rebuild",
   "modulatable": false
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
   "update": "rebuild",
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
   "update": "rebuild",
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
   "update": "rebuild",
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
   "update": "rebuild",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "snap",
   "type": "boolean",
   "default": true,
   "update": "rebuild",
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

export class FieldMesh implements Instance {
  p: any = {}
  init(params: any) { this.p = params; return { ready: true } }
  step() { return { mesh: this.p.__mesh ?? { vertices: [], faces: [] } } }
}

export const source = FieldMesh.toString()
export const realtime = false
export const kernel = FieldMesh
