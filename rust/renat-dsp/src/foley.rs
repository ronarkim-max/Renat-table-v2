//! The sound of a world's contacts (mesh_view 0.1.41 `sound`, `world_sound`): every contact the physics makes —
//! each strike and each step of sliding — sounds through the modes of the two things that met, as they are
//! made of (glass, metal, wood, stone, …), at the moment and place it happened. One physics run, its events, one
//! sound: nothing collapsed to "how many hits this control sample" any more.
//!
//! The method is ThreeDWorld's PyImpact (MIT, BSD-2; Traer, Cusimano & McDermott 2019, Agarwal et al. 2021),
//! made streaming and deterministic:
//! - each body has 10 modes sampled (seeded) from its material's measured statistics for its size: centre
//!   frequency, onset power, 60 dB decay time (foley_data.rs), each a complex one-pole resonator (its impulse
//!   response is exactly PyImpact's decaying cosine; no convolution, no buffers);
//! - a strike drives both bodies' modes with a half-sine contact force as long as the lighter body's mass in
//!   kilograms in milliseconds (at most 2 ms), as hard as the speed they met with; each new strike of a pair
//!   varies the onset powers a little (PyImpact's ±2 dB) so no two are identical;
//! - sliding drives them with the surface under the contact: its slope (the horizontal force) and the tanh of its
//!   curvature over 1000 × mass (the vertical), read at the sliding speed, at PyImpact's gains (−25 dB and −4 dB
//!   at 1 m/s, 20 and 40 dB a decade of speed) and the surface's roughness. The surface is re-made from its measured
//!   spectrum (32 bands) instead of 21 MB of scans.
//! Each body sounds where it is (equal-power pan across the listener's left–right, 1/distance beyond a metre).
use crate::foley_data::{MATERIALS, MODES, SURFACES, SURFACE_SPECTRA, SURFACE_M_PER_PIXEL};

/// A body that can sound: what it is made of, how big (the sum of its extents, m), its mass, how long it rings
/// (resonance: 1 = as measured, more = longer)
#[derive(Clone, Debug)]
pub struct Sounding { pub material: usize, pub extent: f32, pub mass: f32, pub resonance: f32, pub gain: f32 }

/// A contact: a strike (speed into each other) or a step of sliding (speed along each other) between bodies a and b
/// (−1: the ground or the solid), at time t (s) and place p, lasting `dur` seconds (sliding: one physics step)
#[derive(Clone, Copy, Debug)]
pub struct Contact { pub t: f64, pub a: i32, pub b: i32, pub slide: bool, pub speed: f32, pub dur: f32, pub p: [f32; 3] }

/// The material named (PyImpact's names; a few others mapped), or None
pub fn material(name: &str) -> Option<usize> {
    let n = match name.trim() { "wood" => "wood_medium", "plastic" => "plastic_hard", "foam" => "plastic_soft_foam", "silk" | "cloth" => "fabric", "brass" | "bronze" | "steel" | "iron" => "metal", "porcelain" => "ceramic", "marble" | "slate" | "concrete" => "stone", n => n };
    MATERIALS.iter().position(|m| *m == n)
}
/// PyImpact's size class from the sum of a body's three extents (m)
pub fn size_class(extent: f32) -> usize { if extent <= 0.1 { 0 } else if extent <= 0.5 { 2 } else if extent <= 1.0 { 3 } else if extent <= 3.0 { 4 } else { 5 } }
/// the surface a material is scraped on (PyImpact's scrape materials for its visual materials)
fn surface_of(material: usize) -> usize {
    let s = match MATERIALS[material] { "ceramic" => "ceramic", "glass" => "acrylic", "stone" => "sandpaper", "metal" => "sanded_acrylic", "wood_hard" => "plywood", "wood_medium" => "poplar_wood",
        "wood_soft" => "bass_wood", "fabric" => "rough_wood", "leather" => "vinyl", "plastic_hard" => "pvc", "plastic_soft_foam" => "polyethylene", "rubber" => "vinyl", _ => "plywood" };
    SURFACES.iter().position(|x| *x == s).unwrap_or(0)
}

