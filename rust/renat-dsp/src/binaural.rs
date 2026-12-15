//! Binaural space (V2-IMPL-64): sources placed around a listener, heard through measured ears. Each source is encoded
//! into third-order ambisonics (16 channels, real spherical harmonics, ACN/N3D) by its direction; the sum is decoded
//! once to two ears through 16 × 2 filters fitted by least squares to the MIT KEMAR head-related impulse responses
//! (Gardner & Martin, MIT Media Lab 1994: "provided without any usage restrictions", the authors cited here; the
//! compact 48 kHz set as mit-hrtf-lib, MIT, serves it: 710 directions, 140 taps; data/kemar48.bin, made by
//! data/kemar48-dump.c — azimuth positive to the right). Cost is independent of how many sources sound: one
//! encode (16 gains) per source per sample, one 16-channel FFT convolution per block.
//! Directions: x front, y left, z up; azimuth measured to the right (as the data), elevation up.

use realfft::{num_complex::Complex, RealFftPlanner};
use std::sync::OnceLock;

pub const ORDER: usize = 3;
pub const CH: usize = (ORDER + 1) * (ORDER + 1);
const TAPS: usize = 140;
static DATA: &[u8] = include_bytes!("../data/kemar48.bin");

/// real spherical harmonics up to order 3 (ACN order, N3D) at azimuth φ (counter-clockwise, radians) and elevation θ
pub fn sh(phi: f64, theta: f64) -> [f64; CH] {
    let (x, y, z) = (theta.cos() * phi.cos(), theta.cos() * phi.sin(), theta.sin());
    let s3 = 3f64.sqrt(); let s5 = 5f64.sqrt(); let s7 = 7f64.sqrt();
    [
        1.0,
        s3 * y, s3 * z, s3 * x,
        s5 * s3 * x * y, s5 * s3 * y * z, s5 * 0.5 * (3.0 * z * z - 1.0), s5 * s3 * x * z, s5 * s3 * 0.5 * (x * x - y * y),
        s7 * (5f64 / 8.0).sqrt() * y * (3.0 * x * x - y * y), s7 * 15f64.sqrt() * x * y * z, s7 * (3f64 / 8.0).sqrt() * y * (5.0 * z * z - 1.0),
        s7 * 0.5 * z * (5.0 * z * z - 3.0), s7 * (3f64 / 8.0).sqrt() * x * (5.0 * z * z - 1.0), s7 * 15f64.sqrt() * 0.5 * z * (x * x - y * y),
        s7 * (5f64 / 8.0).sqrt() * x * (x * x - 3.0 * y * y),
    ]
}

