/**
 * steps@0.1.0 — archived 2026-12-09 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { RtKernel } from '../kernels.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.steps",
  "version": "0.1.0",
  "hash": "08e423ee521e1c3cfc5c9f1a5a84dc9c4cd87a8dc289477a8d5326bd33902cae",
  "title": "Step sequencer"
 },
 "source": {
  "files": [
   {
    "path": "native/steps.js",
    "sha256": "0931d10dd1ae53c04a18af61daaad3d8cfa0e9e7a742dbafb07f1cf776f4aa63"
   }
  ],
  "entrypoint": "native:Steps",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.sequence",
  "signal.generate",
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
   "id": "clock",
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
   "id": "reset",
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
   "id": "value",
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
   "id": "gate",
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
   "id": "values",
   "type": "string",
   "default": "0 0 0 0",
   "update": "rebuild",
   "modulatable": false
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
   "idx": "step (−1 before the first clock edge)",
   "prev": "last clock input",
   "prevR": "last reset input"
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

export class Steps implements RtKernel {
  p: any = {}
  vals = new Float64Array(1)
  on = new Uint8Array(1)
  len = 1
  idx = -1
  prev = 0
  prevR = 0
  init(p: any) {
    this.p = { ...p }
    const tokens = String(p.values ?? '').split(/[\s,]+/).filter(Boolean)
    const vals: number[] = [], on: number[] = []
    let last = NaN
    for (const t of tokens) {
      const v = Number(t)
      if (t === '-' || t === '_' || !Number.isFinite(v)) { vals.push(last); on.push(0) } else { vals.push(v); on.push(1); if (Number.isNaN(last)) for (let i = 0; i < vals.length; i++) if (Number.isNaN(vals[i]!)) vals[i] = v; last = v }
    }
    if (!vals.length) { vals.push(0); on.push(0) }
    for (let i = 0; i < vals.length; i++) if (Number.isNaN(vals[i]!)) vals[i] = 0
    this.vals = Float64Array.from(vals); this.on = Uint8Array.from(on); this.len = vals.length
    this.idx = -1; this.prev = 0; this.prevR = 0
  }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], inN: number[], outs: Float64Array[], n: number) {
    const clk = ins[0], rst = ins[1], out = outs[0]!, gate = outs[1]!
    const nc = clk ? inN[0] ?? 0 : 0, nr = rst ? inN[1] ?? 0 : 0
    for (let i = 0; i < n; i++) {
      const c = i < nc ? clk![i]! : 0, r = i < nr ? rst![i]! : 0
      if (r > 0.5 && this.prevR <= 0.5) this.idx = -1
      if (c > 0.5 && this.prev <= 0.5) this.idx = (this.idx + 1) % this.len
      this.prev = c; this.prevR = r
      const k = this.idx < 0 ? 0 : this.idx
      out[i] = this.vals[k]!
      gate[i] = this.idx >= 0 && c > 0.5 && this.on[k] ? 1 : 0
    }
  }
  snapshot() { return { idx: this.idx, prev: this.prev, prevR: this.prevR } }
  restore(s: any) { this.idx = Number(s.idx); this.prev = Number(s.prev); this.prevR = Number(s.prevR ?? 0) }
  reset() { this.idx = -1; this.prev = 0; this.prevR = 0 }
}

export const source = blep.toString() + '\n' + Steps.toString()
export const realtime = true
export const kernel = Steps
