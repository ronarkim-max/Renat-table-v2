import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BodyTracker, BODY_CHANNELS } from '../src/core/body.ts'

/** a replayed camera: a dark room, a bright hand (a disc) at camera pixel (x, y), a little sensor noise (seeded) */
function frames(path: (t: number) => { x: number; y: number } | null, n: number, hz = 60, W = 64, H = 48) {
  let s = 12345
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32 - 0.5) * 0.004
  return Array.from({ length: n }, (_, k) => {
    const t = k / hz, at = path(t), y = new Float32Array(W * H)
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      const inside = at && (c - at.x) ** 2 + (r - at.y) ** 2 < 25
      y[r * W + c] = 0.15 + (inside ? 0.6 : 0) + rnd()
    }
    return { y, t }
  })
}
const run = (fr: ReturnType<typeof frames>) => { const b = new BodyTracker(64, 48); return fr.map(f => b.frame(f.y, f.t)) }

test('the body as signals: a hand moving across the camera is where, which way and how much (mirrored, y up)', () => {
  assert.deepEqual(BODY_CHANNELS.map(c => c[0]), ['presence', 'energy', 'cx', 'cy', 'spread', 'dx', 'dy', 'light'])
  // the hand crosses the camera image left → right (camera pixels 10 → 54 in 1 s) at mid height
  const s = run(frames(t => ({ x: 10 + 44 * t, y: 24 }), 61))
  const mid = s.slice(10, 50)
  assert.ok(mid.every(x => x.presence > 0.5), 'a clear movement is present')
  // as the person sees themselves (a mirror): moving to the camera's right is moving to their left — cx falls
  assert.ok(mid[0]!.cx > mid.at(-1)!.cx + 0.3, `cx ${mid[0]!.cx} → ${mid.at(-1)!.cx}`)
  assert.ok(Math.abs(mid[20]!.cy - 0.5) < 0.08, `cy ${mid[20]!.cy}`)
  // speed: 44 px of 64 per second = 0.69 widths/s, leftward as seen
  const dx = mid.slice(10).reduce((a, x) => a + x.dx, 0) / 30
  assert.ok(dx < -0.45 && dx > -0.95, `dx ${dx}`)
  assert.ok(mid.every(x => x.spread > 0 && x.spread < 0.2), 'a hand is a small spot')
})

test('upward is up; a still room is still; a lost hand holds where it was (never thrown to a corner)', () => {
  const up = run(frames(t => ({ x: 32, y: 40 - 30 * t }), 61)).slice(10, 50)
  assert.ok(up.at(-1)!.cy > up[0]!.cy + 0.3 && up.slice(10).reduce((a, x) => a + x.dy, 0) / 30 > 0.3, 'the camera row falls: up')
  // nothing moves: only sensor noise — no presence, the centre stays at its start
  const still = run(frames(() => ({ x: 20, y: 20 }), 30))
  assert.ok(still.slice(2).every(x => x.presence === 0 && x.cx === 0.5 && x.cy === 0.5 && x.dx === 0), JSON.stringify(still[5]))
  // the hand moves, then is gone (out of frame): its centre holds, its speed decays to nothing
  const gone = run(frames(t => (t < 0.5 ? { x: 20 + 40 * t, y: 24 } : null), 60))
  const at = gone[28]!, after = gone.slice(31)
  assert.ok(after.every(x => Math.abs(x.cx - at.cx) < 0.06), `held ${at.cx} → ${after.map(x => x.cx.toFixed(2)).join(' ')}`)
  // its validity fades over 0.2 s (no flicker), then is 0
  assert.ok(gone.slice(46).every(x => x.presence === 0), gone.slice(30).map(x => x.presence.toFixed(2)).join(' '))
  assert.ok(Math.abs(after.at(-1)!.dx) < 0.01)
})

test('the same frames give the same channels (a recorded performance replays exactly)', () => {
  const f = frames(t => ({ x: 32 + 20 * Math.sin(6 * t), y: 24 + 10 * Math.cos(4 * t) }), 90)
  assert.deepEqual(run(f), run(f))
})

test('a live body take in the audio thread: what the camera sends, where it has come — the microphone need not be on; elsewhere its recording', async () => {
  const { RtGraph, TAP_HEADER, tapBufferSize } = await import('../src/core/rtgraph.ts')
  const rec = Float64Array.from({ length: 100 }, (_, i) => i / 100)
  // a body take (body.cx) feeding a node, and watched directly by a view's s1 (a tap on the take itself)
  const plan: any = { audio_hz: 8000, control_hz: 100, duration_s: 1, loop: false,
    nodes: [{ id: 'm', kernel: 'MapRange', params: { in_min: 0, in_max: 1, out_min: 0, out_max: 10, curve: 1, clamp: false }, seed: 0, state: null, domain: 'control', ins: ['in'], outs: ['out'], live: [] }],
    edges: [{ from: 'cx', fromPort: 'out', to: 'm', toPort: 'in', delay: 0 }],
    externals: [{ node: 'cx', port: 'out', domain: 'control', data: rec }], outputs: [],
    live_inputs: [{ node: 'cx', port: 'out', gain: 1 }],
    taps: [{ view: 'v', input: 's1', node: 'cx', port: 'out', domain: 'control', ext: true }, { view: 'v', input: 's2', node: 'm', port: 'out', domain: 'control' }] }
  const g = new RtGraph(plan, 128), tb = new Float64Array(tapBufferSize(2)), L = new Float32Array(80), R = new Float32Array(80)
  g.setTapBuffer(tb)
  const step = () => { g.process([L, R], 80); return [+tb[TAP_HEADER]!.toFixed(6), +tb[TAP_HEADER + 1]!.toFixed(6)] }
  assert.deepEqual(step(), [0, 0], 'nothing sent: the recording (0 at the start)')
  assert.ok(g.pushLiveExt('cx', 'out', [0.9, 0.8, 0.7]), 'a live body take takes what the camera sends')
  assert.deepEqual([step(), step(), step()], [[0.9, 9], [0.8, 8], [0.7, 7]], 'the camera, one control sample each, from now — the view and the graph both')
  assert.deepEqual(step(), [0.04, 0.4], 'none sent: the recording again, where the piece is')
})
