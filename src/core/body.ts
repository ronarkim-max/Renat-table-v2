/**
 * The body as a signal (E1 of docs/EMBODIED_CO_CREATION.md, no model): from an ordinary camera's successive small
 * luminance frames, where movement is, how much, how spread, which way — control channels a work's laws read like any
 * other signal (a view's s1..s4, a parameter's modulation, a sound). Recorded as takes (source `body.<name>`) so a
 * performance plays back the same in a render and a film; marked live, the camera drives them while playing.
 *
 * Frame of reference (stated, not calibrated): the camera image, x 0..1 left→right **as the person sees themselves**
 * (mirrored), y 0..1 bottom→top. Not a position in the room: a single camera gives no depth or scale. Validity:
 * `presence` says how sure the movement is (0 still or lost, 1 clear); where it falls, where-channels hold their
 * last value instead of jumping (an occluded or vanished hand never throws the work to a corner).
 *
 * Pure and deterministic (same frames → same channels), allocation-free per frame after the first.
 */

/** the channels, in take order: name, unit, what it is */
export const BODY_CHANNELS = [
  ['presence', '1', 'how clearly something moves (0 still or lost … 1 clear)'],
  ['energy', '1', 'how much of the image moves this frame (mean absolute change)'],
  ['cx', '1', 'where the movement is, left → right as the person sees themselves (held while presence is low)'],
  ['cy', '1', 'where the movement is, bottom → top (held while presence is low)'],
  ['spread', '1', 'how wide the movement is around its centre (0 one spot … ~0.5 everywhere)'],
  ['dx', '1/s', 'which way it moves, left → right as the person sees it (image widths per second)'],
  ['dy', '1/s', 'which way it moves, bottom → top (image heights per second)'],
  ['light', '1', 'mean brightness of the image'],
] as const
export type BodyChannel = (typeof BODY_CHANNELS)[number][0]
export type BodySample = Record<BodyChannel, number>

/** a pixel moves when it changed by more than this (above sensor noise) */
const PIXEL = 0.06
/** this many moving pixels (of a 64×48 frame) is a clear movement: a hand's edge crossing a few pixels */
const CLEAR = 12

export class BodyTracker {
  private prev: Float32Array | null = null
  private hold = { cx: 0.5, cy: 0.5 }
  private lastC: { x: number; y: number } | null = null
  private lastT = 0
  private flow = { dx: 0, dy: 0 }
  private pres = 0
  readonly width: number
  readonly height: number
  constructor(width: number, height: number) { this.width = width; this.height = height }
  /**
   * One frame: luminance 0..1, row-major, top row first, as the camera gives it (not mirrored); `t` in seconds.
   */
  frame(y: Float32Array, t: number): BodySample {
    const W = this.width, H = this.height, p = this.prev
    let light = 0
    for (let i = 0; i < y.length; i++) light += y[i]!
    light /= y.length
    let energy = 0, mass = 0, moving = 0, sx = 0, sy = 0, sxx = 0, syy = 0
    if (p) {
      for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
        const i = r * W + c, d = Math.abs(y[i]! - p[i]!)
        energy += d
        if (d > PIXEL) {
          // mirrored x (as in a mirror: the person's right hand on the right), y up
          const u = 1 - (c + 0.5) / W, v = 1 - (r + 0.5) / H
          moving++; mass += d; sx += d * u; sy += d * v; sxx += d * u * u; syy += d * v * v
        }
      }
      energy /= y.length
    }
    // rises at once, falls over 0.2 s: a validity that does not flicker with a frame that happens to move few pixels
    const dt0 = this.prev && t > this.lastT ? Math.min(0.25, t - this.lastT) : 0
    const presence = (this.pres = Math.max(Math.min(1, moving / CLEAR), this.pres - dt0 / 0.2))
    if (!this.prev || this.prev.length !== y.length) this.prev = new Float32Array(y.length)
    this.prev.set(y)
    let cx = this.hold.cx, cy = this.hold.cy, spread = 0
    if (presence > 0.25 && mass > 0) {
      cx = sx / mass; cy = sy / mass
      spread = Math.sqrt(Math.max(0, sxx / mass - cx * cx + syy / mass - cy * cy))
      this.hold = { cx, cy }
    }
    // which way: the moving centre's velocity, smoothed (a frame's centre is noisy); none while lost
    const dt = t - this.lastT
    if (presence > 0.25 && this.lastC && dt > 0 && dt < 0.25) {
      const a = Math.min(1, dt / 0.08)
      this.flow.dx += a * ((cx - this.lastC.x) / dt - this.flow.dx)
      this.flow.dy += a * ((cy - this.lastC.y) / dt - this.flow.dy)
    } else if (presence <= 0.25) { this.flow.dx *= 0.5; this.flow.dy *= 0.5 }
    this.lastC = presence > 0.25 ? { x: cx, y: cy } : null
    this.lastT = t
    return { presence, energy, cx, cy, spread, dx: this.flow.dx, dy: this.flow.dy, light }
  }
}
