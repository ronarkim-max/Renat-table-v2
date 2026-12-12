/**
 * Screen long pitch windows in the frequency domain. Only the lags through
 * maxLag are read, so n + maxLag samples suffice to avoid circular wrap.
 * This runs on batch observations only, never on a realtime callback.
 */
export function pitchCorrelations(v: Float64Array, a: number, n: number, mean: number, maxLag: number): Float64Array {
  const size = 2 ** Math.ceil(Math.log2(n + maxLag))
  const re = new Float64Array(size), im = new Float64Array(size)
  for (let i = 0; i < n; i++) re[i] = v[a + i]! - mean
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2)
  for (let k = 0; k < size / 2; k++) {
    const phi = -2 * Math.PI * k / size
    cos[k] = Math.cos(phi); sin[k] = Math.sin(phi)
  }
  fft(re, im, cos, sin)
  for (let i = 0; i < size; i++) {
    re[i] = re[i]! * re[i]! + im[i]! * im[i]!
    im[i] = 0
  }
  // The real part of the transform of the real power spectrum equals
  // the unscaled inverse. Keep the existing overlap normalization.
  fft(re, im, cos, sin)
  for (let lag = 0; lag <= maxLag; lag++) re[lag] = re[lag]! / (size * (n - lag))
  return re.subarray(0, maxLag + 1)
}

function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array): void {
  // Both calls start with a real input. Only re needs bit reversal.
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    while (j & bit) { j ^= bit; bit >>= 1 }
    j ^= bit
    if (i < j) { const t = re[i]!; re[i] = re[j]!; re[j] = t }
  }
  for (let half = 1; half < n; half *= 2) {
    const stride = n / (2 * half)
    for (let base = 0; base < n; base += 2 * half) {
      for (let i = base, k = 0; i < base + half; i++, k += stride) {
        const j = i + half
        const x = re[j]! * cos[k]! - im[j]! * sin[k]!
        const y = re[j]! * sin[k]! + im[j]! * cos[k]!
        re[j] = re[i]! - x; im[j] = im[i]! - y
        re[i] = re[i]! + x; im[i] = im[i]! + y
      }
    }
  }
}
