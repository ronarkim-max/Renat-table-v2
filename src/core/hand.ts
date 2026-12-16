/**
 * Hands as signals (E1 with a hand model): from MediaPipe Hand Landmarker's 21 landmarks per hand (Apache-2.0, run in
 * the workspace — src/ui/hands.ts), what a work can read of two hands: where each is, how big (near/far, relative),
 * its roll and which way the palm faces, how open, the pinch, each finger's curl, its speed, whether it points and where the index tip is; and the two together —
 * their span, tilt, twist. Not a list of commands: channels, read by laws and learned mappings like any signal.
 *
 * Frame of reference (stated, not calibrated): the camera image as the person sees themselves (mirrored), x 0..1
 * left→right, y 0..1 bottom→top; sizes in image heights; angles in turns (−0.5..0.5); speeds per second. A hand is
 * `l` or `r` as the person's own (assigned by position when two are seen: MediaPipe's handedness assumes a mirrored
 * image). Validity: `present` per hand (rises at once, fades over 0.2 s); while a hand is lost its where-channels
 * hold and its speed decays. Pure and deterministic (same landmarks → same channels).
 */

export type Landmark = { x: number; y: number; z: number }
/** one detected hand: 21 landmarks in image coordinates (x right, y down, 0..1, not mirrored) */
export type SeenHand = { landmarks: Landmark[]; score?: number }

const PER_HAND = ['present', 'x', 'y', 'size', 'roll', 'facing', 'open', 'pinch', 'thumb', 'index', 'middle', 'ring', 'pinky', 'vx', 'vy', 'speed', 'aim', 'ax', 'ay'] as const
const BOTH = ['span', 'tilt', 'twist', 'mx', 'my'] as const
/** every channel, in order: `l.<name>`, `r.<name>`, then the two hands together */
export const HAND_CHANNELS: string[] = [...PER_HAND.map(n => `l.${n}`), ...PER_HAND.map(n => `r.${n}`), ...BOTH]
export type HandSample = Record<string, number>

const FINGERS: [string, number, number, number][] = [['thumb', 2, 3, 4], ['index', 5, 6, 8], ['middle', 9, 10, 12], ['ring', 13, 14, 16], ['pinky', 17, 18, 20]]
const d2 = (a: Landmark, b: Landmark) => Math.hypot(a.x - b.x, a.y - b.y)
const turn = (a: number) => { let x = a / (2 * Math.PI); x -= Math.round(x); return x }

type HandState = { x: number; y: number; vx: number; vy: number; present: number; lastT: number; seen: boolean; roll: number; held: Record<string, number> }

