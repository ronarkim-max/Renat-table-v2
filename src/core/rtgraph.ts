/**
 * Realtime graph: runs native kernels block by block on the common timeline. Pure (no imports but the
 * kernels), so it runs in the AudioWorklet and — for verification — in Node. All buffers are allocated
 * in the constructor; process() allocates nothing, blocks on nothing and calls nothing outside.
 *
 * Domains: audio nodes run at the device rate; control nodes run at the work's control rate, their
 * samples falling on the shared timeline (a control sample k happens at k / control_hz). Delayed edges
 * read from ring buffers, so feedback loops close with the declared delay. A delayed read must never reach
 * samples not yet produced: a loop closed by a delay shorter than the block runs alone in sub-blocks of
 * that delay (a cluster, all audio rate); a delayed connection outside any loop runs its producer first
 * and reads the producer's current block; only a loop that cannot be clustered (control-rate nodes)
 * still shortens the whole graph's block (planSchedule).
 * Nodes whose module is not realtime-capable (python workers, geometry) are fed in as pre-rendered
 * "external" buffers indexed by timeline position (LCE-01 §5: precompute/cache), never called live.
 */
import { FAUST, KERNELS, type FaustCompiled, type RtKernel } from './kernels.ts'
import { ARCHIVED_KERNELS } from './primitives-archive/index.ts'
import { restorable } from './contract.ts'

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
  /** compiled Faust programs the plan's `faust` nodes run (by faustKey of their code): the AudioWorklet has no compiler */
  faust?: Record<string, { bytes: number[]; meta: FaustCompiled['meta'] }>
  /**
   * What will not sound and why (2026-12-12 audit: a failure must not pass as silence): a node whose module is
   * missing, a Faust program that does not compile, an input fed by a part whose batch render failed or gave
   * nothing. The graph still plays the rest; the host and the workspace show these.
   */
  problems?: { node: string; message: string }[]
  /**
   * Signals the workspace reads live (e.g. the inputs of a mesh_view): the source is a realtime node's
   * output, or a pre-rendered external. Published after every block into the tap buffer.
   */
  taps?: RtTap[]
  /** externals that a live input replaces while one is given (a take marked live: the audience, the room) */
  live_inputs?: ({ node: string; port: string } & LiveSpec)[]
  /** motions a live take moves: stepped on the host while the live input is on (src/core/rtplan.ts) */
  live_motion?: { node: string; hz: number; outs: string[] }[]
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
/** Where a value changes over the timeline, in audio samples (contract.ts paramBreaks). */
export interface Steps { at: number[]; values: number[] }
/**
 * A take marked live: its gain, and where its time ranges change the gain or switch the live input off and on
 * (`sched`, audio samples of the timeline). Without them the take's base values hold.
 */
export interface LiveSpec { gain: number; sched?: { gain?: Steps; on?: Steps } }
function stepAt(b: Steps, q: number): number {
  let lo = 0, hi = b.at.length - 1
  if (hi < 0 || q < b.at[0]!) return b.values[0] ?? 0
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (b.at[mid]! <= q) lo = mid; else hi = mid - 1 }
  return b.values[lo]!
}
/** The live input's gain at timeline sample q, or -1 where the take plays its recording there. */
function liveGainAt(l: LiveSpec, q: number): number {
  const s = l.sched
  if (!s) return l.gain
  if (s.on && stepAt(s.on, q) < 0.5) return -1
  return s.gain ? stepAt(s.gain, q) : l.gain
}
/**
 * A motion's output computed live on the host (plan.live_motion) while the live input is on: control samples by
 * their absolute index, kept in a ring. Collisions are 0 where none has come; the centre holds the rendered one.
 */
/** `sensor`: a control take marked live (a body channel, take 0.1.3): plays what the workspace sends while it comes,
 * its recording elsewhere, whether or not the microphone is on */
interface LiveExt { buf: Float64Array; from: number; to: number; hold: boolean; sensor?: boolean }
const LIVE_EXT = 4096

/**
 * The fields that make up each stateful kernel's running state: exactly what its snapshot()/restore()
 * carry (checked by test/realtime-continue.test.ts). Kept here, not on the kernels, so that the pinned
 * kernel sources do not change. Copied as plain values (typed arrays: same length only).
 */
export const STATE_FIELDS: Record<string, string[]> = {
  Oscillator: ['phase'], Noise: ['t', 'k'], Integrator: ['y'], Biquad: ['x1', 'x2', 'y1', 'y2'], Delay: ['w', 'buf'],
  Adsr: ['v', 'stage', 'gate'], Slew: ['y'], ToAudio: ['ai', 'cBase', 'last', 'before'], ToControl: ['k', 'ai', 'acc', 'peak', 'cnt', 'held'],
  Steps: ['idx', 'prev', 'prevR'], Faust: ['t', 'cBase', 'cLast', 'dsp'], Chance: ['k', 'since', 'left', 'prev', 'val'], Place: ['w', 'buf', 'dh', 'qh', 'sx', 'sy', 'sz', 'ux', 'uy', 'uz', 'primed', 'hl', 'hr', 'pn', 'fb', 'fw'],
  Law: ['r', 'k'],
}

