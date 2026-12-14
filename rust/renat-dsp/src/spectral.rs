//! A spectral field (`spectral_field`, V2-IMPL-58): the short-time spectrum of a sound as a field whose state a law in
//! the field language rewrites every frame — the same language and signature as a force or a living surface (p, v, t,
//! s, r, l), here over frequency instead of space. Each bin keeps three channels of state `r`; per frame
//!
//!   r' = law(p, v, t, s, r, l)
//!
//! with p = (|X₁|, |X₂|, f / nyquist) the two inputs' magnitudes at the bin and its frequency, v = (r.x of the bin below,
//! r.x of the bin above, the first input's frequency deviation in bins — what a phase vocoder measures), l = the mean
//! of the two neighbouring bins' state minus its own (diffusion across frequency), t the time, s the four signals. The
//! state's first channel is heard as out, its second as aux: each resynthesised by a phase vocoder — the phase of a bin
//! advances by its own frequency plus the first input's deviation there, so a frozen or reshaped spectrum keeps the
//! pitch of what it heard. Cross-synthesis, freezing, spectral blur and drift, gates, and reaction–diffusion or
//! cellular rules on the spectrum itself (a spectrum that grows patterns while a sound feeds it) are all such laws.
//!
//! Frames of `size` samples (Hann), 4× overlap; out and aux come `size` samples late (the port's latency). Blocks of
//! any length give the same samples (all work is in whole hops): the realtime plan and a whole render agree.
//! Deterministic: the same law, inputs and signals give the same bits.

use realfft::{num_complex::Complex, ComplexToReal, RealFftPlanner, RealToComplex};
use renat_ir::{Expr, Inputs};
use std::sync::Arc;

pub struct Spectral {
    pub size: usize,
    hop: usize,
    law: Option<Expr>,
    fwd: Arc<dyn RealToComplex<f32>>,
    inv: Arc<dyn ComplexToReal<f32>>,
    win: Vec<f32>,
    /// the last `size` input samples of each input (a ring written at `pos`)
    hist: [Vec<f32>; 2],
    /// overlap-add accumulators of out and aux, `size` long; the head plays out one hop at a time
    acc: [Vec<f32>; 2],
    /// output samples ready to play (one hop), read from `rd`
    ready: [Vec<f32>; 2],
    rd: usize,
    /// samples gathered toward the next hop
    fill: usize,
    pub state: Vec<[f32; 3]>,
    next: Vec<[f32; 3]>,
    last_phase: Vec<f32>,
    /// each bin's last measured deviation (held while the first input is silent there: a frozen sound keeps its pitch)
    dev: Vec<f32>,
    phase: [Vec<f32>; 2],
    /// remapping work arrays: magnitude, frequency (bins) and the strongest arrival at each output bin
    mag: [Vec<f32>; 2], freq: [Vec<f32>; 2], top: [Vec<f32>; 2],
    frames: u64,
    rate: f32,
    /// work buffers (no allocation in process)
    tin: Vec<f32>,
    spec: [Vec<Complex<f32>>; 2],
    scratch_f: Vec<Complex<f32>>,
    scratch_i: Vec<Complex<f32>>,
    tout: Vec<f32>,
    pub bound: f32,
    pub error: Option<String>,
    /// r.z moves each bin in frequency (spectral_field 0.1.1 `frequency = law`); otherwise r.z is only state
    pub moves: bool,
    /// spatial spectra (`space = binaural`): r.x is heard through the ears from the azimuth r.y (−1…1: −180°…180°,
    /// positive to the right), each bin from its own place; out = left ear, aux = right ear
    pub ears: Option<std::sync::Arc<(Vec<f32>, Vec<[Vec<Complex<f32>>; 2]>)>>,
    azi: Vec<f32>,
}

