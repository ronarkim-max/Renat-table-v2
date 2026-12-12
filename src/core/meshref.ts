/**
 * CPU reference of the workspace's mesh drawing (src/ui/gpu.ts MESH_WGSL), for checking what the GPU
 * actually draws pixel by pixel: same camera (meshMvp), same vertex transform (scale about the center,
 * swell along the normal), same shading (tint or vertex colour × (0.25 + 0.75·|n·l|)), depth test "less", clear to 0.
 * Pixel centers are sampled; perspective-correct normals. Edge pixels may differ from a GPU's exact fill
 * rule, so a comparison counts coverage differences separately from colour differences.
 */

/** Column-major MVP: orbit around the mesh center, perspective (the workspace's camera). */
export function meshMvp(yaw: number, pitch: number, c: number[], r: number, aspect: number): number[] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch)
  // view = translate(0,0,-3r) * rotX(pitch) * rotZ(yaw) * translate(-c)   (z-up world)
  const rz = [cy, -sy, 0, sy, cy, 0, 0, 0, 1]
  const rx = [1, 0, 0, 0, sp, cp, 0, -cp, sp] // tilt z-up into view
  const R = (a: number[], b: number[]) => [0, 1, 2].flatMap(i => [0, 1, 2].map(j => a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!))
  const m = R(rx, rz)
  const t = [0, 1, 2].map(i => -(m[i * 3]! * c[0]! + m[i * 3 + 1]! * c[1]! + m[i * 3 + 2]! * c[2]!))
  t[2]! -= 3 * r
  const f = 1 / Math.tan(Math.PI / 8), near = r * 0.5, far = r * 6
  const P = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far / (near - far), -1, 0, 0, (far * near) / (near - far), 0]
  const V = [m[0]!, m[3]!, m[6]!, 0, m[1]!, m[4]!, m[7]!, 0, m[2]!, m[5]!, m[8]!, 0, t[0]!, t[1]!, t[2]!, 1]
  const out = new Array(16).fill(0)
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) out[col * 4 + row] += P[k * 4 + row]! * V[col * 4 + k]!
  return out
}

/** Area-weighted vertex normals (unnormalised sums of face normals), as the GPU path computes them. */
export function meshNormals(pos: Float32Array, idx: Uint32Array): Float32Array {
  const n = new Float32Array(pos.length)
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f]! * 3, b = idx[f + 1]! * 3, c = idx[f + 2]! * 3
    const ux = pos[b]! - pos[a]!, uy = pos[b + 1]! - pos[a + 1]!, uz = pos[b + 2]! - pos[a + 2]!
    const vx = pos[c]! - pos[a]!, vy = pos[c + 1]! - pos[a + 1]!, vz = pos[c + 2]! - pos[a + 2]!
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const k of [a, b, c]) { n[k]! += nx; n[k + 1]! += ny; n[k + 2]! += nz }
  }
  return n
}

/** Unit vertex normals (zero stays zero): what a shape field receives as `n`. */
export function unitNormals(pos: Float32Array, idx: Uint32Array): Float32Array {
  const n = meshNormals(pos, idx)
  for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!); if (l > 0) { n[i]! /= l; n[i + 1]! /= l; n[i + 2]! /= l } }
  return n
}

/** Center and radius of the bounding box (the camera frames these). */
export function meshFrame(pos: Float32Array): { center: number[]; radius: number } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, pos[i + k]!); hi[k] = Math.max(hi[k]!, pos[i + k]!) }
  return { center: lo.map((l, k) => (l + hi[k]!) / 2), radius: Math.max(1e-6, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2) }
}

export interface DrawSpec {
  yaw: number; pitch: number; tint: number[]; scale: number; swell: number
  /** positions after a shape field or a motion (evaluated elsewhere — the Rust engine's `field_eval`, `motion_run`).
   *  The camera still frames the original mesh; the shading and the swell use the normals of the moved surface, as on the GPU. */
  moved?: Float32Array
  /** per-vertex rgb from a colour field (evaluated elsewhere), clamped to 0..1 and interpolated in place of the tint */
  colours?: Float32Array
  /** per-vertex light vectors from a light field (toward the light, length = intensity), interpolated; else the fixed light */
  lights?: Float32Array
}

