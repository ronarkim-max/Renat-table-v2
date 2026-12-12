/**
 * Render a native Act work and one proposed edit in a new project. A study is a portable
 * observation of that project, never a second editable document or an automatic approval.
 *   node scripts/render-study.ts NEW_DIRECTORY BASE.act EDIT.act|- VIEW_ID [WIDTH HEIGHT]
 * The last file written, observation.json, is the only completion receipt. No network or GPU.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lowerAct, lowerActReady } from '../src/core/act.ts'
import { measure } from '../src/core/loudness.ts'
import { rasterize, unitNormals } from '../src/core/meshref.ts'
import { encodeWav } from '../src/core/wav.ts'
import type { Op } from '../src/core/types.ts'
import { Session } from '../src/host/session.ts'
import { hueTint } from '../src/ui/gpu.ts'

const digest = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex')
const origin = 'tool:study'

async function apply(s: Session, text: string, label: string): Promise<Op[]> {
  const { head, content } = s.store.current
  const r = await lowerActReady(() => lowerAct(content, s.store.registry, text))
  if (!r.ok) throw new Error(JSON.stringify(r.errors))
  if (r.ops.length === 0) throw new Error('expected a real edit')
  const cmd = { origin, expectedHash: head.hash, expectedRevision: head.revision, commandId: label, label, ops: r.ops }
  const pv = s.store.preview(cmd)
  if (!pv.ok) throw new Error(pv.message)
  const bad = await s.badShapes(r.ops)
  if (bad.length) throw new Error(JSON.stringify(bad))
  const ack = s.commit(cmd)
  if (!ack.ok) throw new Error(ack.message)
  assert.deepEqual(s.store.current.content, pv.next, 'preview differed from commit')
  return r.ops
}

/** Prepare the actual displayed mesh and fields once, for a study or an independent replay. */
export function studyView(s: Session, rendered: Awaited<ReturnType<Session['render']>>, view: string) {
  const { content, head } = s.store.current
  assert.equal(rendered.hash, head.hash)
  const { rate_hz: cr, duration_s: seconds, frame_hz: fps } = content.clock
  if (!fps || !Number.isSafeInteger(fps) || !Number.isSafeInteger(seconds*fps)) throw new Error('expected a complete frame clock')
  const frames = seconds * fps
  const moduleOf = (id: string) => content.modules[content.nodes[id]!.module]!.id
  assert.ok(content.nodes[view] && moduleOf(view) === 'renat.prim.mesh_view', 'expected a mesh view')
  const params = content.nodes[view]!.params
  if (params.motion) throw new Error('motion fields require motion state at the displayed step')
  const out = rendered.nodes[view]!.outputs
  const mesh = out.shown as { vertices: number[][]; faces: number[][] }
  assert.ok(mesh?.vertices?.length && mesh?.faces?.length, 'missing geometry')
  const pos = Float32Array.from(mesh.vertices.flat()), idx = Uint32Array.from(mesh.faces.flat())
  const normals = unitNormals(pos, idx)
  const read = (name: string, tick: number) => {
    const a = out[name + '_now']
    if (!(a instanceof Float64Array) || !Number.isFinite(a[tick])) throw new Error('absent view channel ' + name)
    return a[tick]!
  }
  const draw = async (i: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= frames) throw new Error('invalid study frame')
    const t = i / fps, k = Math.floor(i * cr / fps)
    const signals = ['s1', 's2', 's3', 's4'].map(x => read(x, k))
    const field = async (src: string, p: Float32Array = pos, n: Float32Array = normals) => {
      const value = await s.evalField(src, p, n, t, signals)
      if (value.length !== pos.length || !value.every(Number.isFinite)) throw new Error('failed vertex field at frame ' + i)
      return value
    }
    const shape = String(params.shape ?? 'p'), colour = String(params.colour ?? '')
    // Match the view shader: shape and albedo use the original object space.
    // Light sees the moved surface and its recomputed unit normal, before swell.
    const moved = shape === 'p' ? undefined : await field(shape)
    const lights = params.light ? await field(String(params.light), moved ?? pos,
      moved ? unitNormals(moved, idx) : normals) : undefined
    return {
      yaw: .6 + 2 * Math.PI * read('turn', k), pitch: .5, tint: hueTint(read('hue', k)),
      scale: read('scale', k), swell: read('swell', k),
      moved, lights, colours: colour ? await field(colour) : undefined,
    }
  }
  return { pos, idx, frames, fps, draw }
}

/** Stream one frame at a time. Rendering a previous project does not compile its Act against new primitives. */
export async function observeScreen(scene: ReturnType<typeof studyView>, width: number, height: number, sink?: (rgb: Uint8Array) => void) {
  const { pos, idx, frames } = scene
  if (![width, height].every(n => Number.isSafeInteger(n) && n >= 32 && n <= 1920) ||
      frames * width * height > 500_000_000) throw new Error('invalid size or study exceeds offline frame budget')
  const pixels = createHash('sha256'), rgb = new Uint8Array(width * height * 3)
  let visibleFrames = 0
  for (let i = 0; i < frames; i++) {
    const rgba = rasterize(pos, idx, width, height, await scene.draw(i))
    for (let j = 0, b = 0; j < rgba.length; j += 4) {
      rgb[b++] = rgba[j]!; rgb[b++] = rgba[j + 1]!; rgb[b++] = rgba[j + 2]!
    }
    if (rgb.some(x => x > 0)) visibleFrames++
    pixels.update(rgb)
    sink?.(rgb)
  }
  return { visibleFrames, hash: pixels.digest('hex') }
}