/**
 * A position that belongs to a buffer: carried over only with that buffer (same length). A plan whose delay
 * line or room changed size keeps the new kernel's own start position instead of an index past its end.
 */
export const STATE_PAIRS: Record<string, [string, string][]> = { Delay: [['w', 'buf']], Place: [['w', 'buf'], ['fw', 'fb']] }

/** RtGraph.exportState(): plain values, so it can cross threads (postMessage). */
export interface GraphState {
  plan_nodes: number
  t: number
  kernels: { node: number; id: string; v: Record<string, unknown> }[]
  rings: { node: number; feed: number; buf: Float64Array; w: number }[]
}

export interface AdoptPlan {
  prev: RtGraph
  copies: { to: Record<string, any>; from: Record<string, any>; fields: string[]; pairs?: [string, string][] }[]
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
  feeds: { src: number; srcPort: number; delay: number; ring: Ring | null; scratch: Float64Array; ext: Float64Array | null; extDomain: string; live?: LiveSpec; hist?: Ring; histOf?: string; lx?: LiveExt; internal?: boolean; ahead?: boolean }[]
  produced: number
  /** reads a faster domain than it runs at (to_control): process every block */
  consumesOtherDomain: boolean
}

export class RtGraph {
  readonly plan: RtPlan
  /** the plan's problems and the kernels that could not start (what will be silent, and why) */
  readonly problems: { node: string; message: string }[] = []
  private n: NodeRt[] = []
  private index = new Map<string, number>()
  private sub: number
  /**
   * Processing order: a node index (≥ 0), or −(c+1) for loop cluster c. A cluster is a feedback loop
   * (strongly connected nodes) closed by a delay shorter than the block: only its own nodes run in
   * sub-blocks of that delay; the rest of the graph keeps whole blocks (a 1-sample loop used to shrink
   * every node's block to 1 sample). Loops that cannot be clustered (control-rate nodes, mixed-rate
   * inputs) fall back to shrinking the whole graph, as before.
   */
  private order: number[] = []
  private clusters: { nodes: number[]; d: number; outSets: Float64Array[][][]; inViews: Float64Array[][][] }[] = []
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
  private tapSrc: { node: number; out: number; ext: Float64Array | null; domain: 'audio' | 'control'; live?: LiveSpec; sx?: LiveExt }[] = []

