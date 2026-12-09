/**
 * Realtime graph: runs native kernels block by block on the common timeline. Pure (no imports but the
 * kernels), so it runs in the AudioWorklet and — for verification — in Node. All buffers are allocated
 * in the constructor; process() allocates nothing, blocks on nothing and calls nothing outside.
 *
 * Domains: audio nodes run at the device rate; control nodes run at the work's control rate, their
 * samples falling on the shared timeline (a control sample k happens at k / control_hz). Delayed edges
 * read from ring buffers, so feedback loops close with the declared delay (sub-blocks are shortened to
 * the smallest delay so a delayed read never reaches samples not yet produced).
 * Nodes whose module is not realtime-capable (python workers, geometry) are fed in as pre-rendered
 * "external" buffers indexed by timeline position (LCE-01 §5: precompute/cache), never called live.
 */
import { KERNELS, type RtKernel } from './kernels.ts'

export interface RtNodePlan {
  id: string
  kernel: string
  params: Record<string, unknown>
  seed: number
  state: unknown | null
  domain: 'audio' | 'control'
  ins: string[]
  outs: string[]
}

export interface RtEdgePlan { from: string; fromPort: string; to: string; toPort: string; delay: number }

export interface RtPlan {
  audio_hz: number
  control_hz: number
  duration_s: number
  loop: boolean
  nodes: RtNodePlan[] // in zero-delay topological order
  edges: RtEdgePlan[]
  /** pre-rendered outputs of non-realtime nodes: node -> port -> samples in that node's domain */
  externals: { node: string; port: string; domain: 'audio' | 'control'; data: ArrayLike<number> }[]
  /** which audio signals reach the device (summed per channel) */
  outputs: { node: string; port: string; channel: number; gain: number }[]
  /**
   * Signals the workspace reads live (e.g. the inputs of a mesh_view): the source is a realtime node's
   * output, or a pre-rendered external. Published after every block into the tap buffer.
   */
  taps?: RtTap[]
}

export interface RtTap { view: string; input: string; node: string; port: string; domain: 'audio' | 'control'; ext?: boolean }

/**
 * Tap buffer layout (Float64, shareable):
 *   [0] sequence (callbacks written)   [1] timeline position (s) at the end of the latest callback
 *   [2] history length H                [3] history base offset B
 *   [TAP_HEADER + i] latest value of tap i
 *   [B + r·(2+n)] history record r = seq mod H: device clock time (AudioContext time, s) at the end of
 *     that callback, its timeline position, then the n tap values
 * The history lets a reader show the values for the moment the listener actually hears: the output lags
 * the audio thread by the device latency (~47 ms measured on the owner's PC), so drawing the newest
 * block puts the picture ahead of the sound.
 */
export const TAP_HEADER = 4
export const TAP_HISTORY = 128
/** Doubles needed for n taps with full history. */
export const tapBufferSize = (n: number) => TAP_HEADER + n + TAP_HISTORY * (2 + n)

/**
 * Tap values at device-clock time `at` (seconds, AudioContext time), linearly interpolated between the
 * two history records around it, or the nearest record at either end. Writes the values to `out` and
 * returns the timeline position at that moment (NaN if nothing was written yet). No interpolation
 * across a loop wrap or a jump of the timeline.
 */
export function tapsAt(buf: Float64Array, n: number, at: number, out: Float64Array): number {
  const seq = buf[0]!, H = buf[2]!, B = buf[3]!, stride = 2 + n
  if (!(seq > 0) || !(H > 0)) return NaN
  const count = Math.min(seq, H)
  let after = -1, before = -1
  for (let k = 0; k < count; k++) { // newest first
    const r = (seq - 1 - k) % H, t = buf[B + r * stride]!
    if (t >= at) after = r
    else { before = r; break }
  }
  const pick = (r: number) => { for (let i = 0; i < n; i++) out[i] = buf[B + r * stride + 2 + i]!; return buf[B + r * stride + 1]! }
  if (after < 0) return pick(before)
  if (before < 0) return pick(after)
  const ca = buf[B + after * stride]!, cb = buf[B + before * stride]!
  const la = buf[B + after * stride + 1]!, lb = buf[B + before * stride + 1]!
  if (!(ca > cb) || la < lb || la - lb > 2 * (ca - cb) + 1e-6) return pick(after)
  const f = (at - cb) / (ca - cb)
  for (let i = 0; i < n; i++) { const x = buf[B + before * stride + 2 + i]!, y = buf[B + after * stride + 2 + i]!; out[i] = x + (y - x) * f }
  return lb + (la - lb) * f
}

