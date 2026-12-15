/**
 * Path traced frames of the studio (mesh_view 0.1.31 `path_samples`): three-gpu-pathtracer's WebGPU path tracer
 * (MIT, Garrett Johnson and contributors) on the studio's own renderer and device — the same camera, lights, materials
 * and their TSL graphs (the work's surface laws are path traced as they are), the same environment, the same form
 * at the same instant. Light bounces between the forms, through glass, inside the bowl; shadows soften with the
 * light's size; reflections are exact. A frame is accumulated to a set number of samples with a fixed random
 * sequence, so a film is the same each time it is made, then denoised (Open Image Denoise).
 *
 * Not a second scene description: the trace scene is assembled from the studio's objects each frame. Only what the
 * tracer cannot read is restated: the form's drawn positions (they live in GPU buffers RENAT's compute writes) are
 * read back, and what its surface laws read (rest position and normal, the field's state) goes as the same named
 * attributes, packed per vertex by the tracer (its material graphs read custom attributes: scripts/vendor-patches.ts);
 * the environment is turned from the PMREM the raster studio samples into the equirect image the tracer
 * samples.
 */
import * as THREE from 'three/webgpu'
import { vec3, vec4, uv, pmremTexture, Fn, float } from 'three/tsl'
import { WebGPUPathTracer, OIDNDenoiser } from 'three-gpu-pathtracer/webgpu'
import { initUNetFromURL } from 'oidn-webgpu'

// the attributes its material graphs may read (scripts/vendor-patches.ts adds this to three-gpu-pathtracer 0.0.31)
declare module 'three-gpu-pathtracer/webgpu' { interface WebGPUPathTracer { customAttributes: string[] } }

export type TraceParts = {
  /** the form as drawn now: positions and normals (3 floats per vertex), faces, rest positions */
  form: { positions: Float32Array; normals: Float32Array; colours?: Float32Array | null; index: Uint32Array | null; rest: Float32Array; restNormals: Float32Array; fieldr?: Float32Array | null; material: THREE.Material | THREE.Material[]; groups?: { start: number; count: number; materialIndex: number }[] | null } | null
  /** other meshes as they are (the solid, the floor with its own law) */
  meshes: THREE.Mesh[]
  lights: THREE.Light[]
  /** the PMREM environment the raster studio uses, and its intensity */
  environment: THREE.Texture | null
  environmentIntensity: number
  /** how the environment is turned into the work's frame (a sky, the stage: their y up is the work's z up) */
  environmentRotation?: THREE.Euler
  background: THREE.Color | THREE.Texture | null
}

export class StudioTracer {
  private pt: WebGPUPathTracer
  private scene = new THREE.Scene()
  private envRT: THREE.RenderTarget | null = null
  private envOf: THREE.Texture | null = null
  private formMesh: THREE.Mesh | null = null
  private renderer: THREE.WebGPURenderer