  constructor(plan: RtPlan, maxBlock = 128) {
    this.plan = plan
    this.maxBlock = maxBlock
    this.sub = maxBlock // decided after the feeds are known (planSchedule)
    this.monBuf = new Float64Array(maxBlock); this.monFromBuf = new Float64Array(maxBlock)
    for (const x of plan.externals) if (x.domain === 'audio') {
      const d = Float64Array.from(x.data), l = plan.live_inputs?.find(v => v.node === x.node && v.port === x.port)
      this.extAudio.set(`${x.node}\u0000${x.port}`, d)
      if (l) this.extLive.set(d, l)
    }
    const ratio = plan.control_hz / plan.audio_hz
    const ctlMax = Math.ceil(maxBlock * ratio) + 2
    this.ctlTmp = new Float64Array(ctlMax)
    plan.nodes.forEach((p, i) => this.index.set(p.id, i))
    this.problems.push(...(plan.problems ?? []))
    for (const [key, f] of Object.entries(plan.faust ?? {})) if (!FAUST.has(key)) FAUST.set(key, { bytes: Uint8Array.from(f.bytes), meta: f.meta })
    for (const p of plan.nodes) {
      const Ctor = KERNELS[p.kernel] ?? ARCHIVED_KERNELS[p.kernel]
      if (!Ctor) throw new Error(`no realtime kernel ${p.kernel}`)
      const k = new Ctor()
      const rate = p.domain === 'audio' ? plan.audio_hz : plan.control_hz
      const mb = p.domain === 'audio' ? maxBlock : ctlMax
      // converters need the rate of the other side: ToControl reads audio, ToAudio reads control
      const base = p.kernel.split('@')[0]
      k.init({ ...p.params }, p.seed, rate, mb, base === 'ToControl' ? plan.audio_hz : base === 'ToAudio' || base === 'Faust' ? plan.control_hz : undefined)
      // a kernel that could not start (a Faust program that does not instantiate) is silent: say so
      const ke = (k as { error?: () => string }).error?.()
      if (ke && !this.problems.some(x => x.node === p.id)) this.problems.push({ node: p.id, message: ke })
      // a captured state whose positions are outside its buffers is not taken (as the batch engine and Rust)
      if (p.state && restorable(p.state)) k.restore?.(p.state)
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
        if (ext) {
          const live = ext.domain === 'audio' ? plan.live_inputs?.find(l => l.node === ext.node && l.port === ext.port) : undefined
          // a live take behind a delayed edge keeps what it played (live or recording) so the delay holds for the live input too
          const hist = live && e.delay > 0 ? { buf: new Float64Array(e.delay + Math.max(maxBlock, ctlMax) + 1), w: 0 } : undefined
          const sensor = ext.domain === 'control' && !!plan.live_inputs?.some(l => l.node === ext.node && l.port === ext.port)
          const lx = ext.domain === 'control' && (sensor || plan.live_motion?.some(l => l.node === ext.node && l.outs.includes(ext.port))) ? this.liveExtOf(ext.node, ext.port, sensor) : undefined
          return { src: -1, srcPort: -1, delay: e.delay, ring: null, scratch, ext: Float64Array.from(ext.data), extDomain: ext.domain, ...(live ? { live: { gain: live.gain, ...(live.sched ? { sched: live.sched } : {}) } } : {}), ...(hist ? { hist, histOf: `${ext.node}\u0000${ext.port}` } : {}), ...(lx ? { lx } : {}) }
        }
        const si = this.index.get(e.from)
        if (si === undefined) {
          // a source neither running here nor rendered: this input is silent; say so (once per source), as Rust
          if (!this.problems.some(x => x.node === e.from)) this.problems.push({ node: e.from, message: `${e.from} gives nothing here (so ${e.to}.${e.toPort} hears nothing)` })
          return { src: -1, srcPort: -1, delay: 0, ring: null, scratch, ext: null, extDomain: '' }
        }
        const src = this.n[si]!
        const sp = src.plan.outs.indexOf(e.fromPort)
        if (sp < 0) throw new Error(`${e.from} has no output ${e.fromPort} (edge to ${e.to}.${e.toPort})`)
        const ring = e.delay > 0 ? { buf: new Float64Array(e.delay + Math.max(maxBlock, ctlMax) + 1), w: 0 } : null
        return { src: si, srcPort: sp, delay: e.delay, ring, scratch, ext: null, extDomain: '' }
      })
    }
    this.planSchedule()
  }

  private mon: Float64Array | null = null
  /** listening to a pre-rendered audio output (a recorded take, a batch node): its data, copied into `monBuf` per block */
  private monExt: Float64Array | null = null
  private monBuf: Float64Array = new Float64Array(0)
  /** while fading away from a pre-rendered output: its data, read into its own buffer */
  private monFromExt: Float64Array | null = null
  private monFromBuf: Float64Array = new Float64Array(0)
  private extAudio = new Map<string, Float64Array>()
  /** the live input's gain for an external a live input replaces (listening to a live take hears the live input) */
  private extLive = new Map<Float64Array, LiveSpec>()
  private monLive: LiveSpec | undefined
  private monFromLive: LiveSpec | undefined
  /**
   * Listen to one audio-rate output instead of the work's speakers (both channels, unity gain), or back
   * to the speakers with null. A monitoring choice of the person at the device: the work is not changed.
   * Returns false (and changes nothing) if that output is not an audio-rate output of a node running here.
   */
  /** samples of cross-fade when switching what is heard (0: a hard switch) */
  monitorFade = 0
  private monFrom: Float64Array | null = null
  private monLeft = 0
  private monTotal = 1
  monitor(node: string | null, port?: string): boolean {
    let next: Float64Array | null = null, ext: Float64Array | null = null
    if (node !== null) {
      const i = this.index.get(node), n = i === undefined ? undefined : this.n[i]
      if (!n) {
        // not running here: a pre-rendered audio output (the first one of that node when no port is named)
        const key = port !== undefined ? `${node}\u0000${port}` : [...this.extAudio.keys()].find(k => k.startsWith(`${node}\u0000`))
        ext = key ? this.extAudio.get(key) ?? null : null
        if (!ext) return false
        next = this.monBuf
      } else {
        const k = port === undefined ? 0 : n.plan.outs.indexOf(port)
        if (k < 0 || k >= n.outs.length || n.plan.domain !== 'audio') return false
        next = n.outs[k]!
      }
    }
    if ((next !== this.mon || ext !== this.monExt) && this.monitorFade > 0 && this.t > 0) {
      // fading from a pre-rendered output: keep reading it (into its own buffer) while it fades
      if (this.mon === this.monBuf && this.monExt) { this.monFromExt = this.monExt; this.monFromLive = this.monLive; this.monFrom = this.monFromBuf } else { this.monFromExt = null; this.monFrom = this.mon }
      this.monLeft = this.monTotal = this.monitorFade
    }
    this.monExt = ext
    this.monLive = ext ? this.extLive.get(ext) : undefined
    this.mon = next
    return true
  }
  get monitoring(): boolean { return this.mon !== null }

  /** How the graph is scheduled: the whole graph's block limit and each loop cluster's sub-block. */
  schedule(): { sub: number; clusters: { nodes: string[]; d: number }[] } {
    return { sub: this.sub, clusters: this.clusters.map(c => ({ nodes: c.nodes.map(i => this.n[i]!.plan.id), d: c.d })) }
  }

  /** Find feedback loops closed by short delays, decide which run as clusters, and the processing order. */
  private planSchedule(): void {
    const N = this.n.length, maxBlock = this.maxBlock
    // strongly connected components over every internal connection (delayed or not), iterative Tarjan
    const succ: number[][] = Array.from({ length: N }, () => [])
    this.n.forEach((node, i) => node.feeds.forEach(f => { if (f.src >= 0) succ[f.src]!.push(i) }))
    const comp = new Array<number>(N).fill(-1), low = new Array<number>(N).fill(0), num = new Array<number>(N).fill(-1)
    const stack: number[] = [], on = new Array<boolean>(N).fill(false)
    let counter = 0, nc = 0
    for (let r = 0; r < N; r++) {
      if (num[r]! >= 0) continue
      const work: [number, number][] = [[r, 0]]
      num[r] = low[r] = counter++; stack.push(r); on[r] = true
      while (work.length) {
        const top = work[work.length - 1]!, v = top[0]
        if (top[1] < succ[v]!.length) {
          const w = succ[v]![top[1]++]!
          if (num[w]! < 0) { num[w] = low[w] = counter++; stack.push(w); on[w] = true; work.push([w, 0]) }
          else if (on[w]) low[v] = Math.min(low[v]!, num[w]!)
        } else {
          work.pop()
          if (work.length) { const u = work[work.length - 1]![0]; low[u] = Math.min(low[u]!, low[v]!) }
          if (low[v] === num[v]) { let w: number; do { w = stack.pop()!; on[w] = false; comp[w] = nc } while (w !== v); nc++ }
        }
      }
    }
    // short delayed connections: inside a loop → that loop's sub-block; otherwise → the whole graph's
    // a delay counts in its producer's samples: d control samples allow ⌊d·audio/control⌋ audio samples per
    // block (a block of m audio samples holds at most ⌈m·control/audio⌉ control samples, which must be ≤ d)
    const ar = this.plan.audio_hz, cr = this.plan.control_hz
    const inAudio = (f: NodeRt['feeds'][number]) => this.n[f.src]!.plan.domain === 'audio' ? f.delay : Math.floor((f.delay * ar) / cr)
    let globalShort = maxBlock
    const loopD = new Map<number, number>()
    this.n.forEach((node, i) => node.feeds.forEach(f => {
      if (f.src < 0 || f.delay <= 0) return
      const d = inAudio(f)
      if (d >= maxBlock) { if (comp[f.src] !== comp[i]) f.ahead = true; return }
      if (comp[f.src] === comp[i]) loopD.set(comp[i]!, Math.min(loopD.get(comp[i]!) ?? maxBlock, d))
      // not in a loop: run the producer first and read its current block for the part younger than the delay
      else f.ahead = true
    }))
    const members = new Map<number, number[]>()
    for (let i = 0; i < N; i++) if (loopD.has(comp[i]!)) { const m = members.get(comp[i]!) ?? []; m.push(i); members.set(comp[i]!, m) }
    const eligible = (nodes: number[]) => nodes.every(i => {
      const node = this.n[i]!
      if (node.plan.domain !== 'audio' || node.consumesOtherDomain) return false
      return node.feeds.every(f => f.ext ? f.extDomain === 'audio' : f.src < 0 || this.n[f.src]!.plan.domain === 'audio')
    })
    const cand: { c: number; nodes: number[]; d: number }[] = []
    for (const [c, d] of loopD) { const nodes = members.get(c)!; if (eligible(nodes)) cand.push({ c, nodes, d }); else globalShort = Math.min(globalShort, d) }
    this.sub = Math.max(1, globalShort)
    // a loop whose delay is not shorter than the whole graph's block needs nothing special
    const chosen = cand.filter(x => x.d < this.sub)
    const unitOf = new Array<number>(N).fill(0) // −(k+1) for cluster k, else 0
    chosen.forEach((x, k) => {
      const set = new Set(x.nodes)
      for (const i of x.nodes) {
        unitOf[i] = -(k + 1)
        for (const f of this.n[i]!.feeds) if (f.src >= 0 && f.ring && set.has(f.src)) f.internal = true
      }
      const K = Math.ceil(maxBlock / x.d)
      const view = (b: Float64Array) => Array.from({ length: K }, (_, j) => b.subarray(j * x.d))
      const outViews = x.nodes.map(i => this.n[i]!.outs.map(view)) // [member][port][sub-block]
      const outSets = outViews.map(ports => Array.from({ length: K }, (_, j) => ports.map(v => v[j]!))) // [member][sub-block][port]
      const inViews = x.nodes.map(i => this.n[i]!.feeds.map(f => {
        if (f.internal) return [] // read from the ring per sub-block
        if (f.src >= 0 && set.has(f.src)) return outViews[x.nodes.indexOf(f.src)]![f.srcPort]! // same sub-block of a loop member
        if (f.src >= 0 && !f.ring) return view(this.n[f.src]!.outs[f.srcPort]!)
        if (f.src < 0 && !f.ext) return []
        return view(f.scratch) // ring or external data: read for the whole block first
      }))
      this.clusters.push({ nodes: x.nodes, d: x.d, outSets, inViews })
    })
    // order: units (single nodes or clusters) by zero-delay dependencies, ties by the plan's order
    const unitKey = (i: number) => unitOf[i]! < 0 ? unitOf[i]! : i
    const units = new Map<number, number[]>()
    for (let i = 0; i < N; i++) { const k = unitKey(i); const m = units.get(k) ?? []; m.push(i); units.set(k, m) }
    const deps = new Map<number, Set<number>>()
    for (const [k, nodes] of units) {
      const d = new Set<number>()
      for (const i of nodes) for (const f of this.n[i]!.feeds) if (f.src >= 0 && (!f.ring || f.ahead)) { const u = unitKey(f.src); if (u !== k) d.add(u) }
      deps.set(k, d)
    }
    const done = new Set<number>(), keys = [...units.keys()].sort((a, b) => Math.min(...units.get(a)!) - Math.min(...units.get(b)!))
    while (this.order.length < units.size) {
      const k = keys.find(u => !done.has(u) && [...deps.get(u)!].every(x => done.has(x)))
      if (k === undefined) throw new Error('realtime plan: zero-delay cycle')
      done.add(k); this.order.push(k)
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
      if (fields) copies.push({ to: node.k as any, from: old.k as any, fields, pairs: STATE_PAIRS[node.plan.kernel.split('@')[0]!] })
      node.feeds.forEach((f, k) => {
        if (f.hist) {
          // a live take behind a delayed edge: what it played carries over (else silence for the delay)
          const ok = old.plan.ins.indexOf(node.plan.ins[k]!), of = ok >= 0 ? old.feeds[ok] : undefined
          if (of?.hist && of.histOf === f.histOf && of.delay === f.delay) rings.push({ to: f.hist, from: of.hist, delay: f.delay })
          return
        }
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
        const pair = c.pairs?.find(x => x[0] === f)
        if (pair && c.from[pair[1]]?.length !== c.to[pair[1]]?.length) continue // its buffer changed size: keep our own position
        if (v instanceof Float64Array) { const d = c.to[f]; if (d instanceof Float64Array && d.length === v.length) d.set(v) }
        // a program's memory (faust): bytes into the new kernel's own memory, same size = same program
        else if (v instanceof Uint8Array) { const d = c.to[f]; if (d instanceof Uint8Array && d.length === v.length) d.set(v) }
        // a plain array (place's head filters, tail positions): copied into the new kernel's own, never shared
        // (shared, the old graph and the new one would write the same memory); no allocation on the audio thread
        else if (Array.isArray(v)) { const d = c.to[f]; if (Array.isArray(d) && d.length === v.length) for (let k = 0; k < v.length; k++) d[k] = v[k] }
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

  /**
   * The whole running state as plain values (structured-cloneable): timeline position, every stateful
   * kernel's STATE_FIELDS, every delay ring. A fresh graph of the same plan that imports it continues
   * exactly as this one would (test/seek-state.test.ts). Lets a seek run on another thread at full
   * speed and hand the audio thread only the result.
   */
  exportState(): GraphState {
    const kernels: GraphState['kernels'] = [], rings: GraphState['rings'] = []
    this.n.forEach((node, i) => {
      const fields = STATE_FIELDS[node.plan.kernel] ?? STATE_FIELDS[node.plan.kernel.split('@')[0]!]
      if (fields) {
        const v: Record<string, unknown> = {}
        for (const f of fields) { const x = (node.k as any)[f]; v[f] = x instanceof Float64Array || x instanceof Uint8Array ? x.slice() : Array.isArray(x) ? x.slice() : x }
        kernels.push({ node: i, id: node.plan.id, v })
      }
      node.feeds.forEach((f, k) => { if (f.ring) rings.push({ node: i, feed: k, buf: f.ring.buf.slice(), w: f.ring.w }) })
    })
    return { plan_nodes: this.n.length, t: this.t, kernels, rings }
  }
  /** Take over an exported state (same plan). Message handler only: no allocation beyond the copies here. */
  importState(s: GraphState): boolean {
    if (s.plan_nodes !== this.n.length) return false
    for (const k of s.kernels) if (this.n[k.node]?.plan.id !== k.id) return false
    for (const r of s.rings) { const ring = this.n[r.node]?.feeds[r.feed]?.ring; if (!ring || ring.buf.length !== r.buf.length) return false }
    this.t = s.t
    if (this.splits.length) this.rewindSplits()
    for (const k of s.kernels) {
      const to = this.n[k.node]!.k as any
      for (const f in k.v) { const v = k.v[f]; if (to[f] instanceof Uint8Array) { const d = to[f] as Uint8Array; if ((v instanceof Uint8Array || Array.isArray(v)) && d.length === v.length) d.set(v as ArrayLike<number>); continue } if (v instanceof Float64Array) { const d = to[f]; if (d instanceof Float64Array && d.length === v.length) d.set(v); else to[f] = v.slice() } else to[f] = Array.isArray(v) ? v.slice() : v }
    }
    for (const r of s.rings) { const ring = this.n[r.node]!.feeds[r.feed]!.ring!; ring.buf.set(r.buf); ring.w = r.w }
    // the tap header is left alone: the graph still playing writes the live view until the takeover (resumeTaps)
    return true
  }

  /** While true the graph writes no taps (it runs silently ahead of the one playing: seeking). */
  tapsPaused = false
  /** Start publishing into the attached tap buffer now (allocation-free). */
  resumeTaps(): void { this.tapsPaused = false; if (this.tapBuf) this.writeTapHeader() }

  /** Where to publish taps (a Float64Array over a SharedArrayBuffer in the worklet; any array in tests). */
  /** `header` false: attach now but write the history layout later (finishAdopt), while another graph still writes. */
  setTapBuffer(buf: Float64Array | null, header = true): void {
    const n = this.plan.taps?.length ?? 0
    this.tapBuf = buf && buf.length >= TAP_HEADER + n ? buf : null
    if (this.tapBuf && header) this.writeTapHeader()
    this.tapSrc = (this.plan.taps ?? []).map(tp => {
      if (tp.ext) {
        const e = this.plan.externals.find(x => x.node === tp.node && x.port === tp.port)
        // a live take watched directly: the live input while one is given (its gain)
        const l = tp.domain === 'audio' ? this.plan.live_inputs?.find(v => v.node === tp.node && v.port === tp.port) : undefined
        // a live body take watched directly (a view's s1..s4): what the camera sends, where it has come
        const sx = tp.domain === 'control' && this.plan.live_inputs?.some(v => v.node === tp.node && v.port === tp.port) ? this.liveExtOf(tp.node, tp.port, true) : undefined
        return { node: -1, out: -1, ext: e ? Float64Array.from(e.data) : null, domain: tp.domain, ...(l ? { live: l } : {}), ...(sx ? { sx } : {}) }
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
  /** this callback's live input (set before `process`; none: a take marked live plays its recording) */
  private liveBuf = new Float64Array(8192)
  private liveOn = false
  private liveOff = 0
  private liveLen = 0
  private liveExts = new Map<string, LiveExt>()
  private liveExtOf(node: string, port: string, sensor = false): LiveExt {
    const k = `${node}\u0000${port}`
    let x = this.liveExts.get(k)
    // (a sensor take holds its recording where nothing live has come)
    if (!x) { x = { buf: new Float64Array(LIVE_EXT), from: 0, to: 0, hold: sensor || port.startsWith('centre'), ...(sensor ? { sensor } : {}) }; this.liveExts.set(k, x) }
    return x
  }
  /**
   * A live motion's next control samples (from the host, Session.liveMotion): played from now on, after those not
   * played yet; at most a quarter second ahead (a burst after a stall does not pile up delay). No allocation.
   */
  pushLiveExt(node: string, port: string, values: ArrayLike<number>): boolean {
    const x = this.liveExts.get(`${node}\u0000${port}`)
    if (!x) return false
    const now = Math.ceil((this.t * this.plan.control_hz) / this.plan.audio_hz - 1e-9), ahead = Math.ceil(this.plan.control_hz / 4)
    // the timeline went back (a loop's wrap, a repeat, a jump) or the queue ran too far ahead: start again from now
    if (now < x.from || x.to > now + ahead) { x.from = now; x.to = now }
    const at = Math.max(x.to, now)
    if (at > x.to) x.from = at
    const n = Math.min(values.length, LIVE_EXT)
    for (let i = 0; i < n; i++) x.buf[(at + i) % LIVE_EXT] = values[i]!
    x.to = at + n
    if (x.to - x.from > LIVE_EXT) x.from = x.to - LIVE_EXT
    return true
  }

  /** The next `process` call's live input (its frames), or null. Copies into a fixed buffer (no allocation). */
  setLiveInput(x: Float32Array | null): void {
    if (!x) { this.liveOn = false; return }
    const n = Math.min(x.length, this.liveBuf.length)
    for (let i = 0; i < n; i++) this.liveBuf[i] = x[i]!
    // a shorter input than the last one: silence after it, not the last callback's samples
    for (let i = n; i < this.liveLen; i++) this.liveBuf[i] = 0
    this.liveLen = n
    this.liveOn = true
  }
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
      this.liveOff = offset + done // the live input is this whole callback's: a split callback reads on where it left off
      this.step(m)
      const me = this.monExt, mf = this.monLeft > 0 ? this.monFromExt : null
      if (me) this.readMonitored(this.monBuf, me, this.monLive, m, offset + done)
      if (mf) this.readMonitored(this.monFromBuf, mf, this.monFromLive, m, offset + done)
      // what reaches the device: one node (monitor) or the work's speakers; while switching, both, cross-faded
      const fading = this.monLeft > 0, f0 = this.monTotal - this.monLeft
      for (let side = 0; side < (fading ? 2 : 1); side++) {
        const src = side === 0 ? this.mon : this.monFrom
        // weight of this source at sample i: the new one rises over the fade, the old one falls
        const w0 = side === 0 ? (fading ? (f0 + 1) / this.monTotal : 1) : 1 - (f0 + 1) / this.monTotal, dw = fading ? (side === 0 ? 1 : -1) / this.monTotal : 0
        if (src) for (const ch of out) for (let i = 0; i < m; i++) { const w = i < this.monLeft ? w0 + dw * i : side === 0 ? 1 : 0; ch[offset + done + i]! += src[i]! * w }
        else for (const o of this.plan.outputs) {
          const ch = out[o.channel]
          const node = this.n[this.index.get(o.node)!]
          if (!ch || !node) continue
          const buf = node.outs[node.plan.outs.indexOf(o.port)]!
          for (let i = 0; i < m; i++) { const w = i < this.monLeft ? w0 + dw * i : side === 0 ? 1 : 0; ch[offset + done + i]! += buf[i]! * o.gain * w }
        }
      }
      if (fading) this.monLeft = Math.max(0, this.monLeft - m)
      done += m
      this.t += m
      if (this.plan.loop && this.t >= this.loopLen) {
        this.t = 0; this.rewindSplits()
        // live motions' values are by position in this pass: none carries into the next
        for (const x of this.liveExts.values()) { x.from = 0; x.to = 0 }
      }
    }
    // one history record per callback (not per sub-block: a short feedback delay would shrink it)
    const tb = this.tapsPaused ? null : this.tapBuf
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

  /** A pre-rendered output being listened to, this block: its data, or the live input that replaces it. */
  private readMonitored(buf: Float64Array, d: Float64Array, live: LiveSpec | undefined, m: number, off: number): void {
    for (let i = 0; i < m; i++) {
      const q = this.t + i, g = live !== undefined && this.liveOn ? liveGainAt(live, q) : -1
      buf[i] = g >= 0 ? g * (this.liveBuf[off + i] ?? 0) : q < d.length ? d[q]! : 0
    }
  }


  /** Advance the whole graph by m audio samples (and the matching control samples). */
  private step(m: number): void {
    const ar = this.plan.audio_hz, cr = this.plan.control_hz
    // control sample k belongs to the block holding time k/cr: indices ceil(t·cr/ar) .. ceil((t+m)·cr/ar)-1
    let cStart = Math.ceil((this.t * cr) / ar - 1e-9), cEnd = Math.ceil(((this.t + m) * cr) / ar - 1e-9)
    // the piece has round(duration·control) control samples (as the batch render): none past its end, so a
    // control signal holds its last value over the final audio samples instead of running on
    const nCtl = Math.round(this.plan.duration_s * cr)
    if (cEnd > nCtl && this.t < this.loopLen) { cEnd = Math.max(cStart, nCtl); cStart = Math.min(cStart, cEnd) }
    const counts = { audio: m, control: cEnd - cStart }
    this.cStart = cStart
    for (let u = 0; u < this.order.length; u++) {
      const o = this.order[u]!
      if (o < 0) { this.stepCluster(this.clusters[-o - 1]!, m); continue }
      const node = this.n[o]!
      const n = counts[node.plan.domain]
      this.readInputs(node, m, counts.control)
      // a rate converter must see its input even in a block with no output sample of its own
      // (audio → control: a block can end before the next control sample), or that audio is lost
      if (n > 0 || node.consumesOtherDomain) node.k.process(node.ins, node.inN, node.outs, n)
      this.checkWatch(node, n)
    }
    // feed delayed rings after every node produced its block (loop-internal rings were fed per sub-block)
    for (const node of this.n) {
      for (const f of node.feeds) {
        if (!f.ring || f.internal) continue
        const src = this.n[f.src]!, sn = counts[src.plan.domain], o = src.outs[f.srcPort]!, L = f.ring.buf.length
        for (let i = 0; i < sn; i++) { f.ring.buf[f.ring.w] = o[i]!; f.ring.w = (f.ring.w + 1) % L }
      }
    }
    this.publishTaps(m, cEnd, counts)
  }

  private cStart = 0
  /** Point a node's inputs at this block's data (whole block). */
  private readInputs(node: NodeRt, m: number, nCtl: number): void {
    const counts = { audio: m, control: nCtl }, cStart = this.cStart
    {
      for (let k = 0; k < node.feeds.length; k++) {
        const f = node.feeds[k]!
        if (f.ext) {
          const len = f.extDomain === 'audio' ? m : counts.control
          const start = f.extDomain === 'audio' ? this.t : cStart
          this.readExt(f, len, start)
          node.ins[k] = f.scratch; node.inN[k] = len
          continue
        }
        if (f.src < 0) { node.ins[k] = null; node.inN[k] = 0; continue }
        const src = this.n[f.src]!
        const sn = counts[src.plan.domain]
        if (!f.ring) { node.ins[k] = src.outs[f.srcPort]!; node.inN[k] = sn; continue }
        // delayed: read sn samples written f.delay samples ago (the ring holds the producer's history)
        this.readRing(f, src.outs[f.srcPort]!, sn)
        node.ins[k] = f.scratch; node.inN[k] = sn
      }
    }
  }

  /**
   * Read `sn` samples of a delayed connection into its scratch: sample i is the producer's output f.delay
   * samples earlier. Older than this block → the delay line; within it (a producer run earlier, `ahead`) →
   * the producer's current block.
   */
  private readRing(f: NodeRt['feeds'][number], cur: Float64Array, sn: number): void {
    const ring = f.ring!, L = ring.buf.length
    for (let i = 0; i < sn; i++) {
      const j = i - f.delay
      if (j >= 0 && f.ahead) f.scratch[i] = cur[j]!
      else { let r = ring.w + j; r = ((r % L) + L) % L; f.scratch[i] = ring.buf[r]! }
    }
  }

  private checkWatch(node: NodeRt, n: number): void {
    if (this.watchNode >= 0 && node === this.n[this.watchNode]) {
      const o = node.outs[this.watchOut]!
      for (let i = 0; i < n; i++) { const v = o[i]!; if (v > 0.5 && this.watchPrev <= 0.5) this.edgeSeen = true; this.watchPrev = Number.isNaN(this.watchPrev) && v > 0.5 ? 1 : v }
    }
  }

  /**
   * An external's block into its scratch (`len` samples from `start`, `f.delay` earlier). A take marked live
   * plays the live input in place of its recording, sample for sample with this callback; behind a delayed edge
   * it keeps what it played (live or recording) so the live input is delayed like the recording.
   */
  /** A live take's sample i of this block (timeline sample q): the live input at its gain there, or where the
   * take's time ranges switch it off, its recording. */
  private liveSample(l: LiveSpec, ext: Float64Array, q: number, i: number): number {
    const g = liveGainAt(l, q)
    return g >= 0 ? g * (this.liveBuf[this.liveOff + i] ?? 0) : q >= 0 && q < ext.length ? ext[q]! : 0
  }
  private readExt(f: NodeRt['feeds'][number], len: number, start: number): void {
    const ext = f.ext!, live = f.live !== undefined && this.liveOn ? f.live : undefined
    const h = f.hist
    if (h) {
      const L = h.buf.length
      for (let i = 0; i < len; i++) { const q = start + i; h.buf[(h.w + i) % L] = live ? this.liveSample(live, ext, q, i) : q >= 0 && q < ext.length ? ext[q]! : 0 }
      if (live) for (let i = 0; i < len; i++) f.scratch[i] = h.buf[(((h.w + i - f.delay) % L) + L) % L]!
      h.w = (h.w + len) % L
      if (live) return
    } else if (live) {
      // no delay here (a delayed edge has `hist`): the recording, where it plays, at its own sample
      for (let i = 0; i < len; i++) f.scratch[i] = this.liveSample(live, ext, start + i, i)
      return
    }
    const x = f.lx
    if (x && (this.liveOn || x.sensor)) {
      // a motion the audience moves: what the host computed, where it has come; else no collision / the rendered centre
      for (let i = 0; i < len; i++) { const j = start + i; const jd = j - f.delay; f.scratch[i] = jd >= x.from && jd < x.to ? x.buf[jd % LIVE_EXT]! : x.hold && jd >= 0 && jd < ext.length ? ext[jd]! : 0 }
      return
    }
    for (let i = 0; i < len; i++) { const j = start + i - f.delay; f.scratch[i] = j >= 0 && j < ext.length ? ext[j]! : 0 }
  }

  /** A feedback loop with a short delay: its nodes run together in sub-blocks of that delay (all audio rate). */
  private stepCluster(c: RtGraph['clusters'][number], m: number): void {
    for (const i of c.nodes) {
      const node = this.n[i]!
      // inputs from outside the loop (and external data): the whole block, read once
      for (let k = 0; k < node.feeds.length; k++) {
        const f = node.feeds[k]!
        if (f.internal || (f.src >= 0 && this.n[f.src]!.plan.domain === 'audio' && !f.ring && c.nodes.includes(f.src))) continue
        if (f.ext) { this.readExt(f, m, this.t); continue }
        if (f.ring) this.readRing(f, this.n[f.src]!.outs[f.srcPort]!, m)
      }
    }
    const d = c.d
    for (let off = 0, s = 0; off < m; off += d, s++) {
      const len = Math.min(d, m - off)
      for (let a = 0; a < c.nodes.length; a++) {
        const node = this.n[c.nodes[a]!]!, iv = c.inViews[a]!
        for (let k = 0; k < node.feeds.length; k++) {
          const f = node.feeds[k]!
          if (f.internal) {
            const L = f.ring!.buf.length
            for (let j = 0; j < len; j++) { let r = f.ring!.w - f.delay + j; r = ((r % L) + L) % L; f.scratch[j] = f.ring!.buf[r]! }
            node.ins[k] = f.scratch; node.inN[k] = len
          } else { const v = iv[k]!; node.ins[k] = v.length ? v[s]! : null; node.inN[k] = v.length ? len : 0 }
        }
        node.k.process(node.ins, node.inN, c.outSets[a]![s]!, len)
      }
      // this sub-block's output enters the loop's own delay lines
      for (const i of c.nodes) for (const f of this.n[i]!.feeds) {
        if (!f.internal) continue
        const o = this.n[f.src]!.outs[f.srcPort]!, L = f.ring!.buf.length
        for (let j = 0; j < len; j++) { f.ring!.buf[f.ring!.w] = o[off + j]!; f.ring!.w = (f.ring!.w + 1) % L }
      }
    }
    for (const i of c.nodes) this.checkWatch(this.n[i]!, m)
  }

  private publishTaps(m: number, cEnd: number, counts: { audio: number; control: number }): void {
    const tb = this.tapsPaused ? null : this.tapBuf
    if (tb) {
      for (let i = 0; i < this.tapSrc.length; i++) {
        const tp = this.tapSrc[i]!
        const lg = tp.live !== undefined && this.liveOn ? liveGainAt(tp.live, this.t + m - 1) : -1
        if (lg >= 0) tb[TAP_HEADER + i] = lg * (this.liveBuf[this.liveOff + m - 1] ?? 0)
        else if (tp.ext) {
          const j = tp.domain === 'audio' ? this.t + m - 1 : cEnd - 1
          if (tp.sx && j >= tp.sx.from && j < tp.sx.to) tb[TAP_HEADER + i] = tp.sx.buf[j % LIVE_EXT]!
          else if (j >= 0 && j < tp.ext.length) tb[TAP_HEADER + i] = tp.ext[j]!
        } else if (tp.node >= 0 && tp.out >= 0) {
          const c = counts[this.n[tp.node]!.plan.domain]
          if (c > 0) tb[TAP_HEADER + i] = this.n[tp.node]!.outs[tp.out]![c - 1]!
        }
      }
    }
  }
}
