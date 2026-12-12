/**
 * AudioWorklet processor: Table's realtime DSP path. Runs the RtGraph (shared kernels) in the audio
 * thread. Everything is allocated when a plan arrives (message handler), never inside process().
 * Messages in:  {type:'plan', plan, fresh?, every_s?, edge?, at_s?, hold?}  {type:'fire', every_s?, edge?, at_s?}  {type:'param', node, id, value}  {type:'run', on}
 *   every_s: apply at the next timeline boundary that is a multiple of every_s seconds (e.g. a bar, or
 *   the loop length), sample-accurately: the callback is split there. Prepared now (allocations in this
 *   handler); at the boundary process() only copies numbers. A newer plan replaces a waiting one.
 *   A plan arriving while one runs continues from it (timeline position, kernel state and delay lines of
 *   unchanged nodes carried over: RtGraph.adopt) unless `fresh` is set — so structural edits during
 *   playback do not restart or click.
 *   {type:'taps', buffer: SharedArrayBuffer}: publish live view inputs there after every block (RtGraph
 *   taps); without one (page not cross-origin isolated) the latest values ride on the 'time' message.
 *   edge: {node, port}: apply at the first control sample after that output of the playing graph rises
 *   through 0.5 (e.g. a bar clock driven by a tempo signal: "next bar" follows the tempo).
 *   at_s: at that timeline position. hold: keep the old sound until a 'fire' message (the person decides).
 *   The swap logic itself is LiveGraph (src/core/rtswap.ts), tested in Node.
 * Messages out: {type:'time', t, peak, taps?} roughly every 100 ms (peak: largest |output| since the last one, before clipping) of audio (one small object per ~37 callbacks);
 *   {type:'adopted', nodes, rings, at_s?} after a continued plan; {type:'scheduled', at_s} when one waits;
 *   {type:'armed', node, port} when one waits for an edge; {type:'held'} while one is held.
 *   {type:'guard', reason, peak} once when a runaway output silenced the speakers (OutputGuard);
 *   {type:'monitor', ok, node, asked} after {type:'monitor', node|null, port?} (listen to one node's audio output; null = speakers).
 *   In: {type:'fadeout'} ramps the output to silence over ~5 ms (the page closes the device after it);
 *   {type:'noramp'} starts at full level (no 5 ms fade-in: for sample-exact comparisons).
 *   {type:'sought', at_s} when a {type:'seek', plan, at_s} jump took over (exactly the sound at that position).
 *   {type:'loop', ok, a_s?, b_s?, off?, waiting?} after {type:'loop', plan, a_s, b_s} or {type:'loop', off: true}
 *   (repeat a section; any new plan or seek ends it, the page re-arms it).
 *   {type:'clipped', peak} the first time the output went over full scale (clipped to ±1).
 */
import { RtGraph, TAP_HEADER, tapBufferSize, type RtPlan } from '../core/rtgraph.ts'
import { LiveGraph } from '../core/rtswap.ts'
import { OutputGuard } from '../core/outguard.ts'
import { FfPacer } from '../core/ffpace.ts'

declare const registerProcessor: (name: string, ctor: unknown) => void
declare const sampleRate: number
declare const currentTime: number
/** finest clock the audio thread offers (performance.now where the worklet scope has it, else Date.now in 1 ms steps) */
const perf = (globalThis as any).performance
const now: () => number = perf && typeof perf.now === 'function' ? () => perf.now() : () => Date.now()
const CLOCK = perf && typeof perf.now === 'function' ? 'performance.now' : 'Date.now (1 ms steps)'
declare class AudioWorkletProcessor { readonly port: MessagePort }