impl Spectral {
    pub fn new(law: &str, start: &str, size: usize, rate: f64) -> Spectral {
        let size = size.clamp(256, 16384).next_power_of_two();
        let hop = size / 4;
        let mut planner = RealFftPlanner::<f32>::new();
        let (fwd, inv) = (planner.plan_fft_forward(size), planner.plan_fft_inverse(size));
        let bins = size / 2 + 1;
        let win: Vec<f32> = (0..size).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / size as f32).cos()).collect();
        let mut error = None;
        let law = match renat_ir::compile_motion(law) { Ok(e) => Some(e), Err(e) => { error = Some(format!("law at {}: {}", e.at, e.message)); None } };
        // the starting state: `start` at each bin with p = (0, 0, f / nyquist)
        let st = renat_ir::compile_motion(if start.trim().is_empty() { "vec3(0.0, 0.0, 0.0)" } else { start });
        let state: Vec<[f32; 3]> = match st {
            Ok(e) => (0..bins).map(|k| e.eval(&Inputs { p: [0.0, 0.0, k as f32 / (bins - 1) as f32], n: [0.0; 3], t: 0.0, s: [0.0; 4], r: [0.0; 3], l: [0.0; 3] }).as_v3()).collect(),
            Err(e) => { error.get_or_insert(format!("start at {}: {}", e.at, e.message)); vec![[0.0; 3]; bins] }
        };
        let (sf, si) = (fwd.make_scratch_vec(), inv.make_scratch_vec());
        Spectral {
            size, hop, law, win, hist: [vec![0.0; size], vec![0.0; size]], acc: [vec![0.0; size], vec![0.0; size]],
            ready: [vec![0.0; hop], vec![0.0; hop]], rd: 0, fill: 0, next: state.clone(), state,
            last_phase: vec![0.0; bins], dev: vec![0.0; bins], phase: [vec![0.0; bins], vec![0.0; bins]], mag: [vec![0.0; bins], vec![0.0; bins]], freq: [vec![0.0; bins], vec![0.0; bins]], top: [vec![0.0; bins], vec![0.0; bins]], frames: 0, rate: rate as f32,
            tin: vec![0.0; size], spec: [vec![Complex::new(0.0, 0.0); bins], vec![Complex::new(0.0, 0.0); bins]],
            scratch_f: sf, scratch_i: si, tout: vec![0.0; size], bound: 1e3, error, fwd, inv, moves: false, ears: None, azi: vec![0.0; bins],
        }
    }

    pub fn latency(&self) -> usize { self.size }

    /// One sample of each input in, one of out and aux back (the work happens once per hop).
    #[inline]
    pub fn tick(&mut self, a: f32, b: f32, s: &[f32; 4]) -> (f32, f32) {
        // the newest sample sits at index size − hop + fill of the history (the history shifts once per hop)
        let at = self.size - self.hop + self.fill;
        self.hist[0][at] = a;
        self.hist[1][at] = b;
        let o = (self.ready[0][self.rd], self.ready[1][self.rd]);
        self.rd += 1;
        self.fill += 1;
        if self.fill == self.hop { self.frame(s); self.fill = 0; self.rd = 0 }
        o
    }

    fn frame(&mut self, s: &[f32; 4]) {
        let (size, hop, bins) = (self.size, self.hop, self.size / 2 + 1);
        // analyse both inputs
        for c in 0..2 {
            for i in 0..size { self.tin[i] = self.hist[c][i] * self.win[i] }
            let _ = self.fwd.process_with_scratch(&mut self.tin, &mut self.spec[c], &mut self.scratch_f);
        }
        let norm = 2.0 / (size as f32 * 0.5);   // a full-scale sine reads about 1 at its bin
        let two_pi = 2.0 * std::f32::consts::PI;
        let expect = |k: usize| two_pi * hop as f32 * k as f32 / size as f32;
        let t = self.frames as f32 * hop as f32 / self.rate;
        // the law over every bin (reads the old state, writes the new)
        for k in 0..bins {
            let (x1, x2) = (self.spec[0][k], self.spec[1][k]);
            let ph = x1.im.atan2(x1.re);
            let mut d = ph - self.last_phase[k] - expect(k);
            d -= two_pi * (d / two_pi).round();
            if x1.norm() * norm > 1e-5 { self.dev[k] = d * size as f32 / (two_pi * hop as f32) }
            let devk = self.dev[k];
            self.last_phase[k] = ph;
            let r = self.state[k];
            let lo = if k > 0 { self.state[k - 1] } else { r };
            let hi = if k + 1 < bins { self.state[k + 1] } else { r };
            let l = [0.5 * (lo[0] + hi[0]) - r[0], 0.5 * (lo[1] + hi[1]) - r[1], 0.5 * (lo[2] + hi[2]) - r[2]];
            let p = [x1.norm() * norm, x2.norm() * norm, k as f32 / (bins - 1) as f32];
            let nx = [lo[0], hi[0], devk];
            let v = match &self.law { Some(e) => e.eval(&Inputs { p, n: nx, t, s: *s, r, l }).as_v3(), None => [0.0; 3] };
            self.next[k] = v.map(|x| if x.is_finite() { x.clamp(-self.bound, self.bound) } else { 0.0 });
        }
        // resynthesis (V2-IMPL-65): the state's third channel moves each bin's energy in frequency — r.z bins up or down
        // (frequency shifting, inharmonic stretching, detuning, spectral vibrato are laws). Every bin's magnitude goes to
        // the bin k + r.z (rounded: a window's spread of bins moves together), sounding at k + its input's deviation + r.z
        // (the strongest arrival sets that bin's frequency), whose phase advances by it — the phase vocoder's own remapping, so a shift of many bins is a
        // clean shift, not a beating inside one bin. r.z = 0 everywhere is the plain resynthesis it was.
        for c in 0..2 { for k in 0..bins { self.mag[c][k] = 0.0; self.freq[c][k] = k as f32 } }
        for k in 0..bins {
            // placed by k + r.z (a window's spread of bins moves together), sounding at its measured frequency + r.z
            let dz = if self.moves { self.next[k][2] } else { 0.0 };
            let f = k as f32 + self.dev[k] + dz;
            let j = (k as f32 + dz).round();
            if !(j >= 0.0 && (j as usize) < bins) { continue }
            let j = j as usize;
            for c in 0..2 {
                let m = self.next[k][c].abs();
                if m > self.top[c][j] { self.top[c][j] = m; self.freq[c][j] = f; if c == 0 { self.azi[j] = self.next[k][1] } }
                self.mag[c][j] += m;
            }
        }
        if let Some(e) = self.ears.clone() {
            // each bin of r.x at its own place: the ears' responses for the nearest measured azimuth, at this bin
            let (az, sp) = (&e.0, &e.1);
            for j in 0..bins {
                self.top[0][j] = 0.0; self.top[1][j] = 0.0;
                self.phase[0][j] = (self.phase[0][j] + two_pi * hop as f32 * self.freq[0][j] / size as f32) % two_pi;
                let want = (self.azi[j].clamp(-1.0, 1.0)) * 180.0;
                let d = (0..az.len()).min_by(|&a, &b| (az[a] - want).abs().partial_cmp(&(az[b] - want).abs()).unwrap()).unwrap_or(0);
                let x = Complex::from_polar(self.mag[0][j] / norm, self.phase[0][j]);
                self.spec[0][j] = x * sp[d][0][j]; self.spec[1][j] = x * sp[d][1][j];
            }
        } else {
        for c in 0..2 {
            for j in 0..bins {
                self.top[c][j] = 0.0;
                self.phase[c][j] = (self.phase[c][j] + two_pi * hop as f32 * self.freq[c][j] / size as f32) % two_pi;
                self.spec[c][j] = Complex::from_polar(self.mag[c][j] / norm, self.phase[c][j]);
            }
        }
        }
        std::mem::swap(&mut self.state, &mut self.next);
        // the edge bins carry no phase
        for c in 0..2 { self.spec[c][0].im = 0.0; self.spec[c][bins - 1].im = 0.0 }
        // synthesis: windowed inverse, overlap-added; Hann² at 4× overlap sums to 1.5
        let g = 1.0 / (size as f32 * 1.5);
        for c in 0..2 {
            let _ = self.inv.process_with_scratch(&mut self.spec[c], &mut self.tout, &mut self.scratch_i);
            for i in 0..size { self.acc[c][i] += self.tout[i] * self.win[i] * g }
            self.ready[c].copy_from_slice(&self.acc[c][..hop]);
            self.acc[c].copy_within(hop.., 0);
            for x in self.acc[c][size - hop..].iter_mut() { *x = 0.0 }
            self.hist[c].copy_within(hop.., 0);
        }
        self.frames += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sine(n: usize, f: f32) -> Vec<f32> { (0..n).map(|i| (2.0 * std::f32::consts::PI * f * i as f32 / 48000.0).sin() * 0.5).collect() }
    fn run(sp: &mut Spectral, a: &[f32], b: &[f32]) -> (Vec<f32>, Vec<f32>) {
        let mut o = (vec![0f32; a.len()], vec![0f32; a.len()]);
        for i in 0..a.len() { let (x, y) = sp.tick(a[i], b[i], &[0.0; 4]); o.0[i] = x; o.1[i] = y }
        o
    }
    fn rms(x: &[f32]) -> f32 { (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt() }
    /// `vec3(p.x, p.x, 0)` passes a sound through (late by the frame size), at its level, in both outputs
    #[test]
    fn identity_law_passes_sound_through() {
        let n = 48000; let a = sine(n, 440.0); let z = vec![0f32; n];
        let mut sp = Spectral::new("vec3(p.x, p.x, 0.0)", "", 2048, 48000.0);
        assert!(sp.error.is_none(), "{:?}", sp.error);
        let (o, x) = run(&mut sp, &a, &z);
        let lat = sp.latency();
        let (ra, ro) = (rms(&a[4000..n - lat]), rms(&o[4000 + lat..]));
        assert!((20.0 * (ro / ra).log10()).abs() < 1.0, "level {ra} → {ro}");
        let err: f32 = (4000..n - lat).map(|i| (o[i + lat] - a[i]).powi(2)).sum::<f32>() / (n - lat - 4000) as f32;
        assert!(err.sqrt() < 0.05 * ra, "close to the input, {} late: {}", lat, err.sqrt());
        assert_eq!(o, x);
    }
    /// any block length: the same samples (a tick at a time vs whole hops is the same code; check determinism)
    #[test]
    fn repeats_and_freezes() {
        let n = 48000; let a: Vec<f32> = (0..n).map(|i| if i < 12000 { sine(1, 0.0)[0] + (2.0 * std::f32::consts::PI * 660.0 * i as f32 / 48000.0).sin() * 0.5 } else { 0.0 }).collect();
        let z = vec![0f32; n];
        // a freeze: hold what was heard (state follows the input while it sounds, keeps it after)
        let law = "vec3(max(p.x, r.x * 0.999), 0.0, 0.0)";
        let (o1, _) = run(&mut Spectral::new(law, "", 2048, 48000.0), &a, &z);
        let (o2, _) = run(&mut Spectral::new(law, "", 2048, 48000.0), &a, &z);
        assert_eq!(o1, o2);
        assert!(rms(&o1[40000..]) > 0.1, "rings on after the input stopped: {}", rms(&o1[40000..]));
    }
    /// r.z moves energy in frequency: +20 bins at 2048 (≈ 469 Hz) turns a 440 Hz sine into ~909 Hz, cleanly
    #[test]
    fn shifts_frequency_by_its_third_channel() {
        let n = 48000; let a = sine(n, 440.0); let z = vec![0f32; n];
        let mut sp = Spectral::new("vec3(p.x, p.x, 20.0)", "", 2048, 48000.0);
        sp.moves = true;
        let (o, _) = run(&mut sp, &a, &z);
        let seg = &o[12000..44000];
        let zc = seg.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count() as f32 / (seg.len() as f32 / 48000.0);
        let want = 440.0 + 20.0 * 48000.0 / 2048.0;
        assert!((zc - want).abs() < 10.0, "shifted to {zc} Hz, wanted {want}");
        assert!(rms(seg) > 0.2, "level kept: {}", rms(seg));
    }
    /// spatial spectra: the low half of a noise placed right (r.y = 0.5) and the high half left (−0.5): the right ear
    /// hears the lows louder, the left ear the highs
    #[test]
    fn places_each_bin_where_its_law_says() {
        let n = 48000; let mut a = vec![0f32; n]; let mut s = 7u32;
        for v in a.iter_mut() { s = s.wrapping_mul(1664525).wrapping_add(1013904223); *v = ((s >> 9) as f32 / (1 << 23) as f32 - 0.5) * 0.4 }
        let z = vec![0f32; n];
        let mut sp = Spectral::new("vec3(p.x, 0.5 - step(0.25, p.z), 0.0)", "", 2048, 48000.0);
        sp.ears = Some(crate::binaural::ear_spectra(2048));
        let (l, r) = run(&mut sp, &a, &z);
        let band = |x: &[f32], lo: f32, hi: f32| { let (mut e, m) = (0f64, 8192); for f in (lo as usize..hi as usize).step_by(250) { let (mut c, mut q) = (0f64, 0f64); for i in 0..m { let ph = 2.0 * std::f64::consts::PI * f as f64 * i as f64 / 48000.0; c += x[20000 + i] as f64 * ph.cos(); q += x[20000 + i] as f64 * ph.sin() } e += c * c + q * q } e };
        let (ll, rl) = (band(&l, 500.0, 4000.0), band(&r, 500.0, 4000.0));
        let (lh, rh) = (band(&l, 8000.0, 11000.0), band(&r, 8000.0, 11000.0));
        assert!(rl > 2.0 * ll, "lows to the right: R {rl:.3e} L {ll:.3e}");
        assert!(lh > 2.0 * rh, "highs to the left: L {lh:.3e} R {rh:.3e}");
    }
}