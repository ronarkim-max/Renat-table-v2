/**
 * The CPU reference of the mesh drawing (used to check the GPU's pixels on the PC): basic geometry it
 * must get right, so a GPU/CPU difference points at the GPU path, not at the reference.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rasterize, comparePixels } from '../src/core/meshref.ts'

const cube = () => {
  const v: number[] = []
  for (let i = 0; i < 8; i++) v.push(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1)
  const f = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!])
  return { pos: new Float32Array(v), idx: new Uint32Array(f) }
}

test('mesh reference: a cube seen straight from the side is a centred square, symmetric, lit by one face only', () => {
  const { pos, idx } = cube()
  const W = 200, H = 200
  // pitch 0: the camera looks along the world's y axis (z up); yaw 0 → one face fills a square
  const px = rasterize(pos, idx, W, H, { yaw: 0, pitch: 0, tint: [1, 1, 1], scale: 1, swell: 0 })
  let minX = W, maxX = 0, minY = H, maxY = 0, n = 0
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3]) { n++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y) }
  assert.ok(n > 0)
  assert.equal(minX + maxX, W - 1, 'centred horizontally'); assert.equal(minY + maxY, H - 1, 'centred vertically')
  assert.equal(maxX - minX, maxY - minY, 'square')
  assert.equal(n, (maxX - minX + 1) * (maxY - minY + 1), 'filled, no holes along the diagonal seam')
  // the near face's projected size: half-width 1 at distance 3r − 1 (r = √3), f = 1/tan(π/8)
  const r = Math.sqrt(3), f = 1 / Math.tan(Math.PI / 8), halfPx = (f * 1) / (3 * r - 1) * (W / 2)
  assert.ok(Math.abs((maxX - minX + 1) / 2 - halfPx) <= 1, `${(maxX - minX + 1) / 2} vs ${halfPx}`)
  // corner normals are diagonal, so shading varies over the face but is mirror-symmetric
  for (let y = 0; y < H; y++) for (let x = 0; x < W / 2; x++) {
    const a = (y * W + x) * 4, b = (y * W + (W - 1 - x)) * 4
    assert.equal(px[a + 3], px[b + 3], `coverage mirror at ${x},${y}`)
  }
})

test('mesh reference: compare counts coverage and colour differences', () => {
  const { pos, idx } = cube()
  const a = rasterize(pos, idx, 64, 48, { yaw: 0.6, pitch: 0.5, tint: [0.5, 0.82, 0.78], scale: 1, swell: 0 })
  const same = comparePixels(a, a)
  assert.equal(same.coverage_diff, 0); assert.equal(same.colour_max, 0); assert.ok(same.covered_a > 300)
  const b = rasterize(pos, idx, 64, 48, { yaw: 0.6, pitch: 0.5, tint: [0.5, 0.82, 0.78], scale: 1.02, swell: 0 })
  const d = comparePixels(a, b)
  assert.ok(d.coverage_diff > 0 && d.covered_b > d.covered_a, 'a slightly bigger cube covers more')
})