export class HandTracker {
  private s: Record<'l' | 'r', HandState> = { l: this.fresh(0.3), r: this.fresh(0.7) }
  private lastT = -1
  private fresh(x: number): HandState { return { x, y: 0.5, vx: 0, vy: 0, present: 0, lastT: -1, seen: false, roll: 0, held: {} } }
  /** One frame of hands (`t` in seconds). At most two are used (the two most confident). */
  frame(hands: SeenHand[], t: number): HandSample {
    const dt = this.lastT >= 0 && t > this.lastT ? Math.min(0.25, t - this.lastT) : 0
    this.lastT = t
    const use = [...hands].filter(h => h.landmarks?.length === 21).sort((a, b) => (b.score ?? 1) - (a.score ?? 1)).slice(0, 2)
    // sides as the person's own: mirrored x; two hands — the one on their left is l; one hand — the nearer side's
    // last position decides (a hand that crosses the middle keeps its side while it is the only one)
    const mx = (h: SeenHand) => 1 - h.landmarks[9]!.x
    // two hands both seen a frame ago keep their sides by nearness to where each was going (hands that cross keep who they
    // are: by place alone they swapped as they passed); otherwise the one on the left is l
    const my = (h: SeenHand) => 1 - h.landmarks[9]!.y, SL = this.s.l, SR = this.s.r
    // (each where it would be now at its speed, and its shape: at the moment two hands pass, their places alone tie)
    const dist = (h: SeenHand, st: HandState) => Math.hypot(mx(h) - st.x - st.vx * dt, my(h) - st.y - st.vy * dt) + 0.05 * Math.abs(this.measure(h.landmarks)['open']! - (st.held['open'] ?? 0))
    const keep = use.length === 2 && SL.seen && SR.seen
    const side: ('l' | 'r')[] = use.length === 2 ? (keep ? (dist(use[0]!, SL) + dist(use[1]!, SR) <= dist(use[0]!, SR) + dist(use[1]!, SL) ? ['l', 'r'] : ['r', 'l']) : mx(use[0]!) < mx(use[1]!) ? ['l', 'r'] : ['r', 'l'])
      : use.length === 1 ? [Math.abs(mx(use[0]!) - this.s.l.x) <= Math.abs(mx(use[0]!) - this.s.r.x) ? 'l' : 'r'] : []
    const out: HandSample = {}
    for (const k of ['l', 'r'] as const) {
      const i = side.indexOf(k), st = this.s[k]
      const f = i >= 0 ? this.measure(use[i]!.landmarks) : null
      st.present = Math.max(f ? 1 : 0, st.present - dt / 0.2)
      if (f) {
        if (st.seen && dt > 0) {
          const a = Math.min(1, dt / 0.08)
          st.vx += a * ((f.x - st.x) / dt - st.vx); st.vy += a * ((f.y - st.y) / dt - st.vy)
        } else { st.vx = 0; st.vy = 0 }
        st.x = f.x; st.y = f.y; st.seen = true; st.held = f
      } else { st.seen = false; st.vx *= 0.5; st.vy *= 0.5 }
      for (const n of PER_HAND) out[`${k}.${n}`] = n === 'present' ? st.present : n === 'vx' ? st.vx : n === 'vy' ? st.vy : n === 'speed' ? Math.hypot(st.vx, st.vy) : st.held[n] ?? (n === 'x' ? st.x : n === 'y' ? st.y : 0)
    }
    // the two together (from what each hand holds: a lost hand keeps its last place)
    const L = this.s.l, R = this.s.r, both = Math.min(L.present, R.present) > 0
    out['span'] = both ? Math.hypot(R.x - L.x, R.y - L.y) : 0
    out['tilt'] = both ? turn(Math.atan2(R.y - L.y, R.x - L.x)) : 0
    out['twist'] = both ? turn(2 * Math.PI * ((out['r.roll'] ?? 0) - (out['l.roll'] ?? 0))) : 0
    out['mx'] = both ? (L.x + R.x) / 2 : L.present > R.present ? L.x : R.x
    out['my'] = both ? (L.y + R.y) / 2 : L.present > R.present ? L.y : R.y
    return out
  }
  /** one hand's own channels from its landmarks (mirrored, y up) */
  private measure(m: Landmark[]): Record<string, number> & { x: number; y: number } {
    const P = (i: number) => ({ x: 1 - m[i]!.x, y: 1 - m[i]!.y, z: -m[i]!.z })
    const w = P(0), i5 = P(5), i9 = P(9), i17 = P(17)
    const palm = Math.max(1e-4, d2(w, i9)) // wrist → middle knuckle: the hand's own scale
    const c = { x: (w.x + i5.x + i9.x + i17.x) / 4, y: (w.y + i5.y + i9.y + i17.y) / 4 }
    // roll: the knuckle line (index → pinky) against the image horizontal; facing: which side of the image plane
    // the palm's normal points to (+1 toward the camera … −1 away), from the knuckles and the wrist
    const roll = turn(Math.atan2(i17.y - i5.y, i17.x - i5.x))
    const ax = { x: i5.x - w.x, y: i5.y - w.y, z: i5.z - w.z }, bx = { x: i17.x - w.x, y: i17.y - w.y, z: i17.z - w.z }
    const nz = ax.x * bx.y - ax.y * bx.x, nn = Math.hypot(ax.y * bx.z - ax.z * bx.y, ax.z * bx.x - ax.x * bx.z, nz) || 1
    const r: Record<string, number> & { x: number; y: number } = { x: c.x, y: c.y, size: palm, roll, facing: nz / nn }
    let open = 0
    for (const [name, mcp, pip, tip] of FINGERS) {
      const len = d2(P(mcp), P(pip)) + d2(P(pip), P(tip)) || 1e-4
      // curl: 0 straight … 1 folded (the tip's distance from its knuckle, against the finger's length)
      r[name] = Math.min(1, Math.max(0, 1 - d2(P(mcp), P(tip)) / len))
      if (name !== 'thumb') open += d2(w, P(tip)) / palm
    }
    r['open'] = Math.min(1, Math.max(0, (open / 4 - 0.9) / 1.1))
    r['pinch'] = d2(P(4), P(8)) / palm
    // pointing (V2-IMPL-78): the index straight while middle, ring and little finger are folded (the least folded of
    // the three decides: a V or an open hand is not pointing); ax, ay where the index tip is
    const cl = (v: number) => Math.min(1, Math.max(0, v))
    r['aim'] = cl(1 - r['index']! / 0.25) * cl(Math.min(r['middle']!, r['ring']!, r['pinky']!) / 0.3)
    const tip = P(8); r['ax'] = tip.x; r['ay'] = tip.y
    return r
  }
}
