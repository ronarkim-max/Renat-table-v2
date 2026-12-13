/**
 * Shards, path traced (mesh_view 0.1.31 path_samples = 64, then Open Image Denoise): the glass as glass.
 *   node scripts/trials/shards-pt.ts <dir>
 */
process.env.RENAT_PATH_SAMPLES = process.env.RENAT_PATH_SAMPLES ?? '64'
await import('./shards.ts')
