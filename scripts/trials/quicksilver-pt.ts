/**
 * Quicksilver path traced (mesh_view 0.1.31 path_samples = 128): the same work, its film's light traced.
 *   node scripts/trials/quicksilver-pt.ts <dir>
 */
process.env.RENAT_PATH_SAMPLES = process.env.RENAT_PATH_SAMPLES ?? '128'
await import('./quicksilver.ts')
