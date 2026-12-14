/**
 * Resonant Bowl, path traced (64 samples a pixel, then Open Image Denoise).
 *   node scripts/trials/resonant-bowl-pt.ts <dir>
 */
process.env.RENAT_PATH_SAMPLES = process.env.RENAT_PATH_SAMPLES ?? '64'
await import('./resonant-bowl.ts')
