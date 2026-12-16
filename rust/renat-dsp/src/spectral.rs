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
    pub hop: usize,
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
    /// fractional placement: a bin moved by r.z shares its energy between the two bins around k + r.z
    pub frac: bool,
    /// between the two nearest measured azimuths, the ears' responses mixed by where the bin is (else the nearest)
    pub interp: bool,
    /// spatial spectra (`space = binaural`): r.x is heard through the ears from the azimuth r.y (−1…1: −180°…180°,
    /// positive to the right), each bin from its own place; out = left ear, aux = right ear
    pub ears: Option<std::sync::Arc<(Vec<f32>, Vec<[Vec<Complex<f32>>; 2]>)>>,
    azi: Vec<f32>,
    /// the law's input columns (p, v, l) per bin
    cp: Vec<[f32; 3]>, cv: Vec<[f32; 3]>, cl: Vec<[f32; 3]>,
    /// peak-locked resynthesis (V2-IMPL-82, after Laroche & Dolson 1999): each spectral peak and the bins around it
    /// (its region, to the lowest bin between it and the next peak) move together by the peak's r.z; the region's bins
    /// keep a Hann-windowed sinusoid's phase relation to the peak (identity phase locking); the peak's phase continues
    /// from the nearest peak of the last frame (continuity when peaks move or swap); arrivals at one bin add as complex
    /// values (two partials landing together sum as two signals do), not as magnitudes
    pub lock: bool,
    peaks: Vec<usize>,
    pk_prev: [Vec<(f32, f32, f32)>; 2],
    pk_cur: Vec<(f32, f32, f32)>,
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
            scratch_f: sf, scratch_i: si, tout: vec![0.0; size], bound: 1e3, error, fwd, inv, moves: false, frac: true, interp: true, ears: None, azi: vec![0.0; bins], cp: vec![[0.0; 3]; bins], cv: vec![[0.0; 3]; bins], cl: vec![[0.0; 3]; bins],
            lock: false, peaks: Vec::with_capacity(bins), pk_prev: [Vec::with_capacity(bins), Vec::with_capacity(bins)], pk_cur: Vec::with_capacity(bins),
        }
    }

    pub fn latency(&self) -> usize { self.size }

    /// The peak-locked remap (see `lock`): writes `spec` (and, with ears, places r.x's regions by their peak's azimuth).
    fn locked(&mut self, bins: usize, norm: f32) {
        let (size, hop) = (self.size, self.hop);
        let two_pi = 2.0 * std::f32::consts::PI;
        for c in 0..2 {
            for j in 0..bins { self.spec[c][j] = Complex::new(0.0, 0.0) }
            let amp = |k: usize, st: &Vec<[f32; 3]>| st[k][c].abs();
            let peak_max = (0..bins).map(|k| amp(k, &self.next)).fold(0.0f32, f32::max);
            self.peaks.clear();
            if peak_max <= 0.0 { self.pk_prev[c].clear(); continue }
            let floor = peak_max * 1e-5;
            // a peak is larger than the two bins on each side (Laroche & Dolson): a window's side lobes are not
            // peaks of their own (each would get a phase of its own, and the lobes of one sinusoid would disagree)
            for k in 1..bins - 1 {
                let a = amp(k, &self.next);
                let side = |d: isize| { let j = k as isize + d; if j < 0 || j >= bins as isize { 0.0 } else { amp(j as usize, &self.next) } };
                if a > floor && a > side(-1) && a >= side(1) && a > side(-2) && a >= side(2) { self.peaks.push(k) }
            }
            self.pk_cur.clear();
            let np = self.peaks.len();
            for i in 0..np {
                let pk = self.peaks[i];
                // its region: to the lowest bin between it and each neighbouring peak (the edges at the ends)
                let lo = if i == 0 { 0 } else { let a = self.peaks[i - 1]; (a..pk).min_by(|&x, &y| amp(x, &self.next).partial_cmp(&amp(y, &self.next)).unwrap()).unwrap_or(a) + 1 };
                let hi = if i + 1 == np { bins - 1 } else { let b = self.peaks[i + 1]; (pk + 1..=b).min_by(|&x, &y| amp(x, &self.next).partial_cmp(&amp(y, &self.next)).unwrap()).unwrap_or(b) };
                let dz = if self.moves { self.next[pk][2] } else { 0.0 };
                let f_out = pk as f32 + self.dev[pk] + dz;
                let q = (pk as f32 + dz).round();
                // the peak's phase: continued from the nearest peak of the last frame (within 1.5 bins of where it was
                // placed), advanced by the mean of the two frequencies over the hop; else from the output bin's own phase
                let prev = self.pk_prev[c].iter().filter(|p| (p.0 - q).abs() <= 1.5).min_by(|a, b| (a.0 - q).abs().partial_cmp(&(b.0 - q).abs()).unwrap()).copied();
                let ph = match prev {
                    Some((_, pph, pf)) => (pph + two_pi * hop as f32 * 0.5 * (pf + f_out) / size as f32) % two_pi,
                    None => { let j = (q.round().max(0.0) as usize).min(bins - 1); (self.phase[c][j] + two_pi * hop as f32 * f_out / size as f32) % two_pi }
                };
                self.pk_cur.push((q, ph, f_out));
                let az = self.next[pk][1];
                if (dz - dz.round()).abs() < 1e-3 {
                    // a whole-bin move (or none): the region keeps the phases it was heard with, relative to its peak
                    // (identity phase locking) — unmoved, the sound passes as it came
                    for k in lo..=hi {
                        let j = k as f32 + dz.round();
                        if !(j >= 0.0 && (j as usize) < bins) { continue }
                        let j = j as usize;
                        self.spec[c][j] += Complex::from_polar(self.next[k][c].abs() / norm, ph + (self.last_phase[k] - self.last_phase[pk]));
                        if c == 0 { self.azi[j] = az }
                    }
                } else {
                    // a fractional move: the region's magnitudes shared between the two bins around k + r.z (real,
                    // so neighbours cannot cancel), then each output bin given a Hann-windowed sinusoid's phase about
                    // the peak's new place (bins one apart: half a turn)
                    let (b0, b1) = ((lo as f32 + dz).floor().max(0.0) as usize, ((hi as f32 + dz).floor() + 1.0).max(0.0) as usize);
                    let b1 = b1.min(bins - 1);
                    if b0 > b1 { continue }
                    for j in b0..=b1 { self.mag[c][j] = 0.0 }
                    for k in lo..=hi {
                        let at = k as f32 + dz; let (j0, w1) = (at.floor(), at - at.floor());
                        for (j, w) in [(j0, 1.0 - w1), (j0 + 1.0, w1)] { if j >= b0 as f32 && j <= b1 as f32 { self.mag[c][j as usize] += self.next[k][c].abs() * w } }
                    }
                    for j in b0..=b1 {
                        if self.mag[c][j] <= 0.0 { continue }
                        self.spec[c][j] += Complex::from_polar(self.mag[c][j] / norm, ph + std::f32::consts::PI * (j as f32 - (pk as f32 + dz)));
                        if c == 0 { self.azi[j] = az }
                    }
                }
            }
            // the bins' own phases follow what was made (for a peak that appears where there was none)
            for j in 0..bins { let z = self.spec[c][j]; if z.norm() > 0.0 { self.phase[c][j] = z.im.atan2(z.re) } }
            std::mem::swap(&mut self.pk_prev[c], &mut self.pk_cur);
        }
        if let Some(e) = self.ears.clone() {
            let (az, sp) = (&e.0, &e.1);
            for j in 0..bins {
                let x = self.spec[0][j];
                let want = (self.azi[j].clamp(-1.0, 1.0)) * 180.0;
                let hi = az.partition_point(|&a| a < want).min(az.len() - 1);
                let lo = hi.saturating_sub(1);
                let (wl, wh) = if self.interp && hi != lo && az[hi] > az[lo] { let u = ((want - az[lo]) / (az[hi] - az[lo])).clamp(0.0, 1.0); (1.0 - u, u) }
                    else if (az[hi] - want).abs() < (az[lo] - want).abs() { (0.0, 1.0) } else { (1.0, 0.0) };
                self.spec[0][j] = x * (sp[lo][0][j] * wl + sp[hi][0][j] * wh); self.spec[1][j] = x * (sp[lo][1][j] * wl + sp[hi][1][j] * wh);
            }
        }
    }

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
        // the law over every bin at once (reads the old state, writes the new): columns, one batched evaluation
        // (renat-ir eval_batch, V2-IMPL-66 — the same bits as bin by bin)
        for k in 0..bins {
            let (x1, x2) = (self.spec[0][k], self.spec[1][k]);
            let ph = x1.im.atan2(x1.re);
            let mut d = ph - self.last_phase[k] - expect(k);
            d -= two_pi * (d / two_pi).round();
            if x1.norm() * norm > 1e-5 { self.dev[k] = d * size as f32 / (two_pi * hop as f32) }
            self.last_phase[k] = ph;
            let r = self.state[k];
            let lo = if k > 0 { self.state[k - 1] } else { r };
            let hi = if k + 1 < bins { self.state[k + 1] } else { r };
            self.cl[k] = [0.5 * (lo[0] + hi[0]) - r[0], 0.5 * (lo[1] + hi[1]) - r[1], 0.5 * (lo[2] + hi[2]) - r[2]];
            self.cp[k] = [x1.norm() * norm, x2.norm() * norm, k as f32 / (bins - 1) as f32];
            self.cv[k] = [lo[0], hi[0], self.dev[k]];
        }
        match &self.law {
            Some(e) => e.eval_batch(&renat_ir::Batch { p: &self.cp, n: &self.cv, r: &self.state, l: &self.cl, t, s: *s }, &mut self.next),
            None => for x in self.next.iter_mut() { *x = [0.0; 3] },
        }
        for x in self.next.iter_mut() { *x = x.map(|q| if q.is_finite() { q.clamp(-self.bound, self.bound) } else { 0.0 }) }
        // resynthesis (V2-IMPL-65): the state's third channel moves each bin's energy in frequency — r.z bins up or down
        // (frequency shifting, inharmonic stretching, detuning, spectral vibrato are laws). Every bin's magnitude goes to
        // the bin k + r.z (rounded: a window's spread of bins moves together), sounding at k + its input's deviation + r.z
        // (the strongest arrival sets that bin's frequency), whose phase advances by it — the phase vocoder's own remapping, so a shift of many bins is a
        // clean shift, not a beating inside one bin. r.z = 0 everywhere is the plain resynthesis it was.
        if self.lock { self.locked(bins, norm); } else {
        for c in 0..2 { for k in 0..bins { self.mag[c][k] = 0.0; self.freq[c][k] = k as f32 } }
        for k in 0..bins {
            // placed by k + r.z (a window's spread of bins moves together), sounding at its measured frequency + r.z
            let dz = if self.moves { self.next[k][2] } else { 0.0 };
            let f = k as f32 + self.dev[k] + dz;
            // a whole-bin move keeps the window's shape; a fractional one (frac) shares the energy between the two
            // bins around k + r.z by amplitude-complementary weights (no jump when r.z crosses a half bin)
            let at = k as f32 + dz;
            let (j0, w1) = if self.frac && dz != 0.0 { (at.floor(), at - at.floor()) } else { (at.round(), 0.0) };
            for (j, w) in [(j0, 1.0 - w1), (j0 + 1.0, w1)] {
                if w <= 0.0 || !(j >= 0.0 && (j as usize) < bins) { continue }
                let j = j as usize;
                for c in 0..2 {
                    let m = self.next[k][c].abs() * w;
                    if m > self.top[c][j] { self.top[c][j] = m; self.freq[c][j] = f; if c == 0 { self.azi[j] = self.next[k][1] } }
                    self.mag[c][j] += m;
                }
            }
        }
        if let Some(e) = self.ears.clone() {
            // each bin of r.x at its own place: the ears' responses for the nearest measured azimuth, at this bin
            let (az, sp) = (&e.0, &e.1);
            for j in 0..bins {
                self.top[0][j] = 0.0; self.top[1][j] = 0.0;
                self.phase[0][j] = (self.phase[0][j] + two_pi * hop as f32 * self.freq[0][j] / size as f32) % two_pi;
                let want = (self.azi[j].clamp(-1.0, 1.0)) * 180.0;
                let x = Complex::from_polar(self.mag[0][j] / norm, self.phase[0][j]);
                // the measured azimuths are sorted ascending (−180…175 every 5°, from the data)
                let hi = az.partition_point(|&a| a < want).min(az.len() - 1);
                let lo = hi.saturating_sub(1);
                let (wl, wh) = if self.interp && hi != lo && az[hi] > az[lo] { let u = ((want - az[lo]) / (az[hi] - az[lo])).clamp(0.0, 1.0); (1.0 - u, u) }
                    else if (az[hi] - want).abs() < (az[lo] - want).abs() { (0.0, 1.0) } else { (1.0, 0.0) };
                self.spec[0][j] = x * (sp[lo][0][j] * wl + sp[hi][0][j] * wh); self.spec[1][j] = x * (sp[lo][1][j] * wl + sp[hi][1][j] * wh);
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
}#[cfg(test)]
mod cost {
    use super::*;
    /// where a frame's time goes: two analyses + two syntheses (FFT) against the law over every bin
    #[test]
    fn profile() {
        let n = 48000 * 4;
        let a: Vec<f32> = (0..n).map(|i| ((i as f32 * 0.031).sin() + (i as f32 * 0.0071).sin()) * 0.3).collect();
        for (name, law) in [("identity", "vec3(p.x, p.x, 0.0)"), ("gray-scott", "vec3(clamp(r.x + 0.2 * l.x + r.z * r.x * r.x - 0.096 * r.x + 0.08 * p.x, 0.0, 2.0), r.x * (0.3 + 0.7 * noise(vec3(p.z * 50.0, t * 0.3, 1.0))), clamp(r.z + 0.4 * l.z - r.z * r.x * r.x + 0.034 * (1.0 - r.z), 0.0, 2.0))")] {
            let mut sp = Spectral::new(law, "", 2048, 48000.0);
            let t0 = std::time::Instant::now();
            for i in 0..n { sp.tick(a[i], 0.0, &[0.0; 4]); }
            let total = t0.elapsed().as_secs_f64();
            // FFT alone: the same number of frames, 2 forward + 2 inverse
            let frames = n / sp.hop;
            let mut pl = RealFftPlanner::<f32>::new(); let (f, iv) = (pl.plan_fft_forward(2048), pl.plan_fft_inverse(2048));
            let (mut x, mut s) = (vec![0.1f32; 2048], f.make_output_vec());
            let t1 = std::time::Instant::now();
            for _ in 0..frames { for _ in 0..2 { f.process(&mut x, &mut s).unwrap(); iv.process(&mut s, &mut x).unwrap(); } }
            let fft = t1.elapsed().as_secs_f64();
            eprintln!("COST {name}: {:.1} ms per second of sound; FFTs {:.1} ms ({:.0} %)", total / 4.0 * 1000.0, fft / 4.0 * 1000.0, 100.0 * fft / total);
        }
    }
}
#[cfg(test)]
mod artifacts {
    use super::*;
    fn saw(n: usize, f: f32) -> Vec<f32> { (0..n).map(|i| { let ph = (f * i as f32 / 48000.0).fract(); (ph * 2.0 - 1.0) * 0.3 }).collect() }
    /// out-of-place energy (dB re total) of a sawtooth's partials shifted by a gliding r.z: what lands away from
    /// where the partials should be (±1.5 bins of 110·h + shift), measured per 2048 frame
    pub fn glide_residual(moves_frac: bool) -> f64 {
        let n = 48000 * 3; let a = saw(n, 110.0); let z = vec![0f32; n];
        let mut sp = Spectral::new("vec3(p.x, p.x, 4.0 * t)", "", 2048, 48000.0); sp.moves = true; sp.frac = moves_frac;
        let mut o = vec![0f32; n];
        for i in 0..n { o[i] = sp.tick(a[i], z[i], &[0.0; 4]).0 }
        let lat = sp.latency();
        let (mut out_e, mut tot) = (0f64, 0f64);
        let mut pl = RealFftPlanner::<f64>::new(); let f = pl.plan_fft_forward(4096);
        for c in (24000..n - 8192).step_by(4096) {
            let t = (c - lat) as f64 / 48000.0; let shift = 4.0 * t * 48000.0 / 2048.0;   // Hz
            let mut x: Vec<f64> = (0..4096).map(|i| o[c + i] as f64 * (0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / 4096.0).cos())).collect();
            let mut sxx = f.make_output_vec(); f.process(&mut x, &mut sxx).unwrap();
            for (k, v) in sxx.iter().enumerate() {
                let hz = k as f64 * 48000.0 / 4096.0; if hz < 80.0 || hz > 12000.0 { continue }
                let e = v.norm_sqr(); tot += e;
                let h = ((hz - shift) / 110.0).round();
                if h < 1.0 || (hz - (110.0 * h + shift)).abs() > 1.5 * 48000.0 / 4096.0 * 2.0 { out_e += e }
            }
        }
        10.0 * (out_e / tot).log10()
    }
    #[test]
    fn split_moves_leave_less_out_of_place() {
        let (r, f) = (glide_residual(false), glide_residual(true));
        eprintln!("GLIDE residual: rounded {r:.1} dB, split {f:.1} dB");
        assert!(f < r - 3.0, "sharing a moved bin between its two neighbours: {r:.1} → {f:.1} dB");
    }
    /// a noise swept once around the head in 4 s: the largest step in either ear's level from one hop to the next
    pub fn sweep_step(interp: bool) -> f64 {
        // a steady, rich tone (a 93.75 Hz sawtooth: one period per 512-sample measure, so its level does not move by
        // itself: any step is the lookup's)
        let n = 48000 * 5; let a: Vec<f32> = (0..n).map(|i| (((93.75 * i as f32 / 48000.0).fract()) * 2.0 - 1.0) * 0.3).collect();
        let mut sp = Spectral::new("vec3(p.x, -1.0 + 0.5 * t, 0.0)", "", 2048, 48000.0); sp.ears = Some(crate::binaural::ear_spectra(2048)); sp.interp = interp;
        let (mut l, mut r) = (vec![0f32; n], vec![0f32; n]);
        for i in 0..n { let (x, y) = sp.tick(a[i], 0.0, &[0.0; 4]); l[i] = x; r[i] = y }
        let lv = |x: &[f32]| -> Vec<f64> { x.chunks(512).map(|c| 10.0 * (c.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / c.len() as f64 + 1e-12).log10()).collect() };
        let smooth = |v: Vec<f64>| -> Vec<f64> { (2..v.len() - 2).map(|i| (v[i - 2] + v[i - 1] + v[i] + v[i + 1] + v[i + 2]) / 5.0).collect() };
        let _ = &smooth; let (a1, b1) = (lv(&l), lv(&r));
        let step = |v: &[f64]| (20..v.len() - 20).map(|i| (v[i] - v[i - 1]).abs()).fold(0.0, f64::max);
        step(&a1).max(step(&b1))
    }
    #[test]
    fn interpolated_places_do_not_zipper() {
        let (a, b) = (sweep_step(false), sweep_step(true));
        eprintln!("SWEEP largest level step per hop: nearest {a:.2} dB, interpolated {b:.2} dB");
        assert!(b < 0.2 && b < 0.6 * a, "a sweep around the head: steps {a:.2} → {b:.2} dB");
    }
}#[cfg(test)]
mod locked {
    use super::*;
    /// a band-limited sawtooth (partials to 20 kHz: a naive one aliases at −27 dB, which would be the measure's floor)
    fn saw(n: usize, f: f32) -> Vec<f32> { let hs = (20000.0 / f) as usize; (0..n).map(|i| { let t = i as f64 / 48000.0; (1..=hs).map(|h| (2.0 * std::f64::consts::PI * f as f64 * h as f64 * t).sin() / h as f64).sum::<f64>() as f32 * -0.19 }).collect() }
    /// out-of-place energy (dB re total) of a sawtooth (110 Hz) through `law`, against where its partials should be:
    /// `want(h, t)` in Hz (±2 analysis bins of 4096), and the output's level against the input's (dB)
    fn residual(law: &str, lock: bool, want: &dyn Fn(f64, f64) -> f64) -> (f64, f64) {
        let n = 48000 * 3; let a = saw(n, 110.0); let z = vec![0f32; n];
        let mut sp = Spectral::new(law, "", 2048, 48000.0); sp.moves = true; sp.frac = true; sp.lock = lock;
        let mut o = vec![0f32; n];
        for i in 0..n { o[i] = sp.tick(a[i], z[i], &[0.0; 4]).0 }
        residual_of(&o, sp.latency(), want)
    }
    fn residual_of(o: &[f32], lat: usize, want: &dyn Fn(f64, f64) -> f64) -> (f64, f64) {
        let n = o.len(); let a = saw(n, 110.0);
        let (mut out_e, mut tot) = (0f64, 0f64);
        let mut pl = RealFftPlanner::<f64>::new(); let f = pl.plan_fft_forward(8192);
        for c in (24000..n - 16384).step_by(4096) {
            let t = (c - lat) as f64 / 48000.0;
            // Blackman–Harris (4 terms, side lobes −92 dB): the measure's own floor far below what is measured
            let bh = |i: usize| { let x = 2.0 * std::f64::consts::PI * i as f64 / 8192.0; 0.35875 - 0.48829 * x.cos() + 0.14128 * (2.0 * x).cos() - 0.01168 * (3.0 * x).cos() };
            let mut x: Vec<f64> = (0..8192).map(|i| o[c + i] as f64 * bh(i)).collect();
            let mut sxx = f.make_output_vec(); f.process(&mut x, &mut sxx).unwrap();
            for (k, v) in sxx.iter().enumerate() {
                let hz = k as f64 * 48000.0 / 8192.0; if hz < 40.0 || hz > 12000.0 { continue }
                let e = v.norm_sqr(); tot += e;
                let near = (1..400).any(|h| (hz - want(h as f64, t)).abs() <= 4.0 * 48000.0 / 8192.0);
                if !near { out_e += e }
            }
        }
        let lvl = |x: &[f32]| (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt();
        (10.0 * (out_e / tot).log10(), 20.0 * (lvl(&o[24000..n - 4000]) / lvl(&a[24000 - lat..n - 4000 - lat])).log10())
    }
    #[test]
    fn peaks_moved_whole_leave_less_out_of_place() {
        // a fractional constant shift (+3.5 bins ≈ +82 Hz: inharmonic), a glide (r.z = 4 t), a compression of the
        // spectrum to half its frequencies (partials' regions land on each other: collisions)
        let bin = 48000.0 / 2048.0;
        let cases: [(&str, &str, Box<dyn Fn(f64, f64) -> f64>); 3] = [
            ("shift +3.5 bins", "vec3(p.x, p.x, 3.5)", Box::new(move |h, _| 110.0 * h + 3.5 * bin)),
            ("glide 4t bins", "vec3(p.x, p.x, 4.0 * t)", Box::new(move |h, t| 110.0 * h + 4.0 * t * bin)),
            ("compress ×0.5", "vec3(p.x, p.x, -0.5 * p.z * 1024.0)", Box::new(move |h, _| 55.0 * h)),
        ];
        for (name, law, want) in cases.iter() {
            let (b, bl) = residual(law, false, want.as_ref());
            let (l, ll) = residual(law, true, want.as_ref());
            eprintln!("LOCK {name}: out of place bins {b:.1} dB → peaks {l:.1} dB; level bins {bl:+.1} dB, peaks {ll:+.1} dB");
            // the level is kept (the bins' fractional split and magnitude sums lose 1.8–2.9 dB); where regions land on
            // each other (compression) and where they glide, far less lands out of place; a constant fractional shift
            // is cleaner by bins (measured −51.0 against −42.3 dB: the region's phases about a fractional place are
            // the ideal window's, not the heard ones) — both kept, `phase` chooses
            assert!(ll.abs() < 1.2 && ll > bl + 0.8, "{name}: level {bl:+.1} → {ll:+.1} dB");
            if name.starts_with("compress") { assert!(l < b - 8.0, "{name}: {b:.1} → {l:.1} dB") }
            if name.starts_with("glide") { assert!(l < b - 4.0, "{name}: {b:.1} → {l:.1} dB") }
            if name.starts_with("shift") { assert!(l < -40.0, "{name}: {l:.1} dB") }





        }
    }
    /// identity: with the lock, an unmoved sound keeps its spectrum and level (its absolute phase may differ)
    #[test]
    fn identity_keeps_spectrum_with_the_lock() {
        let n = 48000 * 3; let a = saw(n, 110.0); let z = vec![0f32; n];
        let mut sp = Spectral::new("vec3(p.x, p.x, 0.0)", "", 2048, 48000.0); sp.lock = true;
        let mut o = vec![0f32; n]; for i in 0..n { o[i] = sp.tick(a[i], z[i], &[0.0; 4]).0 }
        let (r, l) = residual_of(&o, sp.latency(), &|h, _| 110.0 * h);
        eprintln!("LOCK identity: out of place {r:.1} dB, level {l:+.2} dB");
        assert!(r < -55.0 && l.abs() < 0.5);
    }
}

