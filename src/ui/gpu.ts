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
      // every feature the adapter has, as Three.js asks for when it makes its own device: the studio renderer shares
      // this device, and without them its post passes drew differently (no antialiasing, other occlusion; PC GTX 1660,
      // 2026-12-12). Features only enable; RENAT's compute does not change with them.
      const device = await adapter.requestDevice({ requiredFeatures: [...adapter.features] })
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
 * The mesh shader. A deformed mesh (a shape `field` and/or a motion) is computed before drawing
 * (deformWgsl, normalsWgsl): the render shader then reads each vertex's position and its normal recomputed
 * from the deformed surface, so the shading follows the new form. `colour` (optional,
 * `fn colour(p, n, t, s) -> vec3f`, from the Rust engine) gives each vertex's rgb from its position before
 * the shape (after the motion) and its original normal, clamped to 0..1 and interpolated; without one every
 * vertex has the tint. Expressions may carry the noise helper (`fn rn_hash`…): it goes in once per shader.
 */
const meshWgsl = (colour: string | null, deformed: boolean, motion: boolean, light: string | null = null) => {
  // the noise helper once: the light's copy goes when the colour has one
  let lt = light
  if (lt && colour?.includes('fn rn_hash')) lt = lt.slice(lt.indexOf('fn light('))
  return /* wgsl */ `
struct U { mvp: mat4x4f, light: vec4f, tint: vec4f, view: vec4f, center: vec4f, fs: vec4f, ft: vec4f }
@group(0) @binding(0) var<uniform> u: U;
${deformed ? '@group(0) @binding(1) var<storage, read> pout: array<vec4f>;\n@group(0) @binding(2) var<storage, read> nout: array<vec4f>;' : ''}
${motion ? '@group(0) @binding(3) var<storage, read> st: array<vec4f>;' : ''}
struct V { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) z: f32, @location(2) c: vec3f${lt ? ', @location(3) l: vec3f' : ''} }
${colour || 'fn colour(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f { return u.tint.rgb; }'}
${lt ?? ''}
// view.x = scale about the mesh center, view.y = swell along the vertex normal (absolute units)
@vertex fn vs(@location(0) pa: vec3f, @location(1) n0: vec3f, @builtin(vertex_index) vi: u32) -> V {
  let p0 = ${motion ? 'st[2u * vi].xyz' : 'pa'};
  let nn0 = select(vec3f(0.0), normalize(n0), length(n0) > 0.0);
  let p = ${deformed ? 'pout[vi].xyz' : 'p0'};
  let n = ${deformed ? 'nout[vi].xyz' : 'n0'};
  let nn = select(vec3f(0.0), normalize(n), length(n) > 0.0);
  let q = u.center.xyz + (p - u.center.xyz) * u.view.x + nn * u.view.y;
  var o: V; o.pos = u.mvp * vec4f(q, 1.0); o.n = n; o.z = o.pos.z / o.pos.w;
  ${lt ? 'o.l = light(p, nn, u.ft.x, u.fs);' : ''}
  o.c = clamp(colour(p0, nn0, u.ft.x, u.fs), vec3f(0.0), vec3f(1.0)); return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = ${lt ? 'abs(dot(normalize(v.n), v.l))' : 'abs(dot(normalize(v.n), normalize(u.light.xyz)))'};
  return vec4f(v.c * (0.25 + 0.75 * d), 1.0);
}`
}

/** Rigid pieces: each vertex at its piece's pose (rotation · (rest − origin) + translation), speed from the step before. */
const poseWgsl = /* wgsl */ `struct U { n: u32, hz: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> st: array<vec4f>;
@group(0) @binding(2) var<storage, read> rest: array<f32>;
@group(0) @binding(3) var<storage, read> owner: array<u32>;
@group(0) @binding(4) var<storage, read> pose: array<vec4f>; // per piece: t, q, origin, t before, q before
fn rot(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
@compute @workgroup_size(64) fn place(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u.n) { return; }
  let b = owner[i] * 5u;
  let r = vec3f(rest[3u * i], rest[3u * i + 1u], rest[3u * i + 2u]) - pose[b + 2u].xyz;
  let p = rot(pose[b + 1u], r) + pose[b].xyz;
  let q = rot(pose[b + 4u], r) + pose[b + 3u].xyz;
  st[2u * i] = vec4f(p, 1.0);
  st[2u * i + 1u] = vec4f((p - q) * u.hz, 0.0);
}`

/**
 * A field living on the form (mesh_view bodies=field): from the field's state alone — r now and a 30th of a second
 * before, 3 per vertex — the motion state (where: rest + normal·height·r.x; how fast) and the state itself for the
 * surface and emission laws (fieldr, vec4 per vertex, bound into the studio as an attribute without a copy).
 */
const fieldWgsl = /* wgsl */ `struct U { n: u32, hz: f32, height: f32, _p: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> st: array<vec4f>;
@group(0) @binding(2) var<storage, read> rest: array<f32>;
@group(0) @binding(3) var<storage, read> nrm: array<f32>;
@group(0) @binding(4) var<storage, read> now: array<f32>;
@group(0) @binding(5) var<storage, read> before: array<f32>;
@group(0) @binding(6) var<storage, read_write> fieldr: array<vec4f>;
@compute @workgroup_size(64) fn grow(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u.n) { return; }
  let p0 = vec3f(rest[3u * i], rest[3u * i + 1u], rest[3u * i + 2u]);
  let n = vec3f(nrm[3u * i], nrm[3u * i + 1u], nrm[3u * i + 2u]);
  let r = vec3f(now[3u * i], now[3u * i + 1u], now[3u * i + 2u]);
  st[2u * i] = vec4f(p0 + n * (u.height * r.x), 1.0);
  st[2u * i + 1u] = vec4f(n * (u.height * (r.x - before[3u * i]) * u.hz), 0.0);
  fieldr[i] = vec4f(r, 0.0);
}`

