/**
 * GPU path of the workspace (WebGPU): mesh rendering with depth and lighting, and a data-parallel
 * compute helper. Falls back (returns null) when the browser has no WebGPU adapter; callers then use
 * the CPU painter. One device per page.
 */
/// <reference lib="dom" />
import { meshMvp as mvp, meshNormals as normals } from '../core/meshref.ts'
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

/**
 * The mesh shader. `field` (optional) is a field expression compiled by the Rust engine (rust/renat-ir):
 * `fn field(p, n, t, s) -> vec3f` moves each vertex before the view's scale and swell. Without one the
 * vertex stays where it is. `colour` (optional, `fn colour(p, n, t, s) -> vec3f`, same inputs) gives each
 * vertex's rgb, clamped to 0..1 and interpolated; without one every vertex has the tint. Both may carry the
 * noise helper (`fn rn_hash`…): it goes in once.
 */
const meshWgsl = (field: string | null, colour: string | null = null, motion = false) => {
  let col = colour
  if (col && field?.includes('fn rn_hash')) col = col.slice(col.indexOf('fn colour('))
  return /* wgsl */ `
struct U { mvp: mat4x4f, light: vec4f, tint: vec4f, view: vec4f, center: vec4f, fs: vec4f, ft: vec4f }
@group(0) @binding(0) var<uniform> u: U;
${motion ? '@group(0) @binding(1) var<storage, read> st: array<vec4f>;' : ''}
struct V { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) z: f32, @location(2) c: vec3f }
${field || 'fn field(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f { return p; }'}
${col || 'fn colour(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f { return u.tint.rgb; }'}
// view.x = scale about the mesh center, view.y = swell along the vertex normal (absolute units)
@vertex fn vs(@location(0) pa: vec3f, @location(1) n: vec3f, @builtin(vertex_index) vi: u32) -> V {
  // with a motion the vertex is where the simulation (the compute kernel) has moved it
  let p0 = ${motion ? 'st[2u * vi].xyz' : 'pa'};
  let nn = select(vec3f(0.0), normalize(n), length(n) > 0.0);
  let p = field(p0, nn, u.ft.x, u.fs);
  let q = u.center.xyz + (p - u.center.xyz) * u.view.x + nn * u.view.y;
  var o: V; o.pos = u.mvp * vec4f(q, 1.0); o.n = n; o.z = o.pos.z / o.pos.w;
  o.c = clamp(colour(p0, nn, u.ft.x, u.fs), vec3f(0.0), vec3f(1.0)); return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = abs(dot(normalize(v.n), normalize(u.light.xyz)));
  return vec4f(v.c * (0.25 + 0.75 * d), 1.0);
}`
}

/**
 * A shape and/or colour for the shader: their WGSL (from the Rust engine; "" = none), the time and s1..s4.
 * `motion`: draw the vertices where the last stepMotion left them (shape and colour see those positions).
 */