interface Ring { buf: Float64Array; w: number }
interface NodeRt {
  plan: RtNodePlan
  k: RtKernel
  outs: Float64Array[]
  ins: (Float64Array | null)[]
  inN: number[]
  /** for each input: [source, outIndex, delay, ring, scratch] */
  feeds: { src: number; srcPort: number; delay: number; ring: Ring | null; scratch: Float64Array; ext: Float64Array | null; extDomain: string }[]
  produced: number
  /** reads a faster domain than it runs at (to_control): process every block */
  consumesOtherDomain: boolean
}

export class RtGraph {
  readonly plan: RtPlan
  private n: NodeRt[] = []
  private index = new Map<string, number>()
  private sub: number
  private t = 0 // audio samples rendered
  private ctlTmp: Float64Array
  readonly maxBlock: number
  private tapBuf: Float64Array | null = null
  private tapSrc: { node: number; out: number; ext: Float64Array | null; domain: 'audio' | 'control' }[] = []

  constructor(plan: RtPlan, maxBlock = 128) {
    this.plan = plan
    this.maxBlock = maxBlock
    const minDelay = Math.min(maxBlock, ...plan.edges.filter(e => e.delay > 0).map(e => e.delay))
    this.sub = Math.max(1, minDelay)
    const ratio = plan.control_hz / plan.audio_hz
    const ctlMax = Math.ceil(maxBlock * ratio) + 2
    this.ctlTmp = new Float64Array(ctlMax)
    plan.nodes.forEach((p, i) => this.index.set(p.id, i))
    for (const p of plan.nodes) {
      const Ctor = KERNELS[p.kernel]
      if (!Ctor) throw new Error(`no realtime kernel ${p.kernel}`)
      const k = new Ctor()
      const rate = p.domain === 'audio' ? plan.audio_hz : plan.control_hz
      const mb = p.domain === 'audio' ? maxBlock : ctlMax
      k.init({ ...p.params }, p.seed, rate, mb, p.kernel === 'ToControl' ? plan.audio_hz : undefined)
      if (p.state) k.restore?.(p.state)
      this.n.push({ plan: p, k, outs: p.outs.map(() => new Float64Array(mb)), ins: p.ins.map(() => null), inN: p.ins.map(() => 0), feeds: [], produced: 0, consumesOtherDomain: p.kernel === 'ToControl' })
    }
    for (const node of this.n) {
      node.feeds = node.plan.ins.map(port => {
        const e = plan.edges.find(x => x.to === node.plan.id && x.toPort === port)
        const scratch = new Float64Array(Math.max(maxBlock, ctlMax))
        if (!e) return { src: -1, srcPort: -1, delay: 0, ring: null, scratch, ext: null, extDomain: '' }
        const ext = plan.externals.find(x => x.node === e.from && x.port === e.fromPort)
        if (ext) return { src: -1, srcPort: -1, delay: e.delay, ring: null, scratch, ext: Float64Array.from(ext.data), extDomain: ext.domain }
        const si = this.index.get(e.from)
        if (si === undefined) return { src: -1, srcPort: -1, delay: 0, ring: null, scratch, ext: null, extDomain: '' }
        const src = this.n[si]!
        const sp = src.plan.outs.indexOf(e.fromPort)
        const ring = e.delay > 0 ? { buf: new Float64Array(e.delay + Math.max(maxBlock, ctlMax) + 1), w: 0 } : null
        return { src: si, srcPort: sp, delay: e.delay, ring, scratch, ext: null, extDomain: '' }
      })
    }
  }