/// How long a thing of this material and size rings (s): its modes' 60 dB decay times, weighted by their onset power
/// (the ring a strike leaves in it; mesh_view 0.1.42 `ring_field` lets that ringing push the world)
pub fn ring_time(material: usize, extent: f32) -> f32 {
    let m = &MODES[material.min(MODES.len() - 1)][size_class(extent)];
    let (mut w, mut s) = (0f64, 0f64);
    for (_, op, rt) in m { let p = 10f64.powf(*op as f64 / 10.0); w += p; s += p * *rt as f64 }
    if w > 0.0 { (s / w) as f32 } else { 0.1 }
}

/// a small deterministic generator (xorshift64*), and normal variates (Box–Muller)
struct Rng(u64);
impl Rng {
    fn new(seed: u64) -> Rng { Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1) }
    fn u(&mut self) -> f64 { self.0 ^= self.0 >> 12; self.0 ^= self.0 << 25; self.0 ^= self.0 >> 27; ((self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 + 0.5) / (1u64 << 53) as f64 }
    fn normal(&mut self, mean: f64, sd: f64) -> f64 { let (a, b) = (self.u(), self.u()); mean + sd * (-2.0 * a.ln()).sqrt() * (std::f64::consts::TAU * b).cos() }
}

/// a body's ringing: 10 complex resonators, and where it is heard
struct Bank { z: [(f64, f64); 10], amp: [f64; 10], base_db: [f64; 10], y: [(f64, f64); 10], pan: (f64, f64), mass: f32 }
impl Bank {
    fn new(s: &Sounding, rate: f64, seed: u64) -> Bank {
        let mut r = Rng::new(seed);
        let m = &MODES[s.material][size_class(s.extent)];
        let mut b = Bank { z: [(0.0, 0.0); 10], amp: [0.0; 10], base_db: [0.0; 10], y: [(0.0, 0.0); 10], pan: (0.7071, 0.7071), mass: s.mass };
        let mut total = 0.0;
        for j in 0..10 {
            let (cf, op, rt) = (m[j].0 as f64, m[j].1 as f64, m[j].2 as f64);
            // PyImpact's sampling: frequency ±10 %, power ±10 dB, decay ±10 % (redrawn below 20 Hz / 1 ms)
            let mut f = 0.0; while f < 20.0 { f = r.normal(cf, cf / 10.0) }
            let f = f.min(rate * 0.45);
            let p = r.normal(op, 10.0);
            let mut t = 0.0; while t < 0.001 { t = r.normal(rt, rt / 10.0) }
            let t = t * s.resonance.max(0.05) as f64;
            // a decay of 60 dB in t seconds: per sample 10^(−3 / (t·rate))
            let d = 10f64.powf(-3.0 / (t * rate));
            let w = std::f64::consts::TAU * f / rate;
            b.z[j] = (d * w.cos(), d * w.sin());
            b.base_db[j] = p;
            b.amp[j] = 10f64.powf(p / 20.0);
            total += b.amp[j];
        }
        // so that a strike at 1 m/s peaks near a fifth of full scale, whatever the material's absolute powers
        let norm = s.gain as f64 / total.max(1e-12);
        for a in &mut b.amp { *a *= norm }
        b
    }
    /// rung out: every mode's displacement, weighted by its gain, under 1e-10
    fn quiet(&self) -> bool { self.y.iter().zip(self.amp.iter()).map(|((r, i), a)| (r * r + i * i) * a * a).sum::<f64>() < 1e-20 }
    fn silence(&mut self) { for y in &mut self.y { *y = (0.0, 0.0) } }
    /// the next sample, driven by force x
    #[inline]
    fn tick(&mut self, x: f64) -> f64 {
        let mut o = 0.0;
        for j in 0..10 {
            let (zr, zi) = self.z[j];
            let (yr, yi) = self.y[j];
            let nr = zr * yr - zi * yi + x;
            let ni = zr * yi + zi * yr;
            self.y[j] = (nr, ni);
            o += nr * self.amp[j];
        }
        o
    }
    fn vary(&mut self, r: &mut Rng) {
        let total: f64 = self.amp.iter().sum();
        for j in 0..10 { self.base_db[j] += r.normal(0.0, 2.0) }
        let raw: Vec<f64> = self.base_db.iter().map(|p| 10f64.powf(p / 20.0)).collect();
        let s: f64 = raw.iter().sum();
        for j in 0..10 { self.amp[j] = raw[j] * total / s.max(1e-12) }
    }
}

