//! Speaker protection at the device boundary — Rust port of `OutputGuard` (src/core/outguard.ts).
//! Non-finite samples become 0; samples are clipped to ±1; a runaway signal (non-finite, or |x| over
//! `trip_at`) silences the output until `reset`. The work is not changed. No allocation.

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Trip { NonFinite, Over }

pub struct OutputGuard { pub tripped: bool, pub reason: Option<Trip>, pub peak: f32, pub clipped: u64, pub non_finite: u64, pub recent: f32, pub trip_at: f32 }
impl Default for OutputGuard { fn default() -> Self { Self::new(4.0) } }
impl OutputGuard {
    pub fn new(trip_at: f32) -> Self { OutputGuard { tripped: false, reason: None, peak: 0.0, clipped: 0, non_finite: 0, recent: 0.0, trip_at } }
    pub fn take_recent(&mut self) -> f32 { std::mem::take(&mut self.recent) }
    pub fn reset(&mut self) { self.tripped = false; self.reason = None; self.peak = 0.0; self.clipped = 0; self.non_finite = 0 }
    /// Guard `n` frames of every channel in place; true if it tripped during this call.
    pub fn process(&mut self, chs: &mut [&mut [f32]], n: usize) -> bool {
        let was = self.tripped;
        for x in chs.iter_mut() {
            for v in x.iter_mut().take(n) {
                if self.tripped { *v = 0.0; continue }
                if !v.is_finite() { self.non_finite += 1; self.tripped = true; self.reason = Some(Trip::NonFinite); *v = 0.0; continue }
                let a = v.abs();
                if a > self.peak { self.peak = a }
                if a > self.recent { self.recent = a }
                if a > self.trip_at { self.tripped = true; self.reason = Some(Trip::Over); *v = 0.0; continue }
                if a > 1.0 { self.clipped += 1; *v = if *v < 0.0 { -1.0 } else { 1.0 } }
            }
        }
        if self.tripped && !was { for x in chs.iter_mut() { for v in x.iter_mut().take(n) { *v = 0.0 } } }
        self.tripped && !was
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn clip_trip_silence() {
        let mut g = OutputGuard::default();
        let (mut a, mut b) = ([0.5f32, 1.5, -2.0, 0.1], [0.0f32; 4]);
        assert!(!g.process(&mut [&mut a[..], &mut b[..]], 4));
        assert_eq!(a, [0.5, 1.0, -1.0, 0.1]); assert_eq!(g.clipped, 2);
        let (mut c, mut d) = ([0.2f32, f32::NAN, 0.3, 0.4], [0.7f32; 4]);
        assert!(g.process(&mut [&mut c[..], &mut d[..]], 4));
        assert_eq!(c, [0.0; 4]); assert_eq!(d, [0.0; 4], "a trip silences every channel of that callback");
        assert_eq!(g.reason, Some(Trip::NonFinite));
        let (mut e, mut f) = ([0.2f32; 4], [0.2f32; 4]);
        assert!(!g.process(&mut [&mut e[..], &mut f[..]], 4)); assert_eq!(e, [0.0; 4], "silent until reset");
        g.reset(); assert!(!g.process(&mut [&mut e[..], &mut f[..]], 4));
        let mut h = [5.0f32]; assert!(g.process(&mut [&mut h[..]], 1)); assert_eq!(g.reason, Some(Trip::Over));
    }
}
