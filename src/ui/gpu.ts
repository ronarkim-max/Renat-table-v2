/**
 * GPU path of the workspace (WebGPU): mesh rendering with depth and lighting, and a data-parallel
 * compute helper. Falls back (returns null) when the browser has no WebGPU adapter; callers then use
 * the CPU painter. One device per page.
 */
/// <reference lib="dom" />
const nav = navigator as any

let devicePromise: Promise<any | null> | null = null
export function gpuDevice(): Promise<any | null> {
  devicePromise ??= (async () => {
    try {
      if (!nav.gpu) return null
      const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' })
      if (!adapter) return null
      const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [] })
      ;(device as any).__info = adapter.info ?? {}
      return device
    } catch {
      return null
    }
  })()
  return devicePromise
}

const GPU = (globalThis as any).GPUBufferUsage ?? {}
const SH = (globalThis as any).GPUShaderStage ?? {}
const TEX = (globalThis as any).GPUTextureUsage ?? {}
const MAP = (globalThis as any).GPUMapMode ?? {}

const MESH_WGSL = /* wgsl */ `
struct U { mvp: mat4x4f, light: vec4f, tint: vec4f, view: vec4f, center: vec4f }
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) z: f32 }
// view.x = scale about the mesh center, view.y = swell along the vertex normal (absolute units)
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f) -> V {
  let nn = select(vec3f(0.0), normalize(n), length(n) > 0.0);
  let q = u.center.xyz + (p - u.center.xyz) * u.view.x + nn * u.view.y;
  var o: V; o.pos = u.mvp * vec4f(q, 1.0); o.n = n; o.z = o.pos.z / o.pos.w; return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = abs(dot(normalize(v.n), normalize(u.light.xyz)));
  return vec4f(u.tint.rgb * (0.25 + 0.75 * d), 1.0);
}`

function normals(pos: Float32Array, idx: Uint32Array): Float32Array {
  const n = new Float32Array(pos.length)
  for (let f = 0; f < idx.length; f += 3) {
    const a = idx[f]! * 3, b = idx[f + 1]! * 3, c = idx[f + 2]! * 3
    const ux = pos[b]! - pos[a]!, uy = pos[b + 1]! - pos[a + 1]!, uz = pos[b + 2]! - pos[a + 2]!
    const vx = pos[c]! - pos[a]!, vy = pos[c + 1]! - pos[a + 1]!, vz = pos[c + 2]! - pos[a + 2]!
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const k of [a, b, c]) { n[k]! += nx; n[k + 1]! += ny; n[k + 2]! += nz }
  }
  return n
}

/** Orbit-camera mesh renderer on a canvas. */
export class MeshRenderer {
  private ctx: any
  private pipe: any
  private ubuf: any
  private bind: any
  private depth: any = null
  private vbuf: any = null
  private nbuf: any = null
  private ibuf: any = null
  private count = 0
  private center = [0, 0, 0]
  private radius = 1
  private device: any
  private canvas: HTMLCanvasElement

  private constructor(device: any, canvas: HTMLCanvasElement) {
    this.device = device
    this.canvas = canvas
    this.ctx = canvas.getContext('webgpu')
    const format = nav.gpu.getPreferredCanvasFormat()
    this.ctx.configure({ device, format, alphaMode: 'premultiplied' })
    const mod = device.createShaderModule({ code: MESH_WGSL })
    this.pipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vs', buffers: [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    })
    this.ubuf = device.createBuffer({ size: 128, usage: GPU.UNIFORM | GPU.COPY_DST })
    this.bind = device.createBindGroup({ layout: this.pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.ubuf } }] })
  }

  static async create(canvas: HTMLCanvasElement): Promise<MeshRenderer | null> {
    const d = await gpuDevice()
    return d ? new MeshRenderer(d, canvas) : null
  }

  setMesh(vertices: ArrayLike<number>[] | Float32Array, faces: ArrayLike<number>[] | Uint32Array): void {
    const pos = vertices instanceof Float32Array ? vertices : Float32Array.from((vertices as number[][]).flat())
    // Typed index arrays are used as-is (spreading millions of indices into push() overflows the stack).
    let idx: Uint32Array
    if (faces instanceof Uint32Array) idx = faces
    else {
      const tri: number[] = []
      for (const f of faces as number[][]) for (let k = 1; k + 1 < f.length; k++) tri.push(f[0]!, f[k]!, f[k + 1]!)
      idx = Uint32Array.from(tri)
    }
    const nrm = normals(pos, idx)
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, pos[i + k]!); hi[k] = Math.max(hi[k]!, pos[i + k]!) }
    this.center = lo.map((l, k) => (l + hi[k]!) / 2)
    this.radius = Math.max(1e-6, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2)
    const mk = (data: ArrayBufferView, usage: number) => {
      const b = this.device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPU.COPY_DST })
      this.device.queue.writeBuffer(b, 0, data)
      return b
    }
    this.vbuf?.destroy(); this.nbuf?.destroy(); this.ibuf?.destroy()
    this.vbuf = mk(pos, GPU.VERTEX); this.nbuf = mk(nrm, GPU.VERTEX); this.ibuf = mk(idx, GPU.INDEX)
    this.count = idx.length
  }

  /** scale about the mesh center; swell along normals as a fraction of the mesh radius */
  draw(yaw: number, pitch: number, tint = [0.5, 0.82, 0.78], scale = 1, swell = 0): void {
    if (!this.vbuf) return
    const dpr = devicePixelRatio || 1
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h || !this.depth) {
      this.canvas.width = w; this.canvas.height = h
      this.depth?.destroy()
      this.depth = this.device.createTexture({ size: [w, h], format: 'depth24plus', usage: TEX.RENDER_ATTACHMENT })
    }
    this.device.queue.writeBuffer(this.ubuf, 0, new Float32Array([...mvp(yaw, pitch, this.center, this.radius, w / h), 0.4, 0.6, 1, 0, ...tint, 1, scale, swell * this.radius, 0, 0, ...this.center, 1]))
    const enc = this.device.createCommandEncoder()
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    })
    pass.setPipeline(this.pipe); pass.setBindGroup(0, this.bind)
    pass.setVertexBuffer(0, this.vbuf); pass.setVertexBuffer(1, this.nbuf); pass.setIndexBuffer(this.ibuf, 'uint32')
    pass.drawIndexed(this.count)
    pass.end()
    this.device.queue.submit([enc.finish()])
  }

  /** Resolves when all submitted GPU work has finished (for measurement). */
  done(): Promise<void> { return this.device.queue.onSubmittedWorkDone() }
}