/** a law that reads the field state r (its WGSL takes r: the field language's `r`, V2-IMPL-70) */
const readsR = (w: string | null | undefined, name: string) => !!w && new RegExp(`fn ${name}\\(p: vec3f, n: vec3f, t: f32, s: vec4f, r: vec3f\\)`).test(w)
/** where no field lives (a pass that has none bound), its laws read r = 0 — the meaning `r` has there */
const noState = (w: string | null, name: string): string | null => w && w.replace(new RegExp(`fn ${name}\\(p: vec3f, n: vec3f, t: f32, s: vec4f, r: vec3f\\) -> (vec3f|f32) \\{`), (_m, ty) => `fn ${name}(p: vec3f, n: vec3f, t: f32, s: vec4f) -> ${ty} { let r = vec3f(0.0);`)

/** Each vertex's deformed position: the shape field of (its motion position or rest, its original normal). */
const deformWgsl = (field0: string | null, motion: boolean, colour: string | null = null, state = false, field = noState(field0, 'field')) => /* wgsl */ `
struct U { mvp: mat4x4f, light: vec4f, tint: vec4f, view: vec4f, center: vec4f, fs: vec4f, ft: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> rest: array<f32>;
@group(0) @binding(2) var<storage, read> nrm0: array<f32>;
@group(0) @binding(4) var<storage, read_write> pout: array<vec4f>;
${motion ? '@group(0) @binding(3) var<storage, read> st: array<vec4f>;' : ''}
${field || 'fn field(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f { return p; }'}
${colour ? `@group(0) @binding(5) var<storage, read_write> cout: array<vec4f>;\n${field?.includes('fn rn_hash') && colour.includes('fn rn_hash') ? colour.slice(colour.indexOf('fn colour(')) : colour}` : ''}
${state ? '@group(0) @binding(6) var<storage, read> fieldr: array<vec4f>;' : ''}
@compute @workgroup_size(64) fn deform(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&pout)) { return; }
  let n = vec3f(nrm0[3u * i], nrm0[3u * i + 1u], nrm0[3u * i + 2u]);
  let nn = select(vec3f(0.0), normalize(n), length(n) > 0.0);
  let p0 = ${motion ? 'st[2u * i].xyz' : 'vec3f(rest[3u * i], rest[3u * i + 1u], rest[3u * i + 2u])'};
  pout[i] = vec4f(${field?.includes('fn field_at(') ? 'field_at(i, p0, nn, u.ft.x, u.fs)' : 'field(p0, nn, u.ft.x, u.fs)'}, 1.0);
  ${colour ? `cout[i] = vec4f(clamp(colour(p0, nn, u.ft.x, u.fs${state ? ', fieldr[i].xyz' : ''}), vec3f(0.0), vec3f(1.0)), 1.0); // as the plain view: at the rest/motion position, the original normal` : ''}
}`

/**
 * The work's light expression per vertex for the studio (after the normals pass): the light vector l at the
 * deformed position and normal, into lout.xyz. The studio, like the plain view, interpolates it and takes
 * 0.25 + 0.75·|n·l| per pixel, multiplying its base colour by it.
 */
const lightWgsl = (light: string) => /* wgsl */ `
struct U { mvp: mat4x4f, light: vec4f, tint: vec4f, view: vec4f, center: vec4f, fs: vec4f, ft: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> pout: array<vec4f>;
@group(0) @binding(2) var<storage, read> nout: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> lout: array<vec4f>;
${light}
@compute @workgroup_size(64) fn lit(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&lout)) { return; }
  let p = pout[i].xyz; let n = nout[i].xyz;
  let nn = select(vec3f(0.0), normalize(n), length(n) > 0.0);
  lout[i] = vec4f(light(p, nn, u.ft.x, u.fs), 0.0);
}`

/** Vertex normals of the deformed surface: the sum of its faces' cross products (as meshNormals on the CPU). */
const NORMALS_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> pos: array<vec4f>;
@group(0) @binding(1) var<storage, read> idx: array<u32>;
@group(0) @binding(2) var<storage, read> off: array<u32>;
@group(0) @binding(3) var<storage, read> adj: array<u32>;
@group(0) @binding(4) var<storage, read_write> nout: array<vec4f>;
@compute @workgroup_size(64) fn normals(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&nout)) { return; }
  var s = vec3f(0.0);
  for (var j = off[i]; j < off[i + 1u]; j++) {
    let f = adj[j];
    let a = pos[idx[3u * f]].xyz; let b = pos[idx[3u * f + 1u]].xyz; let c = pos[idx[3u * f + 2u]].xyz;
    s += cross(b - a, c - a);
  }
  nout[i] = vec4f(s, 0.0);
}`

/**
 * A shape and/or colour for the shader: their WGSL (from the Rust engine; "" = none), the time and s1..s4.
 * `motion`: draw the vertices where the last stepMotion left them (shape and colour see those positions).
 */
