/** GPU measurement page (scripts/gpu-bench.ts serves it and collects the result). */
import { gpuDevice, gpuMap, MeshRenderer } from './gpu.ts'

const med = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)]!
async function run() {
  const r: any = { ua: navigator.userAgent }
  const dev = await gpuDevice()
  r.adapter = dev ? dev.__info : null
  if (dev) {
    // 1) compute: 1M items × vec4
    const N = 1 << 20
    const input = new Float32Array(N * 4)
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i * 12.9898) * 0.5
    const body = 'vec4f(sin(x.x * 3.1 + fi * 0.001) * cos(x.y * 2.7), x.y * x.z, sqrt(abs(x.w)), x.x + x.y)'
    await gpuMap(dev, input.subarray(0, 4096), body) // warm-up / compile
    const g: number[] = []
    let gout: Float32Array = new Float32Array(0)
    for (let k = 0; k < 5; k++) { const t = performance.now(); gout = await gpuMap(dev, input, body); g.push(performance.now() - t) }
    const c: number[] = []
    const cout = new Float32Array(input.length)
    for (let k = 0; k < 5; k++) {
      const t = performance.now()
      for (let i = 0; i < N; i++) {
        const x = input[i * 4]!, y = input[i * 4 + 1]!, z = input[i * 4 + 2]!, w = input[i * 4 + 3]!
        cout[i * 4] = Math.sin(x * 3.1 + i * 0.001) * Math.cos(y * 2.7); cout[i * 4 + 1] = y * z; cout[i * 4 + 2] = Math.sqrt(Math.abs(w)); cout[i * 4 + 3] = x + y
      }
      c.push(performance.now() - t)
    }
    let err = 0
    for (let i = 0; i < cout.length; i++) err = Math.max(err, Math.abs(cout[i]! - gout[i]!))
    r.compute = { items: N, gpu_ms_median_incl_transfer: +med(g).toFixed(2), cpu_js_ms_median: +med(c).toFixed(2), max_abs_diff: err }
    // 2) render: ~1M-triangle tube, 120 frames
    const seg = 2000, sides = 256
    const pos = new Float32Array(seg * sides * 3), idx = new Uint32Array((seg - 1) * sides * 6)
    for (let i = 0; i < seg; i++) for (let j = 0; j < sides; j++) {
      const u = i / (seg - 1), th = 12 * Math.PI * u, a = (2 * Math.PI * j) / sides, rr = 0.2 * (1 + 0.5 * Math.sin(40 * u))
      const o = (i * sides + j) * 3
      pos[o] = Math.cos(th) * (1 + rr * Math.cos(a)); pos[o + 1] = Math.sin(th) * (1 + rr * Math.cos(a)); pos[o + 2] = 2 * u + rr * Math.sin(a)
    }
    let q = 0
    for (let i = 0; i < seg - 1; i++) for (let j = 0; j < sides; j++) {
      const a0 = i * sides + j, a1 = i * sides + ((j + 1) % sides)
      idx.set([a0, a0 + sides, a1, a1, a0 + sides, a1 + sides], q); q += 6
    }
    const cv = document.getElementById('cv') as HTMLCanvasElement
    const mr = (await MeshRenderer.create(cv))!
    let t = performance.now()
    mr.setMesh(pos, idx)
    await mr.done()
    r.render = { triangles: idx.length / 3, vertices: pos.length / 3, upload_ms: +(performance.now() - t).toFixed(1) }
    const frames: number[] = []
    for (let f = 0; f < 120; f++) { t = performance.now(); mr.draw(f * 0.03, 0.5); await mr.done(); frames.push(performance.now() - t) }
    r.render.frame_ms_median = +med(frames).toFixed(2)
    r.render.frame_ms_p95 = +frames.slice().sort((x, y) => x - y)[Math.floor(frames.length * 0.95)]!.toFixed(2)
  }
  await fetch('/result', { method: 'POST', body: JSON.stringify(r) })
  document.body.append(JSON.stringify(r))
}
run().catch(e => fetch('/result', { method: 'POST', body: JSON.stringify({ error: String(e?.stack ?? e) }) }))