/// The decoder's filters: [ear][channel][tap], fitted once (least squares: Σ_d |Y(d)·H − HRIR(d)|²)
pub fn filters() -> &'static Vec<[Vec<f64>; 2]> {
    static F: OnceLock<Vec<[Vec<f64>; 2]>> = OnceLock::new();
    F.get_or_init(|| {
        let rec = 8 + 2 * TAPS * 2;
        let n = DATA.len() / rec;
        let mut ys: Vec<[f64; CH]> = Vec::with_capacity(n);
        let mut hr: Vec<[Vec<f64>; 2]> = Vec::with_capacity(n);
        for i in 0..n {
            let b = &DATA[i * rec..(i + 1) * rec];
            let el = f32::from_le_bytes(b[0..4].try_into().unwrap()) as f64;
            let az = f32::from_le_bytes(b[4..8].try_into().unwrap()) as f64;
            ys.push(sh(-az.to_radians(), el.to_radians()));
            let tap = |k: usize| i16::from_le_bytes([b[8 + 2 * k], b[9 + 2 * k]]) as f64 / 32768.0;
            hr.push([(0..TAPS).map(tap).collect(), (0..TAPS).map(|k| tap(TAPS + k)).collect()]);
        }
        // normal equations (Yᵀ Y + λI) H = Yᵀ R, 16 × 16, solved by Gauss–Jordan
        let mut a = [[0f64; CH]; CH];
        for y in &ys { for i in 0..CH { for j in 0..CH { a[i][j] += y[i] * y[j] } } }
        for i in 0..CH { a[i][i] += 1e-3 * n as f64 }
        let mut inv = [[0f64; CH]; CH];
        for i in 0..CH { inv[i][i] = 1.0 }
        for c in 0..CH {
            let p = (c..CH).max_by(|&x, &y| a[x][c].abs().partial_cmp(&a[y][c].abs()).unwrap()).unwrap();
            a.swap(c, p); inv.swap(c, p);
            let d = a[c][c];
            for j in 0..CH { a[c][j] /= d; inv[c][j] /= d }
            for r in 0..CH { if r != c { let f = a[r][c]; if f != 0.0 { for j in 0..CH { a[r][j] -= f * a[c][j]; inv[r][j] -= f * inv[c][j] } } } }
        }
        // MagLS (Schörkhuber, Zaunschirm & Höldrich 2018): least squares on the complex responses below 1.5 kHz, where the
        // ears' time differences are heard; above it, least squares on their magnitudes only, each bin taking the phase
        // the fit gave the bin below — third order cannot hold the highs' phase across 710 directions, but it can hold
        // their colour. In 512-sample frequency space, back to 512 taps (windowed).
        let nf = 512usize; let bins = nf / 2 + 1;
        let mut pl = RealFftPlanner::<f64>::new(); let (fw, iv) = (pl.plan_fft_forward(nf), pl.plan_fft_inverse(nf));
        let hf: Vec<[Vec<Complex<f64>>; 2]> = hr.iter().map(|h| [0, 1].map(|e| { let mut b = vec![0f64; nf]; b[..TAPS].copy_from_slice(&h[e]); let mut o = fw.make_output_vec(); fw.process(&mut b, &mut o).unwrap(); o })).collect();
        let pinv: Vec<[f64; CH]> = (0..CH).map(|ch| { let mut row = [0f64; CH]; for j in 0..CH { row[j] = inv[ch][j] } row }).collect();
        let fit = |rhs: &dyn Fn(usize) -> Complex<f64>| -> [Complex<f64>; CH] {
            let mut out = [Complex::new(0.0, 0.0); CH];
            for (d, y) in ys.iter().enumerate() { let r = rhs(d); for ch in 0..CH { let w: f64 = (0..CH).map(|j| pinv[ch][j] * y[j]).sum(); out[ch] += r * w } }
            out
        };
        // 1.5 kHz (measured, 1/3-octave colour deviation 4–16 kHz at six directions, mean / worst: plain least squares
        // 4.6 / 5.8 dB; MagLS from 1.5 kHz 3.8 / 5.9; from 2 kHz 3.4 / 7.2; from 3 kHz 3.7 / 6.2)
        let cut = (1500.0 / 48000.0 * nf as f64) as usize;
        let mut hs = vec![[vec![Complex::new(0.0, 0.0); bins], vec![Complex::new(0.0, 0.0); bins]]; CH];
        for e in 0..2 {
            let mut prev: [Complex<f64>; CH] = [Complex::new(0.0, 0.0); CH];
            for k in 0..bins {
                let h = if k < cut { fit(&|d| hf[d][e][k]) } else {
                    // the previous bin's fitted phase at each direction, the measured magnitude
                    fit(&|d| { let y = &ys[d]; let mut z = Complex::new(0.0, 0.0); for ch in 0..CH { z += prev[ch] * y[ch] } Complex::from_polar(hf[d][e][k].norm(), z.arg()) })
                };
                for ch in 0..CH { hs[ch][e][k] = h[ch] }
                prev = h;
            }
        }
        (0..CH).map(|ch| [0, 1].map(|e| {
            let mut sp = hs[ch][e].clone(); sp[0].im = 0.0; sp[bins - 1].im = 0.0;
            let mut t = vec![0f64; nf]; iv.process(&mut sp, &mut t).unwrap();
            // a half-Hann fade over the last quarter (the filter's tail)
            (0..nf).map(|i| { let x = t[i] / nf as f64; let q = (i as f64 - 0.75 * nf as f64) / (0.25 * nf as f64); if q > 0.0 { x * 0.5 * (1.0 + (std::f64::consts::PI * q).cos()) } else { x } }).collect::<Vec<f64>>()
        })).collect()
    })
}

