/**
 * Screen batch pitch candidates. Zero padding through n + maxLag prevents wrap
 * at the requested lags. Pack even and odd samples into one half-size FFT.
 * Caller requests at most n/2 lags. No state survives across observations.
 */
export function pitchCorrelations(v: Float64Array, a: number, n: number, mean: number, maxLag: number): Float64Array {
  const size = 2 ** Math.ceil(Math.log2(n + maxLag)) / 2
  const re = new Float64Array(size), im = new Float64Array(size)
  for (let i = 0; i < n; i += 2) {
    re[i / 2] = v[a + i]! - mean
    if (i + 1 < n) im[i / 2] = v[a + i + 1]! - mean
  }
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2)
  for (let k = 0; k < size / 2; k++) {
    const phi = -2 * Math.PI * k / size
    cos[k] = Math.cos(phi); sin[k] = Math.sin(phi)
  }
  fft(re, im, cos, sin)
  // With A, B the transforms of the even and odd samples, the even-lag
  // spectrum is E = |A|² + |B|². For odd lags one term starts a pair later:
  // O = C + exp(+2πik/size) conj(C), C = conj(A) B.
  // Recover E and C from Z[k] = A+iB and Z[-k] = conj(A)+i conj(B).
  // Feed conj(E+iO) to a forward FFT to obtain scaled (even, -odd).
  for (let k = 0; k <= size / 2; k++) {
    const j = k === 0 ? 0 : size - k
    const r = re[k]!, u = im[k]!, s = re[j]!, vj = im[j]!
    const p = r * r + u * u, q = s * s + vj * vj
    const even = (p + q) / 2
    const cr = (r * vj + s * u) / 2, ci = (q - p) / 4
    const c = cos[k] ?? -1, sn = -(sin[k] ?? 0) // Nyquist
    const oddRe = cr * (1 + c) + sn * ci
    const oddIm = ci * (1 - c) + sn * cr
    re[k] = even - oddIm; re[j] = even + oddIm
    im[k] = im[j] = -oddRe
  }
  fft(re, im, cos, sin)
  // Expand backwards so the even values are not overwritten before use.
  for (let lag = maxLag; lag >= 0; lag--) {
    const value = lag & 1 ? -im[lag >> 1]! : re[lag >> 1]!
    re[lag] = value / (size * (n - lag))
  }
  return re.subarray(0, maxLag + 1)
}

function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    while (j & bit) { j ^= bit; bit >>= 1 }
    j ^= bit
    if (i < j) { const t = re[i]!; re[i] = re[j]!; re[j] = t; const u = im[i]!; im[i] = im[j]!; im[j] = u }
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
