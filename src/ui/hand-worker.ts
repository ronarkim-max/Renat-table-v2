/**
 * Hand Landmarker off the page's thread (V2-IMPL-79): the same pinned runtime and model as src/ui/hands.ts, in a
 * classic worker (MediaPipe loads its WASM glue with importScripts there). The page sends each camera frame as an
 * ImageBitmap (transferred, not copied) and gets back the landmarks only; it never waits for them. GPU (WebGL on an
 * OffscreenCanvas) where it can, else the CPU. No image is kept or sent anywhere.
 */
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'

let h: HandLandmarker | null = null
const ctx = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (m: unknown) => void }
ctx.onmessage = async (e: MessageEvent) => {
  const m = e.data as { init?: { base: string; prefer?: ('GPU' | 'CPU')[]; mode?: 'VIDEO' | 'IMAGE' }; frame?: ImageBitmap; t?: number }
  if (m.init) {
    try {
      const files = await FilesetResolver.forVisionTasks(new URL('mediapipe', m.init.base).href)
      for (const delegate of m.init.prefer ?? ['GPU', 'CPU']) {
        try {
          h = await HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: new URL('mediapipe/hand_landmarker.task', m.init.base).href, delegate }, runningMode: m.init.mode ?? 'VIDEO', numHands: 2, ...(delegate === 'GPU' ? { canvas: new OffscreenCanvas(1, 1) } : {}) })
          ctx.postMessage({ ready: true, delegate }); return
        } catch { h = null }
      }
    } catch (err) { ctx.postMessage({ ready: false, error: String(err) }); return }
    ctx.postMessage({ ready: false, error: 'no delegate' }); return
  }
  if (m.frame) {
    const t0 = performance.now()
    let r: { landmarks: { x: number; y: number; z: number }[][]; handedness?: { score: number }[][] } | null = null
    try { r = h ? (m.t === undefined ? h.detect(m.frame) : h.detectForVideo(m.frame, m.t)) as any : null } catch { r = null }
    m.frame.close()
    ctx.postMessage({ t: m.t, ms: performance.now() - t0, hands: r ? r.landmarks.map((landmarks, i) => ({ landmarks, score: r!.handedness?.[i]?.[0]?.score ?? 1 })) : [] })
  }
}
