/**
 * Read-only offline observations. A batch is tied to one observed head and one
 * view. Return actual CPU reference pixels and copies of speaker samples, never
 * a lane digest or a previously good output from a failed render.
 */
import { domainRate, nodeParams } from '../core/contract.ts'
import { hueTint, rasterize, unitNormals } from '../core/meshref.ts'
import type { Session } from './session.ts'

type Version = { revision: number; hash: string }
type Camera = { width: number; height: number; yaw?: number; pitch?: number }

function signal(value: unknown, length: number, label: string): Float64Array {
  if (!(value instanceof Float64Array) || value.length !== length) throw new Error('missing or incomplete ' + label)
  return value
}

function surface(value: unknown) {
  const mesh = value as { vertices: number[][]; faces: number[][] } | undefined
  if (!mesh?.vertices?.length || !mesh.faces?.length) throw new Error('empty mesh')
  const pos = Float32Array.from(mesh.vertices.flat())
  if (pos.length !== 3 * mesh.vertices.length || !pos.every(Number.isFinite) ||
      mesh.vertices.some(v => v.length !== 3)) throw new Error('invalid vertex')
  const tri: number[] = []
  for (const f of mesh.faces) {
    if (f.length < 3 || f.some(i => !Number.isInteger(i) || i < 0 || i >= mesh.vertices.length)) throw new Error('invalid face')
    for (let i = 1; i + 1 < f.length; i++) tri.push(f[0]!, f[i]!, f[i + 1]!)
  }
  return { pos, idx: Uint32Array.from(tri) }
}

export async function referenceView(session: Session, view: string, expected: Version) {
  const { revision, hash } = expected
  const current = () => {
    const head = session.store.current.head
    if (head.revision !== revision || head.hash !== hash) throw new Error('stale observation')
  }
  current()
  const { content } = session.store.current
  const { duration_s: duration, rate_hz: rate } = content.clock
  const audioRate = domainRate(content.clock, 'audio')
  const samples = Math.round(duration * audioRate)
  const manifest = (id: string) => {
    const node = content.nodes[id]
    return node && session.store.registry.get(node.module)?.manifest
  }
  const man = manifest(view)
  if (!man || man.module.id !== 'renat.prim.mesh_view') throw new Error('expected mesh_view')
  const params = nodeParams(man, content.nodes[view]!)
  const src = (key: string) => String(params[key] ?? '').trim()
  // The batch carries the initial mesh for these. Never label it as the
  // positions at a later playhead. Animated view fields on fixed meshes work.
  if (src('motion')) throw new Error('stepped motion requires a motion replay')
  const input = Object.values(content.edges).find(e => e.to.node === view && e.to.port === 'mesh')
  if (!input || manifest(input.from.node)?.module.id !== 'renat.prim.sweep_tube') {
    throw new Error('reference view requires a fixed sweep mesh')
  }

  const render = await session.render()
  current()
  if (render.hash !== hash) throw new Error('wrong render revision')
  for (const id of Object.keys(content.nodes)) {
    const r = render.nodes[id]
    if (!r || r.stale || (r.status !== 'ok' && r.status !== 'cached')) throw new Error('incomplete render at ' + id)
  }
  const out = render.nodes[view]!.outputs
  const { pos, idx } = surface(out.shown)
  const normals = unitNormals(pos, idx)
  const speakers = Object.keys(content.nodes).filter(id => manifest(id)?.module.id === 'renat.prim.audio_out')
  const stamp = Object.freeze({ revision, hash, view, duration, rate, audioRate, samples })
  function stereo(start = 0, end = samples) {
    current()
    if (!speakers.length) throw new Error('missing speaker')
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > samples || start >= end) {
      throw new RangeError('expected a nonempty half-open range of sample indices')
    }
    const left = new Float64Array(end - start), right = new Float64Array(end - start)
    for (const id of speakers) {
      const speaker = render.nodes[id]!.outputs
      const l = signal(speaker.out_left, samples, id + '.out_left')
      const r = signal(speaker.out_right, samples, id + '.out_right')
      for (let i = start; i < end; i++) {
        left[i - start]! += l[i]!
        right[i - start]! += r[i]!
      }
    }
    if (!left.every(Number.isFinite) || !right.every(Number.isFinite)) throw new Error('invalid speaker samples')
    return { stamp, start, end, left, right }
  }

  async function frame(at: number, { width, height, yaw = 0.6, pitch = 0.5 }: Camera) {
    current()
    if (!Number.isFinite(at) || at < 0 || at >= duration) throw new RangeError('time outside work')
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width * height > 4194304 || !Number.isFinite(yaw) || !Number.isFinite(pitch)) throw new RangeError('invalid camera')
    const tick = Math.min(render.clock.n - 1, Math.floor(at * rate + 1e-9))
    const control = (key: string) => {
      const value = signal(out[key + '_now'], render.clock.n, key)[tick]!
      if (!Number.isFinite(value)) throw new Error('invalid control ' + key)
      return value
    }
    const s = [1, 2, 3, 4].map(i => control('s' + i))
    const field = async (expr: string, p: Float32Array, n: Float32Array) => {
      current()
      const v = await session.evalField(expr, p, n, at, s)
      current()
      if (v.length !== p.length || !v.every(Number.isFinite)) throw new Error('invalid view field')
      return v
    }
    const moved = src('shape') && src('shape') !== 'p' ? await field(src('shape'), pos, normals) : undefined
    // As in the workspace vertex shader, colour sees the surface at rest.
    // Light sees the deformed surface and its recomputed normals.
    const colours = src('colour') ? await field(src('colour'), pos, normals) : undefined
    const lights = src('light') ? await field(src('light'), moved ?? pos, moved ? unitNormals(moved, idx) : normals) : undefined
    current()
    const rgba = rasterize(pos, idx, width, height, {
      yaw: yaw + control('turn') * 2 * Math.PI, pitch, tint: hueTint(control('hue')),
      scale: control('scale'), swell: control('swell'), moved, colours, lights
    })
    return { stamp, at, tick, width, height, yaw, pitch, rgba }
  }
  return { stamp, stereo, frame }
}