class RenatGraphProcessor extends AudioWorkletProcessor {
  private live = (() => { const l = new LiveGraph(); l.loopFade = Math.round(0.002 * sampleRate); l.seekFade = Math.round(0.005 * sampleRate); l.monitorFade = Math.round(0.005 * sampleRate); return l })() // ~2 ms fade at repeat ends, ~5 ms cross-fade after a jump
  private guard = new OutputGuard() // speaker protection: clip ±1, NaN → 0, a runaway loop silences until the sound is turned on again
  private clipSent = 0
  private pace = new FfPacer()
  /** device gain ramp: 0 → 1 over ~5 ms at the start, → 0 on 'fadeout' (no click when the sound is turned on or off) */
  private ramp = 0
  private rampTo = 1
  /** this seek's fast-forward cost, reported with 'sought' (callbacks spent, slowest callback in ms) */
  private ffSeekCalls = 0
  private ffSeekMax = 0
  private on = true
  private tick = 0
  private taps: Float64Array | null = null
  private shared = false
  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data
      if (m.type === 'plan') {
        const plan = m.plan as RtPlan
        if (plan.audio_hz !== sampleRate) this.port.postMessage({ type: 'error', message: `plan rate ${plan.audio_hz} ≠ device ${sampleRate}` })
        const next = new RtGraph(plan, 128)
        // what will be silent and why (a failure must not pass as silence): shown by the workspace
        this.port.postMessage({ type: 'problems', problems: next.problems })
        if (this.shared && this.taps && this.taps.length < TAP_HEADER + (plan.taps?.length ?? 0)) this.port.postMessage({ type: 'error', message: 'tap buffer too small for this plan' })
        const every = Math.round(Number(m.every_s ?? 0) * sampleRate)
        const at = m.at_s !== undefined ? Math.round(Number(m.at_s) * sampleRate) : undefined
        const waits = this.live.g && !m.fresh && (every > 0 || m.edge || at !== undefined || m.hold)
        if (waits) {
          // the old graph keeps writing the taps until the swap; the new one takes the layout then
          if (!this.shared) this.taps = this.taps && this.taps.length >= tapBufferSize(plan.taps?.length ?? 0) ? this.taps : new Float64Array(tapBufferSize(plan.taps?.length ?? 0))
          next.setTapBuffer(this.taps, false)
        }
        const r = this.live.set(next, { fresh: Boolean(m.fresh), hold: Boolean(m.hold), every, ...(m.edge ? { edge: m.edge } : {}), ...(at !== undefined ? { at } : {}) })
        if (r.kind === 'error') { this.port.postMessage({ type: 'error', message: r.message }); return }
        if (r.kind === 'scheduled') this.port.postMessage({ type: 'scheduled', at_s: r.at / sampleRate })
        else if (r.kind === 'armed') this.port.postMessage({ type: 'armed', node: r.node, port: r.port })
        else if (r.kind === 'held') this.port.postMessage({ type: 'held' })
        else {
          if (r.kind === 'now') this.port.postMessage({ type: 'adopted', ...r.carried, monitor: this.live.monitored })
          if (!this.shared) this.taps = new Float64Array(tapBufferSize(plan.taps?.length ?? 0))
          next.setTapBuffer(this.taps)
        }
      } else if (m.type === 'taps') {
        this.taps = new Float64Array(m.buffer as SharedArrayBuffer); this.shared = true
        this.live.g?.setTapBuffer(this.taps)
        this.live.pending?.next.setTapBuffer(this.taps, false)
      } else if (m.type === 'fire') {
        const every = Math.round(Number(m.every_s ?? 0) * sampleRate)
        const r = this.live.fire({ every, ...(m.edge ? { edge: m.edge } : {}), ...(m.at_s !== undefined ? { at: Math.round(Number(m.at_s) * sampleRate) } : {}) })
        if (r.kind === 'error') this.port.postMessage({ type: 'error', message: r.message })
        else if (r.kind === 'scheduled') this.port.postMessage({ type: 'scheduled', at_s: r.at / sampleRate })
        else if (r.kind === 'armed') this.port.postMessage({ type: 'armed', node: r.node, port: r.port })
      } else if (m.type === 'seek') {
        // jump: a fresh graph of this plan runs silently to the position, then takes over (LiveGraph.seek)
        const plan = m.plan as RtPlan
        const next = new RtGraph(plan, 128)
        if (!this.shared) this.taps = this.taps && this.taps.length >= tapBufferSize(plan.taps?.length ?? 0) ? this.taps : new Float64Array(tapBufferSize(plan.taps?.length ?? 0))
        next.setTapBuffer(this.taps, false)
        // computed elsewhere (seek worker): the graph is already at the position; takes over next callback
        const ready = m.state ? next.importState(m.state) : false
        if (m.state && !ready) this.port.postMessage({ type: 'error', message: 'jump state does not fit this plan: running the jump here instead' })
        this.live.seek(next, ready ? next.position : Number(m.at_s) * sampleRate)
        this.pace.start(); this.ffSeekCalls = 0; this.ffSeekMax = 0
      } else if (m.type === 'loop') {
        // repeat [a_s, b_s): a fresh graph of this plan runs silently to a_s once, its state starts every pass
        if (m.off) { this.live.clearLoop(); this.port.postMessage({ type: 'loop', ok: true, off: true }); return }
        this.pace.start(); this.ffSeekCalls = 0; this.ffSeekMax = 0
        const start = new RtGraph(m.plan as RtPlan, 128)
        if (m.state && !start.importState(m.state)) this.port.postMessage({ type: 'error', message: 'repeat start state does not fit this plan: running it here instead' })
        const ok = this.live.setLoop(start, Number(m.a_s) * sampleRate, Number(m.b_s) * sampleRate)
        this.port.postMessage({ type: 'loop', ok, a_s: m.a_s, b_s: m.b_s, waiting: !ok && (this.live.pending !== null || this.live.seeking !== null) })
      } else if (m.type === 'fadeout') {
        this.rampTo = 0
      } else if (m.type === 'noramp') {
        // checks that compare the graph's output with Node sample by sample start at full level
        this.ramp = this.rampTo = 1
      } else if (m.type === 'monitor') {
        const ok = this.live.monitor(m.node ?? null, m.port)
        this.port.postMessage({ type: 'monitor', ok, node: this.live.monitored, asked: m.node ?? null })
      } else if (m.type === 'param') this.live.setParam(m.node, m.id, m.value)
      else if (m.type === 'run') this.on = m.on
      else if (m.type === 'live-input') this.liveIn = Boolean(m.on)
      else if (m.type === 'live-ext') this.live.pushLiveExt(String(m.node), String(m.port), m.values as Float64Array)
    }
  }
  /** a live input (microphone) is connected and takes marked live play it */
  private liveIn = false
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]
    if (!out || !this.live.g || !this.on) return true
    const frames = out[0]!.length
    this.live.setLiveInput(this.liveIn ? inputs[0]?.[0] ?? null : null)
    // a seek and a repeat's first approach both run a fresh graph silently: both are kept within time
    const ff = this.live.fastForwarding, loopFF = ff && this.live.seeking === null
    if (ff) this.live.ffBlocks = this.pace.blocks()
    const t0 = ff ? now() : 0
    const sw = this.live.process(out, frames, currentTime, sampleRate)
    if (ff) {
      // keep the callback within about a third of its time (FfPacer: blocks per callback, may be below 1)
      const dt = now() - t0, period = (frames / sampleRate) * 1000
      this.ffSeekCalls++
      if (dt > this.ffSeekMax) this.ffSeekMax = dt
      this.pace.after(dt, period)
      if (loopFF && this.live.loopArmed) this.port.postMessage({ type: 'loop-ready', ff_calls: this.ffSeekCalls, ff_ms_max: +this.ffSeekMax.toFixed(3), ff_rate: +this.pace.rate.toFixed(3), clock: CLOCK })
    }
    if (sw?.sought) this.port.postMessage({ type: 'sought', at_s: sw.at / sampleRate, monitor: this.live.monitored, ff_calls: this.ffSeekCalls, ff_ms_max: +this.ffSeekMax.toFixed(3), ff_rate: +this.pace.rate.toFixed(3), clock: CLOCK })
    else if (sw) this.port.postMessage({ type: 'adopted', nodes: sw.nodes, rings: sw.rings, at_s: sw.at / sampleRate, monitor: this.live.monitored })
    if (this.guard.process(out, frames)) this.port.postMessage({ type: 'guard', reason: this.guard.reason, peak: this.guard.peak })
    if (this.ramp !== this.rampTo || this.ramp !== 1) {
      const step = 1 / (0.005 * sampleRate)
      for (let i = 0; i < frames; i++) {
        this.ramp = this.rampTo > this.ramp ? Math.min(this.rampTo, this.ramp + step) : Math.max(this.rampTo, this.ramp - step)
        for (let c = 0; c < out.length; c++) out[c]![i]! *= this.ramp
      }
    }
    if (this.guard.clipped && !this.clipSent && !this.guard.tripped) { this.clipSent = 1; this.port.postMessage({ type: 'clipped', peak: this.guard.peak }) }
    const g = this.live.g!
    if (++this.tick % 37 === 0) { const peak = this.guard.takeRecent(); this.port.postMessage(this.shared || !this.taps ? { type: 'time', t: g.time_s, peak } : { type: 'time', t: g.time_s, peak, taps: Array.from(this.taps) }) }
    return true
  }
}
registerProcessor('renat-graph', RenatGraphProcessor)
