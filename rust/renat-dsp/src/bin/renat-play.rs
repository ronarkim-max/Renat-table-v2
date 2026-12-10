//! Native playback: a realtime plan through the Rust LiveGraph to this computer's default sound output, with the
//! speaker guard, at a quiet level; reports how the device callbacks went (JSON on stdout).
//!   cargo run --release --features play --bin renat-play -- <plan.json> [secs=5] [gain=0.1]
//!   renat-play --device-rate   (the default output's rate)
//! The callback allocates nothing: the graph is built before the stream starts, the planar scratch is fixed.
use renat_dsp::{Graph, LiveGraph, OutputGuard, RtPlan};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::atomic::{AtomicU64, AtomicBool, Ordering};
use std::sync::Arc;

#[derive(Default)]
struct Stats { calls: AtomicU64, frames: AtomicU64, worst_ns: AtomicU64, total_ns: AtomicU64, late: AtomicU64, errors: AtomicU64, tripped: AtomicBool, peak_bits: AtomicU64 }

fn main() {
    let a: Vec<String> = std::env::args().collect();
    // `--device-rate`: the default output's rate (a plan is made at it: shared-mode devices run at one rate)
    if a.get(1).map(String::as_str) == Some("--device-rate") {
        let dev = cpal::default_host().default_output_device().expect("no output device");
        println!("{}", dev.default_output_config().map(|c| c.sample_rate().0).unwrap_or(0)); return
    }
    let path = a.get(1).expect("usage: renat-play <plan.json> [secs] [gain] | renat-play --device-rate");
    let secs: f64 = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(5.0);
    let gain: f32 = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(0.1f32).clamp(0.0, 1.0);
    let plan: RtPlan = serde_json::from_str(&std::fs::read_to_string(path).expect("plan")).expect("plan json");
    let sr = plan.audio_hz;
    let host = cpal::default_host();
    let dev = host.default_output_device().expect("no output device");
    let name = dev.name().unwrap_or_default();
    // the plan's rate in a format this code writes (f32, i32 or i16; a USB interface often has no f32), the most channels
    let fmts = [cpal::SampleFormat::F32, cpal::SampleFormat::I32, cpal::SampleFormat::I16];
    let all: Vec<_> = dev.supported_output_configs().map(|c| c.collect()).unwrap_or_default();
    let cfg = fmts.iter().find_map(|f| all.iter().filter(|c| c.sample_format() == *f && c.min_sample_rate().0 as f64 <= sr && c.max_sample_rate().0 as f64 >= sr)
        .max_by_key(|c| c.channels()).map(|c| c.with_sample_rate(cpal::SampleRate(sr as u32))));
    let Some(cfg) = cfg else {
        let offered: Vec<String> = all.iter().map(|c| format!("{:?} {}ch {}-{} Hz", c.sample_format(), c.channels(), c.min_sample_rate().0, c.max_sample_rate().0)).collect();
        println!("{}", serde_json::json!({ "ok": false, "error": format!("no f32/i32/i16 output at {sr} Hz"), "device": name, "offered": offered })); return
    };
    let format = cfg.sample_format();
    let config: cpal::StreamConfig = cfg.config();
    let ch = config.channels as usize;
    let nodes = plan.nodes.len();
    let mut live = LiveGraph::new();
    live.g = Some(Box::new(Graph::new(plan, 4096).expect("graph")));
    let guard = OutputGuard::default();
    let (l, r) = (vec![0f32; 4096], vec![0f32; 4096]);
    let stats = Arc::new(Stats::default());
    // one callback body for every sample type: render in blocks of up to 128 frames, guard, then write
    macro_rules! stream_of { ($t:ty, $conv:expr) => {{
        let st = stats.clone();
        let (mut live, mut guard, mut l, mut r) = (live, guard, l, r);
        dev.build_output_stream(&config, move |data: &mut [$t], _: &cpal::OutputCallbackInfo| {
            let t0 = std::time::Instant::now();
            let frames = data.len() / ch;
            let mut done = 0;
            while done < frames {
                let n = usize::min(frames - done, 128);
                live.process(&mut [&mut l[..n], &mut r[..n]], n, None, sr);
                // the level first, then the guard: it protects what reaches the speakers
                for i in 0..n { l[i] *= gain; r[i] *= gain }
                guard.process(&mut [&mut l[..n], &mut r[..n]], n);
                for i in 0..n { for c in 0..ch { let v = if c % 2 == 0 { l[i] } else { r[i] }; data[(done + i) * ch + c] = $conv(v) } }
                done += n;
            }
            let ns = t0.elapsed().as_nanos() as u64;
            let budget = (frames as f64 / sr * 1e9) as u64;
            st.calls.fetch_add(1, Ordering::Relaxed); st.frames.fetch_add(frames as u64, Ordering::Relaxed);
            st.total_ns.fetch_add(ns, Ordering::Relaxed); st.worst_ns.fetch_max(ns, Ordering::Relaxed);
            if ns > budget / 2 { st.late.fetch_add(1, Ordering::Relaxed); }
            if guard.tripped { st.tripped.store(true, Ordering::Relaxed) }
            st.peak_bits.store(guard.peak.to_bits() as u64, Ordering::Relaxed);
        }, { let st = stats.clone(); move |_e| { st.errors.fetch_add(1, Ordering::Relaxed); } }, None).expect("stream")
    }} }
    let stream = match format {
        cpal::SampleFormat::I32 => stream_of!(i32, |v: f32| (v.clamp(-1.0, 1.0) as f64 * i32::MAX as f64) as i32),
        cpal::SampleFormat::I16 => stream_of!(i16, |v: f32| (v.clamp(-1.0, 1.0) * i16::MAX as f32) as i16),
        _ => stream_of!(f32, |v: f32| v),
    };
    stream.play().expect("play");
    std::thread::sleep(std::time::Duration::from_secs_f64(secs));
    drop(stream);
    let calls = stats.calls.load(Ordering::Relaxed).max(1);
    let frames = stats.frames.load(Ordering::Relaxed);
    println!("{}", serde_json::json!({
        "ok": true, "device": name, "format": format!("{format:?}"), "host": host.id().name(), "rate_hz": sr, "channels": ch, "nodes": nodes, "secs": secs, "gain": gain,
        "callbacks": calls, "frames": frames, "frames_per_callback": frames as f64 / calls as f64,
        "mean_callback_ms": stats.total_ns.load(Ordering::Relaxed) as f64 / calls as f64 / 1e6,
        "worst_callback_ms": stats.worst_ns.load(Ordering::Relaxed) as f64 / 1e6,
        "callback_period_ms": frames as f64 / calls as f64 / sr * 1e3,
        "over_half_budget": stats.late.load(Ordering::Relaxed), "stream_errors": stats.errors.load(Ordering::Relaxed),
        "guard_tripped": stats.tripped.load(Ordering::Relaxed), "peak_out": f32::from_bits(stats.peak_bits.load(Ordering::Relaxed) as u32),
    }));
}
