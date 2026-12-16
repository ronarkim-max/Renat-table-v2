import type { Landmark } from '../src/core/hand.ts'

/**
 * A synthetic hand as the camera sees it (21 MediaPipe landmarks): in the person's own view (mirrored, y up) at
 * (x, y), `size` image heights from wrist to middle knuckle, rolled by `roll` turns, fingers curled by `curl`
 * (0 straight … 1 folded), thumb and index tips together when `pinch`; `flip` shows the back of the hand.
 */
export function hand({ x = 0.5, y = 0.5, size = 0.15, roll = 0, curl = 0, pinch = false, flip = false }) {
  const base: [number, number][] = [[0, 0], [-0.3, 0.25], [-0.45, 0.45], [-0.55, 0.65], [-0.6, 0.85], [-0.25, 0.9], [0, 0], [0, 0], [0, 0], [0, 1], [0, 0], [0, 0], [0, 0], [0.22, 0.95], [0, 0], [0, 0], [0, 0], [0.42, 0.85], [0, 0], [0, 0], [0, 0]]
  const pts = base.map(p => [...p] as [number, number])
  for (const m of [5, 9, 13, 17]) {
    let [px, py] = pts[m]!, a = Math.PI / 2
    for (let j = 1; j <= 3; j++) { a -= curl * 1.45; px += 0.33 * Math.cos(a); py += 0.33 * Math.sin(a); pts[m + j] = [px, py] }
  }
  if (curl > 0) pts[4] = [pts[3]![0] + 0.2 * (1 - curl), pts[3]![1] + 0.1 * (1 - curl)]
  if (pinch) pts[4] = [pts[8]![0] + 0.01, pts[8]![1]]
  const c = Math.cos(2 * Math.PI * roll), s = Math.sin(2 * Math.PI * roll)
  return pts.map(([u, v]): Landmark => {
    const uu = flip ? -u : u
    const X = x + size * (uu * c - v * s), Y = y + size * (uu * s + v * c)
    return { x: 1 - X, y: 1 - Y, z: 0 } // the camera's own image: not mirrored, y down
  })
}