  /**
   * Continue from a running graph after the plan was rebuilt (a structural edit during playback):
   * keep the timeline position, the state of every kernel whose node id and kernel are unchanged, and
   * the history of every delayed edge whose endpoints and delay are unchanged. New nodes start fresh;
   * removed ones are dropped. Called from the worklet's message handler, never inside process().
   * Returns how many node states and delay lines were carried over.
   */
  adopt(prev: RtGraph): { nodes: number; rings: number } {
    let nodes = 0, rings = 0
    this.t = prev.t
    if (prev.tapBuf && !this.tapBuf) this.setTapBuffer(prev.tapBuf)
    if (this.plan.loop && this.t >= this.plan.duration_s * this.plan.audio_hz) this.t = 0
    for (const node of this.n) {
      const j = prev.index.get(node.plan.id)
      if (j === undefined) continue
      const old = prev.n[j]!
      if (old.plan.kernel !== node.plan.kernel || old.plan.domain !== node.plan.domain) continue
      const st = old.k.snapshot?.()
      if (st && node.k.restore) { node.k.restore(st); nodes++ }
      node.feeds.forEach((f, k) => {
        if (!f.ring) return
        const port = node.plan.ins[k]
        const ok = old.plan.ins.indexOf(port!)
        const of = ok >= 0 ? old.feeds[ok] : undefined
        if (!of?.ring || of.delay !== f.delay || of.src < 0 || f.src < 0) return
        if (prev.n[of.src]!.plan.id !== this.n[f.src]!.plan.id || prev.n[of.src]!.plan.outs[of.srcPort] !== this.n[f.src]!.plan.outs[f.srcPort]) return
        // copy the last `delay` samples in order, oldest first
        const L = of.ring.buf.length, M = f.ring.buf.length
        for (let i = 0; i < f.delay; i++) {
          let r = of.ring.w - f.delay + i; r = ((r % L) + L) % L
          f.ring.buf[(f.ring.w - f.delay + i + M * 2) % M] = of.ring.buf[r]!
        }
        rings++
      })
    }
    return { nodes, rings }
  }

  /** Where to publish taps (a Float64Array over a SharedArrayBuffer in the worklet; any array in tests). */
  setTapBuffer(buf: Float64Array | null): void {
    const n = this.plan.taps?.length ?? 0
    this.tapBuf = buf && buf.length >= TAP_HEADER + n ? buf : null
    if (this.tapBuf) {
      const B = TAP_HEADER + n, H = Math.min(TAP_HISTORY, Math.floor((this.tapBuf.length - B) / (2 + n)))
      // a new layout invalidates old history (another tap count): restart it
      if (this.tapBuf[3] !== B || this.tapBuf[2] !== Math.max(0, H)) { this.tapBuf[2] = Math.max(0, H); this.tapBuf[3] = B }
    }
    this.tapSrc = (this.plan.taps ?? []).map(tp => {
      if (tp.ext) {
        const e = this.plan.externals.find(x => x.node === tp.node && x.port === tp.port)
        return { node: -1, out: -1, ext: e ? Float64Array.from(e.data) : null, domain: tp.domain }
      }
      const i = this.index.get(tp.node)
      return { node: i ?? -1, out: i === undefined ? -1 : this.n[i]!.plan.outs.indexOf(tp.port), ext: null, domain: tp.domain }
    })
  }

  setParam(node: string, id: string, v: unknown): void {
    const i = this.index.get(node)
    if (i !== undefined) this.n[i]!.k.set(id, v)
  }

  get time_s(): number { return this.t / this.plan.audio_hz }

