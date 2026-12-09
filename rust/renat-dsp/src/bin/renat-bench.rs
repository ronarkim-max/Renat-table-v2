//! Realtime cost of a plan: render `secs` seconds in 128-sample callbacks, report % of realtime.
//!   cargo run --release --bin renat-bench -- <plan.json> [secs]
use renat_dsp::{Graph, RtPlan};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let plan: RtPlan = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let secs: f64 = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(4.0);
    let sr = plan.audio_hz; let nodes = plan.nodes.len();
    let mut g = Graph::new(plan, 128).unwrap();
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    for _ in 0..(sr as usize / 128) { g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0) } // warm up 1 s
    let n = (secs * sr / 128.0) as usize;
    let mut worst = 0f64; let t0 = std::time::Instant::now(); let mut peak = 0f32;
    for _ in 0..n { let t = std::time::Instant::now(); g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0); worst = worst.max(t.elapsed().as_secs_f64()); for x in &l { peak = peak.max(x.abs()) } }
    let el = t0.elapsed().as_secs_f64();
    println!("{}", serde_json::json!({ "nodes": nodes, "audio_s": secs, "render_ms": el * 1e3, "load_pct_of_realtime": el / secs * 100.0, "slowest_callback_ms": worst * 1e3, "callback_period_ms": 128.0 / sr * 1e3, "peak": peak }));
}