/** Column-major MVP: orbit around the mesh center, perspective. */
function mvp(yaw: number, pitch: number, c: number[], r: number, aspect: number): number[] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch)
  // view = translate(0,0,-3r) * rotX(pitch) * rotZ(yaw) * translate(-c)   (z-up world)
  const rz = [cy, -sy, 0, sy, cy, 0, 0, 0, 1]
  const rx = [1, 0, 0, 0, sp, cp, 0, -cp, sp] // tilt z-up into view
  const R = (a: number[], b: number[]) => [0, 1, 2].flatMap(i => [0, 1, 2].map(j => a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!))
  const m = R(rx, rz)
  const t = [0, 1, 2].map(i => -(m[i * 3]! * c[0]! + m[i * 3 + 1]! * c[1]! + m[i * 3 + 2]! * c[2]!))
  t[2]! -= 3 * r
  const f = 1 / Math.tan(Math.PI / 8), near = r * 0.5, far = r * 6
  const P = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far / (near - far), -1, 0, 0, (far * near) / (near - far), 0]
  const V = [m[0]!, m[3]!, m[6]!, 0, m[1]!, m[4]!, m[7]!, 0, m[2]!, m[5]!, m[8]!, 0, t[0]!, t[1]!, t[2]!, 1]
  const out = new Array(16).fill(0)
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) out[col * 4 + row] += P[k * 4 + row]! * V[col * 4 + k]!
  return out
}

/**
 * Data-parallel map on the GPU: out[i] = f(in[i], i) for a WGSL expression body over `x: vec4f`
 * (the caller packs 4 floats per item). Used for large per-vertex / per-cell computations.
 */
export async function gpuMap(device: any, input: Float32Array, wgslBody: string): Promise<Float32Array> {
  const code = `@group(0) @binding(0) var<storage, read> src: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> dst: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= arrayLength(&src)) { return; }
  let x = src[i]; let fi = f32(i);
  dst[i] = ${wgslBody};
}`
  const n = input.length / 4
  const src = device.createBuffer({ size: input.byteLength, usage: GPU.STORAGE | GPU.COPY_DST })
  const dst = device.createBuffer({ size: input.byteLength, usage: GPU.STORAGE | GPU.COPY_SRC })
  const rd = device.createBuffer({ size: input.byteLength, usage: GPU.MAP_READ | GPU.COPY_DST })
  device.queue.writeBuffer(src, 0, input)
  const pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } })
  const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: src } }, { binding: 1, resource: { buffer: dst } }] })
  const enc = device.createCommandEncoder()
  const pass = enc.beginComputePass()
  pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(n / 256)); pass.end()
  enc.copyBufferToBuffer(dst, 0, rd, 0, input.byteLength)
  device.queue.submit([enc.finish()])
  await rd.mapAsync(MAP.READ)
  const out = new Float32Array(rd.getMappedRange().slice(0))
  rd.unmap(); src.destroy(); dst.destroy(); rd.destroy()
  return out
}

export { SH }

/** Hue 0..1 (wraps) → soft RGB tint for mesh views. */
export function hueTint(h: number): number[] {
  const x = ((h % 1) + 1) % 1, s = 0.45, l = 0.66
  const f = (n: number) => { const k = (n + x * 12) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  return [f(0), f(8), f(4)]
}