export interface FieldDraw { wgsl: string; t: number; s: number[]; colour?: string; motion?: boolean }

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
    this.format = format
    this.ubuf = device.createBuffer({ size: 160, usage: GPU.UNIFORM | GPU.COPY_DST })
    ;({ pipe: this.pipe, bind: this.bind } = this.pipeline(format, null))
  }
  private format = ''
  /** pipelines by output format and field (a new shape compiles a new one; a few are kept) */
  private pipes = new Map<string, { pipe: any; bind: any }>()
  private pipeline(format: string, field: string | null, colour: string | null = null, motion = false): { pipe: any; bind: any } {
    const key = `${format}\n${field ?? ''}\n${colour ?? ''}\n${motion}`
    const have = this.pipes.get(key)
    if (have) return motion ? { pipe: have.pipe, bind: this.motionBind(have.pipe) } : have
    const device = this.device
    const mod = device.createShaderModule({ code: meshWgsl(field, colour, motion) })
    const pipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vs', buffers: [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }] },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    })
    const bind = motion ? this.motionBind(pipe) : device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.ubuf } }] })
    if (this.pipes.size > 8) this.pipes.delete(this.pipes.keys().next().value!)
    this.pipes.set(key, { pipe, bind })
    return { pipe, bind }
  }
  /** the state buffer is replaced with the mesh: bind it afresh */
  private motionBind(pipe: any) {
    return this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.ubuf } }, { binding: 1, resource: { buffer: this.st } }] })
  }

  // ---- motion: the vertices as points under a force field (kernel from the Rust engine, rust/renat-ir motion.rs)
  private st: any = null
  private startState = new Float32Array(0)
  private sigBuf: any = null
  private mu: any = null
  private kernels = new Map<string, any>()
  /** points at rest at the mesh's vertices (step 0) */
  resetMotion(): void { if (this.st) this.device.queue.writeBuffer(this.st, 0, this.startState) }
  /**
   * Advance every point sig.length / 4 steps from step `start` (sig: s1..s4 per step). dt, damp: the f32
   * values the CPU reference gets. Long stretches go in pieces of 1024 steps (one submit each).
   */
  async stepMotion(kernel: string, start: number, sig: Float32Array, dt: number, damp: number): Promise<void> {
    if (!this.st) return
    const dev = this.device
    let pipe = this.kernels.get(kernel)
    if (!pipe) {
      pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code: kernel }), entryPoint: 'motion' } })
      if (this.kernels.size > 4) this.kernels.delete(this.kernels.keys().next().value!)
      this.kernels.set(kernel, pipe)
    }
    this.mu ??= dev.createBuffer({ size: 32, usage: GPU.UNIFORM | GPU.COPY_DST })
    const n = this.startState.length / 8, CH = 1024
    if (!this.sigBuf) this.sigBuf = dev.createBuffer({ size: CH * 16, usage: GPU.STORAGE | GPU.COPY_DST })
    const bg = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.mu } }, { binding: 1, resource: { buffer: this.st } }, { binding: 2, resource: { buffer: this.sigBuf } }, { binding: 3, resource: { buffer: this.vbuf } }] })
    const steps = sig.length / 4
    for (let k = 0; k < steps; k += CH) {
      const m = Math.min(CH, steps - k)
      const head = new ArrayBuffer(32), f = new Float32Array(head), u = new Uint32Array(head)
      f[0] = dt; f[1] = damp; u[2] = n; u[3] = start + k; u[4] = m
      dev.queue.writeBuffer(this.mu, 0, head)
      dev.queue.writeBuffer(this.sigBuf, 0, sig.subarray(k * 4, (k + m) * 4))
      const enc = dev.createCommandEncoder(), pass = enc.beginComputePass()
      pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end()
      dev.queue.submit([enc.finish()])
    }
    await dev.queue.onSubmittedWorkDone()
  }
  /** the motion state read back (8 floats per point): for checking against the CPU reference */
  async motionState(): Promise<Float32Array> {
    const dev = this.device, rd = dev.createBuffer({ size: this.startState.byteLength, usage: GPU.MAP_READ | GPU.COPY_DST })
    const enc = dev.createCommandEncoder(); enc.copyBufferToBuffer(this.st, 0, rd, 0, this.startState.byteLength); dev.queue.submit([enc.finish()])
    await rd.mapAsync(MAP.READ); const out = new Float32Array(rd.getMappedRange().slice(0)); rd.unmap(); rd.destroy()
    return out
  }
  /** WebGPU's compile errors of a field, if any (null when it compiled) */
  async fieldError(field: string, colour: string | null = null): Promise<string | null> {
    const m = this.device.createShaderModule({ code: meshWgsl(field, colour) })
    const info = await m.getCompilationInfo?.()
    const errs = (info?.messages ?? []).filter((x: any) => x.type === 'error')
    return errs.length ? errs.map((x: any) => x.message).join('; ') : null
  }
  private uniforms(w: number, h: number, yaw: number, pitch: number, tint: number[], scale: number, swell: number, f?: FieldDraw) {
    const sv = f?.s ?? [0, 0, 0, 0]
    this.device.queue.writeBuffer(this.ubuf, 0, new Float32Array([...mvp(yaw, pitch, this.center, this.radius, w / h), 0.4, 0.6, 1, 0, ...tint, 1, scale, swell * this.radius, 0, 0, ...this.center, 1, sv[0] ?? 0, sv[1] ?? 0, sv[2] ?? 0, sv[3] ?? 0, f?.t ?? 0, 0, 0, 0]))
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
    this.vbuf = mk(pos, GPU.VERTEX | GPU.STORAGE); this.nbuf = mk(nrm, GPU.VERTEX); this.ibuf = mk(idx, GPU.INDEX)
    const st = new Float32Array((pos.length / 3) * 8)
    for (let i = 0; i < pos.length / 3; i++) { st[i * 8] = pos[i * 3]!; st[i * 8 + 1] = pos[i * 3 + 1]!; st[i * 8 + 2] = pos[i * 3 + 2]!; st[i * 8 + 3] = 1 }
    this.st?.destroy(); this.startState = st; this.st = mk(st, GPU.STORAGE | GPU.COPY_SRC)
    this.count = idx.length
  }

  /** scale about the mesh center; swell along normals as a fraction of the mesh radius */
  draw(yaw: number, pitch: number, tint = [0.5, 0.82, 0.78], scale = 1, swell = 0, field?: FieldDraw): void {
    if (!this.vbuf) return
    const dpr = devicePixelRatio || 1
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h || !this.depth) {
      this.canvas.width = w; this.canvas.height = h
      this.depth?.destroy()
      this.depth = this.device.createTexture({ size: [w, h], format: 'depth24plus', usage: TEX.RENDER_ATTACHMENT })
    }
    this.uniforms(w, h, yaw, pitch, tint, scale, swell, field)
    const pp = this.pipeline(this.format, field?.wgsl || null, field?.colour || null, !!field?.motion)
    const enc = this.device.createCommandEncoder()
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    })
    pass.setPipeline(pp.pipe); pass.setBindGroup(0, pp.bind)
    pass.setVertexBuffer(0, this.vbuf); pass.setVertexBuffer(1, this.nbuf); pass.setIndexBuffer(this.ibuf, 'uint32')
    pass.drawIndexed(this.count)
    pass.end()
    this.device.queue.submit([enc.finish()])
  }

  /**
   * The same drawing into an offscreen w × h RGBA8 texture, read back (row 0 at the top): for checking
   * the GPU's pixels against the CPU reference (src/core/meshref.ts). Not used by the workspace's view.
   */
  async pixels(w: number, h: number, yaw: number, pitch: number, tint = [0.5, 0.82, 0.78], scale = 1, swell = 0, field?: FieldDraw): Promise<Uint8Array> {
    const dev = this.device
    const pp = this.pipeline('rgba8unorm', field?.wgsl || null, field?.colour || null, !!field?.motion)
    const tex = dev.createTexture({ size: [w, h], format: 'rgba8unorm', usage: TEX.RENDER_ATTACHMENT | TEX.COPY_SRC })
    const dep = dev.createTexture({ size: [w, h], format: 'depth24plus', usage: TEX.RENDER_ATTACHMENT })
    const row = Math.ceil((w * 4) / 256) * 256
    const rd = dev.createBuffer({ size: row * h, usage: GPU.MAP_READ | GPU.COPY_DST })
    this.uniforms(w, h, yaw, pitch, tint, scale, swell, field)
    const enc = dev.createCommandEncoder()
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: tex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: dep.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    })
    pass.setPipeline(pp.pipe); pass.setBindGroup(0, pp.bind)
    pass.setVertexBuffer(0, this.vbuf); pass.setVertexBuffer(1, this.nbuf); pass.setIndexBuffer(this.ibuf, 'uint32')
    pass.drawIndexed(this.count)
    pass.end()
    enc.copyTextureToBuffer({ texture: tex }, { buffer: rd, bytesPerRow: row }, [w, h])
    dev.queue.submit([enc.finish()])
    await rd.mapAsync(MAP.READ)
    const src = new Uint8Array(rd.getMappedRange()), out = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) out.set(src.subarray(y * row, y * row + w * 4), y * w * 4)
    rd.unmap(); rd.destroy(); tex.destroy(); dep.destroy()
    return out
  }

  /** Resolves when all submitted GPU work has finished (for measurement). */
  done(): Promise<void> { return this.device.queue.onSubmittedWorkDone() }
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
