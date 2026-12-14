//! Signalsmith Stretch (MIT; Geraint Luff / Signalsmith Audio, commit in vendor/STRETCH_COMMIT, its signalsmith-linear in
//! vendor/LINEAR_COMMIT): a phase-vocoder time-stretcher and pitch-shifter of high quality. A seeded instance gives the
//! same samples every time.
use std::os::raw::{c_float, c_int, c_long, c_void};

extern "C" {
    fn ss_new(channels: c_int, rate: c_float, seed: c_long) -> *mut c_void;
    fn ss_free(h: *mut c_void);
    fn ss_latency(h: *mut c_void) -> c_int;
    fn ss_transpose(h: *mut c_void, semis: c_float);
    fn ss_formant(h: *mut c_void, semis: c_float);
    fn ss_process(h: *mut c_void, ins: *const *const c_float, in_n: c_int, outs: *const *mut c_float, out_n: c_int);
}

/// Two channels; `process` takes `in` samples per channel and gives `out`: the ratio is the time-stretch
pub struct Stretch(*mut c_void);
unsafe impl Send for Stretch {}
impl Stretch {
    pub fn new(rate: f32, seed: i64) -> Stretch { let h = unsafe { ss_new(2, rate, seed as c_long) }; assert!(!h.is_null()); Stretch(h) }
    pub fn latency(&self) -> usize { unsafe { ss_latency(self.0) as usize } }
    pub fn transpose(&mut self, semis: f32) { unsafe { ss_transpose(self.0, semis) } }
    pub fn formant(&mut self, semis: f32) { unsafe { ss_formant(self.0, semis) } }
    pub fn process(&mut self, a: &[f32], b: &[f32], oa: &mut [f32], ob: &mut [f32]) {
        let n = a.len().min(b.len());
        let m = oa.len().min(ob.len());
        let ins = [a.as_ptr(), b.as_ptr()];
        let outs = [oa.as_mut_ptr(), ob.as_mut_ptr()];
        unsafe { ss_process(self.0, ins.as_ptr(), n as c_int, outs.as_ptr(), m as c_int) }
    }
}
impl Drop for Stretch { fn drop(&mut self) { unsafe { ss_free(self.0) } } }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stretches_and_repeats() {
        let n = 48000;
        let x: Vec<f32> = (0..n).map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 48000.0).sin() * 0.5).collect();
        let run = || {
            let mut s = Stretch::new(48000.0, 7);
            let (mut a, mut b) = (vec![0f32; 2 * n], vec![0f32; 2 * n]);
            // half speed: each 256 in → 512 out
            for k in 0..n / 256 { let i = &x[k * 256..(k + 1) * 256]; let (oa, ob) = (&mut a[k * 512..(k + 1) * 512], &mut b[k * 512..(k + 1) * 512]); s.process(i, i, oa, ob) }
            (a, s.latency())
        };
        let (a, lat) = run();
        let (b, _) = run();
        assert_eq!(a, b, "seeded: the same samples");
        let r = (a[20000..80000].iter().map(|v| v * v).sum::<f32>() / 60000.0).sqrt();
        assert!(r > 0.2, "sounds at about the input's level: {r}");
        // the pitch stays 440 Hz while the length doubles: zero crossings per second
        let zc = a[20000..80000].windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count() as f32 / (60000.0 / 48000.0);
        assert!((zc - 440.0).abs() < 8.0, "pitch kept: {zc} crossings/s");
        assert!(lat > 0 && lat < 48000, "latency {lat}");
    }
}
#[cfg(test)]
mod latency {
    /// the default preset's latency is 0.12 s at any rate (src/core/latency.ts relies on it)
    #[test] fn is_120_ms() { for r in [44100.0f32, 48000.0, 96000.0] { assert_eq!(super::Stretch::new(r, 1).latency(), (0.12 * r).round() as usize) } }
}
