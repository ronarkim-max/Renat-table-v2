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
import { ARCHIVED_KERNELS } from './primitives-archive/index.ts'

export interface RtNodePlan {
  id: string
  kernel: string
  params: Record<string, unknown>
  seed: number
  state: unknown | null
  domain: 'audio' | 'control'
  ins: string[]
  outs: string[]
  /** time-range overrides: per parameter, the sample indices (in this node's rate) where its value changes */
  breaks?: { param: string; at: number[]; values: number[] }[]
  /** parameters a running kernel takes as they are (update 'live', no time ranges): a change needs no new plan */
  live?: string[]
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

/**
 * The fields that make up each stateful kernel's running state: exactly what its snapshot()/restore()
 * carry (checked by test/realtime-continue.test.ts). Kept here, not on the kernels, so that the pinned
 * kernel sources do not change. Copied as plain values (typed arrays: same length only).
 */
export const STATE_FIELDS: Record<string, string[]> = {
  Oscillator: ['phase'], Noise: ['t', 'k'], Integrator: ['y'], Biquad: ['x1', 'x2', 'y1', 'y2'], Delay: ['w', 'buf'],
  Adsr: ['v', 'stage', 'gate'], Slew: ['y'], ToAudio: ['ai', 'cBase', 'last', 'before'], ToControl: ['k', 'ai', 'acc', 'peak', 'cnt', 'held'],
  Steps: ['idx', 'prev', 'prevR'], Chance: ['k', 'since', 'left', 'prev', 'val'],
}

export interface AdoptPlan {
  prev: RtGraph
  copies: { to: Record<string, any>; from: Record<string, any>; fields: string[] }[]
  rings: { to: Ring; from: Ring; delay: number }[]
  result: { nodes: number; rings: number }
}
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
  /**
   * Value changes from time-range overrides, as audio-sample positions on the timeline (sorted), each
   * with the kernel and the value to set. A position is where the block is split, so a control-rate
   * change lands exactly on its control sample (the block starting there holds it first).
   */
  private splits: { pos: number; k: RtKernel; param: string; value: number }[] = []
  private splitAt = 0 // index of the next split to apply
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
      const Ctor = KERNELS[p.kernel] ?? ARCHIVED_KERNELS[p.kernel]
      if (!Ctor) throw new Error(`no realtime kernel ${p.kernel}`)
      const k = new Ctor()
      const rate = p.domain === 'audio' ? plan.audio_hz : plan.control_hz
      const mb = p.domain === 'audio' ? maxBlock : ctlMax
      // converters need the rate of the other side: ToControl reads audio, ToAudio reads control
      const base = p.kernel.split('@')[0]
      k.init({ ...p.params }, p.seed, rate, mb, base === 'ToControl' ? plan.audio_hz : base === 'ToAudio' ? plan.control_hz : undefined)
      if (p.state) k.restore?.(p.state)
      this.n.push({ plan: p, k, outs: p.outs.map(() => new Float64Array(mb)), ins: p.ins.map(() => null), inN: p.ins.map(() => 0), feeds: [], produced: 0, consumesOtherDomain: p.kernel.split('@')[0] === 'ToControl' })
    }
    // time-range overrides → split positions (audio samples); control sample k is first in the block starting at floor(k·ar/cr)
    const ar = plan.audio_hz, cr = plan.control_hz
    for (const node of this.n) {
      for (const b of node.plan.breaks ?? []) {
        b.at.forEach((k, i) => {
          if (i === 0 && k === 0) return // the start value is already in params
          const pos = node.plan.domain === 'audio' ? k : Math.floor((k * ar) / cr)
          this.splits.push({ pos, k: node.k, param: b.param, value: b.values[i]! })
        })
      }
    }
    this.splits.sort((x, y) => x.pos - y.pos)
    this.rewindSplits() // start values (a region may cover t = 0)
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
   * keep the timeline position, the state of every kernel whose node id, kernel and domain are
   * unchanged, and the history of every delayed edge whose endpoints and delay are unchanged. New nodes
   * start fresh; removed ones are dropped. Returns how many node states and delay lines were carried.
   * Split in two so a swap can happen inside the audio callback without allocating: prepareAdopt()
   * (message handler: allocates the copy lists) and finishAdopt() (any time later: copies numbers only).
   */
  adopt(prev: RtGraph): { nodes: number; rings: number } {
    return this.finishAdopt(this.prepareAdopt(prev))
  }

  prepareAdopt(prev: RtGraph): AdoptPlan {
    const copies: AdoptPlan['copies'] = [], rings: AdoptPlan['rings'] = []
    for (const node of this.n) {
      const j = prev.index.get(node.plan.id)
      if (j === undefined) continue
      const old = prev.n[j]!
      if (old.plan.kernel !== node.plan.kernel || old.plan.domain !== node.plan.domain) continue
      const fields = STATE_FIELDS[node.plan.kernel] ?? STATE_FIELDS[node.plan.kernel.split('@')[0]!]
      if (fields) copies.push({ to: node.k as any, from: old.k as any, fields })
      node.feeds.forEach((f, k) => {
        if (!f.ring) return
        const ok = old.plan.ins.indexOf(node.plan.ins[k]!)
        const of = ok >= 0 ? old.feeds[ok] : undefined
        if (!of?.ring || of.delay !== f.delay || of.src < 0 || f.src < 0) return
        if (prev.n[of.src]!.plan.id !== this.n[f.src]!.plan.id || prev.n[of.src]!.plan.outs[of.srcPort] !== this.n[f.src]!.plan.outs[f.srcPort]) return
        rings.push({ to: f.ring, from: of.ring, delay: f.delay })
      })
    }
    return { prev, copies, rings, result: { nodes: copies.length, rings: rings.length } }
  }

  /** Allocation-free: copy the prepared state over at this moment. */
  finishAdopt(a: AdoptPlan): { nodes: number; rings: number } {
    const prev = a.prev
    this.t = prev.t
    if (this.plan.loop && this.t >= this.loopLen) this.t = 0
    if (this.splits.length) this.rewindSplits() // process() applies those already due at the new position
    for (let i = 0; i < a.copies.length; i++) {
      const c = a.copies[i]!
      for (let j = 0; j < c.fields.length; j++) {
        const f = c.fields[j]!, v = c.from[f]
        if (v instanceof Float64Array) { const d = c.to[f]; if (d instanceof Float64Array && d.length === v.length) d.set(v) }
        else c.to[f] = v
      }
    }
    for (let i = 0; i < a.rings.length; i++) {
      const { to, from, delay } = a.rings[i]!
      // copy the last `delay` samples in order, oldest first
      const L = from.buf.length, M = to.buf.length
      for (let k = 0; k < delay; k++) {
        let r = from.w - delay + k; r = ((r % L) + L) % L
        to.buf[(to.w - delay + k + M * 2) % M] = from.buf[r]!
      }
    }
    if (prev.tapBuf && !this.tapBuf) this.setTapBuffer(prev.tapBuf)
    else if (this.tapBuf) this.writeTapHeader()
    return a.result
  }

  /** Where to publish taps (a Float64Array over a SharedArrayBuffer in the worklet; any array in tests). */
  /** `header` false: attach now but write the history layout later (finishAdopt), while another graph still writes. */
  setTapBuffer(buf: Float64Array | null, header = true): void {
    const n = this.plan.taps?.length ?? 0
    this.tapBuf = buf && buf.length >= TAP_HEADER + n ? buf : null
    if (this.tapBuf && header) this.writeTapHeader()
    this.tapSrc = (this.plan.taps ?? []).map(tp => {
      if (tp.ext) {
        const e = this.plan.externals.find(x => x.node === tp.node && x.port === tp.port)
        return { node: -1, out: -1, ext: e ? Float64Array.from(e.data) : null, domain: tp.domain }
      }
      const i = this.index.get(tp.node)
      return { node: i ?? -1, out: i === undefined ? -1 : this.n[i]!.plan.outs.indexOf(tp.port), ext: null, domain: tp.domain }
    })
  }

  private writeTapHeader(): void {
    const tb = this.tapBuf!, n = this.plan.taps?.length ?? 0
    const B = TAP_HEADER + n, H = Math.max(0, Math.min(TAP_HISTORY, Math.floor((tb.length - B) / (2 + n))))
    // a new layout invalidates old history (another tap count): restart it
    if (tb[3] !== B || tb[2] !== H) { tb[2] = H; tb[3] = B }
  }

  /** Back to the start values of the time-range overrides (loop wrap, or a continued plan at t). */
  private rewindSplits(): void {
    this.splitAt = 0
    for (const node of this.n) for (const b of node.plan.breaks ?? []) node.k.set(b.param, b.values[0]!)
  }

  /** Loop length in audio samples. */
  get loopLen(): number { return Math.round(this.plan.duration_s * this.plan.audio_hz) }

  /** Timeline position in samples (for scheduling a plan swap at a boundary). */
  get position(): number { return this.t }

  // ---- edge watch: a plan swap at "the next rising edge of this gate" (e.g. a bar clock)
  private watchNode = -1
  private watchOut = -1
  private watchPrev = NaN
  /** set by process(): the watched output rose through 0.5 since watch() */
  edgeSeen = false
  watch(node: string, port: string): boolean {
    const i = this.index.get(node)
    const o = i === undefined ? -1 : this.n[i]!.plan.outs.indexOf(port)
    if (i === undefined || o < 0) return false
    this.watchNode = i; this.watchOut = o; this.watchPrev = NaN; this.edgeSeen = false
    return true
  }
  unwatch(): void { this.watchNode = -1; this.edgeSeen = false }
  /**
   * Where the first control sample not yet computed is due: a block starting here holds it first. From
   * now to here no control sample falls (0 when already there). An edge swap lands here, whatever the
   * callback size, so the swap point depends only on the work.
   */
  nextControlStart(): number {
    const ar = this.plan.audio_hz, cr = this.plan.control_hz
    const c = Math.ceil((this.t * cr) / ar - 1e-9)
    return Math.max(this.t, Math.floor((c * ar) / cr + 1e-9))
  }
  /** Audio frames from now through the audio of the next control sample, so a block holds one control sample (≥ 1). */
  controlChunk(): number {
    const ar = this.plan.audio_hz, cr = this.plan.control_hz
    const c = Math.ceil((this.t * cr) / ar - 1e-9)
    return Math.max(1, Math.floor(((c + 1) * ar) / cr + 1e-9) - this.t)
  }

  setParam(node: string, id: string, v: unknown): void {
    const i = this.index.get(node)
    if (i !== undefined) this.n[i]!.k.set(id, v)
  }

  get time_s(): number { return this.t / this.plan.audio_hz }

  /**
   * Render `frames` audio samples into the given channel buffers (Float32Array from the worklet).
   * `clock`: device time (AudioContext currentTime) at the start of this callback, for the tap history;
   * without it the timeline position stands in. `offset`: write from this index of the channel buffers
   * (the second half of a callback split at a scheduled plan swap).
   */
  process(out: Float32Array[], frames: number, clock?: number, offset = 0): void {
    const t0 = this.t
    for (const ch of out) ch.fill(0, offset, offset + frames)
    let done = 0
    while (done < frames) {
      // apply value changes that are due, and cut the block at the next one
      const sp = this.splits
      while (this.splitAt < sp.length && sp[this.splitAt]!.pos <= this.t) { const s = sp[this.splitAt++]!; s.k.set(s.param, s.value) }
      let m = Math.min(this.sub, frames - done)
      if (this.splitAt < sp.length) m = Math.min(m, sp[this.splitAt]!.pos - this.t)
      // a looping piece wraps exactly at its end: never run a block past it (the overshoot would be lost)
      if (this.plan.loop) m = Math.min(m, Math.max(1, this.loopLen - this.t))
      this.step(m)
      for (const o of this.plan.outputs) {
        const ch = out[o.channel]
        const node = this.n[this.index.get(o.node)!]
        if (!ch || !node) continue
        const buf = node.outs[node.plan.outs.indexOf(o.port)]!
        for (let i = 0; i < m; i++) ch[offset + done + i]! += buf[i]! * o.gain
      }
      done += m
      this.t += m
      if (this.plan.loop && this.t >= this.loopLen) { this.t = 0; this.rewindSplits() }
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
      if (this.watchNode >= 0 && node === this.n[this.watchNode]) {
        const o = node.outs[this.watchOut]!
        for (let i = 0; i < n; i++) { const v = o[i]!; if (v > 0.5 && this.watchPrev <= 0.5) this.edgeSeen = true; this.watchPrev = Number.isNaN(this.watchPrev) && v > 0.5 ? 1 : v }
      }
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
