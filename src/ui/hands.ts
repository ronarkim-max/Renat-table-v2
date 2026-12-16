/**
 * MediaPipe Hand Landmarker in the workspace (Apache-2.0: runtime @mediapipe/tasks-vision 1.4.0, model
 * hand_landmarker.task float16/1, sha256 FBC2A300…07CDE1 — served with the page from dist/ui/mediapipe, never fetched
 * while working). Loaded only when the camera asks for hands; on the GPU (WebGL) where it can, else the CPU.
 * Landmarks only leave here as channels (src/core/hand.ts): no image is kept or sent.
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'
import { HandTracker, type HandSample, type SeenHand } from '../core/hand.ts'

let loading: Promise<HandLandmarker | null> | null = null
export let handsDelegate: 'GPU' | 'CPU' | null = null
/** the landmarker (VIDEO mode, two hands), or null when this browser cannot run it */
export function handLandmarker(): Promise<HandLandmarker | null> {
  loading ??= (async () => {
    try {
      const files = await FilesetResolver.forVisionTasks(new URL('mediapipe', location.href).href)
      for (const delegate of ['GPU', 'CPU'] as const) {
        try {
          const h = await HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: new URL('mediapipe/hand_landmarker.task', location.href).href, delegate }, runningMode: 'VIDEO', numHands: 2 })
          handsDelegate = delegate
          return h
        } catch { /* the next delegate */ }
      }
    } catch { /* no runtime here */ }
    return null
  })()
  return loading
}
const seen = (r: { landmarks: { x: number; y: number; z: number }[][]; handedness?: { score: number }[][] }): SeenHand[] =>
  r.landmarks.map((landmarks, i) => ({ landmarks, score: r.handedness?.[i]?.[0]?.score ?? 1 }))

/** one video frame's hands as channels (timestamps in ms, increasing) */
export function handFrame(h: HandLandmarker, tr: HandTracker, video: HTMLVideoElement, nowMs: number): HandSample {
  return tr.frame(seen(h.detectForVideo(video, nowMs) as any), nowMs / 1000)
}

/** for checks: still images (data URLs) through the same model and tracker (IMAGE mode), and what it cost */
export async function handsOfImages(urls: string[], prefer: ('GPU' | 'CPU')[] = ['GPU', 'CPU']): Promise<{ delegate: string | null; results: { hands: number; ms: number; channels: HandSample; landmarks: number[][] }[] } | null> {
  const files = await FilesetResolver.forVisionTasks(new URL('mediapipe', location.href).href)
  let h: HandLandmarker | null = null
  for (const delegate of prefer) {
    try { h = await HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: new URL('mediapipe/hand_landmarker.task', location.href).href, delegate }, runningMode: 'IMAGE', numHands: 2 }); handsDelegate = delegate; break } catch { h = null }
  }
  if (!h) return null
  const results = []
  for (const u of urls) {
    const img = new Image(); img.src = u; await img.decode()
    // through a canvas (decoded pixels, as a video frame arrives), at the image's own size
    const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight
    cv.getContext('2d')!.drawImage(img, 0, 0)
    const t0 = performance.now(), r = h.detect(cv) as any, ms = performance.now() - t0
    results.push({ hands: r.landmarks.length, ms, channels: new HandTracker().frame(seen(r), 0), landmarks: r.landmarks.map((l: any[]) => l.flatMap(p => [p.x, p.y])) })
  }
  h.close()
  return { delegate: handsDelegate, results }
}

/**
 * The landmarker in a worker (V2-IMPL-79, src/ui/hand-worker.ts): the page hands it each frame as an ImageBitmap and
 * goes on; at most one frame is being read at a time (a frame that comes meanwhile is dropped — the newest hand
 * matters, not every hand), the newest result comes back by `onHands`.
 */
