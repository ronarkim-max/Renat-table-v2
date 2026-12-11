/**
 * oscillator@0.1.2 — archived 2026-12-11 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { RtKernel } from '../kernels.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.oscillator",
  "version": "0.1.2",
  "hash": "fc610a35f5d9d3a3d6aec96e5f75e4dc03f16dfb405269a312f792c50d81a60c",
  "title": "Oscillator"
 },
 "source": {
  "files": [
   {
    "path": "native/oscillator.js",
    "sha256": "06c02ad6749310ac11b499d764d09b2fac44f8967d7f9a44beebc687dbb26501"
   }
  ],
  "entrypoint": "native:Oscillator",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.generate",
  "signal.periodic",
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
   "id": "freq_mod",
   "direction": "in",
   "type": "signal",
   "unit": "Hz",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "phase_mod",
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
   "id": "freq",
   "type": "number",
   "default": 0.5,
   "range": [
    0,
    20000
   ],
   "unit": "Hz",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "amp",
   "type": "number",
   "default": 1,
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
   "id": "offset",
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
   "id": "phase",
   "type": "number",
   "default": 0,
   "range": [
    0,
    1
   ],
   "unit": "1",
   "update": "rebuild",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "shape",
   "type": "enum",
   "default": "sine",
   "choices": [
    "sine",
    "triangle",
    "saw",
    "square"
   ],
   "update": "live",
   "modulatable": false
  },
  {
   "id": "bandlimit",
   "type": "boolean",
   "default": false,
   "update": "live",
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
   "phase": "cycles"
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

export class Oscillator implements RtKernel {
  p: any = {}
  phase = 0
  rate = 1
  init(p: any, _s: number, rate: number) { this.p = { ...p }; this.rate = rate; this.phase = p.phase }
  set(id: string, v: any) { this.p[id] = v }
  process(ins: (Float64Array | null)[], _inN: number[], outs: Float64Array[], n: number) {
    const fm = ins[0], pm = ins[1], out = outs[0]!
    const { freq, amp, offset, shape } = this.p
    const blepOn = this.p.bandlimit === true
    for (let i = 0; i < n; i++) {
      // phase_mod (cycles) shifts the waveform without changing the running phase: the pitch stays
      // (0.1.2; a feedback loop through freq_mod lowers the pitch, one through phase_mod does not)
      const ph = pm ? this.phase + pm[i]! : this.phase
      const x = ph - Math.floor(ph)
      const dt = Math.max(0, freq + (fm ? fm[i]! : 0)) / this.rate
      let w: number
      if (shape === 'sine') w = Math.sin(TAU * x)
      else if (shape === 'saw') w = 2 * x - 1 - (blepOn ? blep(x, dt) : 0)
      else if (shape === 'square') w = (x < 0.5 ? 1 : -1) + (blepOn ? blep(x, dt) - blep((x + 0.5) % 1, dt) : 0)
      else w = 1 - 4 * Math.abs(x - 0.5)
      out[i] = offset + amp * w
      // wrap every sample: the same phase sequence whatever the block split (0.1.0 wrapped per block,
      // so a whole-timeline batch and 128-sample realtime blocks could disagree at exact integer phases)
      this.phase += dt
      if (this.phase >= 1) this.phase -= Math.floor(this.phase)
    }
  }
  snapshot() { return { phase: this.phase } }
  restore(s: any) { this.phase = Number(s.phase) }
  reset() { this.phase = this.p.phase }
}

export const source = blep.toString() + '\n' + Oscillator.toString()
export const realtime = true
export const kernel = Oscillator