/// a surface's slope and curvature, re-made from its spectrum (seeded): 2^16 pixels (9 cm), repeating
struct Surface { slope: Vec<f32>, curve: Vec<f32>, rough_db: f32 }
/// the surface's height before its roughness is set: the partials and their sum (the sum by inverse FFT)
fn surface_partials(k: usize) -> (Vec<(f64, f64, f64)>, f32) {
    const N: usize = 1 << 16;
    let (std, bands) = SURFACE_SPECTRA[k];
    let mut r = Rng::new(0x5ca1_ab1e ^ k as u64);
    // a sum of sinusoids at log-spaced spatial frequencies, each band's power spread over 48 random partials
    let lo = (1.0f64 / 8192.0).ln(); let hi = 0.5f64.ln();
    let mut parts_out = Vec::new();
    for (bi, &pw) in bands.iter().enumerate() {
        let (a, b) = (lo + (hi - lo) * bi as f64 / 32.0, lo + (hi - lo) * (bi + 1) as f64 / 32.0);
        let (fa, fb) = (a.exp(), b.exp());
        // power in the band: PSD × bandwidth (one-sided, per cycle a pixel)
        let power = 10f64.powf(pw as f64) * (fb - fa);
        let parts = 48;
        let amp = (2.0 * power / parts as f64).sqrt();
        for _ in 0..parts {
            // whole cycles over the length, so the surface repeats without a seam
            let f = (fa + (fb - fa) * r.u()).max(1.0 / N as f64);
            let cyc = (f * N as f64).round().max(1.0);
            let ph = std::f64::consts::TAU * r.u();
            parts_out.push((amp, cyc, ph));
        }
    }
    (parts_out, std)
}
const SURFACE_N: usize = 1 << 16;
/// Σ amp·sin(2π·cyc·i/N + ph) for i in 0..N: every partial has whole cycles over N, so the sum is an inverse real
/// FFT of a sparse spectrum: the same surface (to ~1e-13 relative, the order of summation) in about a millisecond
/// instead of 100 M sines (V2-IMPL-103)
fn surface_sum(parts: &[(f64, f64, f64)]) -> Vec<f64> {
    const N: usize = SURFACE_N;
    let mut spec = vec![realfft::num_complex::Complex::<f64>::new(0.0, 0.0); N / 2 + 1];
    for &(amp, cyc, ph) in parts {
        let c = cyc as usize;
        // amp·sin(2π c i/N + ph): the half-spectrum bin c gets amp/2·e^{i(ph − π/2)} (Nyquist: amp·sin ph, real)
        if c == N / 2 { spec[c].re += amp * ph.sin() } else { spec[c] += realfft::num_complex::Complex::from_polar(amp / 2.0, ph - std::f64::consts::FRAC_PI_2) }
    }
    let mut s = vec![0f64; N];
    realfft::RealFftPlanner::<f64>::new().plan_fft_inverse(N).process(&mut spec, &mut s).expect("surface inverse FFT");
    s
}
fn surface(k: usize) -> Surface {
    const N: usize = SURFACE_N;
    let (parts, std) = surface_partials(k);
    let mut s = surface_sum(&parts);
    // to its measured roughness, smoothed as PyImpact (a Gaussian of 5 pixels), then slope and curvature
    let m = s.iter().sum::<f64>() / N as f64;
    let sd = (s.iter().map(|v| (v - m).powi(2)).sum::<f64>() / N as f64).sqrt().max(1e-30);
    for v in &mut s { *v = (*v - m) * std as f64 / sd }
    let g: Vec<f64> = (-15..=15).map(|i| (-(i as f64).powi(2) / 50.0).exp()).collect();
    let gs: f64 = g.iter().sum();
    let sm: Vec<f64> = (0..N).map(|i| (0..31).map(|j| s[(i + N + j - 15) % N] * g[j]).sum::<f64>() / gs).collect();
    let px = SURFACE_M_PER_PIXEL as f64;
    let slope: Vec<f64> = (0..N).map(|i| (sm[(i + 1) % N] - sm[i]) / px).collect();
    let curve: Vec<f64> = (0..N).map(|i| (slope[(i + 1) % N] - slope[i]) / px).collect();
    Surface { slope: slope.iter().map(|&v| v as f32).collect(), curve: curve.iter().map(|&v| v as f32).collect(), rough_db: (20.0 * (std as f64 / 5e-6).log10()) as f32 }
}

