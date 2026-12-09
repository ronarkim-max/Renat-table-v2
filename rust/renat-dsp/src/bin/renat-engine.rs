//! The Rust engine as a separate process (an execution island): the host sends JSON lines on stdin and
//! reads one JSON line per request on stdout. A crash or hang here cannot take the host down.
//!
//! Requests (`id` is echoed):
//!   {"id":1,"cmd":"version"}
//!   {"id":2,"cmd":"render","plan":{…RtPlan…},"frames":N,"block":128}
//!       → {"id":2,"ok":true,"frames":N,"ms":…,"left":"<base64 f32 LE>","right":"…","peak":…}
//!   {"id":3,"cmd":"seek","plan":{…},"at_s":12.5}
//!       → {"id":3,"ok":true,"state":{…exportState layout…},"ms":…}   (the browser's worklet imports it)
//! Errors: {"id":…,"ok":false,"error":"…"}.

use renat_dsp::{Graph, RtPlan};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
fn b64(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        s.push(B64[(n >> 18) as usize & 63] as char); s.push(B64[(n >> 12) as usize & 63] as char);
        s.push(if c.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        s.push(if c.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    s
}
fn f32s(v: &[f32]) -> Vec<u8> { v.iter().flat_map(|x| x.to_le_bytes()).collect() }

fn handle(req: &Value) -> Result<Value, String> {
    let cmd = req["cmd"].as_str().unwrap_or("");
    match cmd {
        "version" => Ok(json!({ "engine": "renat-dsp", "version": env!("CARGO_PKG_VERSION") })),
        "render" | "seek" => {
            let plan: RtPlan = serde_json::from_value(req["plan"].clone()).map_err(|e| format!("plan: {e}"))?;
            let rate = plan.audio_hz;
            let mut g = Graph::new(plan, 128).map_err(|e| e.0)?;
            let t0 = std::time::Instant::now();
            if cmd == "seek" {
                let l = g.loop_len(); let raw = f64::max(0.0, (req["at_s"].as_f64().unwrap_or(0.0) * rate).round());
                let target = if g.plan.looping && l > 0.0 { f64::min(raw, l - 1.0) } else { raw };
                let (mut a, mut b) = (vec![0f32; 128], vec![0f32; 128]);
                while g.position() < target { let m = f64::min(128.0, target - g.position()) as usize; g.process(&mut [&mut a[..], &mut b[..]], m, None, 0) }
                return Ok(json!({ "state": g.export_state(), "ms": t0.elapsed().as_secs_f64() * 1e3 }));
            }
            let frames = req["frames"].as_u64().ok_or("frames")? as usize;
            let block = usize::clamp(req["block"].as_u64().unwrap_or(128) as usize, 1, 128);
            let (mut left, mut right) = (vec![0f32; frames], vec![0f32; frames]);
            let mut i = 0;
            while i < frames { let m = usize::min(block, frames - i); g.process(&mut [&mut left[i..i + m], &mut right[i..i + m]], m, None, 0); i += m }
            let ms = t0.elapsed().as_secs_f64() * 1e3;
            let peak = left.iter().chain(right.iter()).fold(0f32, |a, x| a.max(x.abs()));
            Ok(json!({ "frames": frames, "ms": ms, "peak": peak, "left": b64(&f32s(&left)), "right": b64(&f32s(&right)) }))
        }
        _ => Err(format!("unknown cmd {cmd:?}")),
    }
}

fn main() {
    let stdin = std::io::stdin(); let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(req) => {
                let id = req["id"].clone();
                match std::panic::catch_unwind(|| handle(&req)) {
                    Ok(Ok(mut v)) => { v["id"] = id; v["ok"] = json!(true); v }
                    Ok(Err(e)) => json!({ "id": id, "ok": false, "error": e }),
                    Err(_) => json!({ "id": id, "ok": false, "error": "engine panicked on this request" }),
                }
            }
            Err(e) => json!({ "id": null, "ok": false, "error": format!("bad request: {e}") }),
        };
        if writeln!(out, "{reply}").is_err() || out.flush().is_err() { break }
    }
}
