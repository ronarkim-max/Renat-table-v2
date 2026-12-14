/**
 * Lanterns, path traced (64 samples a pixel, then Open Image Denoise): the lanterns are the light.
 *   node scripts/trials/lanterns-pt.ts <dir>
 */
process.env.RENAT_PATH_SAMPLES = process.env.RENAT_PATH_SAMPLES ?? '64'
await import('./lanterns.ts')