export async function renderStudy(dir: string, score: string, edit: string | null, view: string, width = 160, height = 160) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n >= 32 && n <= 1920)) throw new Error('invalid study resolution')
  const started = performance.now()
  mkdirSync(dir)
  const save = (name: string, data: string | Uint8Array) => writeFileSync(join(dir, name), data, { flag: 'wx' })
  save('score.act', score)
  if (edit !== null) save('edit.act', edit)
  const project = join(dir, 'work')
  let s = Session.create(project, 'study-' + digest(score).slice(0, 16), 'Study')
  try {
    await apply(s, score, 'base')
    const base = s.store.current.head
    const change = edit === null ? [] : await apply(s, edit, 'candidate')
    const { head, content } = s.store.current
    if (change.length) assert.notEqual(head.hash, base.hash, 'candidate did not change the work')
    const rendered = await s.render()
    assert.equal(rendered.hash, head.hash)
    for (const id of Object.keys(content.nodes)) {
      const node = rendered.nodes[id]
      if (!node || !['ok', 'cached'].includes(node.status) || node.stale) throw new Error(id + ': ' + (node?.error ?? 'missing/stale output'))
    }
    const moduleOf = (id: string) => content.modules[content.nodes[id]!.module]!.id
    const speakers = Object.keys(content.nodes).filter(k => moduleOf(k) === 'renat.prim.audio_out')
    assert.ok(speakers.length, 'no speaker')
    const { rate_hz: cr, duration_s: seconds, frame_hz: fps } = content.clock
    assert.ok(fps && Number.isSafeInteger(fps) && Number.isSafeInteger(seconds * fps) && Number.isSafeInteger(cr / fps), 'use full frames and integral control ticks per frame')
    const frames = seconds * fps
    if (frames * width * height > 500_000_000) throw new Error('study exceeds offline frame budget')
    const scene = studyView(s, rendered, view)
    const art = await s.completeAudio()
    assert.equal(art.revisionHash, head.hash)
    const sr = art.rate
    const wave = encodeWav([art.left, art.right], sr, 16)
    const levels = measure(art.left, art.right, sr)
    let batchPeakError = 0
    for (const [channel, samples] of [['out_left', art.left], ['out_right', art.right]] as const) {
      assert.equal(samples.length, seconds * sr)
      const sources = speakers.map(id => rendered.nodes[id]!.outputs[channel])
      for (const x of sources) assert.ok(x instanceof Float64Array && x.length === samples.length)
      for (let i = 0; i < samples.length; i++) {
        let v = 0
        for (const x of sources) v += (x as Float64Array)[i]!
        batchPeakError = Math.max(batchPeakError, Math.abs(samples[i]! - v))
      }
    }
    assert.ok(Number.isFinite(batchPeakError), 'non-finite speaker output')
    const engine = s.lastAudioEngine.engine
    save('master.wav', wave.bytes)
    const wavHash = digest(wave.bytes)
    const soundMs = performance.now() - started
    const fd = openSync(join(dir, 'screen.rgb'), 'wx')
    let picture: Awaited<ReturnType<typeof observeScreen>>
    try {
      picture = await observeScreen(scene, width, height, rgb => writeFileSync(fd, rgb))
    } finally { closeSync(fd) }
    const rasterMs = performance.now() - started - soundMs
    s.close()
    s = Session.open(project)
    assert.equal(s.store.current.head.hash, head.hash, 'reopen')
    const replay = await s.exportWav({ bits: 16 })
    if (!replay.ok) throw new Error(replay.message)
    assert.equal(replay.revisionHash, head.hash)
    assert.equal(digest(replay.bytes), wavHash, 'reopened export changed')
    if (change.length) {
      assert.equal(s.undo(origin).ok, true)
      assert.equal(s.store.current.head.hash, base.hash)
      assert.equal(s.redo(origin).ok, true)
      assert.equal(s.store.current.head.hash, head.hash)
    }
    const receipt = {
      schema: 'renat.study/1', base, head, origin, change, nodes: Object.keys(content.nodes).length,
      media: { score: digest(score), edit: edit === null ? null : digest(edit), wav: wavHash, rgb: picture.hash },
      sound: { sr, channels: 2, bits: 16, engine, batchPeakError, clipped: wave.clipped, ...levels },
      screen: { view, width, height, frames, fps, format: 'rgb24', visibleFrames: picture.visibleFrames, camera: [.6, .5] },
      replay: { reopened: true, sameWav: true, undoRedo: change.length ? true : null },
      ms: { throughAudio: Math.round(soundMs), raster: Math.round(rasterMs), total: Math.round(performance.now() - started) },
    }
    save('observation.json', JSON.stringify(receipt, null, 2) + '\n')
    return receipt
  } finally { s.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [dest, base, delta, view, w, h] = process.argv.slice(2)
  if (!dest || !base || !delta || !view) throw new Error('expected NEW_DIRECTORY BASE.act EDIT.act|- VIEW_ID [WIDTH HEIGHT]')
  const result = await renderStudy(dest, readFileSync(base, 'utf8'), delta === '-' ? null : readFileSync(delta, 'utf8'), view,
    w ? Number(w) : undefined, h ? Number(h) : undefined)
  console.log(JSON.stringify(result))
}
