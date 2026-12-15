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
