import { test } from 'node:test'
import assert from 'node:assert/strict'
import { archivedPrimitives, primitives, type NativeModule } from '../src/core/primitives.ts'
import { rasterize, unitNormals } from '../src/core/meshref.ts'

function evaluate(m: NativeModule, radius: number, turns: number, height: number) {
  const sides = 16, segments = 61
  const tube = m.create()
  tube.init({ segments, sides, radius, turns, tube: .12, depth: 0, height }, 0)
  const mesh = tube.step({}, 1, 24).mesh as { vertices: number[][]; faces: number[][] }
  const points = Float32Array.from(mesh.vertices.flat())
  const index = Uint32Array.from(mesh.faces.flat())
  const normals = unitNormals(points, index)
  const alignment: number[] = []
  for (let i = sides; i < mesh.vertices.length - sides; i++) {
    const u = Math.floor(i / sides) / (segments - 1), angle = 2 * Math.PI * turns * u
    const center = [radius * Math.cos(angle), radius * Math.sin(angle), height * u]
    alignment.push(center.reduce((sum, c, j) => sum + normals[3 * i + j]! * (points[3 * i + j]! - c) / .12, 0))
  }
  const coverage = (swell: number) => {
    const image = rasterize(points, index, 192, 192, { yaw: .6, pitch: .5, tint: [1, 1, 1], scale: .94, swell })
    return image.filter((v, i) => i % 4 === 3 && v > 0).length
  }
  const evidence = { radius, turns, height, outward: alignment.filter(x => x > 0).length, count: alignment.length,
    flat: coverage(0), swell: coverage(.035) }
  return evidence
}

for (const [radius, turns, height] of [[0, 0, 2], [0, 0, -2], [.6, 2, 2], [.6, 2, -2]] as const) {
  test('positive swell grows the outside of a regular sweep ' + [radius, turns, height].join('/'), () => {
    const key = 'renat.prim.sweep_tube'
    const current = evaluate(primitives().find(p => p.manifest.module.id === key)!, radius, turns, height)
    assert.equal(current.outward, current.count, JSON.stringify(current))
    assert.ok(current.swell > current.flat, JSON.stringify(current))
    const pinned = archivedPrimitives().find(p => p.manifest.module.id === key && p.manifest.module.version === '0.1.0')!
    const legacy = evaluate(pinned, radius, turns, height)
    assert.equal(legacy.outward, 0)
    assert.equal(current.flat, legacy.flat)
    assert.ok(legacy.swell < legacy.flat, JSON.stringify(legacy))
  })
}
