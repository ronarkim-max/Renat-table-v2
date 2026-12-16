/**
 * Studio view of a mesh (2026-12-12, user direction: absorb a proven renderer rather than grow our own shader):
 * Three.js (MIT, pinned 0.187.0) draws the form with physically based shading — a physical material, image based
 * light from a studio environment (RoomEnvironment through PMREM), a key light with soft (VSM) shadows on a floor that
 * only takes shadows, ground-truth ambient occlusion (GTAO), AgX tone mapping and SMAA. The form itself — its
 * shape field, its motion, its normals — stays RENAT's (gpu.ts computes them; this takes the result). A view
 * setting of the workspace, not part of the work: the work is unchanged and other views draw it as before.
 * WebGPU where the browser has it, WebGL 2 otherwise (Three.js picks).
 */
import * as THREE from 'three/webgpu'
import { select, cameraViewMatrix, transformNormalToView, fog, densityFogFactor, positionWorld, wgslFn, wgsl, bumpMap, float, uv, rand, fract, smoothstep, positionLocal as posLocal, pass, mrt, output, normalView, vec4, vec3, vec2, packNormalToRGB, unpackRGBToNormal, sample, diffuseColor, metalness, roughness, storage, instanceIndex, positionLocal, length, mix, saturate, uniform, attribute, materialColor, normalLocal, normalize, dot, abs, texture as texNode } from 'three/tsl'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { ssr } from 'three/addons/tsl/display/SSRNode.js'
import { smaa } from 'three/addons/tsl/display/SMAANode.js'
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { godrays } from 'three/addons/tsl/display/GodraysNode.js'
import { StudioTracer } from './trace.ts'
import { rayHit, faceOfTri } from '../core/pointer.ts'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { StageEnvironment } from './stage-env.ts'
import { SkyMesh } from 'three/addons/objects/SkyMesh.js'

export interface StudioLook { roughness: number; metalness: number; clearcoat: number; exposure: number; ao: boolean; transmission?: number; ior?: number; thickness?: number; sheen?: number; iridescence?: number }
export const STUDIO_DEFAULT: StudioLook = { roughness: 0.38, metalness: 0.0, clearcoat: 0.35, exposure: 1, ao: true }

/**
 * A colour with no NaN or infinity in it (else black). One bad pixel from a screen-space pass (seen with glass:
 * transmission under SSGI and SSR) spread through the blurs and the bloom until the whole frame was black.
 */
function finite3(v: any): any {
  const n = v.x.add(v.y).add(v.z)
  return select(n.lessThan(1e30).and(n.greaterThan(-1e30)), v, vec3(0, 0, 0))
}