/// Renders the contacts: `n` samples a channel at `rate`, the listener looking along `forward` (its right is the
/// world's z-up cross forward). Bodies without a material (None) do not sound; the ground sounds as `ground`.
pub fn render(bodies: &[Option<Sounding>], ground: Option<&Sounding>, contacts: &[Contact], rate: f64, n: usize, forward: [f32; 2]) -> (Vec<f32>, Vec<f32>) {
    render_in(bodies, ground, contacts, rate, n, forward, false)
}

/// As `render`; `binaural`: each body heard through measured ears from where it is (crate::binaural, V2-IMPL-64) —
/// in front or behind, above or below, not only left or right
pub fn render_in(bodies: &[Option<Sounding>], ground: Option<&Sounding>, contacts: &[Contact], rate: f64, n: usize, forward: [f32; 2], binaural: bool) -> (Vec<f32>, Vec<f32>) {
    let (mut left, mut right) = (vec![0f32; n], vec![0f32; n]);
    let mut banks: Vec<Option<Bank>> = bodies.iter().enumerate().map(|(i, s)| s.as_ref().map(|s| Bank::new(s, rate, 0x51ed_5eed ^ (i as u64 * 7919)))).collect();
    let mut ground_bank = ground.map(|g| Bank::new(g, rate, 0x6a0d_7e11));
    let mut surfaces: Vec<Option<Surface>> = (0..SURFACES.len()).map(|_| None).collect();
    let mut pos_on = std::collections::BTreeMap::<(i32, i32), f64>::new();
    let mut rng = Rng::new(0x0ff1_ce);
    let mut seen = std::collections::BTreeSet::<(i32, i32)>::new();
    // the force each bank gets, per sample (built event by event, then the banks ring through it)
    let nb = banks.len() + 1;
    let mut force: Vec<Vec<f32>> = vec![Vec::new(); nb];
    // where each body was touched, from which sample on
    let mut marks: Vec<Vec<(usize, (f64, f64))>> = vec![Vec::new(); nb];
    // binaural: where each body was touched as ambisonic gains (its direction around the listener, 1/distance)
    let mut dirs: Vec<Vec<[f32; 3]>> = vec![Vec::new(); nb];   // (azimuth, elevation, 1/distance): gains computed when used
    let gidx = nb - 1;
    let mut order: Vec<&Contact> = contacts.iter().collect();
    order.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));
    let (fx, fy) = (forward[0] as f64, forward[1] as f64);
    let fl = (fx * fx + fy * fy).sqrt().max(1e-9);
    let (fx, fy) = (fx / fl, fy / fl);
    for c in order {
        let i0 = (c.t * rate).floor().max(0.0) as usize;
        if i0 >= n { continue }
        let idx = |b: i32| if b < 0 { Some(gidx) } else if (b as usize) < nb - 1 && banks[b as usize].is_some() { Some(b as usize) } else { None };
        let who: Vec<usize> = [idx(c.a), idx(c.b)].into_iter().flatten().filter(|&k| k != gidx || ground_bank.is_some()).collect();
        if who.is_empty() { continue }
        // where: across the listener (right = forward × up), louder near (1/d beyond a metre from the world's middle)
        let side = (c.p[0] as f64 * fy - c.p[1] as f64 * fx).clamp(-1.0, 1.0);
        let th = (side + 1.0) * std::f64::consts::FRAC_PI_4;
        let d = ((c.p[0] as f64).powi(2) + (c.p[1] as f64).powi(2) + (c.p[2] as f64).powi(2)).sqrt().max(1.0);
        let pan = (th.cos() / d, th.sin() / d);
        let dir = if binaural {
            let (pf, pr) = (c.p[0] as f64 * fx + c.p[1] as f64 * fy, c.p[0] as f64 * fy - c.p[1] as f64 * fx);
            let az = pr.atan2(pf); let el = (c.p[2] as f64).atan2(pf.hypot(pr));
            [az as f32, el as f32, (1.0 / d) as f32]
        } else { [0.0; 3] };
        let mass = |k: usize| if k == gidx { ground_bank.as_ref().map(|b| b.mass).unwrap_or(1e3) } else { banks[k].as_ref().map(|b| b.mass).unwrap_or(1.0) };
        let lighter = who.iter().map(|&k| mass(k)).fold(f32::MAX, f32::min).max(1e-4);
        let key = (c.a.min(c.b), c.a.max(c.b));
        let mut pulse: Vec<f32> = Vec::new();
        if !c.slide {
            // a strike: a half-sine as long as the lighter's mass (kg) in ms, at most 2 ms, as hard as they met
            if !seen.insert(key) { for &k in &who { if k == gidx { if let Some(b) = ground_bank.as_mut() { b.vary(&mut rng) } } else if let Some(b) = banks[k].as_mut() { b.vary(&mut rng) } } }
            let len = ((0.001 * lighter as f64).min(0.002) * rate).ceil().max(2.0) as usize;
            let v = c.speed.max(0.0) as f64;
            // sampled at the middles of its samples: at the ends a 2-sample pulse (bodies under ~60 g) was all zeros, and
            // light things struck silently (found 2026-12-15 by the binaural test)
            pulse = (0..len).map(|i| ((std::f64::consts::PI * (i as f64 + 0.5) / len as f64).sin() * v) as f32).collect();
        } else {
            // a step of sliding: the surface under the contact at the sliding speed (the stiller body's material)
            let still = *who.iter().max_by(|&&x, &&y| mass(x).partial_cmp(&mass(y)).unwrap_or(std::cmp::Ordering::Equal)).unwrap();
            let mat = if still == gidx { ground.map(|g| g.material) } else { bodies[still].as_ref().map(|s| s.material) }.unwrap_or(0);
            let sk = surface_of(mat);
            let sf = surfaces[sk].get_or_insert_with(|| surface(sk));
            let v = (c.speed as f64).min(1.0);
            if v > 1e-4 {
                let len = ((c.dur as f64 * rate).round() as usize).max(1);
                let step = v / rate / SURFACE_M_PER_PIXEL as f64;
                let pos = pos_on.entry(key).or_insert(0.0);
                let (g1, g2) = (10f64.powf((20.0 * v.log10() - 25.0 + sf.rough_db as f64) / 20.0), 10f64.powf((40.0 * v.log10() - 4.0 + sf.rough_db as f64) / 20.0));
                let nsf = sf.slope.len();
                pulse = (0..len).map(|_| {
                    let i = (*pos as usize) % nsf;
                    *pos += step;
                    let h = sf.slope[i] as f64;
                    let vv = (sf.curve[i] as f64 / (1000.0 * lighter as f64)).tanh();
                    // PyImpact's forces: the slope (horizontal) and the bounded curvature (vertical), at its gains,
                    // scaled so a 1 m/s scrape sits well under a 1 m/s strike
                    (0.02 * (g1 * h + g2 * vv)) as f32
                }).collect();
            }
        }
        for &k in &who {
            let f = &mut force[k];
            if f.len() < n { f.resize(n, 0.0) }
            for (j, x) in pulse.iter().enumerate() { if i0 + j < n { f[i0 + j] += x } }
            // a body is heard where it was last touched
            marks[k].push((i0, pan));
            if binaural { dirs[k].push(dir) }
        }
    }
    let tt = std::time::Instant::now();
    // ring: each bank through its force, panned where it was touched last
    let mut ambi: Vec<Vec<f32>> = if binaural { vec![vec![0f32; n]; crate::binaural::CH] } else { Vec::new() };
    for (k, f) in force.iter().enumerate() {
        if f.is_empty() { continue }
        let bank = if k == gidx { ground_bank.as_mut() } else { banks[k].as_mut() };
        let Some(b) = bank else { continue };
        let marks = &marks[k];
        let mut mi = 0;
        let (mut pl, mut pr) = b.pan;
        // a smoothed pan (no clicks when the body moves across)
        let (mut sl, mut sr) = (pl, pr);
        let ds = &dirs[k];
        let gains = |q: [f32; 3]| crate::binaural::sh(-(q[0] as f64), q[1] as f64).map(|g| g * q[2] as f64);
        let mut gt = ds.first().map(|q| gains(*q)).unwrap_or([0.0; crate::binaural::CH]);
        let mut gs = gt;
        // the bank rings only after a touch: where it has died away (below 1e-10 of full scale, far under what a
        // 32-bit float sample keeps) and nothing touches it, the silence is skipped to the next touch, the pan
        // smoothing carried across it in closed form (V2-IMPL-103)
        let touches: Vec<usize> = f.iter().enumerate().filter(|(_, v)| **v != 0.0).map(|(j, _)| j).collect();
        let mut ti = 0usize;
        let mut i = 0usize;
        while i < n {
            if i & 255 == 0 && f.get(i).copied().unwrap_or(0.0) == 0.0 && b.quiet() {
                while ti < touches.len() && touches[ti] < i { ti += 1 }
                let to = touches.get(ti).copied().unwrap_or(n).min(n);
                if to > i + 1 {
                    // carry the smoothing over [i, to): segment by segment between pan marks
                    let mut at = i;
                    loop {
                        let seg_end = if mi < marks.len() && marks[mi].0 < to { marks[mi].0.max(at) } else { to };
                        let k = (seg_end - at) as i32;
                        if k > 0 {
                            let q = 0.998f64.powi(k);
                            sl = pl + (sl - pl) * q; sr = pr + (sr - pr) * q;
                            if binaural { for c in 0..crate::binaural::CH { gs[c] = gt[c] + (gs[c] - gt[c]) * q } }
                        }
                        at = seg_end;
                        if at >= to { break }
                        while mi < marks.len() && marks[mi].0 <= at { pl = marks[mi].1 .0; pr = marks[mi].1 .1; if binaural { gt = gains(ds[mi]) } mi += 1 }
                        // the sample at `at` itself applies its mark before smoothing: one step as in the loop
                        sl += (pl - sl) * 0.002; sr += (pr - sr) * 0.002;
                        if binaural { for c in 0..crate::binaural::CH { gs[c] += (gt[c] - gs[c]) * 0.002 } }
                        at += 1
                        ; if at >= to { break }
                    }
                    b.silence();
                    i = to;
                    continue
                }
            }
            while mi < marks.len() && marks[mi].0 <= i { pl = marks[mi].1 .0; pr = marks[mi].1 .1; if binaural { gt = gains(ds[mi]) } mi += 1 }
            sl += (pl - sl) * 0.002; sr += (pr - sr) * 0.002;
            let x = f.get(i).copied().unwrap_or(0.0) as f64;
            let y = b.tick(x);
            if binaural {
                for c in 0..crate::binaural::CH { gs[c] += (gt[c] - gs[c]) * 0.002; ambi[c][i] += (y * gs[c]) as f32 }
            } else { left[i] += (y * sl) as f32; right[i] += (y * sr) as f32 }
            i += 1
        }
        b.pan = (pl, pr);
    }
    let td = std::time::Instant::now();
    if std::env::var("RENAT_TIMING").is_ok() { eprintln!("foley ring {:.0} ms binaural {}", tt.elapsed().as_secs_f64() * 1e3, binaural) }
    if binaural { let r = crate::binaural::decode(&ambi, rate); if std::env::var("RENAT_TIMING").is_ok() { eprintln!("foley decode {:.0} ms", td.elapsed().as_secs_f64() * 1e3) } return r }
    (left, right)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn surface_by_fft_is_the_sum_of_its_sines() {
        for k in [0usize, 4, 10] {
            let (parts, _) = surface_partials(k);
            let s = surface_sum(&parts);
            let peak = s.iter().fold(0f64, |m, v| m.max(v.abs()));
            for i in (0..SURFACE_N).step_by(1021) {
                let direct: f64 = parts.iter().map(|&(a, c, ph)| a * (std::f64::consts::TAU * c * i as f64 / SURFACE_N as f64 + ph).sin()).sum();
                assert!((s[i] - direct).abs() <= 1e-9 * peak, "surface {k} at {i}: {} vs {}", s[i], direct);
            }
        }
    }
    fn rms(x: &[f32]) -> f64 { (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len().max(1) as f64).sqrt() }
    /// a glass marble struck on a metal bowl rings with both: bright glass modes and the bowl's; louder harder; the
    /// same bits every time; sliding makes a sound that grows with speed
    #[test]
    fn strikes_and_slides_sound_as_their_materials() {
        let glass = material("glass").unwrap();
        let metal = material("brass").unwrap();
        let bodies = vec![Some(Sounding { material: metal, extent: 1.2, mass: 3.0, resonance: 1.0, gain: 0.2 }), Some(Sounding { material: glass, extent: 0.09, mass: 0.04, resonance: 1.0, gain: 0.2 })];
        let rate = 48000.0;
        let n = 48000;
        let soft = [Contact { t: 0.1, a: 1, b: 0, slide: false, speed: 0.3, dur: 0.0, p: [0.0, 0.0, 0.0] }];
        let hard = [Contact { t: 0.1, a: 1, b: 0, slide: false, speed: 2.4, dur: 0.0, p: [0.0, 0.0, 0.0] }];
        let (l1, _) = render(&bodies, None, &soft, rate, n, [0.0, 1.0]);
        let (l2, r2) = render(&bodies, None, &hard, rate, n, [0.0, 1.0]);
        assert!(rms(&l1[..4800]) < 1e-12, "silent before the strike");
        assert!(rms(&l1) > 1e-4, "a 40 g glass on brass sounds: {}", rms(&l1));
        assert!(rms(&l2) > 4.0 * rms(&l1), "harder is louder: {} {}", rms(&l2), rms(&l1));
        assert!(l2.iter().all(|v| v.is_finite()) && l2.iter().map(|v| v.abs()).fold(0.0, f32::max) < 1.0);
        assert!((rms(&l2) - rms(&r2)).abs() < 1e-6, "in the middle: both sides");
        let (l3, _) = render(&bodies, None, &hard, rate, n, [0.0, 1.0]);
        assert_eq!(l2, l3, "the same every time");
        // sliding for half a second, slowly and fast
        let slide = |v: f32| (0..120).map(|k| Contact { t: 0.1 + k as f64 / 240.0, a: 1, b: 0, slide: true, speed: v, dur: 1.0 / 240.0, p: [0.3, 0.0, 0.0] }).collect::<Vec<_>>();
        let (s1, s1r) = render(&bodies, None, &slide(0.05), rate, n, [0.0, 1.0]);
        let (s2, _) = render(&bodies, None, &slide(0.6), rate, n, [0.0, 1.0]);
        assert!(rms(&s2) > 3.0 * rms(&s1) && rms(&s1) > 0.0, "faster sliding is louder: {} {}", rms(&s2), rms(&s1));
        assert!(rms(&s1r) > rms(&s1), "to the right of a listener looking along +y: louder on the right");
    }
    /// binaural: a strike to the right is louder in the right ear; in front and behind sound alike in stereo but not
    /// through ears (the pinnae colour what is behind); the overall level stays near the stereo render's
    #[test]
    fn binaural_places_strikes_around_the_listener() {
        let glass = material("glass").unwrap();
        let bodies = vec![Some(Sounding { material: glass, extent: 0.09, mass: 0.04, resonance: 1.0, gain: 0.2 })];
        let at = |p: [f32; 3]| [Contact { t: 0.05, a: 0, b: -1, slide: false, speed: 2.0, dur: 0.0, p }];
        let g = Sounding { material: material("stone").unwrap(), extent: 1.0, mass: 100.0, resonance: 1.0, gain: 0.0 };
        let r = |p: [f32; 3], b: bool| render_in(&bodies, Some(&g), &at(p), 48000.0, 24000, [0.0, 1.0], b);
        // the listener looks along +y: +x is to its right
        let (rl, rr) = r([0.5, 0.0, 0.0], true);
        assert!(rms(&rr) > 2.0 * rms(&rl), "right: {} {}", rms(&rr), rms(&rl));
        let (fl, _) = r([0.0, 0.5, 0.0], true);
        let (bl, _) = r([0.0, -0.5, 0.0], true);
        let (sfl, _) = r([0.0, 0.5, 0.0], false);
        let (sbl, _) = r([0.0, -0.5, 0.0], false);
        assert_eq!(sfl, sbl, "stereo: front and back are the same");
        let spec = |x: &[f32]| { let m = 1024; let mut e = vec![0f64; 8]; for k in 0..8 { let f = 1500.0 * (k + 1) as f64; let (mut c, mut s) = (0.0, 0.0); for i in 0..m.min(x.len()) { let ph = 2.0 * std::f64::consts::PI * f * i as f64 / 48000.0; c += x[2400 + i] as f64 * ph.cos(); s += x[2400 + i] as f64 * ph.sin() } e[k] = (c * c + s * s).sqrt() } e };
        assert!(rms(&fl) > 1e-4, "a 40 g glass struck sounds: {}", rms(&fl));
        let (a, b) = (spec(&fl), spec(&bl));
        let diff = a.iter().zip(&b).map(|(x, y)| (20.0 * ((x + 1e-12) / (y + 1e-12)).log10()).abs()).fold(0.0, f64::max);
        assert!(diff > 3.0, "front and back differ in colour through ears: {diff:.1} dB");
        let (sl, sr) = r([0.5, 0.0, 0.0], false);
        let lb = 10.0 * ((rms(&rl).powi(2) + rms(&rr).powi(2)) / (rms(&sl).powi(2) + rms(&sr).powi(2))).log10();
        assert!(lb > 0.0 && lb < 9.0, "to the side: louder, as the near ear hears it: {lb:.1} dB");
        let (fr, _) = (r([0.0, 0.5, 0.0], true).1, ());
        let (sfr, _) = (r([0.0, 0.5, 0.0], false).1, ());
        let lf = 10.0 * ((rms(&fl).powi(2) + rms(&fr).powi(2)) / (rms(&sfl).powi(2) + rms(&sfr).powi(2))).log10();
        assert!(lf.abs() < 2.0, "in front as loud as stereo: {lf:.1} dB");
    }
}