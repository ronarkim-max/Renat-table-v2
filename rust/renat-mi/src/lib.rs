//! Mutable Instruments' Plaits and Rings (Emilie Gillet, MIT) for the Table's sound (V2-IMPL-57): professional voices
//! — 24 synthesis engines (virtual analog, waveshaping, FM, grains, additive, wavetable, chords, speech, swarm, noise,
//! particles, strings, modal, drums, six-operator FM, wave terrain, string machine, chiptune…) and a resonator with
//! sympathetic strings, modal bodies, FM voices and a string-machine — at 48 kHz, deterministic, offline or block by block.
use std::os::raw::{c_float, c_int, c_void};

extern "C" {
    fn mi_plaits_new(seed: u32) -> *mut c_void;
    fn mi_plaits_free(h: *mut c_void);
    fn mi_plaits_render(h: *mut c_void, k: *const c_float, note: *const c_float, harm: *const c_float, timbre: *const c_float, morph: *const c_float, trig: *const c_float, level: *const c_float, out: *mut c_float, aux: *mut c_float, n: c_int);
    fn mi_rings_new(polyphony: c_int, model: c_int, seed: u32) -> *mut c_void;
    fn mi_rings_free(h: *mut c_void);
    fn mi_rings_process(h: *mut c_void, k: *const c_float, inp: *const c_float, strum: *const c_float, note: *const c_float, structure: *const c_float, brightness: *const c_float, damping: *const c_float, position: *const c_float, out: *mut c_float, aux: *mut c_float, n: c_int);
}

fn ptr(x: Option<&[f32]>, n: usize) -> *const c_float { match x { Some(v) if v.len() >= n => v.as_ptr(), _ => std::ptr::null() } }

/// Plaits: `k` = [engine 0..23, note, harmonics, timbre, morph, decay, lpg_colour, fm_amount, timbre_amount, morph_amount]
pub struct Plaits(*mut c_void);
impl Plaits {
    pub fn new(seed: u32) -> Plaits { let h = unsafe { mi_plaits_new(seed) }; assert!(!h.is_null()); Plaits(h) }
    #[allow(clippy::too_many_arguments)]
    pub fn render(&mut self, k: &[f32; 10], note: Option<&[f32]>, harm: Option<&[f32]>, timbre: Option<&[f32]>, morph: Option<&[f32]>, trig: Option<&[f32]>, level: Option<&[f32]>, out: &mut [f32], aux: &mut [f32]) {
        let n = out.len().min(aux.len());
        unsafe { mi_plaits_render(self.0, k.as_ptr(), ptr(note, n), ptr(harm, n), ptr(timbre, n), ptr(morph, n), ptr(trig, n), ptr(level, n), out.as_mut_ptr(), aux.as_mut_ptr(), n as c_int) }
    }
}
impl Drop for Plaits { fn drop(&mut self) { unsafe { mi_plaits_free(self.0) } } }
impl Default for Plaits { fn default() -> Self { Self::new(0) } }
unsafe impl Send for Plaits {}

/// Rings: `k` = [tonic (semitones), structure, brightness, damping, position, chord]; model 0 modal, 1 sympathetic
/// strings, 2 inharmonic string, 3 FM voice, 4 sympathetic strings quantized, 5 string and reverb
pub struct Rings(*mut c_void);
impl Rings {
    pub fn new(polyphony: i32, model: i32, seed: u32) -> Rings { let h = unsafe { mi_rings_new(polyphony.clamp(1, 4), model.clamp(0, 5), seed) }; assert!(!h.is_null()); Rings(h) }
    #[allow(clippy::too_many_arguments)]
    pub fn process(&mut self, k: &[f32; 6], inp: Option<&[f32]>, strum: Option<&[f32]>, note: Option<&[f32]>, structure: Option<&[f32]>, brightness: Option<&[f32]>, damping: Option<&[f32]>, position: Option<&[f32]>, out: &mut [f32], aux: &mut [f32]) {
        let n = out.len().min(aux.len());
        unsafe { mi_rings_process(self.0, k.as_ptr(), ptr(inp, n), ptr(strum, n), ptr(note, n), ptr(structure, n), ptr(brightness, n), ptr(damping, n), ptr(position, n), out.as_mut_ptr(), aux.as_mut_ptr(), n as c_int) }
    }
}
impl Drop for Rings { fn drop(&mut self) { unsafe { mi_rings_free(self.0) } } }
unsafe impl Send for Rings {}