export class HandWorker {
  private w: Worker
  readonly ready: Promise<string | null>
  private busy = false
  private sentAt = 0
  onHands: (hands: SeenHand[], t: number, info: { ms: number; latency: number }) => void = () => {}
  dropped = 0
  constructor(prefer: ('GPU' | 'CPU')[] = ['GPU', 'CPU'], mode: 'VIDEO' | 'IMAGE' = 'VIDEO') {
    this.w = new Worker('hand-worker.js')
    let done: (d: string | null) => void = () => {}
    this.ready = new Promise(r => { done = r })
    this.w.onerror = () => done(null)
    this.w.onmessage = (e: MessageEvent) => {
      const m = e.data
      if ('ready' in m) { done(m.ready ? m.delegate : null); return }
      this.busy = false
      this.onHands(m.hands, m.t ?? 0, { ms: m.ms, latency: performance.now() - this.sentAt })
    }
    this.w.postMessage({ init: { base: location.href, prefer, mode } })
  }
  /** one frame (timestamps in ms, increasing; omitted: a still image); false when dropped because one is in flight */
  send(src: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap, t?: number): boolean {
    if (this.busy) { this.dropped++; return false }
    this.busy = true; this.sentAt = performance.now()
    void createImageBitmap(src as ImageBitmapSource).then(bm => this.w.postMessage({ frame: bm, t }, [bm]), () => { this.busy = false })
    return true
  }
  close(): void { this.w.terminate() }
}

/**
 * For checks: what reading hands costs the page's own thread, here or in the worker. A moving picture of a hand
 * (`url`, drifting on a canvas, as a camera stream into a video element) for `seconds`; each display frame reads
 * hands inline (detectForVideo on this thread) or sends the frame to the worker. Returns this thread's time per frame,
 * the display frames' intervals, how many frames got hands and the worker's latency.
 */
export async function handCost(url: string, how: 'inline' | 'worker', seconds = 4): Promise<Record<string, unknown>> {
  const img = new Image(); img.src = url; await img.decode()
  const cv = Object.assign(document.createElement('canvas'), { width: 640, height: 480 }), g = cv.getContext('2d')!
  const video = document.createElement('video'); video.muted = true; video.playsInline = true
  video.srcObject = cv.captureStream(30); document.body.append(video); video.style.cssText = 'position:fixed;left:-10000px;width:64px'
  const draw = (k: number) => { g.fillStyle = '#888'; g.fillRect(0, 0, 640, 480); g.drawImage(img, 40 + 20 * Math.sin(k / 15), 20, 560, 440) }
  draw(0); await video.play()
  const inline = how === 'inline' ? await handLandmarker() : null
  const wk = how === 'worker' ? new HandWorker() : null
  const delegate = how === 'inline' ? handsDelegate : await wk!.ready
  const main: number[] = [], gaps: number[] = [], det: number[] = [], lat: number[] = []
  let got = 0, k = 0, last = performance.now()
  if (wk) wk.onHands = (h, _t, i) => { if (h.length) got++; det.push(i.ms); lat.push(i.latency) }
  const end = performance.now() + seconds * 1000
  await new Promise<void>(res => {
    const tick = () => {
      const now = performance.now(); gaps.push(now - last); last = now
      draw(++k)
      const t0 = performance.now()
      if (inline) { const r = inline.detectForVideo(video, now) as any; if (r.landmarks.length) got++ }
      else wk!.send(video, now)
      main.push(performance.now() - t0)
      if (now < end) requestAnimationFrame(tick); else res()
    }
    requestAnimationFrame(tick)
  })
  await new Promise(r => setTimeout(r, 500))
  wk?.close(); video.remove()
  const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]! * 100) / 100 : null }
  return { how, delegate, frames: k, with_hands: got, dropped: wk?.dropped ?? 0, main_ms_p50: q(main, 0.5), main_ms_p95: q(main, 0.95), frame_gap_ms_p50: q(gaps.slice(5), 0.5), frame_gap_ms_p95: q(gaps.slice(5), 0.95), long_frames_over_50ms: gaps.slice(5).filter(x => x > 50).length, detect_ms_p50: q(det, 0.5), latency_ms_p50: q(lat, 0.5), latency_ms_p95: q(lat, 0.95) }
}

/** for checks: still images through the worker (IMAGE mode), as handsOfImages does on this thread */
export async function handsOfImagesInWorker(urls: string[], prefer: ('GPU' | 'CPU')[] = ['CPU']): Promise<{ delegate: string | null; results: { hands: number; channels: HandSample; landmarks: number[][] }[] }> {
  const wk = new HandWorker(prefer, 'IMAGE'), delegate = await wk.ready, results = []
  for (const u of urls) {
    const img = new Image(); img.src = u; await img.decode()
    const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight; cv.getContext('2d')!.drawImage(img, 0, 0)
    const hands = await new Promise<SeenHand[]>(res => { wk.onHands = h => res(h); wk.send(cv) })
    results.push({ hands: hands.length, channels: new HandTracker().frame(hands, 0), landmarks: hands.map(h => h.landmarks.flatMap(p => [p.x, p.y])) })
  }
  wk.close()
  return { delegate, results }
}