/** RGBA8 pixels (row 0 at the top) of the mesh drawn at w × h. */
export function rasterize(pos: Float32Array, idx: Uint32Array, w: number, h: number, d: DrawSpec): Uint8Array {
  // a moved mesh is shaded with the normals of its moved surface (as the GPU recomputes them); the camera frames the original
  const nrm = meshNormals(d.moved ?? pos, idx), { center, radius } = meshFrame(pos)
  const M = meshMvp(d.yaw, d.pitch, center, radius, w / h)
  const L = [0.4, 0.6, 1], ll = Math.hypot(L[0]!, L[1]!, L[2]!), l = L.map(x => x / ll)
  const nv = pos.length / 3, sx = new Float64Array(nv), sy = new Float64Array(nv), sz = new Float64Array(nv), iw = new Float64Array(nv)
  const swell = d.swell * radius
  for (let v = 0; v < nv; v++) {
    const nx = nrm[v * 3]!, ny = nrm[v * 3 + 1]!, nz = nrm[v * 3 + 2]!, nl = Math.hypot(nx, ny, nz), k = nl > 0 ? 1 / nl : 0
    const P = d.moved ?? pos
    const x = center[0]! + (P[v * 3]! - center[0]!) * d.scale + nx * k * swell
    const y = center[1]! + (P[v * 3 + 1]! - center[1]!) * d.scale + ny * k * swell
    const z = center[2]! + (P[v * 3 + 2]! - center[2]!) * d.scale + nz * k * swell
    const cx = M[0]! * x + M[4]! * y + M[8]! * z + M[12]!, cyy = M[1]! * x + M[5]! * y + M[9]! * z + M[13]!
    const cz = M[2]! * x + M[6]! * y + M[10]! * z + M[14]!, cw = M[3]! * x + M[7]! * y + M[11]! * z + M[15]!
    iw[v] = 1 / cw
    sx[v] = (cx * iw[v]! * 0.5 + 0.5) * w; sy[v] = (1 - (cyy * iw[v]! * 0.5 + 0.5)) * h; sz[v] = cz * iw[v]!
  }
  const cl = (v: number) => Math.min(1, Math.max(0, v))
  const depth = new Float64Array(w * h).fill(1), px = new Uint8Array(w * h * 4)
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f]!, b = idx[f + 1]!, c = idx[f + 2]!
    const area = (sx[b]! - sx[a]!) * (sy[c]! - sy[a]!) - (sy[b]! - sy[a]!) * (sx[c]! - sx[a]!)
    if (area === 0) continue
    const x0 = Math.max(0, Math.floor(Math.min(sx[a]!, sx[b]!, sx[c]!))), x1 = Math.min(w - 1, Math.ceil(Math.max(sx[a]!, sx[b]!, sx[c]!)))
    const y0 = Math.max(0, Math.floor(Math.min(sy[a]!, sy[b]!, sy[c]!))), y1 = Math.min(h - 1, Math.ceil(Math.max(sy[a]!, sy[b]!, sy[c]!)))
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const X = x + 0.5, Y = y + 0.5
      const w0 = ((sx[b]! - X) * (sy[c]! - Y) - (sy[b]! - Y) * (sx[c]! - X)) / area
      const w1 = ((sx[c]! - X) * (sy[a]! - Y) - (sy[c]! - Y) * (sx[a]! - X)) / area
      const w2 = 1 - w0 - w1
      if (w0 < 0 || w1 < 0 || w2 < 0) continue
      const z = w0 * sz[a]! + w1 * sz[b]! + w2 * sz[c]!
      const o = y * w + x
      if (!(z < depth[o]!) || z < 0) continue
      depth[o] = z
      // perspective-correct interpolation of the (unnormalised) vertex normal, then the fragment shader
      const pa = w0 * iw[a]!, pb = w1 * iw[b]!, pc = w2 * iw[c]!, s = pa + pb + pc
      // Scalar interpolation preserves the operation order without allocating
      // arrays per visible pixel. The reference also renders long offline clips.
      const ai = a * 3, bi = b * 3, ci = c * 3
      const nx = (pa * nrm[ai]! + pb * nrm[bi]! + pc * nrm[ci]!) / s
      const ny = (pa * nrm[ai + 1]! + pb * nrm[bi + 1]! + pc * nrm[ci + 1]!) / s
      const nz = (pa * nrm[ai + 2]! + pb * nrm[bi + 2]! + pc * nrm[ci + 2]!) / s
      const nl = Math.hypot(nx, ny, nz) || 1
      const Lg = d.lights
      const lx = Lg ? (pa * Lg[ai]! + pb * Lg[bi]! + pc * Lg[ci]!) / s : l[0]!
      const ly = Lg ? (pa * Lg[ai + 1]! + pb * Lg[bi + 1]! + pc * Lg[ci + 1]!) / s : l[1]!
      const lz = Lg ? (pa * Lg[ai + 2]! + pb * Lg[bi + 2]! + pc * Lg[ci + 2]!) / s : l[2]!
      const dd = Math.abs((nx * lx + ny * ly + nz * lz) / nl)
      const C = d.colours
      for (let k = 0; k < 3; k++) {
        const base = C ? (pa * cl(C[a * 3 + k]!) + pb * cl(C[b * 3 + k]!) + pc * cl(C[c * 3 + k]!)) / s : d.tint[k]!
        px[o * 4 + k] = Math.round(cl(base * (0.25 + 0.75 * dd)) * 255)
      }
      px[o * 4 + 3] = 255
    }
  }
  return px
}

/** Coverage and colour differences between two RGBA8 images of the same size. */
export function comparePixels(a: Uint8Array, b: Uint8Array): { pixels: number; covered_a: number; covered_b: number; coverage_diff: number; colour_max: number; colour_mean: number; colour_over_2: number } {
  let ca = 0, cb = 0, cov = 0, mx = 0, sum = 0, n = 0, over = 0
  for (let i = 0; i < a.length; i += 4) {
    const ia = a[i + 3]! > 0, ib = b[i + 3]! > 0
    if (ia) ca++; if (ib) cb++
    if (ia !== ib) { cov++; continue }
    if (!ia) continue
    const d = Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!))
    mx = Math.max(mx, d); sum += d; n++; if (d > 2) over++
  }
  return { pixels: a.length / 4, covered_a: ca, covered_b: cb, coverage_diff: cov, colour_max: mx, colour_mean: n ? +(sum / n).toFixed(3) : 0, colour_over_2: over }
}

/** Hue 0..1 (wraps) → soft RGB tint for mesh views. */
export function hueTint(h: number): number[] {
  const x = ((h % 1) + 1) % 1, s = 0.45, l = 0.66
  const f = (n: number) => { const k = (n + x * 12) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  return [f(0), f(8), f(4)]
}