export interface FieldDraw { wgsl: string; t: number; s: number[]; colour?: string; motion?: boolean; light?: string }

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
    
  }
  private format = ''
  /** pipelines by output format and field (a new shape compiles a new one; a few are kept) */
  private pipes = new Map<string, { pipe: any; deform: any; motion: boolean; deformed: boolean }>()
  private pipeline(format: string, field: string | null, colour: string | null = null, motion = false, light: string | null = null): { pipe: any; bind: any; deform?: any; dbind?: any } {
    const deformed = !!field || motion
    // the colour's noise helper is left out when the deform shader has it (separate modules: keep both)
    const key = `${format}\n${field ?? ''}\n${colour ?? ''}\n${motion}\n${light ?? ''}`
    let have = this.pipes.get(key)
    if (!have) {
      const device = this.device
      const mod = device.createShaderModule({ code: meshWgsl(noState(colour, 'colour'), deformed, motion, noState(light, 'light')) })
      const pipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs', buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] }] },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      })
      const deform = deformed ? device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: deformWgsl(field, motion) }), entryPoint: 'deform' } }) : null
      have = { pipe, deform, motion, deformed }
      if (this.pipes.size > 8) this.pipes.delete(this.pipes.keys().next().value!)
      this.pipes.set(key, have)
    }
    // bind groups name this mesh's buffers (replaced with the mesh): made per use
    const d = this.device, B = (binding: number, buffer: any) => ({ binding, resource: { buffer } })
    const bind = d.createBindGroup({ layout: have.pipe.getBindGroupLayout(0), entries: [B(0, this.ubuf), ...(have.deformed ? [B(1, this.pout), B(2, this.nout)] : []), ...(have.motion ? [B(3, this.st)] : [])] })
    const dbind = have.deform ? d.createBindGroup({ layout: have.deform.getBindGroupLayout(0), entries: [B(0, this.ubuf), ...(motion ? [] : [B(1, this.vbuf)]), B(2, this.nbuf), B(4, this.pout), ...(have.motion ? [B(3, this.st)] : [])] }) : null
    return { pipe: have.pipe, bind, deform: have.deform, dbind }
  }
  /** encode the deformation (shape, motion) and the normals of the deformed surface before a render pass */
  private encodeDeform(enc: any, pp: { deform?: any; dbind?: any }) {
    if (!pp.deform) return
    const n = this.startState.length / 8, d = this.device
    let pass = enc.beginComputePass(); pass.setPipeline(pp.deform); pass.setBindGroup(0, pp.dbind); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end()
    this.normalsPipe ??= d.createComputePipeline({ layout: 'auto', compute: { module: d.createShaderModule({ code: NORMALS_WGSL }), entryPoint: 'normals' } })
    const B = (binding: number, buffer: any) => ({ binding, resource: { buffer } })
    const nb = d.createBindGroup({ layout: this.normalsPipe.getBindGroupLayout(0), entries: [B(0, this.pout), B(1, this.ibuf), B(2, this.adjOff), B(3, this.adj), B(4, this.nout)] })
    pass = enc.beginComputePass(); pass.setPipeline(this.normalsPipe); pass.setBindGroup(0, nb); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end()
  }
  private normalsPipe: any = null
  private encodeLight(enc: any, sp: { lit: { pipe: any; bind: any } | null }) {
    if (!sp.lit) return
    const pass = enc.beginComputePass(); pass.setPipeline(sp.lit.pipe); pass.setBindGroup(0, sp.lit.bind); pass.dispatchWorkgroups(Math.ceil(this.startState.length / 8 / 64)); pass.end()
  }
  private pout: any = null
  private cout: any = null
  private lout: any = null
  private nout: any = null
  private adj: any = null
  private adjOff: any = null
  // ---- motion: the vertices as points under a force field (kernel from the Rust engine, rust/renat-ir motion.rs)
  private st: any = null
  private startState = new Float32Array(0)
  private sigBuf: any = null
  private mu: any = null
  private kernels = new Map<string, any>()
  /** points at rest at the mesh's vertices (step 0) */
  resetMotion(): void { if (this.st && !this.disposed) this.device.queue.writeBuffer(this.st, 0, this.startState) }
  /**
   * Advance every point sig.length / 4 steps from step `start` (sig: s1..s4 per step). dt, damp: the f32
   * values the CPU reference gets. Long stretches go in pieces of 1024 steps (one submit each).
   */
  async stepMotion(kernel: string, start: number, sig: Float32Array, dt: number, damp: number, prev?: Float32Array): Promise<void> {
    if (this.disposed) return
    if (!this.st) return
    // the kernels read the step before each step too (a moving solid's speed): the buffer starts one step early
    const pre = new Float32Array(sig.length + 4)
    pre.set(prev && prev.length >= 4 ? prev.subarray(0, 4) : sig.subarray(0, 4), 0); pre.set(sig, 4)
    if (kernel.includes('fn motion_step')) return this.stepCoupled(kernel, start, pre, dt, damp)
    const dev = this.device
    let pipe = this.kernels.get(kernel)
    if (!pipe) {
      pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code: kernel }), entryPoint: 'motion' } })
      if (this.kernels.size > 4) this.kernels.delete(this.kernels.keys().next().value!)
      this.kernels.set(kernel, pipe)
    }
    this.mu ??= dev.createBuffer({ size: 32, usage: GPU.UNIFORM | GPU.COPY_DST })
    const n = this.startState.length / 8, CH = 1024
    if (!this.sigBuf) this.sigBuf = dev.createBuffer({ size: (CH + 1) * 16, usage: GPU.STORAGE | GPU.COPY_DST })
    const bg = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.mu } }, { binding: 1, resource: { buffer: this.st } }, { binding: 2, resource: { buffer: this.sigBuf } }, { binding: 3, resource: { buffer: this.vbuf } }] })
    const steps = sig.length / 4
    for (let k = 0; k < steps; k += CH) {
      const m = Math.min(CH, steps - k)
      const head = new ArrayBuffer(32), f = new Float32Array(head), u = new Uint32Array(head)
      f[0] = dt; f[1] = damp; u[2] = n; u[3] = start + k; u[4] = m
      dev.queue.writeBuffer(this.mu, 0, head)
      dev.queue.writeBuffer(this.sigBuf, 0, pre.subarray(k * 4, (k + m + 1) * 4))
      const enc = dev.createCommandEncoder(), pass = enc.beginComputePass()
      pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end()
      dev.queue.submit([enc.finish()])
    }
    await dev.queue.onSubmittedWorkDone()
  }
  /**
   * A force that uses its neighbours (`l`): one dispatch per step, each reading the step before (ping-pong
   * between st and st2), the step's values at a dynamic offset of one uniform buffer. Ends in st.
   */
  private coupled: { kernel: string; pipe: any; layout: any; bins: CrowdBins | null } | null = null
  /**
   * Profiling only (the GPU bench): passes of a crowd step left out, to time each by what leaving it out saves
   * (clear, count, scan, fill, sort, step). The motion is then wrong; never set in the workspace.
   */
  skipPasses: Set<string> | null = null
  private crowdBufs: { n: number; m: number; bu: any; cnt: any; beg: any; items: any; slot: any; sorted: any } | null = null
  private st2: any = null
  private muDyn: any = null
  /** `pre`: the step before `start`, then one entry per step (as stepMotion makes it) */
  private async stepCoupled(kernel: string, start: number, pre: Float32Array, dt: number, damp: number): Promise<void> {
    const dev = this.device, STAGE = (globalThis as any).GPUShaderStage ?? { COMPUTE: 4 }, CH = 1024, n = this.startState.length / 8
    const crowd = kernel.includes('fn crowd_count')
    if (this.coupled?.kernel !== kernel) {
      const ro = { type: 'read-only-storage' }
      const layout = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: STAGE.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 1, visibility: STAGE.COMPUTE, buffer: ro }, { binding: 2, visibility: STAGE.COMPUTE, buffer: { type: 'storage' } },
        ...[3, 4, 5, 6, ...(crowd ? [7, 8] : [])].map(b => ({ binding: b, visibility: STAGE.COMPUTE, buffer: ro }))] })
      const module = dev.createShaderModule({ code: kernel })
      const pipe = dev.createComputePipeline({ layout: dev.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: 'motion_step' } })
      let bins: CrowdBins | null = null
      if (crowd) {
        // the crowd's grid (rust/renat-ir motion.rs crowd_bins_wgsl): five passes over the step before, in group 1
        const rw = { type: 'storage' }
        const blayout = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: STAGE.COMPUTE, buffer: { type: 'uniform' } }, { binding: 1, visibility: STAGE.COMPUTE, buffer: ro },
          ...[2, 3, 4, 5, 6].map(b => ({ binding: b, visibility: STAGE.COMPUTE, buffer: rw })), { binding: 7, visibility: STAGE.COMPUTE, buffer: ro }] })
        const none = dev.createBindGroupLayout({ entries: [] })
        const pl = dev.createPipelineLayout({ bindGroupLayouts: [none, blayout] })
        const P = (entryPoint: string) => dev.createComputePipeline({ layout: pl, compute: { module, entryPoint } })
        bins = { layout: blayout, empty: dev.createBindGroup({ layout: none, entries: [] }), clear: P('crowd_clear'), count: P('crowd_count'), scan: P('crowd_scan'), fill: P('crowd_fill'), sort: P('crowd_sort') }
      }
      this.coupled = { kernel, pipe, layout, bins }
    }
    const { pipe, layout, bins } = this.coupled
    if (!this.st2 || this.st2.size !== this.st.size) { this.st2?.destroy(); this.st2 = dev.createBuffer({ size: this.st.size, usage: GPU.STORAGE | GPU.COPY_SRC | GPU.COPY_DST }) }
    this.muDyn ??= dev.createBuffer({ size: CH * 256, usage: GPU.UNIFORM | GPU.COPY_DST })
    if (!this.sigBuf) this.sigBuf = dev.createBuffer({ size: (CH + 1) * 16, usage: GPU.STORAGE | GPU.COPY_DST })
    const B = (binding: number, buffer: any) => ({ binding, resource: { buffer } })
    let cb = this.crowdBufs
    if (bins && (!cb || cb.n !== n)) {
      // m: hash slots, a power of two at least twice the points; slot m holds the far-out points
      let m = 64; while (m < 2 * n) m *= 2
      for (const b of cb ? [cb.bu, cb.cnt, cb.beg, cb.items, cb.slot, cb.sorted] : []) b.destroy()
      const S = (bytes: number) => dev.createBuffer({ size: Math.max(16, bytes), usage: GPU.STORAGE | GPU.COPY_DST })
      cb = this.crowdBufs = { n, m, bu: dev.createBuffer({ size: 16, usage: GPU.UNIFORM | GPU.COPY_DST }), cnt: S((m + 1) * 4), beg: S((m + 2) * 4), items: S(n * 4), slot: S(n * 4), sorted: S(n * 48) }
      dev.queue.writeBuffer(cb.bu, 0, new Uint32Array([n, m, 0, 0]))
    }
    const common = [B(3, this.sigBuf), B(4, this.vbuf), B(5, this.nbOff), B(6, this.nbr), ...(bins && cb ? [B(7, cb.beg), B(8, cb.sorted)] : [])]
    const ab = dev.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.muDyn, size: 32 } }, B(1, this.st), B(2, this.st2), ...common] })
    const ba = dev.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.muDyn, size: 32 } }, B(1, this.st2), B(2, this.st), ...common] })
    const binsOf = (src: any) => bins && cb ? dev.createBindGroup({ layout: bins.layout, entries: [B(0, cb.bu), B(1, src), B(2, cb.cnt), B(3, cb.beg), B(4, cb.items), B(5, cb.slot), B(6, cb.sorted), B(7, this.vbuf)] }) : null
    const binA = binsOf(this.st), binB = binsOf(this.st2)
    const steps = pre.length / 4 - 1
    let inSt2 = false
    for (let k0 = 0; k0 < steps; k0 += CH) {
      const m = Math.min(CH, steps - k0), mu = new ArrayBuffer(m * 256)
      for (let k = 0; k < m; k++) { const f = new Float32Array(mu, k * 256, 2), u = new Uint32Array(mu, k * 256 + 8, 3); f[0] = dt; f[1] = damp; u[0] = n; u[1] = start + k0 + k; u[2] = k }
      dev.queue.writeBuffer(this.muDyn, 0, mu)
      dev.queue.writeBuffer(this.sigBuf, 0, pre.subarray(k0 * 4, (k0 + m + 1) * 4))
      const enc = dev.createCommandEncoder()
      for (let k = 0; k < m; k++) {
        if (bins && cb) {
          // the grid of the step before (the state this step reads)
          const bg = inSt2 ? binB : binA
          for (const [name, p, groups] of [['clear', bins.clear, Math.ceil((cb.m + 1) / 64)], ['count', bins.count, Math.ceil(n / 64)], ['scan', bins.scan, 1], ['fill', bins.fill, Math.ceil(n / 64)], ['sort', bins.sort, Math.ceil((cb.m + 1) / 64)]] as const) {
            if (this.skipPasses?.has(name)) continue
            const bp = enc.beginComputePass(); bp.setPipeline(p); bp.setBindGroup(0, bins.empty); bp.setBindGroup(1, bg); bp.dispatchWorkgroups(groups); bp.end()
          }
        }
        if (!this.skipPasses?.has('step')) { const pass = enc.beginComputePass(); pass.setPipeline(pipe); pass.setBindGroup(0, inSt2 ? ba : ab, [k * 256]); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end() }
        inSt2 = !inSt2
      }
      dev.queue.submit([enc.finish()])
    }
    if (inSt2) { const enc = dev.createCommandEncoder(); enc.copyBufferToBuffer(this.st2, 0, this.st, 0, this.st.size); dev.queue.submit([enc.finish()]) }
    await dev.queue.onSubmittedWorkDone()
  }
  private nbOff: any = null
  private nbr: any = null

  // ---- rigid pieces (mesh_view ≥ 0.1.20, bodies: pieces): the host's Rapier run gives each piece's pose per
  // step; one small upload per frame (8 vec4 per piece at most) and a pass that writes the motion state from
  // them, so everything that draws from the state (the surface, its shape and colour, the studio's grains) is
  // unchanged. Velocity: from the step before (what the force read, and a grain's colour).
  private ownerBuf: any = null
  private ownerOf: Uint32Array | null = null
  private poseBuf: any = null
  private poseU: any = null
  private posePipe: any = null
  /**
   * The state at one step: `now`/`before` 7 floats per piece (x, y, z, qx, qy, qz, qw) at this step and the one
   * before, `origin` 3 per piece (where each piece's vertices are measured from at rest), `owner` the piece of each
   * vertex (kept on the GPU while the same array comes again), hz the steps per second.
   */
  poseMotion(owner: Uint32Array, origin: Float32Array, now: Float32Array, before: Float32Array, hz: number): void {
    if (this.disposed || !this.st) return
    const dev = this.device, n = this.startState.length / 8, b = origin.length / 3
    if (owner.length !== n) return
    if (this.ownerOf !== owner || !this.ownerBuf) {
      this.ownerBuf?.destroy(); this.ownerBuf = dev.createBuffer({ size: Math.max(16, owner.byteLength), usage: GPU.STORAGE | GPU.COPY_DST })
      dev.queue.writeBuffer(this.ownerBuf, 0, owner); this.ownerOf = owner
    }
    const data = new Float32Array(b * 20)
    for (let k = 0; k < b; k++) {
      const o = k * 20
      data.set(now.subarray(k * 7, k * 7 + 3), o); data.set(now.subarray(k * 7 + 3, k * 7 + 7), o + 4)
      data.set(origin.subarray(k * 3, k * 3 + 3), o + 8)
      data.set(before.subarray(k * 7, k * 7 + 3), o + 12); data.set(before.subarray(k * 7 + 3, k * 7 + 7), o + 16)
    }
    if (!this.poseBuf || this.poseBuf.size < data.byteLength) { this.poseBuf?.destroy(); this.poseBuf = dev.createBuffer({ size: Math.max(80, data.byteLength), usage: GPU.STORAGE | GPU.COPY_DST }) }
    dev.queue.writeBuffer(this.poseBuf, 0, data)
    this.poseU ??= dev.createBuffer({ size: 16, usage: GPU.UNIFORM | GPU.COPY_DST })
    const head = new ArrayBuffer(16); new Uint32Array(head)[0] = n; new Float32Array(head)[1] = hz
    dev.queue.writeBuffer(this.poseU, 0, head)
    this.posePipe ??= dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code: poseWgsl }), entryPoint: 'place' } })
    const bg = dev.createBindGroup({ layout: this.posePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.poseU } }, { binding: 1, resource: { buffer: this.st } }, { binding: 2, resource: { buffer: this.vbuf } }, { binding: 3, resource: { buffer: this.ownerBuf } }, { binding: 4, resource: { buffer: this.poseBuf } }] })
    const enc = dev.createCommandEncoder(), pass = enc.beginComputePass()
    pass.setPipeline(this.posePipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end()
    dev.queue.submit([enc.finish()])
  }

  private fieldBufs: { nrm: any; nrmOf: Float32Array; now: any; before: any; r: any; u: any; pipe: any; bg: any; of: unknown[] } | null = null
  /**
   * A field living on the form (bodies=field) at one step: `now`/`before` its state (3 per vertex) at this step and
   * the one before, `normals` the engine's rest normals (sent once per render), `height` how far r.x lifts the
   * surface. 24 bytes per vertex per frame (the pose path took 80: each vertex a 'piece' with its rotation).
   * Returns the state buffer (vec4 per vertex) for the studio's surface and emission laws.
   */
  fieldMotion(normals: Float32Array, height: number, now: Float32Array, before: Float32Array, hz: number): unknown {
    if (this.disposed || !this.st) return null
    const dev = this.device, n = this.startState.length / 8
    if (now.length !== n * 3 || normals.length !== n * 3) return null
    let fb = this.fieldBufs
    const S = (bytes: number, extra = 0) => dev.createBuffer({ size: Math.max(16, bytes), usage: GPU.STORAGE | GPU.COPY_DST | extra })
    if (!fb || fb.now.size < now.byteLength) {
      if (fb) for (const b of [fb.nrm, fb.now, fb.before, fb.r, fb.u]) b.destroy()
      const pipe = fb?.pipe ?? dev.createComputePipeline({ layout: 'auto', compute: { module: dev.createShaderModule({ code: fieldWgsl }), entryPoint: 'grow' } })
      fb = this.fieldBufs = { nrm: S(normals.byteLength), nrmOf: new Float32Array(0), now: S(now.byteLength), before: S(now.byteLength), r: S(n * 16, GPU.VERTEX | GPU.COPY_SRC), u: dev.createBuffer({ size: 16, usage: GPU.UNIFORM | GPU.COPY_DST }), pipe, bg: null, of: [] }
    }
    // (the motion state and the rest positions are the renderer's: a new form makes new ones)
    if (fb.of[0] !== this.st || fb.of[1] !== this.vbuf) {
      const B = (k: number, b: any) => ({ binding: k, resource: { buffer: b } })
      fb.bg = dev.createBindGroup({ layout: fb.pipe.getBindGroupLayout(0), entries: [B(0, fb.u), B(1, this.st), B(2, this.vbuf), B(3, fb.nrm), B(4, fb.now), B(5, fb.before), B(6, fb.r)] })
      fb.of = [this.st, this.vbuf]
    }
    if (fb.nrmOf !== normals) { dev.queue.writeBuffer(fb.nrm, 0, normals); fb.nrmOf = normals }
    dev.queue.writeBuffer(fb.now, 0, now); dev.queue.writeBuffer(fb.before, 0, before)
    const head = new ArrayBuffer(16); new Uint32Array(head)[0] = n; const hf = new Float32Array(head); hf[1] = hz; hf[2] = height
    dev.queue.writeBuffer(fb.u, 0, head)
    const enc = dev.createCommandEncoder(), pass = enc.beginComputePass()
    pass.setPipeline(fb.pipe); pass.setBindGroup(0, fb.bg); pass.dispatchWorkgroups(Math.ceil(n / 64)); pass.end()
    dev.queue.submit([enc.finish()])
    return fb.r
  }
  /** the field state buffer read back (4 floats per vertex): for checking against the CPU reference */
  async fieldState(): Promise<Float32Array> {
    const fb = this.fieldBufs
    if (this.disposed || !fb) return new Float32Array(0)
    const dev = this.device, rd = dev.createBuffer({ size: fb.r.size, usage: GPU.MAP_READ | GPU.COPY_DST })
    const enc = dev.createCommandEncoder(); enc.copyBufferToBuffer(fb.r, 0, rd, 0, fb.r.size); dev.queue.submit([enc.finish()])
    await rd.mapAsync(MAP.READ); const out = new Float32Array(rd.getMappedRange().slice(0)); rd.unmap(); rd.destroy()
    return out
  }
  /** the motion state read back (8 floats per point): for checking against the CPU reference */
  async motionState(): Promise<Float32Array> {
    if (this.disposed) return new Float32Array(0)
    const dev = this.device, rd = dev.createBuffer({ size: this.startState.byteLength, usage: GPU.MAP_READ | GPU.COPY_DST })
    const enc = dev.createCommandEncoder(); enc.copyBufferToBuffer(this.st, 0, rd, 0, this.startState.byteLength); dev.queue.submit([enc.finish()])
    await rd.mapAsync(MAP.READ); const out = new Float32Array(rd.getMappedRange().slice(0)); rd.unmap(); rd.destroy()
    return out
  }
  private uniforms(w: number, h: number, yaw: number, pitch: number, tint: number[], scale: number, swell: number, f?: FieldDraw) {
    const sv = f?.s ?? [0, 0, 0, 0]
    this.device.queue.writeBuffer(this.ubuf, 0, new Float32Array([...mvp(yaw, pitch, this.center, this.radius, w / h), 0.4, 0.6, 1, 0, ...tint, 1, scale, swell * this.radius, 0, 0, ...this.center, 1, sv[0] ?? 0, sv[1] ?? 0, sv[2] ?? 0, sv[3] ?? 0, f?.t ?? 0, 0, 0, 0]))
  }

  static async create(canvas: HTMLCanvasElement): Promise<MeshRenderer | null> {
    const d = await gpuDevice()
    return d ? new MeshRenderer(d, canvas) : null
  }

  /** keepFrame: a form changing over time keeps the framing it had (the camera does not jump with each new form) */
  setMesh(vertices: ArrayLike<number>[] | Float32Array, faces: ArrayLike<number>[] | Uint32Array, keepFrame = false): void {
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
    if (!keepFrame || !this.radius) {
      this.center = lo.map((l, k) => (l + hi[k]!) / 2)
      this.radius = Math.max(1e-6, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 2)
    }
    const mk = (data: ArrayBufferView, usage: number) => {
      const b = this.device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPU.COPY_DST })
      this.device.queue.writeBuffer(b, 0, data)
      return b
    }
    this.vbuf?.destroy(); this.nbuf?.destroy(); this.ibuf?.destroy()
    this.vbuf = mk(pos, GPU.VERTEX | GPU.STORAGE); this.nbuf = mk(nrm, GPU.VERTEX | GPU.STORAGE); this.ibuf = mk(idx, GPU.INDEX | GPU.STORAGE)
    // for a deformed surface: the faces around each vertex (CSR), and the deformed positions and normals
    const nv = pos.length / 3, off = new Uint32Array(nv + 1), adj = new Uint32Array(idx.length)
    for (const v of idx) off[v + 1]!++
    for (let i = 0; i < nv; i++) off[i + 1]! += off[i]!
    const fill = off.slice(0, nv)
    for (let f = 0; f < idx.length / 3; f++) for (let k = 0; k < 3; k++) adj[fill[idx[f * 3 + k]!]!++] = f
    this.adjOff?.destroy(); this.adj?.destroy(); this.pout?.destroy(); this.nout?.destroy(); this.cout?.destroy(); this.lout?.destroy()
    this.adjOff = mk(off, GPU.STORAGE); this.adj = mk(adj.length ? adj : new Uint32Array(1), GPU.STORAGE)
    // the neighbours of each vertex for a motion's `l` (as rust/renat-ir motion::neighbours: ascending, each once)
    const sets: number[][] = Array.from({ length: nv }, () => [])
    for (let f = 0; f + 2 < idx.length; f += 3) for (const [a, b] of [[idx[f]!, idx[f + 1]!], [idx[f + 1]!, idx[f + 2]!], [idx[f + 2]!, idx[f]!]] as const) if (a !== b) { sets[a]!.push(b); sets[b]!.push(a) }
    const nOff = new Uint32Array(nv + 1), flat: number[] = []
    sets.forEach((x, i) => { const u = [...new Set(x)].sort((p, q) => p - q); for (const v of u) flat.push(v); nOff[i + 1] = flat.length })
    this.nbOff?.destroy(); this.nbr?.destroy()
    this.nbOff = mk(nOff, GPU.STORAGE); this.nbr = mk(flat.length ? Uint32Array.from(flat) : new Uint32Array(1), GPU.STORAGE)
    // VERTEX: the studio renderer (Three.js, same device) draws from them; COPY_SRC: read back where it cannot
    this.pout = this.device.createBuffer({ size: Math.max(16, nv * 16), usage: GPU.STORAGE | GPU.VERTEX | GPU.COPY_SRC }); this.nout = this.device.createBuffer({ size: Math.max(16, nv * 16), usage: GPU.STORAGE | GPU.VERTEX | GPU.COPY_SRC })
    this.cout = this.device.createBuffer({ size: Math.max(16, nv * 16), usage: GPU.STORAGE | GPU.VERTEX | GPU.COPY_SRC })
    this.lout = this.device.createBuffer({ size: Math.max(16, nv * 16), usage: GPU.STORAGE | GPU.VERTEX | GPU.COPY_SRC })
    const st = new Float32Array((pos.length / 3) * 8)
    for (let i = 0; i < pos.length / 3; i++) { st[i * 8] = pos[i * 3]!; st[i * 8 + 1] = pos[i * 3 + 1]!; st[i * 8 + 2] = pos[i * 3 + 2]!; st[i * 8 + 3] = 1 }
    this.st?.destroy(); this.startState = st; this.st = mk(st, GPU.STORAGE | GPU.COPY_SRC)
    this.ownerBuf?.destroy(); this.ownerBuf = null; this.ownerOf = null
    this.count = idx.length
  }

  /** scale about the mesh center; swell along normals as a fraction of the mesh radius */
  draw(yaw: number, pitch: number, tint = [0.5, 0.82, 0.78], scale = 1, swell = 0, field?: FieldDraw): void {
    if (this.disposed) return
    if (!this.vbuf) return
    const dpr = devicePixelRatio || 1
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h || !this.depth) {
      this.canvas.width = w; this.canvas.height = h
      this.depth?.destroy()
      this.depth = this.device.createTexture({ size: [w, h], format: 'depth24plus', usage: TEX.RENDER_ATTACHMENT })
    }
    this.uniforms(w, h, yaw, pitch, tint, scale, swell, field)
    const pp = this.pipeline(this.format, field?.wgsl || null, field?.colour || null, !!field?.motion, field?.light || null)
    const enc = this.device.createCommandEncoder()
    this.encodeDeform(enc, pp)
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
    const pp = this.pipeline('rgba8unorm', field?.wgsl || null, field?.colour || null, !!field?.motion, field?.light || null)
    const tex = dev.createTexture({ size: [w, h], format: 'rgba8unorm', usage: TEX.RENDER_ATTACHMENT | TEX.COPY_SRC })
    const dep = dev.createTexture({ size: [w, h], format: 'depth24plus', usage: TEX.RENDER_ATTACHMENT })
    const row = Math.ceil((w * 4) / 256) * 256
    const rd = dev.createBuffer({ size: row * h, usage: GPU.MAP_READ | GPU.COPY_DST })
    this.uniforms(w, h, yaw, pitch, tint, scale, swell, field)
    const enc = dev.createCommandEncoder()
    this.encodeDeform(enc, pp)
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

  /** the motion's state on the GPU (8 floats per point: position xyz, _, velocity xyz, _), when the form moves */
  motionBuffer(): { buf: any; count: number } | null { return this.st && !this.disposed && this.startState.length ? { buf: this.st, count: this.startState.length / 8 } : null }
  /** the device this renderer computes on (a studio renderer shares it: no copies between devices) */
  get gpuDevice(): any { return this.device }
  private disposed = false
  /**
   * Run this frame's deformation (shape field and/or motion, then normals) into this renderer's buffers without
   * drawing: for a renderer on the same device that draws from them (studio.ts). Null when nothing deforms the form.
   */
  deformInPlace(field?: FieldDraw): { pos: any; nrm: any; col: any | null; lit: any | null; count: number } | null {
    if (this.disposed) return null
    const sp = this.studioPipe(field)
    if (!sp) return null
    this.uniforms(1, 1, 0, 0, [1, 1, 1], 1, 0, field)
    const enc = this.device.createCommandEncoder()
    this.encodeDeform(enc, sp)
    this.encodeLight(enc, sp)
    this.device.queue.submit([enc.finish()])
    return { pos: this.pout, nrm: this.nout, col: sp.colour ? this.cout : null, lit: sp.lit ? this.lout : null, count: this.startState.length / 8 }
  }
  /**
   * The studio's pass: the deformation (identity when only a colour) and the work's colour expression in one
   * traversal of the vertices, into pout/nout/cout. Null when nothing deforms or colours the form.
   */
  private studioPipe(field?: FieldDraw): { deform: any; dbind: any; colour: boolean; lit: { pipe: any; bind: any } | null } | null {
    const colour = field?.colour || null, motion = !!field?.motion, wgsl = field?.wgsl || null, light = field?.light || null
    if (!wgsl && !motion && !colour && !light) return null
    if (!this.pout || !this.nout || !this.cout) return null
    // a colour that reads the field's state gets it where a field lives on the form (the same buffer the studio's
    // surface and emission laws read); elsewhere r = 0
    const fr = readsR(colour, 'colour') && this.fieldBufs ? this.fieldBufs.r : null, col = fr ? colour : noState(colour, 'colour')
    const key = `studio\n${wgsl ?? ''}\n${col ?? ''}\n${motion}\n${!!fr}`
    let deform = this.studioPipes.get(key)
    if (!deform) {
      deform = this.device.createComputePipeline({ layout: 'auto', compute: { module: this.device.createShaderModule({ code: deformWgsl(wgsl, motion, col, !!fr) }), entryPoint: 'deform' } })
      if (this.studioPipes.size > 8) this.studioPipes.delete(this.studioPipes.keys().next().value!)
      this.studioPipes.set(key, deform)
    }
    const B = (binding: number, buffer: any) => ({ binding, resource: { buffer } })
    const dbind = this.device.createBindGroup({ layout: deform.getBindGroupLayout(0), entries: [B(0, this.ubuf), ...(motion ? [] : [B(1, this.vbuf)]), B(2, this.nbuf), B(4, this.pout), ...(motion ? [B(3, this.st)] : []), ...(colour ? [B(5, this.cout)] : []), ...(fr ? [B(6, fr)] : [])] })
    // the light expression: a pass after the normals (it sees the deformed surface, as in the plain view)
    let lit: { pipe: any; bind: any } | null = null
    if (light && this.lout) {
      let pipe = this.lightPipes.get(light)
      if (!pipe) {
        pipe = this.device.createComputePipeline({ layout: 'auto', compute: { module: this.device.createShaderModule({ code: lightWgsl(noState(light, 'light')!) }), entryPoint: 'lit' } })
        if (this.lightPipes.size > 8) this.lightPipes.delete(this.lightPipes.keys().next().value!)
        this.lightPipes.set(light, pipe)
      }
      lit = { pipe, bind: this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [B(0, this.ubuf), B(1, this.pout), B(2, this.nout), B(3, this.lout)] }) }
    }
    return { deform, dbind, colour: !!colour, lit }
  }
  private studioPipes = new Map<string, any>()
  private lightPipes = new Map<string, any>()

  /**
   * The form as deformed (and coloured) this frame, read back: 4 floats per vertex each — for a renderer on
   * another device (studio.ts on WebGL 2). Null when nothing deforms or colours it (the rest pose).
   */
  async deformed(field?: FieldDraw): Promise<{ pos: Float32Array; nrm: Float32Array; col: Float32Array | null; lit: Float32Array | null } | null> {
    if (this.disposed) return null
    const sp = this.studioPipe(field)
    if (!sp) return null
    const dev = this.device, bytes = this.pout.size
    this.uniforms(1, 1, 0, 0, [1, 1, 1], 1, 0, field)
    const mk = () => dev.createBuffer({ size: bytes, usage: GPU.MAP_READ | GPU.COPY_DST })
    const rp = mk(), rn = mk(), rc = sp.colour ? mk() : null, rl = sp.lit ? mk() : null
    const enc = dev.createCommandEncoder()
    this.encodeDeform(enc, sp)
    this.encodeLight(enc, sp)
    enc.copyBufferToBuffer(this.pout, 0, rp, 0, bytes); enc.copyBufferToBuffer(this.nout, 0, rn, 0, bytes)
    if (rc) enc.copyBufferToBuffer(this.cout, 0, rc, 0, bytes)
    if (rl) enc.copyBufferToBuffer(this.lout, 0, rl, 0, bytes)
    dev.queue.submit([enc.finish()])
    await Promise.all([rp.mapAsync(MAP.READ), rn.mapAsync(MAP.READ), ...(rc ? [rc.mapAsync(MAP.READ)] : []), ...(rl ? [rl.mapAsync(MAP.READ)] : [])])
    const read = (b: any) => { const a = new Float32Array(b.getMappedRange().slice(0)); b.unmap(); b.destroy(); return a }
    const pos = read(rp), nrm = read(rn), col = rc ? read(rc) : null, lit = rl ? read(rl) : null
    return { pos, nrm, col, lit }
  }

  /**
   * Gives back this renderer's GPU memory (its buffers and textures; the shared device stays: other lanes and the
   * studio use it). For a lane that goes away; the renderer is not used after.
   */
  dispose(): void {
    // anything still on its way (a motion step, a read-back) finds it gone and does nothing (no work on freed buffers)
    this.disposed = true
    for (const k of Object.keys(this) as (keyof this)[]) {
      if (k === 'device') continue
      const v = this[k] as unknown as { destroy?: () => void } | null
      if (v && typeof v === 'object' && typeof v.destroy === 'function' && !(v instanceof Float32Array)) v.destroy()
    }
    const cb = (this as any).crowdBufs as Record<string, { destroy?: () => void }> | null
    if (cb) for (const b of Object.values(cb)) if (b && typeof b === 'object' && typeof b.destroy === 'function') b.destroy()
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

export { hueTint } from '../core/meshref.ts'

/** the crowd grid's pipelines (one module with the step) */
interface CrowdBins { layout: any; empty: any; clear: any; count: any; scan: any; fill: any; sort: any }