/// The measured ears as spectra at an STFT's bins (V2-IMPL-65 spatial spectra): for each of the horizontal plane's
/// measured azimuths (elevation 0, every 5°, −180…175 ascending, positive to the right), the left and right responses at the
/// `size`-point FFT's bins. Cached per size.
pub fn ear_spectra(size: usize) -> std::sync::Arc<(Vec<f32>, Vec<[Vec<Complex<f32>>; 2]>)> {
    use std::collections::HashMap; use std::sync::{Arc, Mutex};
    static C: OnceLock<Mutex<HashMap<usize, Arc<(Vec<f32>, Vec<[Vec<Complex<f32>>; 2]>)>>>> = OnceLock::new();
    let m = C.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = m.lock().unwrap().get(&size) { return v.clone() }
    let rec = 8 + 2 * TAPS * 2;
    let mut pl = RealFftPlanner::<f32>::new(); let fw = pl.plan_fft_forward(size);
    let mut az = Vec::new(); let mut sp = Vec::new();
    for i in 0..DATA.len() / rec {
        let b = &DATA[i * rec..(i + 1) * rec];
        if f32::from_le_bytes(b[0..4].try_into().unwrap()) != 0.0 { continue }
        az.push(f32::from_le_bytes(b[4..8].try_into().unwrap()));
        sp.push([0, 1].map(|e| { let mut x = vec![0f32; size]; for k in 0..TAPS.min(size) { x[k] = i16::from_le_bytes([b[8 + 2 * (e * TAPS + k)], b[9 + 2 * (e * TAPS + k)]]) as f32 / 32768.0 } let mut o = fw.make_output_vec(); fw.process(&mut x, &mut o).unwrap(); o }));
    }
    // ascending azimuth (the data lists each side outward from 0): neighbours by a binary search
    let mut ix: Vec<usize> = (0..az.len()).collect(); ix.sort_by(|&a, &b| az[a].partial_cmp(&az[b]).unwrap());
    let (az, sp): (Vec<f32>, Vec<_>) = ix.into_iter().map(|i| (az[i], sp[i].clone())).unzip();
    let v = Arc::new((az, sp));
    m.lock().unwrap().insert(size, v.clone());
    v
}

