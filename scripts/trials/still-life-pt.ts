/**
 * Still Life with Veil, path traced (64 samples a pixel, then Open Image Denoise): glass, brass and silk as matter.
 *   node scripts/trials/still-life-pt.ts <dir>
 */
process.env.RENAT_PATH_SAMPLES = process.env.RENAT_PATH_SAMPLES ?? '64'
await import('./still-life.ts')