  constructor(renderer: THREE.WebGPURenderer) {
    this.renderer = renderer
    this.pt = new WebGPUPathTracer(renderer)
    this.pt.stableNoise = true          // the same image for the same frame
    this.pt.customAttributes = ['restp', 'restn', 'fieldr'] // read by the surface laws (scripts/vendor-patches.ts)
    this.pt.renderDelay = 0; this.pt.fadeDuration = 0; this.pt.minSamples = 1
    this.pt.dynamicLowRes = false; this.pt.adaptiveFrameBudget = false
    this.pt.renderToCanvas = true
    this.pt.maxBounces = 8
    // a film frame, not an interactive view: many path steps per call (the default 250 000 keeps a page responsive).
    // (The PC's 5 s a sample at 960×540 was mostly something else: the view redrew itself between samples at its own
    // size and shot, and the tracer started over each time; studio.ts now holds the view still while it traces.)
    this.pt.frameBudget = 8_000_000
    // for measuring the tracer on a machine (a film's address: #film=…,tracer=kernel:mega;budget:1000000;bounces:6)
    const o = /tracer=([^,&]+)/.exec(typeof location === 'undefined' ? '' : decodeURIComponent(location.hash))?.[1]
    for (const kv of o?.split(';') ?? []) {
      const [k, v] = kv.split(':')
      if (k === 'kernel') (this.pt as any).useMegakernel(v === 'mega')
      else if (k === 'budget' && Number(v) > 0) this.pt.frameBudget = Number(v)
      else if (k === 'bounces' && Number(v) > 0) this.pt.maxBounces = Number(v)
    }
    this.pt.filterGlossyFactor = 0.25   // fewer fireflies from sharp highlights seen in rough surfaces
    // Open Image Denoise (Intel; oidn-webgpu) once the samples are in, guided by the tracer's albedo and normal: the
    // weights are served with the page (assets/oidn). 'complete' comes after it.
    // (the denoiser's own adaptive tiles: fixed tiles of up to 2048 px were faster in the container's software WebGPU,
    // 37 s → 22 s at 320×180, but on the PC's 6 GB GPU one 1280×720 tile pressed the tracer's memory: 0.3 s → 7.9 s
    // to denoise and 3.5 s → 158 s to trace a frame)
    try { this.pt.setDenoiser(new OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: new URL('oidn/rt_hdr_alb_nrm.tza', location.href).href })) } catch { /* no denoiser: the noisy frame */ }
  }

  /** the environment as an equirect image (2048 × 1024, half float), from the PMREM, made once per environment */
  private equirect(env: THREE.Texture): THREE.Texture {
    if (this.envOf === env && this.envRT) return this.envRT.texture
    this.envRT?.dispose()
    const rt = new THREE.RenderTarget(2048, 1024, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace })
    const dir = Fn(() => {
      // Three.js's equirect convention (equirectUV) turned round: u around y, v up
      const a = uv().x.sub(0.5).mul(Math.PI * 2), b = uv().y.sub(0.5).mul(Math.PI)
      return vec3(b.cos().mul(a.cos()), b.sin(), b.cos().mul(a.sin()))
    })()
    const m = new THREE.NodeMaterial()
    m.colorNode = vec4(pmremTexture(env, dir, float(0)).rgb, 1)
    const quad = new THREE.QuadMesh(m)
    const prev = this.renderer.getRenderTarget()
    this.renderer.setRenderTarget(rt); quad.render(this.renderer); this.renderer.setRenderTarget(prev)
    m.dispose()
    rt.texture.mapping = THREE.EquirectangularReflectionMapping
    this.envRT = rt; this.envOf = env
    return rt.texture
  }

  /**
   * One frame path traced to `samples` samples per pixel, drawn into the renderer's canvas at width × height.
   * Resolves when the frame is complete.
   */
  async frame(parts: TraceParts, camera: THREE.Camera, width: number, height: number, samples: number): Promise<void> {
    const s = this.scene
    s.clear()
    if (parts.form) {
      const f = parts.form, g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(f.positions, 3))
      g.setAttribute('normal', new THREE.BufferAttribute(f.normals, 3))
      // what the surface laws read, as the raster studio has them: rest position and normal, the field's state
      // (all of r; zero where no field lives) — packed per vertex by the tracer (customAttributes), not into uv lanes
      g.setAttribute('restp', new THREE.BufferAttribute(f.rest, 3)); g.setAttribute('restn', new THREE.BufferAttribute(f.restNormals, 3))
      g.setAttribute('fieldr', new THREE.BufferAttribute(f.fieldr ?? new Float32Array(f.positions.length), 3))
      if (f.index) g.setIndex(new THREE.BufferAttribute(f.index, 1))
      for (const q of f.groups ?? []) g.addGroup(q.start, q.count, q.materialIndex)
      if (f.colours) g.setAttribute('color', new THREE.BufferAttribute(f.colours, 3))
      this.formMesh?.geometry.dispose()
      this.formMesh = new THREE.Mesh(g, f.material)
      s.add(this.formMesh)
    }
    for (const m of parts.meshes) { const c = new THREE.Mesh(m.geometry, m.material); m.updateWorldMatrix(true, false); c.matrixAutoUpdate = false; c.matrix.copy(m.matrixWorld); c.matrixWorld.copy(m.matrixWorld); s.add(c) }
    for (const l of parts.lights) { const c = l.clone(); l.updateWorldMatrix(true, false); c.position.setFromMatrixPosition(l.matrixWorld); if ((l as any).target) { const t = new THREE.Object3D(); t.position.setFromMatrixPosition((l as any).target.matrixWorld); s.add(t); (c as any).target = t } s.add(c) }
    if (parts.environment) { s.environment = this.equirect(parts.environment); s.environmentIntensity = parts.environmentIntensity }
    s.environmentRotation.copy(parts.environmentRotation ?? new THREE.Euler()); s.backgroundRotation.copy(s.environmentRotation)
    s.background = parts.background instanceof THREE.Color ? parts.background : s.environment
    s.updateMatrixWorld(true)
    this.pt.maxSamples = samples
    this.renderer.setSize(width, height, false)
    const tb = performance.now()
    await this.pt.setScene(s, camera)
    const build = Math.round(performance.now() - tb)
    this.pt.reset()
    // accumulate until every pixel has its samples: the tracer says 'complete' (it builds and compiles first,
    // presenting nothing new meanwhile)
    let done = false, stage = '', denoiseAt = 0
    const onDone = () => { done = true }, onProgress = (e: any) => { if (e.stage === 'denoising' && !denoiseAt) denoiseAt = performance.now(); stage = e.stage; this.report?.(`${e.stage}${e.samples ? ' ' + Math.round(e.samples.min) + '/' + samples + ' (' + e.samples.avg.toFixed(1) + ' avg, ' + e.samples.samplesPerSecond.toFixed(2) + '/s)' : ''} · last ${this.last ? Math.round(this.last.ms / 1000) + ' s (build ' + Math.round(this.last.build / 1000) + ' s)' : '-'}`) }
    this.pt.addEventListener('complete', onDone); this.pt.addEventListener('progress', onProgress)
    const t0 = performance.now()
    try {
      while (!done && performance.now() - t0 < 600_000) {
        this.pt.renderSample()
        // the GPU's work drained, not the next animation frame (a film needs no display between samples)
        const dev = (this.renderer.backend as any).device
        if (dev?.queue?.onSubmittedWorkDone) await dev.queue.onSubmittedWorkDone(); else await new Promise<void>(r => requestAnimationFrame(() => r()))
      }
    } finally { this.pt.removeEventListener('complete', onDone); this.pt.removeEventListener('progress', onProgress) }
    const end = performance.now()
    this.last = { ms: Math.round(end - t0), build, done, stage, samples: Math.round((denoiseAt || end) - t0), denoise: denoiseAt ? Math.round(end - denoiseAt) : 0 }
  }
  /** the last frame (denoised when a denoiser ran) as linear light into a render target, sized to the frame */
  into(target: THREE.RenderTarget): void { this.pt.renderTo(target) }
  /** told the stage as it goes (a film shows it in the page title) */
  report: ((s: string) => void) | null = null
  /** the last frame: how long, whether it reached its samples, the stage it was in */
  last: { ms: number; build: number; done: boolean; stage: string; samples?: number; denoise?: number } | null = null

  dispose(): void { this.pt.dispose(); this.envRT?.dispose(); this.formMesh?.geometry.dispose() }
}
