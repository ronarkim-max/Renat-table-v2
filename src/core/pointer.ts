/**
 * Pointing at the work (V2-IMPL-78): the person's pointing hand (or the mouse) and the agent's point, as places on the
 * work's own form. Pure and deterministic; the studio (src/ui/studio.ts) gives the ray from its camera.
 *
 * - `OneEuro`: the 1€ filter (Casiez, Roussel & Vogel, CHI 2012) — still when the hand is still, quick when it moves.
 *   A pointing finger shakes by a few pixels at camera rate; a fixed low-pass either jitters or lags, this does neither.
 * - `Pointing`: from the hand channels (src/core/hand.ts `aim`, `ax`, `ay`) whether a hand points now and where on the
 *   screen (hysteresis: on above 0.55 held 80 ms, off under 0.35 or when the hand is lost; the most aiming hand wins,
 *   and the one pointing keeps it until it stops — two hands crossing do not swap the pointer between them).
 * - `rayHit`: the nearest triangle a ray meets (Möller–Trumbore), and `faceOfTri`: which face (a world's part is given
 *   in faces) that triangle is of.
 */

export class OneEuro {
  private x: number | null = null
  private dx = 0
  private t = 0
  private minCutoff: number
  private beta: number
  private dCutoff: number
  constructor(minCutoff = 1.0, beta = 0.02, dCutoff = 1.0) { this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff }
  private static alpha(cutoff: number, dt: number): number { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1) }
  reset(): void { this.x = null; this.dx = 0 }
  /** the filtered rate of change (per second) at the last sample */
  get velocity(): number { return this.dx }
  /** the filtered value at time `t` (seconds, increasing) */
  filter(v: number, t: number): number {
    if (this.x === null) { this.x = v; this.t = t; this.dx = 0; return v }
    const dt = Math.max(1e-4, t - this.t); this.t = t
    const d = (v - this.x) / dt
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (d - this.dx)
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx)
    this.x += OneEuro.alpha(cutoff, dt) * (v - this.x)
    return this.x
  }
}

export type PointNow = { on: boolean; side: 'l' | 'r' | null; x: number; y: number }

/**
 * Where a hand points on the screen: x 0..1 left→right, y 0..1 bottom→top, in the person's own view of themselves
 * (the camera image mirrored), so the screen is treated as the mirror they see — the place their fingertip covers.
 * minCutoff and beta are for positions in screen units (0..1) at camera rate.
 */
export class Pointing {
  private side: 'l' | 'r' | null = null
  private since: Record<'l' | 'r', number> = { l: -1, r: -1 }
  // tuned for a pointing tip in screen units at camera rate (V2-IMPL-86): (1.2, 1.5, 1) lagged a 1 Hz sweep by 0.053
  // of the screen; (1, 30, 3) lags it 0.031, and 0.018 carried forward over 60 ms, still within the raw jitter at rest
  private fx = new OneEuro(1.0, 30, 3)
  private fy = new OneEuro(1.0, 30, 3)
  /**
   * `lead` (s): how far behind the hand the result will be when it is seen — the model's latency plus the display's.
   * The point is carried forward by the filtered velocity over that time (at most 0.15 s: a guess further than that
   * overshoots more than it helps), so a moving fingertip is drawn where it is, not where it was.
   */
  frame(ch: Record<string, number>, t: number, lead = 0): PointNow {
    const aim = (s: 'l' | 'r') => (ch[`${s}.present`] ?? 0) > 0.5 ? ch[`${s}.aim`] ?? 0 : 0
    for (const s of ['l', 'r'] as const) { if (aim(s) > 0.55) { if (this.since[s] < 0) this.since[s] = t } else if (aim(s) < 0.35) this.since[s] = -1 }
    const ready = (s: 'l' | 'r') => this.since[s] >= 0 && t - this.since[s] >= 0.08
    if (this.side && this.since[this.side] < 0) this.side = null
    if (!this.side) {
      const c = (['l', 'r'] as const).filter(ready).sort((a, b) => aim(b) - aim(a))[0] ?? null
      if (c) { this.side = c; this.fx.reset(); this.fy.reset() }
    }
    if (!this.side) return { on: false, side: null, x: 0, y: 0 }
    const L = Math.min(0.15, Math.max(0, lead))
    const x = this.fx.filter(ch[`${this.side}.ax`] ?? 0, t), y = this.fy.filter(ch[`${this.side}.ay`] ?? 0, t)
    return { on: true, side: this.side, x: x + this.fx.velocity * L, y: y + this.fy.velocity * L }
  }
}

export type Hit = { t: number; tri: number; point: [number, number, number] }

/**
 * The nearest triangle that the ray origin + t·dir (t > 0) meets, in the mesh's own coordinates: positions xyz at
 * `stride` floats per vertex, triangles as index triples. null when it meets none. Both faces count (a pointed-at
 * thin shell is pointed at from either side).
 */
export function rayHit(origin: ArrayLike<number>, dir: ArrayLike<number>, pos: ArrayLike<number>, idx: ArrayLike<number>, stride = 3): Hit | null {
  const [ox, oy, oz] = [origin[0]!, origin[1]!, origin[2]!], [dx, dy, dz] = [dir[0]!, dir[1]!, dir[2]!]
  let best = Infinity, bt = -1
  for (let k = 0; k + 2 < idx.length; k += 3) {
    const a = idx[k]! * stride, b = idx[k + 1]! * stride, c = idx[k + 2]! * stride
    const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!
    const e1x = pos[b]! - ax, e1y = pos[b + 1]! - ay, e1z = pos[b + 2]! - az
    const e2x = pos[c]! - ax, e2y = pos[c + 1]! - ay, e2z = pos[c + 2]! - az
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
    const det = e1x * px + e1y * py + e1z * pz
    if (Math.abs(det) < 1e-12) continue
    const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az
    const u = (tx * px + ty * py + tz * pz) * inv
    if (u < 0 || u > 1) continue
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
    const v = (dx * qx + dy * qy + dz * qz) * inv
    if (v < 0 || u + v > 1) continue
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv
    if (t > 1e-9 && t < best) { best = t; bt = k / 3 }
  }
  return bt < 0 ? null : { t: best, tri: bt, point: [ox + best * dx, oy + best * dy, oz + best * dz] }
}

/** which face a triangle is of, given where each face's triangles start (`triStart[f]` in index entries, n+1 long) */
export function faceOfTri(triStart: ArrayLike<number>, tri: number): number {
  const at = tri * 3
  let lo = 0, hi = triStart.length - 2
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (triStart[mid]! <= at) lo = mid; else hi = mid - 1 }
  return lo
}