export class StudioRenderer {
  private renderer: THREE.WebGPURenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000)
  private mesh: THREE.Mesh
  private geo = new THREE.BufferGeometry()
  private mat: THREE.MeshPhysicalNodeMaterial
  private key: THREE.DirectionalLight
  private floor: THREE.Mesh
  private pipeline: THREE.RenderPipeline | null = null
  private ready: Promise<void>
  private center = new THREE.Vector3()
  private radius = 1
  private count = 0
  readonly backend: Promise<string>
  /** resolves when the renderer has its device (WebGPU) or context (WebGL 2) */
  whenReady(): Promise<void> { return this.ready }

  private canvas: HTMLCanvasElement
  /** device: the GPU device RENAT's compute runs on (gpu.ts) — shared, so the deformed form never leaves the GPU */
  constructor(canvas: HTMLCanvasElement, look: StudioLook = STUDIO_DEFAULT, device?: unknown) {
    this.canvas = canvas
    this.renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: false, ...(device ? { device } : {}) } as any)
    this.renderer.toneMapping = THREE.AgXToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.VSMShadowMap
    this.scene.background = new THREE.Color(0x15171b)
    this.mat = new THREE.MeshPhysicalNodeMaterial({ color: 0x80d1c7, roughness: look.roughness, metalness: look.metalness, clearcoat: look.clearcoat, clearcoatRoughness: 0.25, side: THREE.DoubleSide })
    this.mesh = new THREE.Mesh(this.geo, this.mat)
    this.mesh.castShadow = true; this.mesh.receiveShadow = true
    this.scene.add(this.mesh)
    this.key = new THREE.DirectionalLight(0xffffff, 2.2)
    this.key.castShadow = true
    this.key.shadow.mapSize.set(2048, 2048)
    this.key.shadow.radius = 6
    this.key.shadow.blurSamples = 16
    this.key.shadow.bias = -0.0005
    this.scene.add(this.key, this.key.target)
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.shadowMat)
    this.floor.receiveShadow = true
    this.scene.add(this.floor)
    this.ready = this.renderer.init().then(() => {
      this.pmrem = new THREE.PMREMGenerator(this.renderer)
      this.roomEnv = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture
      this.scene.environment = this.roomEnv
      this.scene.environmentIntensity = 0.9
      // SMAA decodes its two lookup textures from images, asynchronously: frames drawn before they arrive are not
      // antialiased (PC GTX 1660, 2026-12-12). Ready means they are in.
      // The chain is then built once more and that one is drawn with: on a device shared with RENAT's compute, the
      // chain built at start-up drew differently (jagged silhouettes, other occlusion: 3-17 % of pixels), while one
      // built afterwards matches a renderer on its own device to 16 pixels in 256000 (PC, 6acacc9).
      this.pipeline = this.post(look.ao)
      return this.smaaReady().then(() => { const first = this.pipeline; this.pipeline = this.post(look.ao); (first as { dispose?: () => void } | null)?.dispose?.(); return this.smaaReady() })
        // the scene's shaders compiled before the first frame (PC: the first studio frame during playback took
        // 240-590 ms while they compiled; now that happens while the studio comes up)
        .then(() => (this.renderer as { compileAsync?: (s: THREE.Object3D, c: THREE.Camera) => Promise<void> }).compileAsync?.(this.scene, this.camera))
        // and the post passes (occlusion, antialiasing), which compile on their first render: one frame drawn now,
        // before anything is shown (PC: compiling the scene alone left a 518 ms first frame with occlusion on)
        .then(() => { this.drawNow(0.6, 0.5) })
    }).then(() => {})
    this.backend = this.ready.then(() => ((this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2'))
  }

  /** scene pass → GTAO on its depth and normals → SMAA (the Three.js examples' chain) */
  private post(withAo: boolean, withDof = this.dofOn): THREE.RenderPipeline {
    this.aoOn = withAo; this.dofOn = withDof
    const p = new THREE.RenderPipeline(this.renderer)
    const scenePass = pass(this.scene, this.camera)
    let image: any = scenePass
    // what the passes after the scene read: its normals always (with occlusion), its diffuse colour for bounced
    // light, its metalness and roughness for reflections
    const reflect = withAo && this.reflectOn
    // (metalness and roughness share one image: five half-float images are 40 bytes a pixel, past WebGPU's default
    // limit of 32, and every pipeline of the scene failed to build, a black film; PC Quicksilver, SwiftShader WebGPU)
    if (withAo) scenePass.setMRT(mrt({ output, normal: packNormalToRGB(normalView), ...(this.giOn ? { diffuseColor } : {}), ...(reflect ? { metalrough: vec2(metalness, roughness) } : {}) }))
    // the normals packed in 8 bits, as in the Three.js examples (a quarter of the bytes)
    if (withAo) { const nt = scenePass.getTexture('normal'); nt.type = THREE.UnsignedByteType }
    if (withAo && this.giOn) {
      // light that bounces (mesh_view 0.1.22 `gi`): Three.js SSGI (screen-space indirect light and occlusion, after
      // SSRT3), its occlusion in place of GTAO's; no temporal filtering, so each frame is the same however often it
      // is drawn (a film stays byte for byte); the surfaces' own diffuse colour takes the bounced light
      const colour = scenePass.getTextureNode('output'), diffuse = scenePass.getTextureNode('diffuseColor'), depth = scenePass.getTextureNode('depth'), nrmTex = scenePass.getTextureNode('normal')
      const nrm = sample((uv: any) => unpackRGBToNormal(nrmTex.sample(uv)))
      const gi = ssgi(colour, depth, nrm, this.camera) as any
      gi.useTemporalFiltering = false
      gi.sliceCount.value = 3; gi.stepCount.value = 8
      gi.giIntensity = this.giU
      const g = gi // the node itself is the result (rgb: bounced light, a: occlusion)
      image = vec4(finite3(colour.rgb.mul(g.a).add(diffuse.rgb.mul(g.rgb))), colour.a)
    } else if (withAo) {
      const colour = scenePass.getTextureNode('output'), depth = scenePass.getTextureNode('depth'), nrmTex = scenePass.getTextureNode('normal')
      const nrm = sample((uv: any) => unpackRGBToNormal(nrmTex.sample(uv)))
      const aoPass = ao(depth, nrm, this.camera)
      aoPass.resolutionScale = 1 // at half resolution its noise drew dotted lines in narrow gaps (between a coil's turns)
      image = vec4(colour.rgb.mul(aoPass.getTextureNode().x), colour.a)
    }
    if (reflect) {
      // reflections (mesh_view 0.1.25 `reflect`): Three.js SSR, the single mirror ray softened by roughness (not the
      // stochastic kind, which needs a temporal denoiser: each frame stays the same however often it is drawn); metal
      // only
      const depth = scenePass.getTextureNode('depth'), nrmTex = scenePass.getTextureNode('normal')
      const nrm = sample((uv: any) => unpackRGBToNormal(nrmTex.sample(uv)))
      const mr = scenePass.getTextureNode('metalrough'), metal = mr.r
      // what it reflects: the scene's own colour image (SSR samples it at the hit; the occlusion-shaded colour is an
      // expression, not an image, and with it the SSR shader failed to build, "colorNode.sample is not a function",
      // so it drew nothing at all)
      const r = ssr(scenePass.getTextureNode('output'), depth, nrm, { metalnessNode: metal, roughnessNode: mr.g, reflectNonMetals: false, camera: this.camera } as any) as any
      r.maxDistance.value = Math.max(1, this.restRadius * 3); r.thickness.value = Math.max(0.02, this.restRadius * 0.05); r.quality.value = 0.6
      // added to the colour, on metal only. SSR's rgb is already the reflection weighed by its fall-off and Fresnel,
      // and its alpha is the hit's distance (for its blur), not a strength: mixing by it, as before, mixed the frame
      // toward black wherever SSR wrote nothing, since its target is cleared to (0, 0, 0, 1) behind an opaque canvas
      // (read back: every pixel of Wind chimes; PC and container mean 168 → 131). A miss adds nothing now.
      image = vec4(image.rgb.add(finite3(r.rgb).mul(this.reflectU).mul(saturate(metal))), image.a)
    }
    // light in the air (mesh_view 0.1.30 `godrays`): the key light's shafts through the scene's shadows (Three.js
    // GodraysNode: raymarched through the shadow map, its noise fixed per pixel, so the same frame each time),
    // added in the light's own colour
    if (this.godraysOn) {
      const gr = godrays(scenePass.getTextureNode('depth'), this.camera, this.key) as any
      gr.raymarchSteps.value = 48; gr.density.value = 0.9; gr.maxDensity.value = 0.6
      image = vec4(image.rgb.add(vec3(gr.r).mul(this.keyColourU).mul(this.godraysU)), image.a)
    }
    // the lens (mesh_view 0.1.19): depth of field from the scene's own depth, before antialiasing
    if (withDof) image = dof(image, scenePass.getViewZNode(), this.focusU, this.focalU, this.bokehU)
    // the finish (mesh_view 0.1.27): bloom on the linear light, then the vignette and a grain of the work's own time
    // (Three.js FilmNode reads the wall clock: a film would differ each time; this one is the same frame for frame)
    p.outputNode = this.smaaNode = smaa(this.finish(image))
    return p
  }
  /** bloom on the linear light, the vignette, the grain of the work's time: the raster chain's end and a traced frame's */
  private finish(image: any): any {
    if (this.bloomOn) image = vec4(image.rgb.add(finite3((bloom(image, this.bloomU, 0.4, 1.0) as any).rgb)), image.a)
    const d = uv().sub(0.5).mul(vec2(1.25, 1)).length()
    const vig = mix(float(1), smoothstep(0.85, 0.25, d), this.vignetteU)
    const g = rand(uv().mul(vec2(1931.7, 1129.3)).add(fract(this.surfT.mul(0.6180339)))).sub(0.5)
    return vec4(image.rgb.mul(vig).mul(g.mul(this.grainU).mul(0.35).add(1)), image.a)
  }
  private traceRT: THREE.RenderTarget | null = null
  private tracePipe: THREE.RenderPipeline | null = null
  private tracePipeBloom = false
  private godraysOn = false
  private godraysU = uniform(0)
  private keyColourU = uniform(new THREE.Color(1, 1, 1))
  private fogU = uniform(0)
  private fogColourU = uniform(new THREE.Color(0.08, 0.09, 0.1))
  /**
   * The air (mesh_view 0.1.30): `fog` thickens with distance toward the air's colour (the room's dark, or a pale
   * haze under a sky; per metre, 0 = clear), `godrays` the key light's shafts through it (the chain is rebuilt only
   * when they turn on or off).
   */
  setAir(fogK: number, godraysK: number, skyLit: boolean): void {
    if (!this.scene.fogNode) this.scene.fogNode = fog(this.fogColourU, densityFogFactor(this.fogU))
    this.fogU.value = Math.max(0, fogK) * 0.25
    if (skyLit) this.fogColourU.value.setRGB(0.5, 0.52, 0.56); else this.fogColourU.value.setRGB(0.012, 0.013, 0.016)
    this.keyColourU.value.copy(this.key.color).multiplyScalar(0.8)
    this.godraysU.value = Math.max(0, godraysK)
    const want = godraysK > 0
    if (want !== this.godraysOn) {
      // the shafts read the light's depth shadow map: PCF while they are on (the studio's soft VSM shadows keep
      // a colour map that GodraysNode cannot sample: its shader did not build)
      // (a light's shadow is built once for its type: the key light is made anew, as it was, for the other type)
      this.renderer.shadowMap.type = want ? THREE.PCFSoftShadowMap : THREE.VSMShadowMap
      const old = this.key, k = old.clone()
      k.shadow = old.shadow.clone(); k.shadow.map = null
      this.scene.remove(old, old.target); old.shadow.dispose(); old.dispose()
      this.key = k; this.scene.add(k, k.target); k.target.position.copy(old.target.position)
      for (const m of [this.mat, this.solidMat, this.floorMat, this.shadowMat]) if (m) m.needsUpdate = true
    }
    if (want !== this.godraysOn) { this.godraysOn = want; if (this.pipeline) { const old = this.pipeline as { dispose?: () => void }; this.pipeline = this.post(this.aoOn, this.dofOn); old.dispose?.() } }
  }
  private bloomOn = false
  private bloomU = uniform(0)
  private vignetteU = uniform(0)
  private grainU = uniform(0)
  /** The finish (mesh_view 0.1.27): bloom strength (the chain is rebuilt only when it turns on or off), vignette, grain. */
  setFinish(bloomK: number, vignette: number, grain: number): void {
    this.bloomU.value = Math.max(0, bloomK); this.vignetteU.value = Math.max(0, Math.min(1, vignette)); this.grainU.value = Math.max(0, Math.min(1, grain))
    const want = bloomK > 0
    if (want !== this.bloomOn) { this.bloomOn = want; if (this.pipeline) { const old = this.pipeline as { dispose?: () => void }; this.pipeline = this.post(this.aoOn, this.dofOn); old.dispose?.() } }
  }
  private reflectOn = false
  private reflectU = uniform(0)
  /** Reflections (mesh_view 0.1.25 `reflect`, 0..1 how much): the chain is rebuilt only when they turn on or off. */
  setReflect(k: number): void {
    this.reflectU.value = Math.max(0, Math.min(1, k))
    const want = k > 0
    if (want !== this.reflectOn) { this.reflectOn = want; if (this.pipeline) { const old = this.pipeline as { dispose?: () => void }; this.pipeline = this.post(this.aoOn, this.dofOn); old.dispose?.() } }
  }
  private aoOn = true
  private giOn = false
  private giU = uniform(0)
  /**
   * Bounced light (mesh_view 0.1.22 `gi`): 0 = none (ambient occlusion as before); more = the scene's own colours
   * lighting each other (SSGI intensity). The chain is rebuilt only when it turns on or off.
   */
  setGi(gi: number): void {
    this.giU.value = Math.max(0, gi)
    const want = gi > 0
    if (want !== this.giOn) { this.giOn = want; if (this.pipeline) { const old = this.pipeline as { dispose?: () => void }; this.pipeline = this.post(this.aoOn, this.dofOn); old.dispose?.() } }
  }
  private chainSize = ''
  private dofOn = false
  private focusU = uniform(5)
  private focalU = uniform(1)
  private bokehU = uniform(0)
  private focusOffset = 0
  private tone: 'agx' | 'neutral' | 'aces' = 'agx'
  /**
   * The work's lens and look (mesh_view 0.1.19): aperture 0 = all in focus (no depth-of-field pass at all); focus is
   * metres from the form's centre along the view (positive = farther), so time ranges rack focus; tone mapping
   * AgX (default), Neutral or ACES. The chain is rebuilt only when depth of field turns on or off.
   */
  setLens(aperture: number, focus: number, tone: 'agx' | 'neutral' | 'aces'): void {
    this.bokehU.value = Math.max(0, aperture); this.focusOffset = focus
    const want = aperture > 0
    if (this.pipeline && want !== this.dofOn) { const old = this.pipeline as { dispose?: () => void }; this.pipeline = this.post(this.aoOn, want); old.dispose?.() }
    if (tone !== this.tone) {
      this.tone = tone
      this.renderer.toneMapping = tone === 'aces' ? THREE.ACESFilmicToneMapping : tone === 'neutral' ? THREE.NeutralToneMapping : THREE.AgXToneMapping
      if (this.pipeline) (this.pipeline as { needsUpdate?: boolean }).needsUpdate = true
    }
  }
  private smaaNode: unknown = null
  /** resolves when the current SMAA node's lookup images have loaded */
  private smaaReady(): Promise<void> {
    const n = this.smaaNode as { _areaTexture?: { image?: HTMLImageElement }; _searchTexture?: { image?: HTMLImageElement } } | null
    const imgs = [n?._areaTexture?.image, n?._searchTexture?.image].filter((i): i is HTMLImageElement => !!i)
    return Promise.all(imgs.map(i => i.complete && i.naturalWidth > 0 ? undefined : new Promise<void>(r => { i.addEventListener('load', () => r(), { once: true }); i.addEventListener('error', () => r(), { once: true }) }))).then(() => {})
  }
  /** for checks: the post chain, full (default) / SMAA only / none; and whether Three.js runs in compatibility mode */
  setPost(mode: 'full' | 'smaa' | 'none'): void {
    const old = this.pipeline as { dispose?: () => void } | null
    this.pipeline = mode === 'none' ? null : this.post(mode === 'full')
    old?.dispose?.()
  }
  /**
   * The light the work asks for (mesh_view 0.1.16): the room (as before), or a physical sky (Three.js SkyMesh,
   * Preetham) whose sun gives the key light's direction and whose sky, rendered into an environment map, lights and
   * reflects in the form and stands behind it. One sun for all three. The sky is y-up; the work is z-up, so the
   * environment and background are turned a quarter about x and the sun mapped the same way. Rebuilt only when the
   * sun moves at least `stepDeg` (0.25 for films; the live view passes 1, each rebuild costing ~11 ms on the PC),
   * so a still sky costs nothing per frame.
   */
  setEnvironment(kind: 'room' | 'sky' | 'stage', elevationDeg = 35, azimuthDeg = -40, stepDeg = 0.25, clouds = 0, haze = 4): void {
    if (!this.pmrem) return
    if (kind === 'stage') {
      // the glass photographer's stage (stage-env.ts, 0.1.34): made once; turned into the work's z-up frame and about
      // its up axis by sun_azimuth (no rebuild: a rotation, so a swinging rig costs nothing a frame)
      if (this.envKind !== 'stage') {
        this.envKind = 'stage'
        this.stageEnv ??= this.pmrem.fromScene(new StageEnvironment(), 0.02).texture
        this.scene.environment = this.stageEnv; this.scene.background = new THREE.Color(0x020203)
        this.scene.backgroundIntensity = 1; this.scene.environmentIntensity = 1
        // a dim key: the stage's strips and box do the lighting, the key keeps a shadow under the form
        this.key.intensity = 0.6; this.sunDir = null; this.frameLights()
      }
      const a = (azimuthDeg + 40) * Math.PI / 180 // the default azimuth (-40) puts the strips behind the form
      this.scene.environmentRotation.set(Math.PI / 2, a, 0); this.scene.backgroundRotation.set(Math.PI / 2, a, 0)
      return
    }
    if (kind === 'room') {
      if (this.envKind !== 'room') {
        this.envKind = 'room'
        this.scene.environment = this.roomEnv; this.scene.background = new THREE.Color(0x15171b)
        this.scene.environmentRotation.set(0, 0, 0); this.scene.backgroundRotation.set(0, 0, 0); this.scene.backgroundIntensity = 1
        this.scene.environmentIntensity = 0.9; this.key.intensity = 2.2; this.sunDir = null; this.frameLights()
      }
      return
    }
    if (this.envKind === 'sky' && Math.abs(elevationDeg - this.sunEl) < stepDeg && Math.abs(azimuthDeg - this.sunAz) < stepDeg && Math.abs(clouds - this.air[0]) < 0.01 && Math.abs(haze - this.air[1]) < 0.05) return
    this.air = [clouds, haze]
    this.envKind = 'sky'; this.sunEl = elevationDeg; this.sunAz = azimuthDeg
    const e = (elevationDeg * Math.PI) / 180, a = (azimuthDeg * Math.PI) / 180
    // the sun in the work's frame (z up) and in the sky's (y up): (x, y, z)_work = (x, -z, y)_sky
    const w = new THREE.Vector3(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e))
    this.sky ??= new SkyMesh()
    this.sky.scale.setScalar(1000)
    this.sky.turbidity.value = haze; this.sky.rayleigh.value = 1.6; this.sky.mieCoefficient.value = 0.005; this.sky.mieDirectionalG.value = 0.8
    // clouds held still (their drift follows the renderer's own clock, which would make films differ run to run)
    const sk = this.sky as unknown as Record<string, { value: number } | undefined>
    if (sk.cloudCoverage) sk.cloudCoverage.value = clouds
    if (sk.cloudSpeed) sk.cloudSpeed.value = 0
    this.sky.sunPosition.value.set(w.x, w.z, -w.y)
    this.skyScene ??= new THREE.Scene()
    if (!this.skyScene.children.includes(this.sky)) this.skyScene.add(this.sky)
    // a sky is smooth: a 128 map is enough, and the same target is drawn into each time (PC, a sun moving every
    // frame during playback: the 256 map, made anew each time, added about 11 ms a frame)
    this.skyTarget = this.pmrem.fromScene(this.skyScene as unknown as THREE.Scene, 0, 0.1, 100, { size: 128, ...(this.skyTarget ? { renderTarget: this.skyTarget } : {}) } as any)
    this.skyEnv = this.skyTarget.texture
    this.scene.environment = this.skyEnv; this.scene.background = this.skyEnv
    this.scene.environmentRotation.set(Math.PI / 2, 0, 0); this.scene.backgroundRotation.set(Math.PI / 2, 0, 0)
    this.scene.environmentIntensity = 0.6
    // the sky behind the form, quieter than the light it gives (at full strength it washed the picture out and
    // flattened the form against it; container film of trial `sunset`)
    this.scene.backgroundIntensity = 0.3
    // the key light along the sun, dimming as it sets (no direct sun below the horizon)
    this.sunDir = w
    this.key.intensity = 3.0 * Math.max(0, Math.min(1, Math.sin(e) * 3))
    this.frameLights()
  }
  /** the next setEnvironment builds the sky anew (a film starts from no earlier sky: the same frames however one got there) */
  invalidateSky(): void { this.sunEl = NaN; this.sunAz = NaN }
  private pmrem: THREE.PMREMGenerator | null = null
  private roomEnv: THREE.Texture | null = null
  private skyEnv: THREE.Texture | null = null
  private skyTarget: THREE.RenderTarget | null = null
  private sky: SkyMesh | null = null
  private skyScene: THREE.Scene | null = null
  private envKind: 'room' | 'sky' | 'stage' = 'room'
  private stageEnv: THREE.Texture | null = null
  private sunEl = NaN
  private air: [number, number] = [NaN, NaN]
  private sunDir: THREE.Vector3 | null = null
  private sunAz = NaN

  /** for checks: the key light's shadow on or off */
  setShadows(on: boolean): void { this.key.castShadow = on; this.mesh.castShadow = on; this.renderer.shadowMap.enabled = on }
  get compatibilityMode(): boolean | null { return (this.renderer.backend as { compatibilityMode?: boolean }).compatibilityMode ?? null }

  /** The form: vertices and triangles (rest pose, or as deformed this frame: `pos`/`nrm` are 4 floats per vertex). */
  setMesh(vertices: ArrayLike<number>[] | Float32Array, faces: ArrayLike<number>[] | Uint32Array, keepShot = false): void {
    const pos = vertices instanceof Float32Array ? vertices : Float32Array.from((vertices as ArrayLike<number>[]).flatMap(v => [v[0]!, v[1]!, v[2]!]))
    const idx = faces instanceof Uint32Array ? faces : Uint32Array.from((faces as ArrayLike<number>[]).flatMap(f => { const o: number[] = []; for (let q = 1; q + 1 < f.length; q++) o.push(f[0]!, f[q]!, f[q + 1]!); return o }))
    // where each face's triangles start in the index (a world's parts are given in faces)
    if (faces instanceof Uint32Array) this.triStart = null
    else { const fs = faces as ArrayLike<number>[], st = new Uint32Array(fs.length + 1); for (let i = 0; i < fs.length; i++) st[i + 1] = st[i]! + Math.max(0, fs[i]!.length - 2) * 3; this.triStart = st }
    this.geo.dispose()
    this.boundPos = this.boundNrm = this.boundCol = this.boundLit = this.boundField = null; this.mesh.frustumCulled = true
    this.useWorkLight(false)
    this.geo = new THREE.BufferGeometry()
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3))
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1))
    this.geo.computeVertexNormals()
    this.geo.computeBoundingSphere()
    // the material's own coordinates: where each point is at rest (a surface law moves with the material it is in)
    this.restAttr = new THREE.BufferAttribute(pos.slice(), 3); this.restNrm = this.geo.getAttribute('normal') as THREE.BufferAttribute
    this.geo.setAttribute('restp', this.restAttr); this.geo.setAttribute('restn', this.restNrm)
    this.noField = new THREE.BufferAttribute(new Float32Array(pos.length), 3); this.geo.setAttribute('fieldr', this.noField)
    this.partId = new THREE.BufferAttribute(new Float32Array(pos.length / 3), 1); this.geo.setAttribute('partid', this.partId); this.partVerts = '[]'
    this.mesh.geometry = this.geo
    this.applyParts(this.geo)
    this.count = pos.length / 3
    const s = this.geo.boundingSphere!
    // a form changing over time keeps its shot (the camera does not jump with each new form)
    if (!keepShot || !this.framed) { this.restCenter.copy(s.center); this.restRadius = Math.max(1e-6, s.radius); this.framed = true; this.frameKey = 'null'; this.frameShot() }
  }

  /** true when this renderer draws on the given device (WebGPU), so it can take RENAT's buffers as they are */
  sharesDevice(device: unknown): boolean { return (this.renderer.backend as any).device === device }

  /**
   * Draw the form from RENAT's own GPU buffers (gpu.ts deformInPlace: 4 floats per vertex, positions and normals),
   * written by its compute each frame on the same device: no copy to the CPU and back. The buffers are handed to
   * Three.js as the backing store of two interleaved attributes (stride 16, xyz at 0).
   */
  bindGpuForm(pos: unknown, nrm: unknown, count: number, col: unknown | null = null, lit: unknown | null = null, fieldr: unknown | null = null): void {
    this.useVertexColours(col !== null)
    this.useWorkLight(lit !== null)
    if (this.boundPos === pos && this.boundNrm === nrm && this.boundCol === col && this.boundLit === lit && this.boundField === fieldr) return
    const index = this.geo.getIndex()
    const g = new THREE.BufferGeometry()
    const ip = new THREE.InterleavedBuffer(new Float32Array(count * 4), 4), inr = new THREE.InterleavedBuffer(new Float32Array(count * 4), 4)
    const ap = new THREE.InterleavedBufferAttribute(ip, 3, 0), an = new THREE.InterleavedBufferAttribute(inr, 3, 0)
    g.setAttribute('position', ap); g.setAttribute('normal', an)
    if (index) g.setIndex(index)
    if (this.restAttr && this.restAttr.count === count) { g.setAttribute('restp', this.restAttr); g.setAttribute('restn', this.restNrm!) }
    if (this.partId && this.partId.count === count) g.setAttribute('partid', this.partId)
    // Three.js keeps each attribute's GPU buffer in its backend record; one set beforehand is used as it is
    const be = this.renderer.backend as any
    be.get(ip).buffer = pos; be.get(inr).buffer = nrm
    if (col) { const ic = new THREE.InterleavedBuffer(new Float32Array(count * 4), 4); g.setAttribute('color', new THREE.InterleavedBufferAttribute(ic, 3, 0)); be.get(ic).buffer = col }
    if (lit) { const il = new THREE.InterleavedBuffer(new Float32Array(count * 4), 4); g.setAttribute('lightv', new THREE.InterleavedBufferAttribute(il, 3, 0)); be.get(il).buffer = lit }
    // the state of a field living on the form (gpu.ts fieldMotion, vec4 per vertex): what the surface and emission
    // laws read as r, the same buffer that made the form this frame; without one, r = 0
    if (fieldr) { const iF = new THREE.InterleavedBuffer(new Float32Array(count * 4), 4); g.setAttribute('fieldr', new THREE.InterleavedBufferAttribute(iF, 3, 0)); be.get(iF).buffer = fieldr }
    else if (this.noField && this.noField.count === count) g.setAttribute('fieldr', this.noField)
    ;(be.get(ip) as any).version = ip.version; (be.get(inr) as any).version = inr.version
    this.geo = g; this.mesh.geometry = g
    this.applyParts(g)
    this.mesh.frustumCulled = false // the GPU moves it: the CPU bounds would be stale
    this.boundPos = pos; this.boundNrm = nrm; this.boundCol = col; this.boundLit = lit; this.boundField = fieldr
  }
  private boundField: unknown = null
  /** r = 0 where no field lives (12 bytes a vertex, once per form) */
  private noField: THREE.BufferAttribute | null = null
  private boundLit: unknown = null
  private workLight = false
  /**
   * The work's light expression (gpu.ts light pass: the light vector per vertex; here 0.25 + 0.75·|n·l| per pixel,
   * as the plain view) multiplies the base colour; the environment, shadows and occlusion stay physical.
   */
  private useWorkLight(on: boolean): void {
    if (this.workLight === on) return
    this.workLight = on
    // per pixel, as the plain view: the interpolated light vector against the interpolated normal (both in the form's space)
    this.mat.colorNode = on ? vec4(materialColor.mul(abs(dot(normalize(normalLocal), attribute('lightv', 'vec3'))).mul(0.75).add(0.25)), 1.0) : null
    this.mat.needsUpdate = true
  }
  private boundPos: unknown = null
  private boundNrm: unknown = null
  private boundCol: unknown = null
  private vertexColours = false
  /** the work's colour expression, per vertex (it replaces the tint, as in the plain view) */
  private useVertexColours(on: boolean): void { if (this.vertexColours !== on) { this.vertexColours = on; this.mat.vertexColors = on; this.mat.needsUpdate = true } }

  /**
   * Grains (mesh_view 0.1.15 `grain`): every moving point as a small sphere at its position in the motion's own
   * state buffer (8 floats per point) on the shared device, coloured from the tint toward white by its speed —
   * the simulation is not copied or run again. Without a shared device: `setGrainsFrom` with the read-back state.
   */
  showGrains(radius: number, count: number, stateBuf: unknown | null): void {
    const key = `${radius}|${count}|${stateBuf === null ? 'cpu' : 'gpu'}`
    if (this.grainKey !== key || (stateBuf && this.grainBuf !== stateBuf)) {
      if (this.grains) { this.scene.remove(this.grains); this.grains.geometry.dispose(); (this.grains.material as THREE.Material).dispose() }
      const geo = new THREE.IcosahedronGeometry(radius, 1)
      const mat = new THREE.MeshPhysicalNodeMaterial({ roughness: this.mat.roughness, metalness: this.mat.metalness, clearcoat: this.mat.clearcoat })
      const g = new THREE.InstancedMesh(geo, mat, count)
      if (stateBuf) {
        const attr = new THREE.StorageInstancedBufferAttribute(new Float32Array(count * 8), 4)
        ;(this.renderer.backend as any).get(attr).buffer = stateBuf
        const st = storage(attr, 'vec4', count * 2).toReadOnly()
        const p = st.element(instanceIndex.mul(2)).xyz, v = st.element(instanceIndex.mul(2).add(1)).xyz
        mat.positionNode = positionLocal.add(p)
        mat.colorNode = mix(this.grainTint, vec3(1, 1, 1), saturate(length(v).div(this.grainVmax)))
        g.instanceMatrix.setUsage(THREE.StaticDrawUsage)
      } else mat.colorNode = this.grainTint
      g.castShadow = true; g.receiveShadow = true; g.frustumCulled = false
      this.scene.add(g)
      this.grains = g; this.grainKey = key; this.grainBuf = stateBuf
    }
    this.mesh.visible = false; this.grains!.visible = true
  }
  /** grains from a read-back state (no shared device) */
  setGrainsFrom(state: Float32Array): void {
    if (!this.grains) return
    const m = new THREE.Matrix4(), n = Math.min(this.grains.count, state.length / 8)
    for (let i = 0; i < n; i++) { m.makeTranslation(state[i * 8]!, state[i * 8 + 1]!, state[i * 8 + 2]!); this.grains.setMatrixAt(i, m) }
    this.grains.instanceMatrix.needsUpdate = true
  }
  hideGrains(): void { if (this.grains) this.grains.visible = false; this.mesh.visible = true }
  private grains: THREE.InstancedMesh | null = null
  private grainKey = ''
  private grainBuf: unknown = null
  private grainTint = uniform(new THREE.Color(0x80d1c7))
  private grainVmax = uniform(3)

  /** This frame's deformed positions and normals (from gpu.ts: 4 floats per vertex). */
  setDeformed(pos4: Float32Array, nrm4: Float32Array, col4: Float32Array | null = null, lit4: Float32Array | null = null): void {
    const n = Math.min(this.count, pos4.length / 4)
    this.useVertexColours(col4 !== null)
    if (lit4) {
      let l = this.geo.getAttribute('lightv') as THREE.BufferAttribute | undefined
      if (!l || l.count !== this.count) { l = new THREE.BufferAttribute(new Float32Array(this.count * 3), 3); this.geo.setAttribute('lightv', l) }
      for (let i = 0; i < n; i++) l.setXYZ(i, lit4[i * 4]!, lit4[i * 4 + 1]!, lit4[i * 4 + 2]!)
      l.needsUpdate = true
    }
    this.useWorkLight(lit4 !== null)
    if (col4) {
      let c = this.geo.getAttribute('color') as THREE.BufferAttribute | undefined
      if (!c || c.count !== this.count) { c = new THREE.BufferAttribute(new Float32Array(this.count * 3), 3); this.geo.setAttribute('color', c) }
      for (let i = 0; i < n; i++) c.setXYZ(i, col4[i * 4]!, col4[i * 4 + 1]!, col4[i * 4 + 2]!)
      c.needsUpdate = true
    }
    const p = this.geo.getAttribute('position') as THREE.BufferAttribute, q = this.geo.getAttribute('normal') as THREE.BufferAttribute
    // the normals as the GPU wrote them (area-weighted sums, as the zero-copy path draws them): normalizing them
    // here made the two paths shade differently (PC GTX 1660, 2026-12-12: 3 % of pixels, at silhouettes)
    for (let i = 0; i < n; i++) {
      p.setXYZ(i, pos4[i * 4]!, pos4[i * 4 + 1]!, pos4[i * 4 + 2]!)
      q.setXYZ(i, nrm4[i * 4]!, nrm4[i * 4 + 1]!, nrm4[i * 4 + 2]!)
    }
    p.needsUpdate = true; q.needsUpdate = true
    this.geo.computeBoundingSphere()
  }

  /**
   * The work's own floor, when its motion collides with a plane (a solid `p.z + c`: the floor at z = −c), so what
   * is seen standing is what the simulation stands on; null = the floor just under the form (the default).
   */
  setGround(z: number | null): void {
    if (z === this.ground) return
    this.ground = z
    this.frameShot()
  }
  /**
   * A moving floor (a moving plane solid under rigid pieces): its plane now (outward normal nx, ny, nz and offset d,
   * the plane n·p + d = 0), so the shadows fall on it where it is; null = the still floor. The framing stays.
   */
  setGroundPlane(pl: number[] | null): void {
    if (!pl || pl.length < 4) { if (this.planeSet) { this.floor.quaternion.identity(); this.planeSet = false; this.frameLights() } return }
    const n = new THREE.Vector3(pl[0], pl[1], pl[2]).normalize()
    this.floor.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n)
    // the plane's point nearest the form's centre (so the floor's square stays under it)
    const c = this.restCenter, d = n.dot(c) + pl[3]!
    this.floor.position.set(c.x - n.x * d, c.y - n.y * d, c.z - n.z * d)
    this.planeSet = true
  }
  private planeSet = false
  /**
   * The motion's solid when it is a surface (a bowl, a paddle; rigid pieces): drawn as matte stone, at its pose when
   * it moves (x, y, z, qx, qy, qz, qw), so what the pieces meet is seen. null = none drawn.
   */
  setSolid(sol: { mesh: { vertices: Float32Array; faces: Uint32Array }; pose: number[] | null } | null): void {
    if (!sol) { if (this.solid) { this.scene.remove(this.solid); this.solid.geometry.dispose(); this.solid = null; this.solidOf = null; this.solidSphere = null; this.solidBottom = null; this.frameShot() } return }
    if (this.solidOf !== sol.mesh) {
      if (this.solid) { this.scene.remove(this.solid); this.solid.geometry.dispose() }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(sol.mesh.vertices, 3))
      g.setIndex(new THREE.BufferAttribute(sol.mesh.faces, 1))
      g.computeVertexNormals()
      g.computeBoundingSphere(); this.solidSphere = g.boundingSphere!.clone(); g.computeBoundingBox(); this.solidBottom = g.boundingBox!.min.z
      this.solid = new THREE.Mesh(g, this.solidMat ??= new THREE.MeshPhysicalNodeMaterial({ color: 0x8c8780, roughness: 0.78, metalness: 0 }))
      this.solid.castShadow = true; this.solid.receiveShadow = true
      this.scene.add(this.solid); this.solidOf = sol.mesh
      this.frameShot()
    }
    const p = sol.pose
    if (p) { this.solid.position.set(p[0]!, p[1]!, p[2]!); this.solid.quaternion.set(p[3]!, p[4]!, p[5]!, p[6]!) }
    else { this.solid.position.set(0, 0, 0); this.solid.quaternion.identity() }
  }
  private restAttr: THREE.BufferAttribute | null = null
  private restNrm: THREE.BufferAttribute | null = null
  /** time and s1..s4 that surface laws read (set each frame) */
  readonly surfT = uniform(0)
  readonly surfS = uniform(new THREE.Vector4())
  setSurfaceTime(t: number, s: ArrayLike<number> | null): void { this.surfT.value = t; if (s) this.surfS.value.set(s[0] ?? 0, s[1] ?? 0, s[2] ?? 0, s[3] ?? 0) }
  private surfaceKeys: Record<string, string> = {}
  /**
   * A surface law (mesh_view 0.1.26): the work's own expressions, in the field language of its shape and motion,
   * compiled by the engine to WGSL and run per pixel. `colour` gives the base colour (linear rgb), `bump` a height
   * whose slopes tilt the shading normal. They read p and n where the material point is at rest (the form) or in the
   * solid's own frame, so a pattern stays with the material as it moves; t and s1..s4 as everywhere else.
   * WebGPU only (the WGSL runs as it is); on WebGL 2 the plain material stays. null = none.
   */
  /**
   * One world of things (mesh_view 0.1.35): the views joined to this one are parts of its form (their vertices and
   * faces follow its own, moved by the same poses), each drawn and traced with its own view's material and surface
   * laws — one mesh, one draw call per part, no second scene. Part 0 is this view's own form (its material as
   * before); `parts` are the others, by their faces. null: the form alone.
   */
  setParts(parts: { faces_from: number; faces_count: number; from?: number; count?: number; look: Partial<StudioLook>; tint: number[]; colour: string | null; bump: string | null; emission?: string | null }[] | null): void {
    const list = parts ?? []
    // which part each vertex is of (for picking on the GPU: the form as it moves, V2-IMPL-86)
    const vk = JSON.stringify(list.map(q => [q.from, q.count]))
    if (this.partId && vk !== this.partVerts) {
      this.partVerts = vk; const a = this.partId.array as Float32Array; a.fill(0)
      list.forEach((q, k) => { if (q.from !== undefined && q.count !== undefined) a.fill(k + 1, q.from, Math.min(a.length, q.from + q.count)) })
      this.partId.needsUpdate = true
    }
    while (this.partMats.length > list.length) this.partMats.pop()!.mat.dispose()
    list.forEach((q, k) => {
      let pm = this.partMats[k]
      if (!pm) { pm = { mat: new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, clearcoatRoughness: 0.25 }), key: '', law: { colour: null, bump: null, emission: null }, range: [0, 0] }; this.partMats[k] = pm }
      const m = pm.mat as any
      applyLook(m, q.look)
      m.color.setRGB(q.tint[0]!, q.tint[1]!, q.tint[2]!, THREE.SRGBColorSpace)
      const key = `${q.colour}\n${q.bump}\n${q.emission ?? null}`
      if (pm.key !== key && (this.renderer.backend as any).isWebGPUBackend) {
        pm.key = key; pm.law = { colour: q.colour, bump: q.bump, emission: q.emission ?? null }
        const nodes = this.lawNodes(`part${k + 1}`, q.colour, q.bump, attribute('restp', 'vec3'), attribute('restn', 'vec3'), normalLocal, false)
        m.colorNode = nodes.colour; m.normalNode = nodes.normal
        m.emissiveNode = q.emission ? this.lawNodes(`emit${k + 1}`, q.emission, null, attribute('restp', 'vec3'), attribute('restn', 'vec3'), normalLocal, false).colour.xyz : null
        m.needsUpdate = true
      }
      pm.range = [q.faces_from, q.faces_count]
    })
    const key = JSON.stringify(list.map(q => [q.faces_from, q.faces_count]))
    if (key !== this.partsKey) { this.partsKey = key; this.applyParts(this.geo) }
  }
  /**
   * A world's shot (0.1.35): framed on its still things — the view's own form and the joined views that do not move
   * — not on where moving things start (a cloth let go from two metres up, a marble above the bowl made everything
   * small in the picture). `ranges`: [from, count] of vertices; null: the whole form, as before.
   */
  frameOn(ranges: [number, number][] | null): void {
    const key = JSON.stringify(ranges)
    if (key === this.frameKey || !this.restAttr) return
    this.frameKey = key
    const a = this.restAttr.array as Float32Array, pts: THREE.Vector3[] = []
    if (ranges) for (const [f, c] of ranges) for (let i = f; i < f + c && i < this.count; i++) pts.push(new THREE.Vector3(a[3 * i], a[3 * i + 1], a[3 * i + 2]))
    if (!pts.length) { this.geo.computeBoundingSphere(); const s = this.geo.boundingSphere!; this.restCenter.copy(s.center); this.restRadius = Math.max(1e-6, s.radius) }
    else { const sp = new THREE.Sphere().setFromPoints(pts); this.restCenter.copy(sp.center); this.restRadius = Math.max(1e-6, sp.radius) }
    this.frameShot()
  }
  private frameKey = 'null'
  private partMats: { mat: any; key: string; law: { colour: string | null; bump: string | null; emission: string | null }; range: [number, number] }[] = []
  private partsKey = '[]'
  private triStart: Uint32Array | null = null
  /** the parts as groups of the geometry, one material each (the view's own first) */
  private applyParts(g: THREE.BufferGeometry): void {
    g.clearGroups()
    if (!this.partMats.length || !this.triStart) { this.mesh.material = this.mat; return }
    const st = this.triStart, at = (f: number) => st[Math.min(f, st.length - 1)]!
    const first = this.partMats[0]!.range[0]
    g.addGroup(0, at(first), 0)
    this.partMats.forEach((pm, k) => { const [f0, fc] = pm.range; g.addGroup(at(f0), at(f0 + fc) - at(f0), k + 1) })
    this.mesh.material = [this.mat, ...this.partMats.map(pm => pm.mat)]
  }
  /**
   * The form's light (mesh_view 0.1.37 `emission`): a law in the field language giving the light the surface sends
   * out (linear rgb radiance, per pixel, of the rest position p, n, t and s1..s4) — any thing of a world can be a lamp,
   * a glowing coal, a screen; its light reaches the others in the path tracer (sampled as a light), in the raster view
   * through bloom and the GI. null: none.
   */
  setEmission(wgsl: string | null): void {
    if (this.formEmit === wgsl) return
    this.formEmit = wgsl
    if (!(this.renderer.backend as any).isWebGPUBackend) return
    this.mat.emissiveNode = wgsl ? this.lawNodes('emit', wgsl, null, attribute('restp', 'vec3'), attribute('restn', 'vec3'), normalLocal, false).colour.xyz : null
    this.mat.needsUpdate = true
  }
  private formEmit: string | null = null
  setSurface(target: 'form' | 'solid' | 'floor', colour: string | null, bump: string | null): void {
    // the floor (0.1.29): with a law it is a material of its own, read where it is in the world; without, only the
    // shadows it catches over the background, as before
    if (target === 'floor') {
      const want = !!(colour || bump) && !!(this.renderer.backend as any).isWebGPUBackend
      if (want && !this.floorMat) this.floorMat = new THREE.MeshPhysicalNodeMaterial({ color: 0x77736c, roughness: 0.85, metalness: 0 })
      this.floor.material = want ? this.floorMat : this.shadowMat
      this.floor.receiveShadow = true
      if (!want) { this.surfaceKeys[target] = ''; return }
    }
    const mat = target === 'form' ? this.mat : target === 'solid' ? this.solidMat : this.floorMat
    if (!mat) return
    const key = `${colour}\n${bump}`
    if (this.surfaceKeys[target] === key) return
    this.surfaceKeys[target] = key
    if (target === 'form') this.formLaw = { colour, bump }
    if (!(this.renderer.backend as any).isWebGPUBackend) return
    const p = target === 'form' ? attribute('restp', 'vec3') : target === 'floor' ? positionWorld : posLocal, n = target === 'form' ? attribute('restn', 'vec3') : target === 'floor' ? vec3(0, 0, 1) : normalLocal
    const nodes = this.lawNodes(target, colour, bump, p, n, target === 'floor' ? vec3(0, 0, 1) : normalLocal, target === 'floor')
    mat.colorNode = nodes.colour; mat.normalNode = nodes.normal
    mat.needsUpdate = true
  }
  /** the noise functions as one code node, shared by every law of every material (the path tracer compiles all
   *  materials into one kernel: a second copy was a redeclaration) */
  private noiseCode: any = null
  private noiseOf = ''
  /**
   * A surface law's nodes: the colour, and the bump as a shading normal from the height's own slope — three more
   * evaluations a few tenths of a millimetre apart, in the law's coordinates — instead of screen-space derivatives
   * (the path tracer runs in a compute kernel, which has none: BumpMapNode failed to build there). Each law's
   * function gets a name of its own (`surface_solid`, `bump_floor`...), for the same reason.
   * `drawn`: the normal of the surface as drawn, in the object's space (the world's, for the floor).
   */
  lawNodes(tag: string, colour: string | null, bump: string | null, p: any, n: any, drawn: any, world: boolean): { colour: any; normal: any } {
    const split = (w: string | null, name: string) => { if (!w) return null; const i = w.indexOf(`fn ${name}(`); return i < 0 ? null : { helpers: w.slice(0, i), fn: w.slice(i).replace(`fn ${name}(`, `fn ${name}_${tag}(`) } }
    const c = split(colour, 'surface'), b = split(bump, 'bump')
    const helpers = (c?.helpers || b?.helpers || '').trim()
    if (helpers && helpers !== this.noiseOf) { this.noiseCode = wgsl(helpers); this.noiseOf = helpers }
    const inc = helpers ? [this.noiseCode] : []
    const t = this.surfT, s = this.surfS
    // a law that reads r (the field living on the form, V2-IMPL-70) gets it per vertex, interpolated like p; the
    // floor and a solid have no field (r = 0). The path tracer reads the same attributes (V2-IMPL-71: its material
    // graphs read custom attributes), so a traced frame sees all of r, as the raster one does
    const takesR = (f: string) => /, r: vec3f\)/.test(f.slice(0, f.indexOf('{'))), r = tag === 'floor' || tag === 'solid' ? vec3(0, 0, 0) : attribute('fieldr', 'vec3')
    const args = (f: string, q: any) => takesR(f) ? { p: q, n, t, s, r } : { p: q, n, t, s }
    const colourNode = c ? vec4((wgslFn(c.fn, inc) as any)(args(c.fn, p)), 1) : null
    let normal: any = null
    if (b) {
      const H = wgslFn(b.fn, inc) as any, e = 0.0004
      const h0 = H(args(b.fn, p))
      const g = vec3(H(args(b.fn, p.add(vec3(e, 0, 0)))).sub(h0), H(args(b.fn, p.add(vec3(0, e, 0)))).sub(h0), H(args(b.fn, p.add(vec3(0, 0, e)))).sub(h0)).div(e)
      const nb = drawn.sub(g.sub(drawn.mul(drawn.dot(g)))).normalize()
      normal = world ? cameraViewMatrix.mul(vec4(nb, 0)).xyz.normalize() : transformNormalToView(nb).normalize()
    }
    return { colour: colourNode, normal }
  }
  private solid: any = null
  private shadowMat = new THREE.ShadowMaterial({ opacity: 0.35 })
  private floorMat: any = null
  private solidSphere: THREE.Sphere | null = null
  private solidBottom: number | null = null
  private solidOf: unknown = null
  private solidMat: any = null
  /**
   * What the camera and the light take in. The form at rest; with a floor of the work's own, the whole fall as well:
   * from the form's top down to the floor and the spread across it (PC film of trial 22, 2026-12-12: framed on
   * the rest form, the settled pile sat half below the picture).
   */
  private frameShot(): void {
    let c = this.restCenter, r = this.restRadius
    const g = this.ground
    // with a solid drawn, it and the form together (Quicksilver: framed on the hanging balls alone, the bowl they fall
    // into was cut off at the bottom of the picture)
    if (this.solidSphere) {
      // (a solid that runs on as a floor counts only near the form: at most 2.2 times its reach from its centre)
      const sr = Math.min(this.solidSphere.radius, r * 2.2), sc = this.solidSphere.radius > r * 2.2 ? c.clone().lerp(this.solidSphere.center, 0.3) : this.solidSphere.center
      const u = new THREE.Sphere(c.clone(), r).union(new THREE.Sphere(sc, sr))
      c = u.center; r = u.radius * 0.92
    }
    if (g === null || g >= c.z + r) { this.center.copy(c); this.radius = r }
    else {
      const top = c.z + r
      // lower than halfway: the fall is brief, what settles on the floor stays (and spreads wider than the form)
      this.center.set(c.x, c.y, g + (top - g) * 0.4)
      this.radius = Math.max(r * 1.7, (top - g) * 0.6)
    }
    this.frameLights()
  }
  private restCenter = new THREE.Vector3()
  private aim = 0
  private zoom = 1
  /** the work's own shot (mesh_view 0.1.33): aim (m, up or down from the framed centre), zoom (× nearer) */
  setShot(aim: number, zoom: number): void { this.aim = Number.isFinite(aim) ? aim : 0; this.zoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1 }
  private restRadius = 1
  private framed = false
  private ground: number | null = null

  /** the floor and the key light around what is shown */
  private frameLights(): void {
    const r = this.radius, c = this.center
    // far past the view: the floor writes depth, and its edge against the background made ambient occlusion draw a line
    this.floor.scale.set(r * 200, r * 200, 1)
    // the work is z-up (right-handed): the floor lies in x–y just below the form
    // (with a solid drawn, under it: the floor cut the bowl through its middle)
    if (!this.planeSet) this.floor.position.set(c.x, c.y, this.ground ?? (this.solidBottom !== null ? Math.min(this.solidBottom - 0.002, this.restCenter.z - this.restRadius * 1.02) : this.restCenter.z - this.restRadius * 1.02))
    // the key light: the work's sun when it has a sky, else above and to the side
    if (this.sunDir) this.key.position.set(c.x + this.sunDir.x * r * 4.2, c.y + this.sunDir.y * r * 4.2, c.z + this.sunDir.z * r * 4.2)
    else this.key.position.set(c.x + r * 2.2, c.y - r * 1.6, c.z + r * 3.2)
    this.key.target.position.copy(c)
    const cam = this.key.shadow.camera as THREE.OrthographicCamera
    cam.left = -r * 3; cam.right = r * 3; cam.top = r * 3; cam.bottom = -r * 3; cam.near = 0.01; cam.far = r * 14
    cam.updateProjectionMatrix()
    // self-shadowing acne showed as a dotted line along a tube: offset the shadow lookup along the normal
    this.key.shadow.normalBias = r * 0.02
    this.camera.near = r * 0.01; this.camera.far = r * 400; this.camera.up.set(0, 0, 1)
  }

  /** Draw with the same orbit as the plain view (yaw about z, pitch above the x–y plane), tint, scale. */
  async draw(yaw: number, pitch: number, tint = [0.5, 0.82, 0.78], scale = 1): Promise<void> {
    await this.ready
    // a new light or material needs new shaders. The WebGL 2 backend compiles them in parallel and draws nothing
    // until they are done, and a still view is not drawn again, so the picture stayed the one from before (container,
    // Wind chimes: the default teal in the room although the work is brass under a sky). Compiled first, then drawn.
    const key = this.shaderKey()
    if (key !== this.compiledKey) { this.compiledKey = key; await this.renderer.compileAsync(this.scene, this.camera) }
    // not while a frame is being path traced: the view's own redraw, between the tracer's samples, set the canvas to
    // the view's size and the camera to the view's shot, so the tracer started over at another size and traced
    // another shot (container: a traced frame of Shards from a different place than its raster frame, the glass out
    // of the picture)
    if (this.tracing) return
    this.drawNow(yaw, pitch, tint, scale)
  }
  private tracing = false
  private compiledKey = ''
  private shaderKey(): string {
    return [JSON.stringify(this.surfaceKeys), this.renderer.shadowMap.type, (this.mat as any).transmission > 0, (this.mat as any).sheen > 0, (this.mat as any).iridescence > 0, this.envKind, this.scene.environment?.uuid, this.mat.metalness > 0, this.mat.clearcoat > 0, this.vertexColours, !!this.solid, !!this.grains?.visible, this.formEmit, this.partsKey, this.partMats.map(pm => [pm.key, pm.mat.transmission > 0, pm.mat.metalness > 0, pm.mat.clearcoat > 0, pm.mat.sheen > 0].join(':')).join(',')].join('|')
  }
  /**
   * One frame at a given size (a film's frame), read in the same task as it is drawn: a WebGPU canvas keeps its
   * picture only until it is shown, so reading it later can give an empty image.
   */
  async capture(yaw: number, pitch: number, tint: number[] | undefined, scale: number, width: number, height: number, type = 'image/png'): Promise<string> {
    await this.ready
    // a chain built anew for this size: its antialiasing images first, then the frame again (a film's first frame
    // after the size change would otherwise be drawn without antialiasing, and by timing)
    if (this.drawNow(yaw, pitch, tint, scale, width, height)) { await this.smaaReady(); this.drawNow(yaw, pitch, tint, scale, width, height) }
    return this.canvas.toDataURL(type)
  }
  /**
   * One frame drawn at a size and copied, in the same task, onto a 2D canvas of that size (for averaging the
   * instants of a film frame's shutter).
   */
  async captureInto(ctx: CanvasRenderingContext2D, yaw: number, pitch: number, tint: number[] | undefined, scale: number, width: number, height: number): Promise<void> {
    await this.ready
    if (this.drawNow(yaw, pitch, tint, scale, width, height)) { await this.smaaReady(); this.drawNow(yaw, pitch, tint, scale, width, height) }
    ctx.drawImage(this.canvas, 0, 0, width, height)
  }
  private formLaw: { colour: string | null; bump: string | null } = { colour: null, bump: null }
  private tracer: StudioTracer | null = null
  private traceMat: THREE.Material | null = null
  private traceMatKey = ''
  /** told how a traced frame goes */
  traceReport: ((s: string) => void) | null = null
  /** a GPU buffer of 4 floats per vertex (RENAT's compute writes the drawn form there), read back as 3 per vertex */
  private async readBack(buf: unknown, count: number): Promise<Float32Array> {
    const dev = (this.renderer.backend as any).device, U = (globalThis as any).GPUBufferUsage, M = (globalThis as any).GPUMapMode
    const size = count * 16, st = dev.createBuffer({ size, usage: U.COPY_DST | U.MAP_READ })
    const enc = dev.createCommandEncoder(); enc.copyBufferToBuffer(buf, 0, st, 0, size); dev.queue.submit([enc.finish()])
    await st.mapAsync(M.READ)
    const f4 = new Float32Array(st.getMappedRange().slice(0)); st.unmap(); st.destroy()
    const out = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) { out[3 * i] = f4[4 * i]!; out[3 * i + 1] = f4[4 * i + 1]!; out[3 * i + 2] = f4[4 * i + 2]! }
    return out
  }
  /**
   * One frame path traced (mesh_view 0.1.31 `path_samples`; trace.ts): the raster frame is drawn first (it places
   * the camera, the lights and the form at this instant), then the same scene is traced to `samples` per pixel
   * into the canvas and read. WebGPU only; elsewhere the raster frame stands.
   */
  async trace(yaw: number, pitch: number, tint: number[] | undefined, scale: number, width: number, height: number, samples: number, type = 'image/png'): Promise<string> {
    await this.ready
    this.tracing = true
    try { return await this.traceNow(yaw, pitch, tint, scale, width, height, samples, type) } finally { this.tracing = false }
  }
  /** where a traced frame's time went (ms): the raster frame, reading the form back, the tracer (scene, samples,
   *  denoising), the finish and the image — shown in a film's title, to find what to make faster */
  traceTimes: Record<string, number> = {}
  private async traceNow(yaw: number, pitch: number, tint: number[] | undefined, scale: number, width: number, height: number, samples: number, type: string): Promise<string> {
    const T0 = performance.now()
    if (this.drawNow(yaw, pitch, tint, scale, width, height)) { await this.smaaReady(); this.drawNow(yaw, pitch, tint, scale, width, height) }
    const T1 = performance.now()
    if (!(this.renderer.backend as any).isWebGPUBackend || samples <= 0) return this.canvas.toDataURL(type)
    this.tracer ??= new StudioTracer(this.renderer)
    this.tracer.report = this.traceReport
    const count = this.restAttr?.count ?? 0
    let form: any = null
    if (count > 0) {
      const positions = this.boundPos ? await this.readBack(this.boundPos, count) : (this.geo.getAttribute('position').array as Float32Array).slice()
      const normals = this.boundNrm ? await this.readBack(this.boundNrm, count) : (this.geo.getAttribute('normal').array as Float32Array).slice()
      const ix = this.geo.getIndex()
      // the form's material for the tracer: the same laws on the same attributes as the raster studio (rest position,
      // rest normal, field state: the tracer packs them per vertex, V2-IMPL-71) — made once per law and kept: a new
      // material is a new graph, and every new graph recompiles the tracer's kernels (a film frame each)
      let material: THREE.Material = this.mat
      if (this.formLaw.colour || this.formLaw.bump || this.formEmit) {
        const key = `${this.formLaw.colour}\n${this.formLaw.bump}\n${this.formEmit}`
        if (this.traceMatKey !== key) {
          const m = (this.mat as any).clone() as any
          const rp = attribute('restp', 'vec3'), rn = attribute('restn', 'vec3')
          const nodes = this.lawNodes('trace', this.formLaw.colour, this.formLaw.bump, rp, rn, normalLocal, false)
          m.colorNode = nodes.colour; m.normalNode = nodes.normal; m.vertexColors = false
          m.emissiveNode = this.formEmit ? this.lawNodes('traceemit', this.formEmit, null, rp, rn, normalLocal, false).colour.xyz : null
          this.traceMat?.dispose(); this.traceMat = m; this.traceMatKey = key
        }
        for (const k of ['roughness', 'metalness', 'clearcoat', 'clearcoatRoughness', 'transmission', 'ior', 'thickness', 'sheen', 'sheenRoughness', 'sheenColor', 'iridescence']) (this.traceMat as any)[k] = (this.mat as any)[k]
        material = this.traceMat!
      }
      // a world's parts (0.1.35): each its own material, its laws reading the same attributes
      const groups = this.geo.groups.length ? this.geo.groups.map(g => ({ start: g.start, count: g.count, materialIndex: g.materialIndex ?? 0 })) : null
      const materials = groups ? [material, ...this.partMats.map((pm, k) => this.traceMaterialOf(pm, k + 1))] : material
      // the work's colour per vertex (its `colour` expression, written by the GPU pass): traced as drawn (a traced
      // frame showed the form grey)
      const colours = !this.vertexColours ? null : this.boundCol ? await this.readBack(this.boundCol, count) : ((this.geo.getAttribute('color') as THREE.BufferAttribute | undefined)?.array as Float32Array | undefined)?.slice() ?? null
      const fieldr = this.boundField ? await this.readBack(this.boundField, count) : null
      form = { positions, normals, colours, index: ix ? Uint32Array.from(ix.array as ArrayLike<number>) : null, rest: this.restAttr!.array as Float32Array, restNormals: this.restNrm!.array as Float32Array, fieldr, material: materials, groups }
    }
    const T2 = performance.now()
    const meshes: THREE.Mesh[] = []
    if (this.solid) meshes.push(this.solid)
    if (this.floor.material !== this.shadowMat) meshes.push(this.floor)
    await this.tracer.frame({ form, meshes, lights: [this.key], environment: this.scene.environment, environmentIntensity: this.scene.environmentIntensity, environmentRotation: this.scene.environmentRotation, background: this.scene.background instanceof THREE.Color ? this.scene.background : null }, this.camera, width, height, samples)
    // the traced light (linear, half float) through the same finish as a raster frame: bloom, vignette, grain, then the
    // tone mapping. The tracer drew it straight to the canvas before, so a traced film lost its finish
    this.traceRT ??= new THREE.RenderTarget(width, height, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace })
    this.tracer.into(this.traceRT)
    if (!this.tracePipe || this.tracePipeBloom !== this.bloomOn) {
      ;(this.tracePipe as { dispose?: () => void } | null)?.dispose?.()
      const p = new THREE.RenderPipeline(this.renderer)
      p.outputNode = this.finish(vec4(texNode(this.traceRT.texture).rgb, 1))
      this.tracePipe = p; this.tracePipeBloom = this.bloomOn
    }
    this.tracePipe.render()
    const T3 = performance.now()
    const url = this.canvas.toDataURL(type)
    const L = this.tracer.last
    this.traceTimes = { raster: Math.round(T1 - T0), read: Math.round(T2 - T1), scene: L?.build ?? 0, samples: L?.samples ?? 0, denoise: L?.denoise ?? 0, finish: Math.round(T3 - T2 - (L ? L.ms + L.build : 0)), image: Math.round(performance.now() - T3) }
    return url
  }
  /** a part's material for the tracer: itself, or (with a law) a copy whose laws read the attributes the raster part
   *  reads — kept per law, as the form's is (a new graph recompiles the tracer's kernels) */
  private traceMaterialOf(pm: { mat: any; key: string; law: { colour: string | null; bump: string | null; emission: string | null } }, k: number): THREE.Material {
    if (!pm.law.colour && !pm.law.bump && !pm.law.emission) return pm.mat
    let t = this.partTrace.get(k)
    if (!t || t.key !== pm.key) {
      t?.mat.dispose()
      const m = pm.mat.clone()
      const rp = attribute('restp', 'vec3'), rn = attribute('restn', 'vec3')
      const nodes = this.lawNodes(`tracepart${k}`, pm.law.colour, pm.law.bump, rp, rn, normalLocal, false)
      m.colorNode = nodes.colour; m.normalNode = nodes.normal
      m.emissiveNode = pm.law.emission ? this.lawNodes(`traceemit${k}`, pm.law.emission, null, rp, rn, normalLocal, false).colour.xyz : null
      t = { key: pm.key, mat: m }; this.partTrace.set(k, t)
    }
    for (const q of ['color', 'roughness', 'metalness', 'clearcoat', 'clearcoatRoughness', 'transmission', 'ior', 'thickness', 'sheen', 'sheenRoughness', 'sheenColor', 'iridescence']) { const v = pm.mat[q]; if (v?.isColor) (t.mat as any)[q].copy(v); else if (v !== undefined) (t.mat as any)[q] = v }
    return t.mat
  }
  private partTrace = new Map<number, { key: string; mat: any }>()
  private partId: THREE.BufferAttribute | null = null
  private partVerts = '[]'
  private pickScene: THREE.Scene | null = null
  private pickMesh: THREE.Mesh | null = null
  private pickTarget: THREE.RenderTarget | null = null
  /**
   * Pointing at the form as it is now (V2-IMPL-86): the one pixel under (nx, ny) drawn again, the form only, with
   * each fragment's world position and part as its colour — read back from the GPU. Exact for what moves, deforms
   * and grows on the GPU (the CPU pick finds a moving thing where it rests). null when nothing is there.
   */
  async pickGpu(nx: number, ny: number): Promise<{ point: [number, number, number]; part: number; ms: number } | null> {
    const t0 = performance.now()
    if (!this.pickScene) {
      this.pickScene = new THREE.Scene()
      const m = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
      m.fragmentNode = vec4(positionWorld, attribute('partid', 'float').add(1))
      this.pickMesh = new THREE.Mesh(this.geo, m); this.pickMesh.frustumCulled = false
      this.pickScene.add(this.pickMesh)
      this.pickTarget = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: true })
    }
    const pm = this.pickMesh!
    pm.geometry = this.mesh.geometry; pm.matrixAutoUpdate = false; this.mesh.updateMatrixWorld(); pm.matrix.copy(this.mesh.matrixWorld); pm.matrixWorld.copy(this.mesh.matrixWorld)
    const size = new THREE.Vector2(); this.renderer.getDrawingBufferSize(size)
    const cam = this.camera.clone() as THREE.PerspectiveCamera
    cam.setViewOffset(size.x, size.y, Math.floor(((nx + 1) / 2) * size.x), Math.floor(((1 - ny) / 2) * size.y), 1, 1); cam.updateProjectionMatrix()
    const r = this.renderer as any, prev = r.getRenderTarget(), cc = new THREE.Color(), ca = r.getClearAlpha(); r.getClearColor(cc)
    r.setRenderTarget(this.pickTarget); r.setClearColor(0x000000, 0); r.clear(); r.render(this.pickScene, cam); r.setRenderTarget(prev); r.setClearColor(cc, ca)
    const px = await r.readRenderTargetPixelsAsync(this.pickTarget, 0, 0, 1, 1) as Float32Array
    if (!px || !(px[3]! >= 0.5)) return null
    return { point: [px[0]!, px[1]!, px[2]!], part: Math.round(px[3]!) - 1, ms: performance.now() - t0 }
  }
  /**
   * Pointing at the work (V2-IMPL-78): the place on the form under a point of the view as last drawn (nx, ny −1..1,
   * y up), in the work's own coordinates, and which face and which part of a world (0: the view's own form, k: the
   * k-th joined view) it is on. The form as the CPU has it: drawn from the CPU, the very triangles drawn; drawn from
   * RENAT's GPU buffers, the form at rest (exact for still things; a moving thing is found where it rests).
   */
  pick(nx: number, ny: number): { point: [number, number, number]; face: number; part: number; ms: number } | null {
    const t0 = performance.now()
    const idx = this.geo.getIndex()?.array, pa = this.geo.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute
    const pos = (pa as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? this.restAttr?.array : (pa as THREE.BufferAttribute).array
    if (!idx || !pos) return null
    this.mesh.updateMatrixWorld()
    const o = this.camera.position.clone(), d = new THREE.Vector3(nx, ny, 0.5).unproject(this.camera).sub(o)
    const inv = this.mesh.matrixWorld.clone().invert()
    const lo = o.clone().applyMatrix4(inv), ld = d.clone().transformDirection(inv)
    const h = rayHit([lo.x, lo.y, lo.z], [ld.x, ld.y, ld.z], pos, idx)
    if (!h) return null
    const w = new THREE.Vector3(...h.point).applyMatrix4(this.mesh.matrixWorld)
    const face = this.triStart ? faceOfTri(this.triStart, h.tri) : h.tri
    const k = this.partMats.findIndex(pm => face >= pm.range[0] && face < pm.range[0] + pm.range[1])
    return { point: [w.x, w.y, w.z], face, part: k + 1, ms: performance.now() - t0 }
  }
  /** where a point of the work is in the view as last drawn: [x, y] from the top left, 0..1; null when behind the eye */
  project(p: [number, number, number]): [number, number] | null {
    const v = new THREE.Vector3(...p).project(this.camera)
    if (!Number.isFinite(v.x) || v.z > 1 || v.z < -1) return null
    return [(v.x + 1) / 2, (1 - v.y) / 2]
  }
  /** for checks: one frame at the view's own size (as a lane draws), read in the same task */
  async drawAndRead(yaw: number, pitch: number): Promise<string> {
    await this.ready
    if (this.drawNow(yaw, pitch)) { await this.smaaReady(); this.drawNow(yaw, pitch) }
    return this.canvas.toDataURL('image/png')
  }
  /** draws one frame; true when the post chain was built anew for a new size (its SMAA images may still be loading) */
  private drawNow(yaw: number, pitch: number, tint = [0.5, 0.82, 0.78], scale = 1, width?: number, height?: number): boolean {
    const dpr = width ? 1 : devicePixelRatio || 1, w = width ?? Math.max(1, this.canvas.clientWidth), h = height ?? Math.max(1, this.canvas.clientHeight)
    this.renderer.setPixelRatio(dpr); this.renderer.setSize(w, h, false)
    // a new drawing size: the post chain built anew for it. Built for one size and then resized, it kept something of
    // the first size (occlusion above all; PC 388a12d-9d026d6: up to 132,000 pixels of different shading after one
    // resize), so a picture would depend on what was drawn before. Now the same size always gives the same picture.
    // (the pixel ratio too: the same pixels at ratio 1 and 2 kept different state; PC 6f1b1d5, 131,646 pixels)
    const px = `${w}x${h}@${dpr}`
    let rebuilt = false
    if (this.pipeline && this.chainSize && px !== this.chainSize) { const old = this.pipeline as { dispose?: () => void }; this.pipeline = this.post(this.aoOn, this.dofOn); old.dispose?.(); rebuilt = true }
    this.chainSize = px
    this.camera.aspect = w / h
    // the work's own shot (0.1.33): the aim raised or lowered by `aim` metres, nearer by `zoom` (both time-rangeable)
    const d = (this.radius * scale) / Math.sin((this.camera.fov * Math.PI) / 360) * 1.15 / Math.max(0.05, this.zoom)
    const at = this.center.clone(); at.z += this.aim
    this.camera.position.set(at.x + d * Math.cos(pitch) * Math.cos(yaw), at.y + d * Math.cos(pitch) * Math.sin(yaw), at.z + d * Math.sin(pitch))
    this.camera.lookAt(at)
    this.camera.updateProjectionMatrix()
    // the focal plane: the form's centre, moved by the work's focus; the depth in focus scales with the form
    this.focusU.value = Math.max(0.01, d + this.focusOffset); this.focalU.value = Math.max(1e-3, this.radius * scale * 0.35)
    this.mesh.scale.setScalar(scale)
    this.grains?.scale.setScalar(scale)
    ;(this.grainTint.value as THREE.Color).setRGB(tint[0]!, tint[1]!, tint[2]!, THREE.SRGBColorSpace)
    // with the work's colour per vertex the material is white (the colour replaces the tint, as in the plain view)
    if (this.vertexColours) this.mat.color.setRGB(1, 1, 1); else this.mat.color.setRGB(tint[0]!, tint[1]!, tint[2]!, THREE.SRGBColorSpace)
    if (this.pipeline) this.pipeline.render(); else this.renderer.render(this.scene, this.camera)
    return rebuilt
  }

  /** The work's material values (mesh_view 0.1.14 roughness, metalness, clearcoat, exposure) for the next frame. */
  setLook(l: Partial<StudioLook>): void {
    applyLook(this.mat, l)
    if (l.exposure !== undefined) this.renderer.toneMappingExposure = l.exposure
  }

  dispose(): void {
    ;(this.pipeline as { dispose?: () => void } | null)?.dispose?.()
    if (this.grains) { this.grains.geometry.dispose(); (this.grains.material as THREE.Material).dispose() }
    if (this.solid) { this.solid.geometry.dispose(); this.solidMat?.dispose() }
    this.geo.dispose(); this.mat.dispose(); this.renderer.dispose() // a device given to it is not destroyed (Three.js)
  }
}

/** a view's matter on a material (mesh_view 0.1.14, 0.1.32): its own form's, or a part's of a world (0.1.35) */
function applyLook(m: any, l: Partial<StudioLook>): void {
  if (l.roughness !== undefined) m.roughness = l.roughness
  if (l.metalness !== undefined) m.metalness = l.metalness
  if (l.clearcoat !== undefined) m.clearcoat = l.clearcoat
  // 0.1.32 the matter of the form (MeshPhysicalMaterial, path traced as they are): glass and liquids, cloth, films
  if (l.transmission !== undefined && m.transmission !== l.transmission) { m.transmission = l.transmission; m.needsUpdate = true }
  if (l.ior !== undefined) m.ior = l.ior
  if (l.thickness !== undefined) m.thickness = l.thickness
  if (l.sheen !== undefined && m.sheen !== l.sheen) { m.sheen = l.sheen; m.sheenRoughness = 0.5; m.sheenColor = new THREE.Color(1, 1, 1); m.needsUpdate = true }
  if (l.iridescence !== undefined && m.iridescence !== l.iridescence) { m.iridescence = l.iridescence; m.needsUpdate = true }
}
