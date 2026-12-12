/**
 * faust@0.1.0 — archived 2026-12-12 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import { FAUST, FAUST_ERRORS, faustKey, type FaustCompiled, type RtKernel } from '../kernels.ts'
// the program cache and its key are shared with the current kernel; 0.1.0 linked no math (its programs that call
// sinf, powf, … fail to start, as they did)
const FAUST_SUB = 32

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.faust",
  "version": "0.1.0",
  "hash": "80e9ecc7b55d7fbf493e7840ced9f64d241d9da9ebcf91015ba7c0b6d9df359f",
  "title": "Faust program"
 },
 "source": {
  "files": [
   {
    "path": "native/faust.js",
    "sha256": "737862f7e2104949ea7b469ab55ac7b70aabf2f4b6fc4b04b1cefd480910dc91"
   }
  ],
  "entrypoint": "native:Faust",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.dsp",
  "signal.generate",
  "signal.process"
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
   "id": "in1",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "in2",
   "direction": "in",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "k1",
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
   "id": "k2",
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
   "id": "k3",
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
   "id": "k4",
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
   "id": "out1",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  },
  {
   "id": "out2",
   "direction": "out",
   "type": "signal",
   "unit": "1",
   "time_domain": "audio",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block"
  }
 ],
 "parameters": [
  {
   "id": "code",
   "type": "string",
   "default": "import(\"stdfaust.lib\");\nprocess = os.osc(220) * 0.2 <: _, _;",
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
   "t": "samples since the start",
   "dsp": "the program's memory (its whole state)"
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

export class Faust implements RtKernel {
  private ex: any = null; private mem: Uint8Array | null = null; private f32: Float32Array | null = null
  private meta: FaustCompiled['meta'] | null = null; private ptrs = 0; private bufs: number[] = []; private nIn = 0; private nOut = 0
  t = 0; private err = ''; private ar = 48000; private cr = 100
  // control inputs arrive at their own rate in pieces: how many each has given, and its last value
  cBase = [0, 0, 0, 0]; cLast = [0, 0, 0, 0]
  /** the program's memory below its size: its whole DSP state (a view: copying into it sets the state) */
  dsp: Uint8Array | null = null
  init(p: Record<string, any>, _seed: number, rate: number, _mb: number, inRate?: number): void {
    this.ar = rate; this.cr = inRate ?? 100; this.cBase = [0, 0, 0, 0]; this.cLast = [0, 0, 0, 0]
    const key = faustKey(String(p.code ?? '')), c = FAUST.get(key)
    if (!c) { this.err = FAUST_ERRORS.get(key) ?? 'Faust program not compiled yet'; return }
    c.module ??= new WebAssembly.Module(c.bytes as BufferSource)
    const inst = new WebAssembly.Instance(c.module, {})
    this.ex = inst.exports; this.meta = c.meta
    this.nIn = c.meta.inputs; this.nOut = c.meta.outputs
    // after the DSP: the channel pointer arrays, then one FAUST_SUB-sample buffer per channel
    const base = (c.meta.size + 15) & ~15, chans = this.nIn + this.nOut, need = base + 8 * chans + 4 * FAUST_SUB * chans + 16
    const memory = this.ex.memory as WebAssembly.Memory
    if (memory.buffer.byteLength < need) memory.grow(Math.ceil((need - memory.buffer.byteLength) / 65536))
    this.mem = new Uint8Array(memory.buffer); this.f32 = new Float32Array(memory.buffer)
    this.dsp = this.mem.subarray(0, c.meta.size)
    this.ptrs = base
    const dv = new DataView(memory.buffer)
    this.bufs = []
    for (let k = 0; k < chans; k++) { const b = base + 8 * chans + 4 * FAUST_SUB * k; this.bufs.push(b); dv.setInt32(base + 4 * k, b, true) }
    this.ex.init(0, Math.round(rate))
    this.t = 0
  }
  set(): void {}
  process(ins: (Float64Array | null)[], _inN: number[], outs: Float64Array[], n: number): void {
    if (!this.ex) { for (const o of outs) o.fill(0, 0, n); return }
    const f = this.f32!, ctl = this.meta!.controls
    let i = 0
    while (i < n) {
      const m = Math.min(n - i, FAUST_SUB - (this.t % FAUST_SUB))
      // each control is the control sample at this absolute time (as ToAudio reads it), on a 32-sample grid
      if (this.t % FAUST_SUB === 0) for (let k = 0; k < 4 && k < ctl.length; k++) {
        const x = ins[2 + k], xn = _inN[2 + k] ?? 0
        if (!x) continue
        const at = Math.floor((this.t * this.cr) / this.ar) - this.cBase[k]!
        const v = at < 0 ? this.cLast[k]! : xn > 0 ? x[Math.min(xn - 1, at)]! : this.cLast[k]!
        this.ex.setParamValue(0, ctl[k]!.index, ctl[k]!.button ? (v > 0.5 ? 1 : 0) : v)
      }
      for (let c = 0; c < this.nIn; c++) { const x = c < 2 ? ins[c] : null, o = this.bufs[c]! >> 2; for (let j = 0; j < m; j++) f[o + j] = x ? x[i + j]! : 0 }
      this.ex.compute(0, m, this.ptrs, this.ptrs + 4 * this.nIn)
      for (let c = 0; c < 2; c++) { const out = outs[c]!; if (c < this.nOut) { const o = this.bufs[this.nIn + c]! >> 2; for (let j = 0; j < m; j++) out[i + j] = f[o + j]! } else out.fill(0, i, i + m) }
      i += m; this.t += m
    }
    for (let k = 0; k < 4; k++) { const x = ins[2 + k], xn = _inN[2 + k] ?? 0; if (x && xn > 0) { this.cLast[k] = x[xn - 1]!; this.cBase[k]! += xn } }
  }
  snapshot(): Record<string, unknown> { return { t: this.t, cBase: [...this.cBase], cLast: [...this.cLast], dsp: this.dsp ? Array.from(this.dsp) : null } }
  restore(s: any): void {
    this.t = Number(s?.t ?? 0); if (Array.isArray(s?.cBase)) this.cBase = s.cBase.map(Number); if (Array.isArray(s?.cLast)) this.cLast = s.cLast.map(Number)
    if (this.dsp && (Array.isArray(s?.dsp) || s?.dsp instanceof Uint8Array) && s.dsp.length === this.dsp.length) this.dsp.set(s.dsp)
  }
  reset(): void { if (this.ex) this.ex.instanceClear(0); this.t = 0; this.cBase = [0, 0, 0, 0]; this.cLast = [0, 0, 0, 0] }
  error(): string { return this.err }
}

export const source = blep.toString() + '\n' + Faust.toString()
export const realtime = true
export const kernel = Faust
