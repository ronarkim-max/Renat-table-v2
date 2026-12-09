//! Compare the Rust realtime graph with the TypeScript reference written by scripts/rust-golden.ts.
//!   cargo run --release --bin renat-golden -- <dir> [--tol 1e-9]
//! Prints one JSON summary; exit code 1 if any case is over the tolerance or cannot run.
//! node cases: relative difference max(|a−b|)/max(1,|b|) on f64 node outputs; device and state cases:
//! absolute difference on the f32 device channel.

use renat_dsp::{Graph, LiveGraph, RtPlan};
use renat_dsp::live::SwapWhen;
use serde_json::{json, Value};
use std::fs;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let dir = args.get(1).cloned().unwrap_or_else(|| "rust-golden".into());
    let tol: f64 = args.iter().position(|a| a == "--tol").and_then(|i| args.get(i + 1)).and_then(|s| s.parse().ok()).unwrap_or(1e-9);
    let mut names: Vec<String> = fs::read_dir(&dir).expect("golden dir").filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.ends_with(".json")).collect();
    names.sort();
    let mut kinds: std::collections::BTreeMap<String, (usize, usize, f64, String)> = Default::default(); // cases, bit-exact, worst, worst label
    let mut failures: Vec<String> = vec![];
    let t0 = std::time::Instant::now();
    for name in &names {
        let meta: Value = serde_json::from_str(&fs::read_to_string(format!("{dir}/{name}")).unwrap()).unwrap();
        let bin = fs::read(format!("{dir}/{}", name.replace(".json", ".bin"))).unwrap();
        let all: Vec<f64> = bin.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect();
        let lengths: Vec<usize> = meta["lengths"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as usize).collect();
        let mut want: Vec<&[f64]> = vec![]; let mut o = 0;
        for l in &lengths { want.push(&all[o..o + l]); o += l }
        let kind = meta["kind"].as_str().unwrap().to_string();
        let label = meta["label"].as_str().unwrap_or(name).to_string();
        let plan: RtPlan = match serde_json::from_value(meta["plan"].clone()) { Ok(p) => p, Err(e) => { failures.push(format!("{label}: plan does not parse: {e}")); continue } };
        let block = meta["block"].as_u64().unwrap() as usize;
        let mut g = match Graph::new(plan, 128) { Ok(g) => g, Err(e) => { failures.push(format!("{label}: {}", e.0)); continue } };
        let (worst, exact) = match kind.as_str() {
            "node" => {
                let frames = meta["frames"].as_u64().unwrap() as usize;
                g.record_node(meta["node"].as_str().unwrap());
                let mut l = vec![0f32; 128]; let mut r = vec![0f32; 128];
                let mut i = 0; while i < frames { let m = usize::min(block, frames - i); g.process(&mut [&mut l[..], &mut r[..]], m, None, 0); i += m }
                let rec = g.record.take().unwrap().1;
                let mut worst = 0f64; let mut exact = true;
                for (k, w) in want.iter().enumerate() {
                    let got = &rec[k];
                    if got.len() != w.len() { failures.push(format!("{label} port {k}: {} samples vs {}", got.len(), w.len())); worst = f64::INFINITY; exact = false; continue }
                    for (a, b) in got.iter().zip(w.iter()) {
                        if a.to_bits() != b.to_bits() && !(a.is_nan() && b.is_nan()) { exact = false }
                        let d = if a.is_nan() && b.is_nan() { 0.0 } else { (a - b).abs() / f64::max(1.0, b.abs()) };
                        if !(d <= worst) { worst = if d.is_nan() { f64::INFINITY } else { d } }
                    }
                }
                (worst, exact)
            }
            "device" | "state" => {
                if kind == "state" && !g.import_state(&meta["state"]) { failures.push(format!("{label}: the TypeScript state was refused")); continue }
                let w = want[0];
                let mut l = vec![0f32; block]; let mut r = vec![0f32; block];
                let mut got: Vec<f64> = Vec::with_capacity(w.len());
                while got.len() + block <= w.len() { g.process(&mut [&mut l[..], &mut r[..]], block, None, 0); got.extend(l.iter().map(|&x| x as f64)) }
                let mut worst = 0f64; let mut exact = got.len() == w.len();
                for (a, b) in got.iter().zip(w.iter()) { if a != b { exact = false } let d = (a - b).abs(); if !(d <= worst) { worst = if d.is_nan() { f64::INFINITY } else { d } } }
                (worst, exact)
            }
            "live" => {
                let plans: std::collections::HashMap<String, RtPlan> = ["p", "q"].iter().map(|k| (k.to_string(), serde_json::from_value(meta["plans"][*k].clone()).unwrap())).collect();
                let mk = |k: &str| Box::new(Graph::new(plans[k].clone(), 128).unwrap());
                let mut live = LiveGraph::new();
                let mut got: Vec<f64> = vec![];
                for a in meta["actions"].as_array().unwrap() {
                    let num = |k: &str| a[k].as_f64().unwrap_or(0.0);
                    match a["op"].as_str().unwrap() {
                        "fades" => { live.seek_fade = num("seek") as usize; live.loop_fade = num("loop") as usize; live.monitor_fade = num("monitor") as usize }
                        "set" => {
                            let edge = a["edge"].as_array().map(|e| (e[0].as_str().unwrap().to_string(), e[1].as_str().unwrap().to_string()));
                            let when = SwapWhen { every: num("every"), edge, at: a["at"].as_f64() };
                            live.set(mk(a["plan"].as_str().unwrap()), a["fresh"].as_bool().unwrap_or(false), a["hold"].as_bool().unwrap_or(false), when);
                        }
                        "fire" => { live.fire(SwapWhen { every: num("every"), ..Default::default() }); }
                        "seek" => { live.ff_blocks = num("ff") as usize; live.seek(mk(a["plan"].as_str().unwrap()), num("target")) }
                        "loop" => { live.ff_blocks = num("ff") as usize; live.set_loop(mk("p"), num("a"), num("b")); }
                        "clearLoop" => live.clear_loop(),
                        "monitor" => { live.monitor(a["node"].as_str(), None); }
                        "process" => {
                            let n = num("size") as usize; let (mut l, mut r) = (vec![0f32; n], vec![0f32; n]);
                            live.process(&mut [&mut l[..], &mut r[..]], n, None, 48000.0);
                            got.extend(l.iter().map(|&x| x as f64));
                        }
                        _ => {}
                    }
                }
                let w = want[0];
                let mut worst = 0f64; let mut exact = got.len() == w.len();
                if got.len() != w.len() { failures.push(format!("{label}: {} samples vs {}", got.len(), w.len())) }
                for (a, b) in got.iter().zip(w.iter()) { if a != b { exact = false } let d = (a - b).abs(); if !(d <= worst) { worst = if d.is_nan() { f64::INFINITY } else { d } } }
                (worst, exact)
            }
            _ => continue,
        };
        let e = kinds.entry(kind.clone()).or_default();
        e.0 += 1; if exact { e.1 += 1 }
        if worst > e.2 { e.2 = worst; e.3 = label.clone() }
        let limit = if kind == "node" { tol } else { 1e-5 };
        if !(worst <= limit) { failures.push(format!("{label}: worst {worst:e}")) }
    }
    let summary = json!({
        "cases": names.len(), "seconds": t0.elapsed().as_secs_f64(), "tolerance_node_rel": tol, "tolerance_device_abs": 1e-5,
        "kinds": kinds.iter().map(|(k, v)| (k.clone(), json!({ "cases": v.0, "bit_identical": v.1, "worst": v.2, "worst_case": v.3 }))).collect::<serde_json::Map<_, _>>(),
        "failures": failures.iter().take(30).collect::<Vec<_>>(), "failed": failures.len(),
    });
    println!("{}", serde_json::to_string_pretty(&summary).unwrap());
    std::process::exit(if failures.is_empty() { 0 } else { 1 });
}