/// 16 ambisonic channels → two ears (FFT convolution, overlap-add); `rate` other than 48 kHz: the filters are
/// resampled linearly
pub fn decode(ambi: &[Vec<f32>], rate: f64) -> (Vec<f32>, Vec<f32>) {
    let n = ambi.first().map_or(0, |v| v.len());
    let f = filters();
    let flen = f[0][0].len();
    let taps = ((flen as f64) * rate / 48000.0).ceil() as usize;
    let rs = |v: &Vec<f64>| -> Vec<f64> { (0..taps).map(|k| { let x = k as f64 * 48000.0 / rate; let i = x.floor() as usize; let t = x - i as f64; let a = v.get(i).copied().unwrap_or(0.0); let b = v.get(i + 1).copied().unwrap_or(0.0); (a + (b - a) * t) * 48000.0 / rate }).collect() };
    let block = 2048usize; let size = (block + taps).next_power_of_two();
    let mut pl = RealFftPlanner::<f64>::new();
    let (fwd, inv) = (pl.plan_fft_forward(size), pl.plan_fft_inverse(size));
    let spec = |x: &[f64]| { let mut b = vec![0f64; size]; b[..x.len()].copy_from_slice(x); let mut o = fwd.make_output_vec(); fwd.process(&mut b, &mut o).unwrap(); o };
    let hs: Vec<[Vec<Complex<f64>>; 2]> = f.iter().map(|e| [spec(&rs(&e[0])), spec(&rs(&e[1]))]).collect();
    let (mut l, mut r) = (vec![0f32; n + taps], vec![0f32; n + taps]);
    let mut i0 = 0;
    while i0 < n {
        let m = block.min(n - i0);
        let mut acc = [vec![Complex::new(0.0, 0.0); size / 2 + 1], vec![Complex::new(0.0, 0.0); size / 2 + 1]];
        for (c, ch) in ambi.iter().enumerate().take(CH) {
            if ch[i0..i0 + m].iter().all(|v| *v == 0.0) { continue }
            let x: Vec<f64> = ch[i0..i0 + m].iter().map(|v| *v as f64).collect();
            let xs = spec(&x);
            for e in 0..2 { for k in 0..xs.len() { acc[e][k] += xs[k] * hs[c][e][k] } }
        }
        for (e, out) in [&mut l, &mut r].into_iter().enumerate() {
            let mut t = vec![0f64; size];
            inv.process(&mut acc[e], &mut t).unwrap();
            // × 1/√2: the measured ears hold about unit energy each for a source in front (MagLS keeps it: +3.7 dB over
            // the stereo pan's 1/√2 a side): so a source in front is as loud as in stereo; one to the side is louder, as
            // the near ear hears it
            for k in 0..(m + taps).min(size) { if i0 + k < out.len() { out[i0 + k] += (t[k] / size as f64 * std::f64::consts::FRAC_1_SQRT_2) as f32 } }
        }
        i0 += m;
    }
    l.truncate(n); r.truncate(n);
    (l, r)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn enc(az: f64, el: f64, x: &[f32]) -> Vec<Vec<f32>> { let g = sh(-az.to_radians(), el.to_radians()); (0..CH).map(|c| x.iter().map(|v| v * g[c] as f32).collect()).collect() }
    fn rms(x: &[f32]) -> f64 { (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt() }
    /// right is louder in the right ear and earlier (interaural level and time), front is balanced, left mirrors right
    #[test]
    fn places_sources_around_the_head() {
        let n = 9600; let mut x = vec![0f32; n]; let mut s = 1u32;
        for v in x.iter_mut() { s = s.wrapping_mul(1664525).wrapping_add(1013904223); *v = ((s >> 9) as f32 / (1 << 23) as f32 - 0.5) * 0.5 }
        let (rl, rr) = decode(&enc(90.0, 0.0, &x), 48000.0);
        let (fl, fr) = decode(&enc(0.0, 0.0, &x), 48000.0);
        let (ll, lr) = decode(&enc(-90.0, 0.0, &x), 48000.0);
        let db = |a: &[f32], b: &[f32]| 20.0 * (rms(b) / rms(a)).log10();
        assert!(db(&rl, &rr) > 6.0, "right: R over L by {:.1} dB", db(&rl, &rr));
        assert!(db(&lr, &ll) > 6.0, "left: L over R by {:.1} dB", db(&lr, &ll));
        assert!(db(&fl, &fr).abs() < 1.5, "front balanced: {:.1} dB", db(&fl, &fr));
        // the right ear hears a right source first — where time differences are heard (below ~1.5 kHz: low-pass both)
        let lp = |v: &[f32]| { let mut y = 0f32; let mut z = 0f32; v.iter().map(|x| { y += 0.15 * (x - y); z += 0.15 * (y - z); z }).collect::<Vec<f32>>() };
        let (rl, rr) = (lp(&rl), lp(&rr));
        let lag = (-40i32..=40).max_by(|&a, &b| { let c = |k: i32| (1000..n - 1000).map(|i| rl[i] as f64 * rr[(i as i32 + k) as usize] as f64).sum::<f64>(); c(a).partial_cmp(&c(b)).unwrap() }).unwrap();
        assert!(lag <= -20, "right ear earlier by {} samples (a head: ~30 at 48 kHz)", -lag);
    }
    /// the decoded ears' colour matches the measured ones in the highs (4–16 kHz, 1/3-octave bands): a unit impulse
    /// encoded at measured directions, decoded, against KEMAR's own response there
    #[test]
    fn highs_keep_their_colour() {
        let rec = 8 + 2 * TAPS * 2;
        let mut worst = 0f64; let mut mean = 0f64; let mut k = 0;
        for want in [(0.0, 0.0), (0.0, 90.0), (0.0, -90.0), (0.0, 180.0), (30.0, 45.0), (-20.0, -135.0)] {
            let i = (0..DATA.len() / rec).min_by(|&a, &b| { let p = |i: usize| (f32::from_le_bytes(DATA[i * rec..i * rec + 4].try_into().unwrap()) as f64, f32::from_le_bytes(DATA[i * rec + 4..i * rec + 8].try_into().unwrap()) as f64); let (ea, aa) = p(a); let (eb, ab) = p(b); ((ea - want.0).powi(2) + (aa - want.1).powi(2)).partial_cmp(&((eb - want.0).powi(2) + (ab - want.1).powi(2))).unwrap() }).unwrap();
            let b = &DATA[i * rec..(i + 1) * rec];
            let (el, az) = (f32::from_le_bytes(b[0..4].try_into().unwrap()) as f64, f32::from_le_bytes(b[4..8].try_into().unwrap()) as f64);
            let mut x = vec![0f32; 4096]; x[0] = 1.0;
            let (l, r) = decode(&enc(az, el, &x), 48000.0);
            for (e, y) in [l, r].iter().enumerate() {
                let h: Vec<f64> = (0..TAPS).map(|q| i16::from_le_bytes([b[8 + 2 * (e * TAPS + q)], b[9 + 2 * (e * TAPS + q)]]) as f64 / 32768.0).collect();
                let band = |sig: &dyn Fn(usize) -> f64, len: usize, f0: f64| { let (lo, hi) = (f0 / 2f64.powf(1.0 / 6.0), f0 * 2f64.powf(1.0 / 6.0)); let mut p = 0.0; let mut cnt = 0; let mut f = lo; while f < hi { let (mut c, mut s_) = (0.0, 0.0); for q in 0..len { let ph = 2.0 * std::f64::consts::PI * f * q as f64 / 48000.0; c += sig(q) * ph.cos(); s_ += sig(q) * ph.sin() } p += c * c + s_ * s_; cnt += 1; f += 100.0 } p / cnt as f64 };
                let mut db = Vec::new();
                for f0 in [4000.0, 5040.0, 6350.0, 8000.0, 10080.0, 12700.0, 16000.0] {
                    let a = band(&|q| y[q] as f64 * std::f64::consts::SQRT_2, 1024, f0); let m = band(&|q| h[q], TAPS, f0);
                    db.push(10.0 * ((a + 1e-12) / (m + 1e-12)).log10());
                }
                // colour: the band levels' deviation around their own mean (an overall level is not colour)
                let avg = db.iter().sum::<f64>() / db.len() as f64;
                let dev = (db.iter().map(|d| (d - avg).powi(2)).sum::<f64>() / db.len() as f64).sqrt();
                worst = worst.max(dev); mean += dev; k += 1;
            }
        }
        eprintln!("high colour deviation: mean {:.1} dB, worst {:.1} dB", mean / (k as f64), worst);
        let mean = mean / (k as f64);
        assert!(mean < 4.0 && worst < 6.5, "highs keep their colour: mean {:.1} worst {:.1}", mean, worst);
    }
}