#[cfg(test)]
mod tests {
    use super::*;
    fn rms(x: &[f32]) -> f64 { (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt() }
    #[test]
    fn every_plaits_engine_and_rings_model_sounds_and_repeats() {
        for e in 0..24 {
            let run = || { let mut p = Plaits::new(3); let n = 48000; let trig: Vec<f32> = (0..n).map(|i| if i % 12000 < 24 { 1.0 } else { 0.0 }).collect(); let (mut o, mut a) = (vec![0f32; n], vec![0f32; n]);
                p.render(&[e as f32, 48.0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.0, 0.0, 0.0], None, None, None, None, Some(&trig), None, &mut o, &mut a); o };
            let (x, y) = (run(), run());
            assert_eq!(x, y, "engine {e} repeats");
            assert!(rms(&x) > 1e-4 && x.iter().all(|v| v.is_finite()), "engine {e} sounds: {}", rms(&x));
        }
        for m in 0..6 {
            let mut r = Rings::new(2, m, 3); let n = 48000; let strum: Vec<f32> = (0..n).map(|i| if i % 16000 < 24 { 1.0 } else { 0.0 }).collect(); let (mut o, mut a) = (vec![0f32; n], vec![0f32; n]);
            r.process(&[40.0, 0.4, 0.6, 0.6, 0.3, 0.0], None, Some(&strum), None, None, None, None, None, &mut o, &mut a);
            assert!(rms(&o) > 1e-4 && o.iter().all(|v| v.is_finite()), "model {m} sounds: {}", rms(&o));
        }
    }
}
#[cfg(test)]
mod block_tests {
    use super::*;
    #[test]
    fn rings_on_an_input_is_the_same_in_any_block_size() {
        let n = 24000; let (mut v, mut va) = (vec![0f32; n], vec![0f32; n]);
        Plaits::new(3).render(&[21.0, 57.0, 0.4, 0.6, 0.5, 0.6, 0.5, 0.0, 0.0, 0.0], None, None, None, None, None, None, &mut v, &mut va);
        let whole = { let mut r = Rings::new(2, 0, 3); let (mut o, mut a) = (vec![0f32; n], vec![0f32; n]);
            r.process(&[45.0, 0.3, 0.6, 0.6, 0.3, 0.0], Some(&v), None, None, None, None, None, None, &mut o, &mut a); o };
        let blocks = { let mut r = Rings::new(2, 0, 3); let (mut o, mut a) = (vec![0f32; n], vec![0f32; n]);
            for b in (0..n).step_by(128) { let e = (b + 128).min(n);
                r.process(&[45.0, 0.3, 0.6, 0.6, 0.3, 0.0], Some(&v[b..e]), None, None, None, None, None, None, &mut o[b..e], &mut a[b..e]); } o };
        let rms = |x: &[f32]| (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt();
        eprintln!("v {} whole {} blocks {}", rms(&v), rms(&whole), rms(&blocks));
        assert!(rms(&whole) > 1e-4);
        assert_eq!(whole, blocks, "the same samples whatever the host's block length");
        let trig: Vec<f32> = (0..n).map(|i| if i % 7000 < 3 { 1.0 } else { 0.0 }).collect();
        let pw = { let (mut o, mut a) = (vec![0f32; n], vec![0f32; n]); Plaits::new(5).render(&[18.0, 60.0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.0, 0.0, 0.0], None, None, None, None, Some(&trig), None, &mut o, &mut a); o };
        let pb = { let mut p = Plaits::new(5); let (mut o, mut a) = (vec![0f32; n], vec![0f32; n]);
            for b in (0..n).step_by(128) { let e = (b + 128).min(n); p.render(&[18.0, 60.0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.0, 0.0, 0.0], None, None, None, None, Some(&trig[b..e]), None, &mut o[b..e], &mut a[b..e]); } o };
        assert!(rms(&pw) > 1e-4);
        let d = pw.iter().zip(&pb).position(|(a, b)| a != b); eprintln!("plaits first diff {d:?} of {n}; rms {} {}", rms(&pw), rms(&pb));
        assert!(d.is_none(), "Plaits too");
    }
}