  /**
   * Render `frames` audio samples into the given channel buffers (Float32Array from the worklet).
   * `clock`: device time (AudioContext currentTime) at the start of this callback, for the tap history;
   * without it the timeline position stands in.
   */
  process(out: Float32Array[], frames: number, clock?: number): void {
    const t0 = this.t
    for (const ch of out) ch.fill(0, 0, frames)
    let done = 0
    while (done < frames) {
      const m = Math.min(this.sub, frames - done)
      this.step(m)
      for (const o of this.plan.outputs) {
        const ch = out[o.channel]
        const node = this.n[this.index.get(o.node)!]
        if (!ch || !node) continue
        const buf = node.outs[node.plan.outs.indexOf(o.port)]!
        for (let i = 0; i < m; i++) ch[done + i]! += buf[i]! * o.gain
      }
      done += m
      this.t += m
      if (this.plan.loop && this.t >= this.plan.duration_s * this.plan.audio_hz) this.t = 0
    }
    // one history record per callback (not per sub-block: a short feedback delay would shrink it)
    const tb = this.tapBuf
    if (tb) {
      const ar = this.plan.audio_hz, tEnd = this.t / ar, H = tb[2]!, n = this.tapSrc.length
      if (H > 0) {
        const at = tb[3]! + ((tb[0]! % H) * (2 + n))
        tb[at] = clock !== undefined ? clock + frames / ar : (t0 + frames) / ar
        tb[at + 1] = tEnd
        for (let i = 0; i < n; i++) tb[at + 2 + i] = tb[TAP_HEADER + i]!
      }
      tb[1] = tEnd
      tb[0] = tb[0]! + 1
    }
  }

  /** Advance the whole graph by m audio samples (and the matching control samples). */
  private step(m: number): void {
    const ar = this.plan.audio_hz, cr = this.plan.control_hz
    // control sample k belongs to the block holding time k/cr: indices ceil(t·cr/ar) .. ceil((t+m)·cr/ar)-1
    const cStart = Math.ceil((this.t * cr) / ar - 1e-9), cEnd = Math.ceil(((this.t + m) * cr) / ar - 1e-9)
    const counts = { audio: m, control: cEnd - cStart }
    for (const node of this.n) {
      const n = counts[node.plan.domain]
      for (let k = 0; k < node.feeds.length; k++) {
        const f = node.feeds[k]!
        if (f.ext) {
          const len = f.extDomain === 'audio' ? m : counts.control
          const start = f.extDomain === 'audio' ? this.t : cStart
          for (let i = 0; i < len; i++) { const j = start + i - f.delay; f.scratch[i] = j >= 0 && j < f.ext.length ? f.ext[j]! : 0 }
          node.ins[k] = f.scratch; node.inN[k] = len
          continue
        }
        if (f.src < 0) { node.ins[k] = null; node.inN[k] = 0; continue }
        const src = this.n[f.src]!
        const sn = counts[src.plan.domain]
        if (!f.ring) { node.ins[k] = src.outs[f.srcPort]!; node.inN[k] = sn; continue }
        // delayed: read sn samples written f.delay samples ago (the ring holds the producer's history)
        const L = f.ring.buf.length
        for (let i = 0; i < sn; i++) { let r = f.ring.w - f.delay + i; r = ((r % L) + L) % L; f.scratch[i] = f.ring.buf[r]! }
        node.ins[k] = f.scratch; node.inN[k] = sn
      }
      // a rate converter must see its input even in a block with no output sample of its own
      // (audio → control: a block can end before the next control sample), or that audio is lost
      if (n > 0 || node.consumesOtherDomain) node.k.process(node.ins, node.inN, node.outs, n)
    }
    // feed delayed rings after every node produced its block
    for (const node of this.n) {
      for (const f of node.feeds) {
        if (!f.ring) continue
        const src = this.n[f.src]!, sn = counts[src.plan.domain], o = src.outs[f.srcPort]!, L = f.ring.buf.length
        for (let i = 0; i < sn; i++) { f.ring.buf[f.ring.w] = o[i]!; f.ring.w = (f.ring.w + 1) % L }
      }
    }
    void this.ctlTmp
    const tb = this.tapBuf
    if (tb) {
      for (let i = 0; i < this.tapSrc.length; i++) {
        const tp = this.tapSrc[i]!
        if (tp.ext) {
          const j = tp.domain === 'audio' ? this.t + m - 1 : cEnd - 1
          if (j >= 0 && j < tp.ext.length) tb[TAP_HEADER + i] = tp.ext[j]!
        } else if (tp.node >= 0 && tp.out >= 0) {
          const c = counts[this.n[tp.node]!.plan.domain]
          if (c > 0) tb[TAP_HEADER + i] = this.n[tp.node]!.outs[tp.out]![c - 1]!
        }
      }
    }
  }
}
