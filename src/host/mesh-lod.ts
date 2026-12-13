/**
 * Drawn meshes made lighter without a visible change (meshoptimizer, MIT, Arseny Kapoulkine): the solid's surface
 * as the engine draws it (a fine marching-cubes mesh, most of its triangles on smooth stretches) is simplified to
 * within `error` metres of where it was, and its vertices compacted. The physics never sees this: only the picture.
 */
import { MeshoptSimplifier } from 'meshoptimizer'

export async function lighten(mesh: { vertices: number[]; faces: number[] }, error = 0.0012): Promise<{ vertices: number[]; faces: number[]; before: number; after: number }> {
  const before = mesh.faces.length / 3
  if (before < 2000) return { ...mesh, before, after: before }
  await MeshoptSimplifier.ready
  const pos = Float32Array.from(mesh.vertices), idx = Uint32Array.from(mesh.faces)
  // vertices at the same place made one first (marching cubes repeats them per cell: each repeat read as a border)
  const weld = MeshoptSimplifier.generatePositionRemap(pos, 3)
  for (let i = 0; i < idx.length; i++) idx[i] = weld[idx[i]!]!
  // absolute error in metres; borders kept where they are (a surface cut by its box ends there)
  const [simple] = MeshoptSimplifier.simplify(idx, pos, 3, 0, error, ['ErrorAbsolute', 'LockBorder'])
  const out = simple.slice()
  const [remap, unique] = MeshoptSimplifier.compactMesh(out)
  const verts = new Array<number>(unique * 3)
  for (let i = 0; i < remap.length; i++) { const r = remap[i]!; if (r < unique) { verts[3 * r] = pos[3 * i]!; verts[3 * r + 1] = pos[3 * i + 1]!; verts[3 * r + 2] = pos[3 * i + 2]! } }
  if (process.env.RENAT_LOD_LOG) console.error(`lighten: ${before} → ${out.length / 3} triangles, ${mesh.vertices.length / 3} → ${unique} vertices`)
  return { vertices: verts, faces: Array.from(out), before, after: out.length / 3 }
}
