/**
 * place@0.1.1 — archived 2026-12-10 by scripts/archive-primitive.ts before a kernel change.
 * Exact manifest and original kernel source of that version; do not edit (the pinned hashes would break).
 */
/* eslint-disable */
import type { Manifest } from '../types.ts'
import type { RtKernel } from '../kernels.ts'

export const manifest = {
 "lce": "01-draft.2",
 "module": {
  "id": "renat.prim.place",
  "version": "0.1.1",
  "hash": "60288df97bb54907e29559e2f52ab3539bb4dacf0c42ec6f894772b9b60039e1",
  "title": "Place (3D position)"
 },
 "source": {
  "files": [
   {
    "path": "native/place.js",
    "sha256": "3d1d10349d11442340346feb3ee2a9d4d9e984adb078989788c74428e6b34dde"
   }
  ],
  "entrypoint": "native:Place",
  "runtime": "native",
  "abi": "renat-native/0"
 },
 "capabilities": [
  "signal.space",
  "signal.pan",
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
   "id": "in",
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
   "id": "x",
   "direction": "in",
   "type": "signal",
   "unit": "m",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "y",
   "direction": "in",
   "type": "signal",
   "unit": "m",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "z",
   "direction": "in",
   "type": "signal",
   "unit": "m",
   "time_domain": "control",
   "rate_hz": null,
   "timestamp": "sample-index",
   "latency_s": 0,
   "buffering": "block",
   "optional": true
  },
  {
   "id": "left",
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
   "id": "right",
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
   "id": "x",
   "type": "number",
   "default": 0,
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
   "id": "y",
   "type": "number",
   "default": 1,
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
   "id": "z",
   "type": "number",
   "default": 0,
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
   "id": "glide_s",
   "type": "number",
   "default": 0.005,
   "range": [
    0,
    10
   ],
   "unit": "s",
   "update": "live",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "speed_ms",
   "type": "number",
   "default": 343,
   "range": [
    1,
    1000000
   ],
   "unit": "m/s",
   "update": "rebuild",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "max_dist_m",
   "type": "number",
   "default": 100,
   "range": [
    0,
    10000
   ],
   "unit": "m",
   "update": "rebuild",
   "modulatable": true,
   "smoothing_s": 0
  },
  {
   "id": "room_w",
   "type": "number",
   "default": 0,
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
   "id": "room_d",
   "type": "number",
   "default": 0,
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
   "id": "room_h",
   "type": "number",
   "default": 0,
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
   "id": "absorb",
   "type": "number",
   "default": 0.3,
   "range": [
    0,
    1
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
   "w": "write index of the travel line",
   "buf": "the travel line (sound on its way)",
   "dh": "distance history (for the time the sound left)",
   "qh": "direction history",
   "sx": "gliding x",
   "sy": "gliding y",
   "sz": "gliding z",
   "ux": "first glide stage x",
   "uy": "first glide stage y",
   "uz": "first glide stage z",
   "primed": "1 after the first sample"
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

export class Place implements RtKernel {
  p: any = {}
  buf = new Float64Array(1)
  dh = new Float64Array(1)
  qh = new Float64Array(1)
  w = 0
  rate = 1
  sx = 0
  sy = 0
  sz = 0
  ux = 0
  uy = 0
  uz = 0
  primed = 0
  init(p: any, _s: number, rate: number) {
    this.p = { ...p }; this.rate = rate
    const B = Math.max(4, Math.ceil((p.max_dist_m / p.speed_ms) * rate) + 4)
    this.buf = new Float64Array(B); this.dh = new Float64Array(B); this.qh = new Float64Array(B); this.w = 0; this.primed = 0
  }
  set(id: string, v: any) { if (id !== 'max_dist_m' && id !== 'speed_ms') this.p[id] = v }
  /** a line read `tau` samples before the sample just written (linear) */
  private at(a: Float64Array, tau: number): number {
    const B = a.length
    let r = this.w - tau
    if (r < 0) r += B // −1e-14 + B can round to B: wrap the index too
    const kf = Math.floor(r), f = r - kf, k = kf >= B ? kf - B : kf, u = a[k]!, v = a[(k + 1) % B]!
    return u + (v - u) * f
  }
  process(ins: (Float64Array | null)[], _n: number[], outs: Float64Array[], n: number) {
    const x = ins[0], xi = ins[1], yi = ins[2], zi = ins[3], L = outs[0]!, R = outs[1]!, B = this.buf.length
    const k0 = this.rate / this.p.speed_ms, maxD = B - 3, gl = this.p.glide_s > 0 ? Math.exp(-1 / (this.p.glide_s * this.rate)) : 0
    for (let i = 0; i < n; i++) {
      const tx = this.p.x + (xi ? xi[i]! : 0), ty = this.p.y + (yi ? yi[i]! : 0), tz = this.p.z + (zi ? zi[i]! : 0)
      if (this.primed) {
        this.ux = tx + (this.ux - tx) * gl; this.uy = ty + (this.uy - ty) * gl; this.uz = tz + (this.uz - tz) * gl
        this.sx = this.ux + (this.sx - this.ux) * gl; this.sy = this.uy + (this.sy - this.uy) * gl; this.sz = this.uz + (this.sz - this.uz) * gl
      } else { this.ux = this.sx = tx; this.uy = this.sy = ty; this.uz = this.sz = tz }
      const px = this.sx, py = this.sy, pz = this.sz
      const h = Math.sqrt(px * px + py * py), d = Math.sqrt(h * h + pz * pz)
      const q = h > 0 ? px / h : 0
      if (!this.primed) { this.dh.fill(d); this.qh.fill(q); this.primed = 1 } // it was there before the piece began
      this.buf[this.w] = x ? x[i]! : 0
      this.dh[this.w] = d
      this.qh[this.w] = q
      let tau = Math.min(maxD, d * k0)
      for (let it = 0; it < 3; it++) tau = Math.min(maxD, this.at(this.dh, tau) * k0)
      const g = this.at(this.buf, tau) / Math.max(1, tau / k0), th = (this.at(this.qh, tau) + 1) * (Math.PI / 4)
      let l = g * Math.cos(th), r = g * Math.sin(th)
      const W = this.p.room_w, D = this.p.room_d, Hh = this.p.room_h, keep = 1 - this.p.absorb
      if (W > 0 || D > 0 || Hh > 0) for (let m = 0; m < 6; m++) {
        const ax = m >> 1, size = ax === 0 ? W : ax === 1 ? D : Hh
        if (!(size > 0)) continue
        const sg = m & 1 ? -1 : 1, ix = ax === 0 ? sg * size - px : px, iy = ax === 1 ? sg * size - py : py, iz = ax === 2 ? sg * size - pz : pz
        const ih = Math.sqrt(ix * ix + iy * iy), id = Math.sqrt(ih * ih + iz * iz)
        const gm = keep * this.at(this.buf, Math.min(maxD, id * k0)) / Math.max(1, id), tm = ((ih > 0 ? ix / ih : 0) + 1) * (Math.PI / 4)
        l += gm * Math.cos(tm); r += gm * Math.sin(tm)
      }
      this.w = (this.w + 1) % B
      L[i] = l; R[i] = r
    }
  }
  snapshot() { return { w: this.w, buf: Array.from(this.buf), dh: Array.from(this.dh), qh: Array.from(this.qh), sx: this.sx, sy: this.sy, sz: this.sz, ux: this.ux, uy: this.uy, uz: this.uz, primed: this.primed } }
  restore(s: any) { if (s.buf.length === this.buf.length) { this.buf.set(s.buf); this.dh.set(s.dh); this.qh.set(s.qh); this.w = s.w; this.sx = s.sx; this.sy = s.sy; this.sz = s.sz; this.ux = s.ux; this.uy = s.uy; this.uz = s.uz; this.primed = s.primed } }
  reset() { this.buf.fill(0); this.dh.fill(0); this.qh.fill(0); this.w = 0; this.primed = 0 }
}

export const source = blep.toString() + '\n' + Place.toString()
export const realtime = true
export const kernel = Place
