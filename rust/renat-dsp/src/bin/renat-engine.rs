//! The Rust engine as a separate process (an execution island): the host sends JSON lines on stdin and
//! reads one JSON line per request on stdout. A crash or hang here cannot take the host down.
//!
//! Requests (`id` is echoed):
//!   {"id":1,"cmd":"version"}
//!   {"id":2,"cmd":"render","plan":{…RtPlan…},"frames":N,"block":128}
//!       → {"id":2,"ok":true,"frames":N,"ms":…,"left":"<base64 f32 LE>","right":"…","peak":…}
//!   {"id":3,"cmd":"seek","plan":{…},"at_s":12.5}
//!       → {"id":3,"ok":true,"state":{…exportState layout…},"ms":…,"checkpoints":[…]}   (the browser's worklet imports it)
//!       optional "state" (start from a checkpoint of the same plan) and "every_s" (return the states passed at its multiples)
//!   {"id":4,"cmd":"field","src":"p + n * 0.1 * s1","type":"v3"}
//!       → {"id":4,"ok":true,"wgsl":"fn field(…)…","fn":…,"noise":…|null,"signals":[1],"uses_time":false}  or ok:false with "at"
//!       ("name":"colour" names the function; "fn" alone + "noise" once per shader when several fields share one)
//!   {"id":5,"cmd":"field_eval","src":…,"vertices":[x,y,z,…],"normals":[…],"t":0.5,"s":[a,b,c,d]}
//!       → {"id":5,"ok":true,"vertices":[…]}   (the CPU reference of the GPU deformation)
//!   {"id":6,"cmd":"motion","src":"-p * 4 - v","solid":"p.z + 1","bounce":0.5}  → {"wgsl": the compute kernel (renat-ir motion.rs), …}
//!   {"id":7,"cmd":"motion_run","src":…,"positions":[…] | "state":[…8 per point…] + "rest":[…],"dt":…,"damp":…,"from":0,"sig":[4 per step…]}
//!       → {"state":[…]}   (the CPU reference of the GPU kernel)
//!   {"id":…,"cmd":"motion_probe", same as motion_run with "solid"} → {"hits":[per step],"impact":[per step]}  (collisions as signals)
//!   {"id":…,"cmd":"motion_live_open", motion_probe's fields without "sig"} → {"live": run id};
//!       {"cmd":"motion_live_step","live":id,"sig":[s1..s4 per step]} → {"hits","impact","centre","at"} (motion_probe's answers for
//!       those steps, continuing the run); {"cmd":"motion_live_close","live":id}
//!   with "rigid":true (mesh_view ≥ 0.1.20 bodies: pieces) the three above move each connected piece (by "faces") as one
//!       rigid body (renat_dsp::rigid, Rapier; "joints": "balls" | "welds" with "reach" join them); motion_probe with "poses":true adds "poses" (7 per piece per step), "owner", "origin"
//!       "things" (mesh_view ≥ 0.1.35, one world of things): [{"from","count","bodies": "pieces"|"whole"|"still","bounce","friction","src"}]
//!   with "soft_world":true and "things" (mesh_view ≥ 0.1.36, a thing "bodies": "soft" with "pin","stretch","limp","pressure"):
//!       one Jolt world (renat_dsp::jworld); motion_probe "poses" every "every" steps (each soft vertex a body)
//!   {"id":8,"cmd":"jcs","texts":["{…}",…]} → {"results":[{"canonical":…,"sha256":…} | {"error":…,"at":…}]}
//!   {"id":9,"cmd":"apply","content":{…work…},"ops":[…],"origin":"human"|"ai:…","registry":{hash:{manifest,native}}}
//!       → {"hash": next content's hash, "changed": [keys]} or {"error": {code, message, at}}   (= applyOps)
//! Errors: {"id":…,"ok":false,"error":"…"}.

use renat_dsp::{Graph, RtPlan};

/// The JSON-lines protocol's version (src/core/versions.ts ENGINE_PROTOCOL): commands and answers above.
const PROTOCOL: &str = "renat-engine/1";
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
        // the handshake: the host uses this engine only when protocol, expression language and work schema match its own
        "version" => Ok(json!({ "engine": "renat-dsp", "version": env!("CARGO_PKG_VERSION"), "protocol": PROTOCOL, "ir": renat_ir::LANGUAGE, "work_schema": "renat.work/0.1", "native_abi": "renat-native/0" })),
        "render" | "seek" => {
            let plan: RtPlan = serde_json::from_value(req["plan"].clone()).map_err(|e| format!("plan: {e}"))?;
            let rate = plan.audio_hz;
            let mut g = Graph::new(plan, 128).map_err(|e| e.0)?;
            let t0 = std::time::Instant::now();
            if cmd == "seek" {
                // optional "state": start from it (a checkpoint taken earlier for the same plan) instead of 0;
                // optional "every_s": also return the states at each multiple of it passed on the way
                if req["state"].is_object() && !g.import_state(&req["state"]) { return Err("state does not fit this plan".into()) }
                let l = g.loop_len(); let raw = f64::max(0.0, (req["at_s"].as_f64().unwrap_or(0.0) * rate).round());
                let target = if g.plan.looping && l > 0.0 { f64::min(raw, l - 1.0) } else { raw };
                if g.position() > target { return Err("the state is past the target".into()) }
                let every = req["every_s"].as_f64().filter(|x| *x > 0.0).map(|x| (x * rate).round());
                let mut marks = vec![];
                let (mut a, mut b) = (vec![0f32; 128], vec![0f32; 128]);
                while g.position() < target {
                    let mut stop = target;
                    if let Some(e) = every { let next = (g.position() / e).floor() * e + e; if next < stop { stop = next } }
                    let m = f64::min(128.0, stop - g.position()) as usize;
                    g.process(&mut [&mut a[..], &mut b[..]], m, None, 0);
                    if let Some(e) = every { if g.position() < target && g.position() % e == 0.0 { marks.push(json!({ "at_s": g.position() / rate, "state": g.export_state() })) } }
                }
                return Ok(json!({ "state": g.export_state(), "ms": t0.elapsed().as_secs_f64() * 1e3, "checkpoints": marks }));
            }
            let frames = req["frames"].as_u64().ok_or("frames")? as usize;
            let block = usize::clamp(req["block"].as_u64().unwrap_or(128) as usize, 1, 128);
            let (mut left, mut right) = (vec![0f32; frames], vec![0f32; frames]);
            let mut i = 0;
            while i < frames { let m = usize::min(block, frames - i); g.process(&mut [&mut left[i..i + m], &mut right[i..i + m]], m, None, 0); i += m }
            let ms = t0.elapsed().as_secs_f64() * 1e3;
            let peak = left.iter().chain(right.iter()).fold(0f32, |a, x| a.max(x.abs()));
            Ok(json!({ "frames": frames, "ms": ms, "peak": peak, "left": b64(&f32s(&left)), "right": b64(&f32s(&right)), "problems": g.problems }))
        }
        "apply" | "apply_many" => {
            // the work core's applyOps (renat-core document.rs): {content, ops, origin, registry: {hash: {manifest, native}}};
            // apply_many: {registry, cases: [{content, ops, origin}]} → {results: […]}
            let mut reg = renat_core::document::Registry::new();
            if let Some(r) = req["registry"].as_object() { for (h, e) in r { reg.insert(h.clone(), renat_core::document::Entry { manifest: e["manifest"].clone(), native: e["native"].as_bool().unwrap_or(false) }); } }
            let one = |c: &Value| -> Value {
                let ops = c["ops"].as_array().cloned().unwrap_or_default();
                match renat_core::document::apply_ops(&c["content"], &ops, &reg, c["origin"].as_str().unwrap_or("")) {
                    Ok((next, changed)) => json!({ "hash": renat_core::document::content_hash(&next), "changed": changed.into_iter().collect::<Vec<_>>(), "next": if c["want_next"].as_bool() == Some(true) { next } else { Value::Null } }),
                    Err(e) => json!({ "error": { "code": e.code, "message": e.message, "at": e.at } }),
                }
            };
            if cmd == "apply" { return Ok(one(req)) }
            if req["validate"].as_bool() == Some(true) {
                // validate each case's content instead (= validate in document.ts)
                let iss = |v: Vec<renat_core::document::Issue>| v.into_iter().map(|i| json!({ "code": i.code, "message": i.message, "at": i.at })).collect::<Vec<_>>();
                return Ok(json!({ "results": req["cases"].as_array().map(|cs| cs.iter().map(|c| { let (e, w) = renat_core::document::validate(&c["content"], &reg); json!({ "errors": iss(e), "warnings": iss(w) }) }).collect::<Vec<_>>()).unwrap_or_default() }))
            }
            Ok(json!({ "results": req["cases"].as_array().map(|cs| cs.iter().map(one).collect::<Vec<_>>()).unwrap_or_default() }))
        }
        "store_create" | "store_open" | "store" => {
            // the work store in Rust (renat-core store.rs), one open work per handle in this process
            use renat_core::store::Store;
            thread_local! { static STORES: std::cell::RefCell<std::collections::HashMap<u64, Store>> = std::cell::RefCell::new(std::collections::HashMap::new()); static NEXT: std::cell::Cell<u64> = const { std::cell::Cell::new(1) }; }
            let reg = || { let mut r = renat_core::document::Registry::new(); if let Some(m) = req["registry"].as_object() { for (h, e) in m { r.insert(h.clone(), renat_core::document::Entry { manifest: e["manifest"].clone(), native: e["native"].as_bool().unwrap_or(false) }); } } r };
            let dir = std::path::PathBuf::from(req["dir"].as_str().unwrap_or(""));
            if cmd != "store" {
                let st = if cmd == "store_create" { Store::create(&dir, req["workId"].as_str().unwrap_or("w"), req["title"].as_str().unwrap_or("Untitled"), reg())? } else { Store::open(&dir, req["recover"].as_bool() == Some(true), reg())? };
                let (head, recovered) = (st.head(), st.recovered.clone());
                let h = NEXT.with(|n| { let v = n.get(); n.set(v + 1); v });
                STORES.with(|m| m.borrow_mut().insert(h, st));
                return Ok(json!({ "handle": h, "head": head, "recovered": recovered }));
            }
            let h = req["handle"].as_u64().unwrap_or(0);
            STORES.with(|m| {
                let mut m = m.borrow_mut();
                if req["call"] == "close" { if let Some(mut st) = m.remove(&h) { st.close() } return Ok(json!({})) }
                let st = m.get_mut(&h).ok_or("no such store handle")?;
                let a = &req["args"];
                let s = |k: &str| a[k].as_str().unwrap_or("").to_string();
                // the answer under "result" (it has its own "ok", which the reply envelope would overwrite)
                Ok(json!({ "result": match req["call"].as_str().unwrap_or("") {
                    "commit" => st.commit(&a["cmd"]),
                    "commitOrQuarantine" => st.commit_or_quarantine(&a["cmd"]),
                    "undo" => st.undo(&s("origin")),
                    "redo" => st.redo(&s("origin")),
                    "adopt" => st.adopt_pending(&s("id"), &s("by"), &a["expected"], a["ops"].as_array().map(|v| v.iter().filter_map(|x| x.as_i64()).collect())),
                    "reject" => st.reject_pending(&s("id"), &s("by")),
                    "pending" => json!(st.pending(a["all"].as_bool() == Some(true))),
                    "history" => st.history(),
                    "head" => st.head(),
                    "content" => (*st.content()?).clone(),
                    "saveVersion" => st.save_version(&s("label"), &s("origin"))?,
                    "versions" => json!(st.versions()),
                    "revert" => st.revert_step(a["seq"].as_i64().unwrap_or(-1), &s("by"), &a["expected"], a["includeLater"].as_bool() == Some(true), a["through"].as_i64().unwrap_or(a["seq"].as_i64().unwrap_or(-1))),
                    "offerVersion" => st.offer_version(&s("id"), &s("by")),
                    "diff" => json!(renat_core::diff::diff_ops(&a["from"], &a["to"])),
                    "load" => (*st.load(&s("hash"))?).clone(),
                    "loadPatch" => { let to = st.load(&s("hash"))?; match st.load(&s("base")) { Ok(from) => renat_core::diff::patch(&from, &to), Err(_) => json!({ "whole": *to }) } }
                    "preview" => match st.preview(&a["cmd"]) {
                        Ok((next, changed)) => json!({ "ok": true, "next": next, "changed": changed }),
                        Err((code, message, at)) => { let mut f = json!({ "ok": false, "code": code, "message": message }); if let Some(x) = at { f["at"] = json!(x) } f }
                    },
                    "issues" => { let c = st.content()?; let (e, w) = renat_core::document::validate(&c, &st.registry); let iss = |v: Vec<renat_core::document::Issue>| v.into_iter().map(|i| { let mut o = json!({ "code": i.code, "message": i.message }); if let Some(a) = i.at { o["at"] = json!(a) } o }).collect::<Vec<_>>(); json!({ "errors": iss(e), "warnings": iss(w) }) }
                    "setRegistry" => { st.registry = reg(); json!({}) }
                    "recovered" => st.recovered.clone(),
                    other => return Err(format!("unknown store call {other}")),
                } }))
            })
        }
        // the GPU kernels' exactly rounded division and square root (the bench checks them on the hardware)
        "exact_wgsl" => Ok(json!({ "wgsl": renat_ir::motion::EXACT_WGSL })),
        // the expression language as a typed GBNF grammar for constrained decoding (renat-ir grammar.rs):
        // kind "shape" (vec3 of p, n, …), "number" (f32), "motion" (vec3 of p, v, r, l, …)
        "grammar" => {
            let kind = req["kind"].as_str().unwrap_or("shape");
            let (ty, motion) = match kind { "number" => (renat_ir::Ty::F, false), "motion" => (renat_ir::Ty::V3, true), "shape" => (renat_ir::Ty::V3, false), k => return Err(format!("unknown grammar kind {k} (shape, number, motion)")) };
            Ok(json!({ "kind": kind, "format": "gbnf", "grammar": renat_ir::grammar::gbnf(ty, motion), "examples": (1..4u64).map(|k| renat_ir::grammar::sample(ty, motion, k * 7, 5)).collect::<Vec<_>>() }))
        }
        "jcs" => {
            // RFC 8785 canonical form and SHA-256 of each text (renat-core): the store's and the contract's hash encoding
            let texts = req["texts"].as_array().ok_or("texts: a list of JSON texts")?;
            Ok(json!({ "results": texts.iter().map(|t| match renat_core::parse_strict(t.as_str().unwrap_or("")) {
                Ok(v) => { let c = renat_core::canonical(&v); json!({ "canonical": c, "sha256": renat_core::sha256_hex(c.as_bytes()) }) }
                Err(e) => json!({ "error": e.message, "at": e.at }),
            }).collect::<Vec<_>>() }))
        }
        "verify_module" => {
            // a sealed module directory (renat-core module.rs = verifyStored): {"dir"} → {"manifest"} or {"refused":{code,message}}
            match renat_core::module::verify_stored(std::path::Path::new(req["dir"].as_str().unwrap_or(""))) {
                Ok(m) => Ok(json!({ "manifest": m })),
                Err((code, message)) => Ok(json!({ "refused": { "code": code, "message": message } })),
            }
        }
        "field_mesh" => {
            // the surface where a number field is zero (renat-ir polygon.rs): {"src","half","res"} → {"vertices","faces"}
            let e = match renat_ir::compile(req["src"].as_str().unwrap_or(""), renat_ir::Ty::F) { Ok(e) => e, Err(e) => return Err(format!("at {}: {}", e.at, e.message)) };
            let half = req["half"].as_f64().unwrap_or(1.5) as f32;
            let res = req["res"].as_u64().unwrap_or(32).clamp(2, 128) as usize;
            if !(half > 0.0 && half.is_finite()) { return Err("half must be > 0".into()) }
            let sv: Vec<f32> = req["s"].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default();
            let s4 = [sv.first().copied().unwrap_or(0.0), sv.get(1).copied().unwrap_or(0.0), sv.get(2).copied().unwrap_or(0.0), sv.get(3).copied().unwrap_or(0.0)];
            let (mut v, f) = renat_ir::polygon::polygonize_at(&e, half, res, s4, req["t"].as_f64().unwrap_or(0.0) as f32);
            // field_mesh ≥ 0.1.3 "snap": each vertex moved onto the surface itself
            if req["snap"].as_bool() == Some(true) { renat_ir::polygon::refine(&e, &mut v, s4, req["t"].as_f64().unwrap_or(0.0) as f32, 2.0 * half / res as f32) }
            // field_mesh ≥ 0.1.4 "simplify": lighter within that many metres (meshoptimizer), for everything that takes the form
            let err = req["simplify"].as_f64().unwrap_or(0.0) as f32;
            let (v, f) = if err > 0.0 { renat_dsp::lighten::simplify_mesh(&v, &f, err) } else { (v, f) };
            Ok(json!({ "vertices": v, "faces": f, "uses_time": e.uses_time }))
        }
        "motion" | "motion_run" | "motion_probe" => {
            // a force field (mesh_view `motion`): the GPU kernel, or the CPU reference of `steps` steps
            let e = match renat_ir::compile_motion(req["src"].as_str().unwrap_or("")) { Ok(e) => e, Err(e) => return Err(format!("at {}: {}", e.at, e.message)) };
            // "solid": a signed distance field (a number of p, t, s; < 0 inside) the points collide with, "bounce" 0..1
            let solid_src = req["solid"].as_str().unwrap_or("").trim().to_string();
            let solid_e = if solid_src.is_empty() { None } else { match renat_ir::compile(&solid_src, renat_ir::Ty::F) { Ok(x) => Some(x), Err(e) => return Err(format!("solid at {}: {}", e.at, e.message)) } };
            let bounce = (req["bounce"].as_f64().unwrap_or(0.5) as f32).clamp(0.0, 1.0);
            // "moving" (mesh_view ≥ 0.1.8): the surface's own speed counts; "prev": s1..s4 of the step before "from"
            let moving = req["moving"].as_bool() == Some(true);
            let sig0: Vec<f32> = req["sig"].as_array().map(|a| a.iter().take(4).map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default();
            let pv: Vec<f32> = req["prev"].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or(sig0);
            let prev = [pv.first().copied().unwrap_or(0.0), pv.get(1).copied().unwrap_or(0.0), pv.get(2).copied().unwrap_or(0.0), pv.get(3).copied().unwrap_or(0.0)];
            // "friction" (mesh_view ≥ 0.1.9): share of the sliding speed taken away per step while touching
            let friction = (req["friction"].as_f64().unwrap_or(0.0) as f32).clamp(0.0, 1.0);
            // "rev" (mesh_view ≥ 0.1.12: 1): a dense crowd shares its push out; the gradient by multiplication; 2 (≥ 0.1.13): the crowd sums in fixed point
            let rev = req["rev"].as_u64().unwrap_or(0).min(2) as u8;
            // "spacing" (mesh_view ≥ 0.1.11): the points keep apart (close pairs found in a grid); a crowd needs no solid surface
            let spacing = (req["spacing"].as_f64().unwrap_or(0.0) as f32).max(0.0);
            let solid = if solid_e.is_some() || spacing > 0.0 { Some(renat_ir::motion::Solid { e: solid_e.as_ref(), bounce, moving, prev, friction, spacing, rev }) } else { None };
            let mut signals: Vec<u8> = e.signals.iter().chain(solid_e.iter().flat_map(|x| x.signals.iter())).map(|k| k + 1).collect();
            signals.sort_unstable(); signals.dedup();
            let uses_time = e.uses_time || solid_e.as_ref().is_some_and(|x| x.uses_time);
            let coupled = renat_ir::uses_neighbours(&e) || spacing > 0.0;
            if cmd == "motion" { return Ok(json!({ "wgsl": if coupled { renat_ir::motion::wgsl_coupled_in(&e, solid.as_ref()) } else { renat_ir::motion::wgsl_in(&e, solid.as_ref()) }, "coupled": coupled, "signals": signals, "uses_time": uses_time })) }
            let f = |k: &str| -> Vec<f32> { req[k].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default() };
            // "positions": the rest positions (the start, at rest); with "state", give them as "rest"
            let rest = if req["rest"].is_array() { f("rest") } else { f("positions") };
            let mut state = if req["state"].is_array() { f("state") } else { renat_ir::motion::start(&rest) };
            if rest.len() / 3 != state.len() / renat_ir::motion::STRIDE { return Err("rest: 3 numbers per point".into()) }
            // the crowd compares all pairs each step: a bound that keeps a step well under a frame's time
            if spacing > 0.0 && rest.len() / 3 > renat_ir::motion::CROWD_MAX { return Err(format!("spacing works on up to {} points (this form has {})", renat_ir::motion::CROWD_MAX, rest.len() / 3)) }
            if state.len() % renat_ir::motion::STRIDE != 0 { return Err("state: 8 numbers per point".into()) }
            let sig: Vec<[f32; 4]> = f("sig").chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
            if sig.len() > 1_000_000 { return Err("too many steps".into()) }
            let (dt, damp) = (req["dt"].as_f64().unwrap_or(1.0 / 60.0) as f32, req["damp"].as_f64().unwrap_or(1.0) as f32);
            // "faces": triangles (3 indices each) for the neighbour lists when the force uses l
            let faces: Vec<u32> = req["faces"].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u32).collect()).unwrap_or_default();
            let nb = if renat_ir::uses_neighbours(&e) && !faces.is_empty() { Some(renat_ir::motion::neighbours(rest.len() / 3, &faces)) } else { None };
            if req["soft_world"].as_bool() == Some(true) {
                // a world with soft things (mesh_view ≥ 0.1.36): every thing in one Jolt world (renat_dsp::jworld), soft
                // and rigid coupled both ways; poses every 30th of a second (each soft vertex a body of its own)
                if renat_ir::uses_neighbours(&e) { return Err("things of a world take a force of p, v, t, s, r (not l)".into()) }
                let (things, forces) = things_of(&req, &e)?;
                let softs = soft_things_of(&req)?;
                let damping = if damp > 0.0 && damp < 1.0 { -damp.ln() / dt } else { 0.05 };
                let tj = std::time::Instant::now();
                let mut jw = renat_dsp::jworld::JWorld::new(&rest, &faces, solid_e.as_ref(), prev, damping, dt, &things, &softs)?;
                if std::env::var("RENAT_TIMING").is_ok() { eprintln!("jworld new {:.0} ms ({} points, {} faces, {} things, {} steps)", tj.elapsed().as_secs_f64() * 1e3, rest.len() / 3, faces.len() / 3, things.len(), sig.len()) }
                jw.record = req["foley"].is_object() || req["events"].as_bool() == Some(true);
                let every = ((1.0 / (30.0 * dt)).round() as usize).max(1);
                let want = cmd == "motion_probe" && req["poses"].as_bool() == Some(true);
                let mut poses = Vec::new();
                let fr: Vec<&renat_ir::Expr> = forces.iter().collect();
                let ts = std::time::Instant::now();
                let (hits, impact, centre, struck) = jw.step(&fr, &sig, every, if want { Some(&mut poses) } else { None });
                if std::env::var("RENAT_TIMING").is_ok() { eprintln!("jworld steps {:.0} ms", ts.elapsed().as_secs_f64() * 1e3) }
                if cmd == "motion_run" { return Err("a world with soft things is drawn from its poses (motion_probe)".into()) }
                let mut out = json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>(), "struck": struck, "struck_part": struck_parts(&struck, &jw.owner, &things) });
                if req["foley"].is_object() { foley_into(&mut out, &req, &jw.events, &jw.owner, &rest, &things, dt)? }
                if req["events"].as_bool() == Some(true) { events_into(&mut out, &jw.events, &jw.owner, &things) }
                if want { out["poses"] = json!(poses); out["every"] = json!(every); out["owner"] = json!(jw.owner); out["origin"] = json!(jw.origin.iter().flatten().collect::<Vec<_>>()); if let Some((v, f)) = &jw.solid_mesh { out["solid_mesh"] = json!({ "vertices": v, "faces": f }) } if let Some(pl) = jw.plane { out["floor"] = json!(pl) } }
                return Ok(out)
            }
            if req["grow"].is_object() {
                // a field living on the surface (mesh_view 0.1.43, renat_dsp::grow): the motion is the state's law
                let g = &req["grow"];
                let start = renat_ir::compile_motion(g["start"].as_str().unwrap_or("vec3(1.0, 0.0, 0.0)")).map_err(|e| format!("field_start at {}: {}", e.at, e.message))?;
                let mut gw = renat_dsp::grow::Grow::new(&rest, &faces, &start, g["reach"].as_f64().unwrap_or(0.0) as f32, dt, g["sub"].as_u64().unwrap_or(4) as u32)?;
                let height = g["height"].as_f64().unwrap_or(0.05) as f32;
                let every = ((1.0 / (30.0 * dt)).round() as usize).max(1);
                let want = cmd == "motion_probe" && req["poses"].as_bool() == Some(true);
                let (mut means, mut frames) = (Vec::with_capacity(sig.len()), Vec::new());
                for (k, s) in sig.iter().enumerate() {
                    means.extend(gw.step(&e, std::slice::from_ref(s)));
                    // the field's state itself, 3 per vertex: the form (rest + normal·height·r.x), its colour and light
                    // (surface and emission laws read r) and the sound all come from it — positions are not sent
                    if want && k % every == 0 { for r in &gw.state { frames.extend_from_slice(r) } }
                }
                let z = vec![0u32; sig.len()];
                let mut out = json!({ "hits": z, "impact": vec![0f32; sig.len()], "centre": means.iter().flatten().collect::<Vec<_>>(), "field_means": means.iter().flatten().collect::<Vec<_>>() });
                // (binary: a field's frames are vertices × frames — 10k × 600 as JSON numbers ran the host out of memory)
                if want { out["field_state_b64"] = json!(b64_f32(&frames)); out["every"] = json!(every); out["height"] = json!(height); out["normals"] = json!(gw.normal.iter().flatten().collect::<Vec<_>>()) }
                return Ok(out)
            }
            if req["soft"].as_bool() == Some(true) {
                // the whole form as one soft body (renat_dsp::soft, Jolt): the same force, solid and answers
                if renat_ir::uses_neighbours(&e) { return Err("a soft form holds together by itself: its force is of p, v, t, s, r (not l)".into()) }
                if spacing > 0.0 { return Err("a soft form keeps its own shape (spacing is for points)".into()) }
                let mut sf = soft_of(&req, &rest, &faces, solid_e.as_ref(), prev, dt, damp)?;
                // the frames the view draws: every step that falls on a 30th of a second (or every step if slower)
                let every = ((1.0 / (30.0 * dt)).round() as usize).max(1);
                let want = cmd == "motion_probe" && req["poses"].as_bool() == Some(true);
                let mut frames = Vec::new();
                let (hits, impact, centre) = sf.step(&e, &sig, every, if want { Some(&mut frames) } else { None });
                if cmd == "motion_run" { return Ok(json!({ "state": sf.state() })) }
                let mut out = json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>() });
                if want { out["soft_frames"] = json!(frames); out["every"] = json!(every); if let Some((v, f)) = &sf.solid_mesh { out["solid_mesh"] = json!({ "vertices": v, "faces": f }) } if let Some(pl) = sf.plane { out["floor"] = json!(pl) } }
                return Ok(out)
            }
            if req["rigid"].as_bool() == Some(true) {
                // the pieces as rigid bodies (renat_dsp::rigid, Rapier): the same force, solid and answers
                if renat_ir::uses_neighbours(&e) { return Err("pieces that move as bodies take a force of p, v, t, s, r (not l)".into()) }
                if spacing > 0.0 { return Err("pieces that move as bodies keep apart by their own shapes (spacing is for points)".into()) }
                let damping = if damp > 0.0 && damp < 1.0 { -damp.ln() / dt } else { 0.0 };
                let (things, forces) = things_of(&req, &e)?;
                let tw = std::time::Instant::now();
                let mut rg = renat_dsp::rigid::Rigid::world(&rest, &faces, solid_e.as_ref(), prev, bounce, friction, damping, dt, joints_of(&req), &things)?;
                if std::env::var("RENAT_TIMING").is_ok() { eprintln!("rigid world {:.0} ms ({} points, {} faces, {} things, {} steps)", tw.elapsed().as_secs_f64() * 1e3, rest.len() / 3, faces.len() / 3, things.len(), sig.len()) }
                rg.record = req["foley"].is_object() || req["events"].as_bool() == Some(true);
                if let Some(src) = req["ring_field"].as_str().filter(|x| !x.trim().is_empty()) { rg.ring = Some(ring_of(src, &req, &rg.owner, &rest, &things)?) }
                let want = cmd == "motion_probe" && req["poses"].as_bool() == Some(true);
                let mut poses = Vec::new();
                let fr: Vec<&renat_ir::Expr> = forces.iter().collect();
                let ts = std::time::Instant::now();
                let (hits, impact, centre, struck) = rg.step_world(&fr, &sig, if want { Some(&mut poses) } else { None });
                if std::env::var("RENAT_TIMING").is_ok() { eprintln!("rigid steps {:.0} ms", ts.elapsed().as_secs_f64() * 1e3) }
                if cmd == "motion_run" { return Ok(json!({ "state": rg.state() })) }
                let mut out = json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>(), "struck": struck, "struck_part": struck_parts(&struck, &rg.owner, &things) });
                if req["foley"].is_object() { foley_into(&mut out, &req, &rg.events, &rg.owner, &rest, &things, dt)? }
                if req["events"].as_bool() == Some(true) { events_into(&mut out, &rg.events, &rg.owner, &things) }
                if want { out["poses"] = json!(poses); out["owner"] = json!(rg.owner); out["origin"] = json!(rg.origin.iter().flatten().collect::<Vec<_>>()); if !rg.planes.is_empty() { out["planes"] = json!(rg.planes) } if !rg.solid_poses.is_empty() { out["solid_poses"] = json!(rg.solid_poses) } if let Some((v, f)) = &rg.solid_mesh { out["solid_mesh"] = json!({ "vertices": v, "faces": f }) } if let Some(pl) = rg.floor { out["floor"] = json!(pl) } }
                return Ok(out)
            }
            if cmd == "motion_probe" {
                // the collisions of the whole run from rest, per step: new contacts and their speed into the surface
                // with or without a solid: the collisions (none without) and the points' centre after each step
                let (hits, impact, centre) = renat_ir::motion::observe(&e, solid.as_ref(), &rest, nb.as_ref().map(|(o, n)| (o.as_slice(), n.as_slice())), dt, damp, &sig);
                return Ok(json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>() }))
            }
            renat_ir::motion::run_in(&e, solid.as_ref(), &mut state, &rest, nb.as_ref().map(|(o, n)| (o.as_slice(), n.as_slice())), dt, damp, req["from"].as_u64().unwrap_or(0) as u32, &sig);
            Ok(json!({ "state": state }))
        }
        "motion_live_open" | "motion_live_step" | "motion_live_close" => {
            // a live run of a view's motion (the audience moves it): opened with what motion_probe takes (no "sig"),
            // then stepped piece by piece with the signals as they come; the answers are motion_probe's for the
            // same steps (renat_ir::motion::Observer). A few runs are kept; opening another drops the oldest.
            // (a world of things, mesh_view ≥ 0.1.35: `world` its forces, things and Rapier or Jolt world — so a world can
            // sit inside a feedback loop of the graph, V2-IMPL-51)
            struct LiveWorld { forces: Vec<renat_ir::Expr>, things: Vec<renat_dsp::rigid::Thing>, rg: Option<renat_dsp::rigid::Rigid>, jw: Option<renat_dsp::jworld::JWorld> }
            struct Live { e: renat_ir::Expr, solid_e: Option<renat_ir::Expr>, bounce: f32, moving: bool, friction: f32, spacing: f32, rev: u8, rest: Vec<f32>, nb: Option<(Vec<u32>, Vec<u32>)>, dt: f32, damp: f32, run: renat_ir::motion::Observer, rg: Option<renat_dsp::rigid::Rigid>, sf: Option<renat_dsp::soft::Soft>, world: Option<LiveWorld> }
            thread_local! { static RUNS: std::cell::RefCell<Vec<(u64, Live)>> = const { std::cell::RefCell::new(Vec::new()) }; static NEXT_RUN: std::cell::Cell<u64> = const { std::cell::Cell::new(1) }; }
            if cmd == "motion_live_close" { let id = req["live"].as_u64().unwrap_or(0); RUNS.with(|r| r.borrow_mut().retain(|x| x.0 != id)); return Ok(json!({})) }
            if cmd == "motion_live_step" {
                let id = req["live"].as_u64().unwrap_or(0);
                let sig: Vec<[f32; 4]> = req["sig"].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect::<Vec<_>>()).unwrap_or_default().chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect();
                if sig.len() > 100_000 { return Err("too many steps at once".into()) }
                return RUNS.with(|r| {
                    let mut r = r.borrow_mut();
                    let Some((_, l)) = r.iter_mut().find(|x| x.0 == id) else { return Err("no such live run".into()) };
                    if let Some(w) = l.world.as_mut() {
                        let fr: Vec<&renat_ir::Expr> = w.forces.iter().collect();
                        let (hits, impact, centre, struck, at, owner) = if let Some(rg) = w.rg.as_mut() { let (h, i, c, st) = rg.step_world(&fr, &sig, None); (h, i, c, st, rg.at as u64, rg.owner.clone()) }
                            else { let jw = w.jw.as_mut().unwrap(); let (h, i, c, st) = jw.step(&fr, &sig, 1, None); (h, i, c, st, jw.at, jw.owner.clone()) };
                        return Ok(json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>(), "struck": struck, "struck_part": struck_parts(&struck, &owner, &w.things), "at": at }))
                    }
                    if let Some(sf) = l.sf.as_mut() { let (hits, impact, centre) = sf.step(&l.e, &sig, 0, None); return Ok(json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>(), "at": sf.at })) }
                    if let Some(rg) = l.rg.as_mut() { let (hits, impact, centre, struck) = rg.step_struck(&l.e, &sig, None); return Ok(json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>(), "struck": struck, "at": rg.at })) }
                    let solid = if l.solid_e.is_some() || l.spacing > 0.0 { Some(renat_ir::motion::Solid { e: l.solid_e.as_ref(), bounce: l.bounce, moving: l.moving, prev: [0.0; 4], friction: l.friction, spacing: l.spacing, rev: l.rev }) } else { None };
                    let (hits, impact, centre) = l.run.step(&l.e, solid.as_ref(), &l.rest, l.nb.as_ref().map(|(o, n)| (o.as_slice(), n.as_slice())), l.dt, l.damp, &sig);
                    Ok(json!({ "hits": hits, "impact": impact, "centre": centre.iter().flatten().collect::<Vec<_>>(), "at": l.run.at }))
                });
            }
            let e = match renat_ir::compile_motion(req["src"].as_str().unwrap_or("")) { Ok(e) => e, Err(e) => return Err(format!("at {}: {}", e.at, e.message)) };
            let solid_src = req["solid"].as_str().unwrap_or("").trim().to_string();
            let solid_e = if solid_src.is_empty() { None } else { match renat_ir::compile(&solid_src, renat_ir::Ty::F) { Ok(x) => Some(x), Err(e) => return Err(format!("solid at {}: {}", e.at, e.message)) } };
            let f = |k: &str| -> Vec<f32> { req[k].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default() };
            let rest = f("positions");
            if rest.is_empty() || rest.len() % 3 != 0 { return Err("positions: 3 numbers per point".into()) }
            let spacing = (req["spacing"].as_f64().unwrap_or(0.0) as f32).max(0.0);
            if spacing > 0.0 && rest.len() / 3 > renat_ir::motion::CROWD_MAX { return Err(format!("spacing works on up to {} points (this form has {})", renat_ir::motion::CROWD_MAX, rest.len() / 3)) }
            let pv = f("prev");
            let prev = [0, 1, 2, 3].map(|k| pv.get(k).copied().unwrap_or(0.0));
            let faces: Vec<u32> = req["faces"].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u32).collect()).unwrap_or_default();
            let nb = if renat_ir::uses_neighbours(&e) && !faces.is_empty() { Some(renat_ir::motion::neighbours(rest.len() / 3, &faces)) } else { None };
            // a world of things: the same world motion_probe builds (things, forces, the ring law; Rapier or Jolt)
            let world = if req["things"].is_array() && (req["rigid"].as_bool() == Some(true) || req["soft_world"].as_bool() == Some(true)) {
                if renat_ir::uses_neighbours(&e) { return Err("things of a world take a force of p, v, t, s, r (not l)".into()) }
                let dt = req["dt"].as_f64().unwrap_or(1.0 / 60.0) as f32;
                let damp = req["damp"].as_f64().unwrap_or(1.0) as f32;
                let (things, forces) = things_of(&req, &e)?;
                if req["soft_world"].as_bool() == Some(true) {
                    let softs = soft_things_of(&req)?;
                    let damping = if damp > 0.0 && damp < 1.0 { -damp.ln() / dt } else { 0.05 };
                    let jw = renat_dsp::jworld::JWorld::new(&rest, &faces, solid_e.as_ref(), prev, damping, dt, &things, &softs)?;
                    Some(LiveWorld { forces, things, rg: None, jw: Some(jw) })
                } else {
                    let damping = if damp > 0.0 && damp < 1.0 { -damp.ln() / dt } else { 0.0 };
                    let mut rg = renat_dsp::rigid::Rigid::world(&rest, &faces, solid_e.as_ref(), prev, (req["bounce"].as_f64().unwrap_or(0.5) as f32).clamp(0.0, 1.0), (req["friction"].as_f64().unwrap_or(0.0) as f32).clamp(0.0, 1.0), damping, dt, joints_of(&req), &things)?;
                    if let Some(src) = req["ring_field"].as_str().filter(|x| !x.trim().is_empty()) { rg.ring = Some(ring_of(src, &req, &rg.owner, &rest, &things)?) }
                    Some(LiveWorld { forces, things, rg: Some(rg), jw: None })
                }
            } else { None };
            let rg = if world.is_none() && req["rigid"].as_bool() == Some(true) {
                if renat_ir::uses_neighbours(&e) { return Err("pieces that move as bodies take a force of p, v, t, s, r (not l)".into()) }
                if spacing > 0.0 { return Err("pieces that move as bodies keep apart by their own shapes (spacing is for points)".into()) }
                let dt = req["dt"].as_f64().unwrap_or(1.0 / 60.0) as f32;
                let damp = req["damp"].as_f64().unwrap_or(1.0) as f32;
                let damping = if damp > 0.0 && damp < 1.0 { -damp.ln() / dt } else { 0.0 };
                Some(renat_dsp::rigid::Rigid::with_joints(&rest, &faces, solid_e.as_ref(), prev, (req["bounce"].as_f64().unwrap_or(0.5) as f32).clamp(0.0, 1.0), (req["friction"].as_f64().unwrap_or(0.0) as f32).clamp(0.0, 1.0), damping, dt, joints_of(&req))?)
            } else { None };
            let sf = if world.is_none() && req["soft"].as_bool() == Some(true) {
                if renat_ir::uses_neighbours(&e) { return Err("a soft form holds together by itself: its force is of p, v, t, s, r (not l)".into()) }
                let dt = req["dt"].as_f64().unwrap_or(1.0 / 60.0) as f32;
                Some(soft_of(&req, &rest, &faces, solid_e.as_ref(), prev, dt, req["damp"].as_f64().unwrap_or(1.0) as f32)?)
            } else { None };
            let live = Live { rg, sf, world, bounce: (req["bounce"].as_f64().unwrap_or(0.5) as f32).clamp(0.0, 1.0), moving: req["moving"].as_bool() == Some(true), friction: (req["friction"].as_f64().unwrap_or(0.0) as f32).clamp(0.0, 1.0),
                rev: req["rev"].as_u64().unwrap_or(0).min(2) as u8, spacing, run: renat_ir::motion::Observer::new(&rest, prev), rest, nb, e, solid_e,
                dt: req["dt"].as_f64().unwrap_or(1.0 / 60.0) as f32, damp: req["damp"].as_f64().unwrap_or(1.0) as f32 };
            let id = NEXT_RUN.with(|n| { let v = n.get(); n.set(v + 1); v });
            RUNS.with(|r| { let mut r = r.borrow_mut(); r.push((id, live)); while r.len() > 8 { r.remove(0); } });
            Ok(json!({ "live": id }))
        }
        "kernel_render" => {
            // one of the Rust plan's kernels (by its name, as a primitive's manifest names it) over a whole render, in the
            // plan's own 128-sample blocks: the batch path hears exactly what the realtime plan plays (V2-IMPL-58).
            // "kernel", "params", "seed", "rate", "n", "inputs" [base64 f32 | null] in the kernel's input order,
            // "outputs" (how many) → "outs" [base64 f32]
            let n = req["n"].as_u64().unwrap_or(0) as usize;
            let rate = req["rate"].as_f64().unwrap_or(48000.0);
            if n as f64 > rate * 3600.0 { return Err("at most an hour of sound".into()) }
            let p = req["params"].as_object().cloned().unwrap_or_default();
            let key = req["kernel"].as_str().unwrap_or("");
            let mut k = renat_dsp::kernels::make(key, &p, req["seed"].as_f64().unwrap_or(0.0), rate, None).ok_or_else(|| format!("no kernel {key}"))?;
            if let Some(e) = k.error() { return Err(e) }
            let ins: Vec<Option<Vec<f64>>> = req["inputs"].as_array().map(|a| a.iter().map(|x| x.as_str().map(|b| f32_of_b64(b).into_iter().map(|v| v as f64).collect::<Vec<f64>>()).filter(|v| v.len() >= n)).collect()).unwrap_or_default();
            let m = req["outputs"].as_u64().unwrap_or(2) as usize;
            let mut outs: Vec<Vec<f64>> = vec![vec![0.0; n]; m];
            let mut blk: Vec<Vec<f64>> = vec![vec![0.0; 128]; m];
            let mut i0 = 0;
            while i0 < n {
                let b = (n - i0).min(128);
                let slices: Vec<Option<&[f64]>> = ins.iter().map(|v| v.as_ref().map(|v| &v[i0..i0 + b])).collect();
                let in_n: Vec<usize> = slices.iter().map(|s| s.map_or(0, |s| s.len())).collect();
                { let mut o: Vec<&mut [f64]> = blk.iter_mut().map(|v| &mut v[..b]).collect(); k.process(&slices, &in_n, &mut o, b); }
                for j in 0..m { outs[j][i0..i0 + b].copy_from_slice(&blk[j][..b]) }
                i0 += b;
            }
            Ok(json!({ "outs": outs.iter().map(|v| b64_f32(&v.iter().map(|x| *x as f32).collect::<Vec<f32>>())).collect::<Vec<String>>() }))
        }
        "field_jax" => {
            // the expression as a JAX function with its number literals as parameters (V2-IMPL-53); "values" back:
            // the source with fitted numbers written in
            let motion = req["motion"].as_bool() == Some(true);
            let ty = if req["type"].as_str() == Some("f") { renat_ir::Ty::F } else { renat_ir::Ty::V3 };
            let src = req["src"].as_str().unwrap_or("");
            let e = if motion { renat_ir::compile_motion(src) } else { renat_ir::compile(src, ty) };
            let e = match e { Ok(e) => e, Err(e) => return Err(format!("at {}: {}", e.at, e.message)) };
            if let Some(v) = req["values"].as_array() {
                let lits: Vec<f32> = v.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect();
                return Ok(json!({ "src": renat_ir::source_with(&e, &lits, motion) }))
            }
            let (f, lits) = renat_ir::jax_fn(&e, req["name"].as_str().unwrap_or("law"));
            Ok(json!({ "py": f, "prelude": renat_ir::JAX_PRELUDE, "literals": lits, "info": renat_ir::literal_info(&e) }))
        }
        "field" | "field_eval" => {
            let ty = if req["type"].as_str() == Some("f") { renat_ir::Ty::F } else { renat_ir::Ty::V3 };
            let e = match renat_ir::compile(req["src"].as_str().unwrap_or(""), ty) { Ok(e) => e, Err(e) => return Err(format!("at {}: {}", e.at, e.message)) };
            if cmd == "field" {
                // "name": the WGSL function name (default "field"); "fn" is that function alone, "noise" the
                // helper it needs (once per shader) or null; "wgsl" = both (one field per shader)
                let name = req["name"].as_str().unwrap_or("field");
                if name.is_empty() || name.len() > 32 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || name.starts_with(|c: char| c.is_ascii_digit()) { return Err("bad function name".into()) }
                let (f, noise) = (renat_ir::wgsl_fn(&e, name), renat_ir::uses_noise(&e));
                return Ok(json!({ "wgsl": format!("{}{}", if noise { renat_ir::NOISE_WGSL } else { "" }, f), "fn": f, "noise": if noise { Some(renat_ir::NOISE_WGSL) } else { None },
                    "signals": e.signals.iter().map(|k| k + 1).collect::<Vec<_>>(), "uses_time": e.uses_time, "uses_state": renat_ir::uses_state(&e), "nodes": e.nodes }))
            }
            let f = |k: &str| -> Vec<f32> { req[k].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default() };
            // "state": the field living on the form, 3 per vertex (r); absent, zero (no field lives there)
            let (vs, ns, sv, rs) = (f("vertices"), f("normals"), f("s"), f("state"));
            let s = [0, 1, 2, 3].map(|k| sv.get(k).copied().unwrap_or(0.0));
            let t = req["t"].as_f64().unwrap_or(0.0) as f32;
            let mut out = Vec::with_capacity(vs.len());
            for i in 0..vs.len() / 3 {
                let p = [vs[3 * i], vs[3 * i + 1], vs[3 * i + 2]];
                let n = if ns.len() >= 3 * i + 3 { [ns[3 * i], ns[3 * i + 1], ns[3 * i + 2]] } else { [0.0; 3] };
                let r = if rs.len() >= 3 * i + 3 { [rs[3 * i], rs[3 * i + 1], rs[3 * i + 2]] } else { [0.0; 3] };
                let v = e.eval(&renat_ir::Inputs { p, n, t, s, r, l: [0.0; 3] });
                match ty { renat_ir::Ty::V3 => out.extend_from_slice(&v.as_v3()), renat_ir::Ty::F => out.push(v.as_f()) }
            }
            Ok(json!({ "vertices": out }))
        }
        _ => Err(format!("unknown cmd {cmd:?}")),
    }
}

fn main() {
    let stdin = std::io::stdin(); let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue }
        let (timing, t0) = (std::env::var("RENAT_TIMING").is_ok(), std::time::Instant::now());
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
        let t1 = std::time::Instant::now();
        if writeln!(out, "{reply}").is_err() || out.flush().is_err() { break }
        if timing { eprintln!("engine: {:.0} KB in, handled {:.0} ms, reply written {:.0} ms", line.len() / 1024, (t1 - t0).as_secs_f64() * 1e3, t1.elapsed().as_secs_f64() * 1e3) }
    }
}

/// A world's things (mesh_view ≥ 0.1.35: "things": [{"from","count","bodies": "pieces" | "whole" | "still",
/// "bounce","friction","src"}], thing 0 the view's own form) and their forces (thing k's "src", the view's own for
/// thing 0 or an empty one). No "things": one thing of pieces, the view's force.
fn things_of(req: &Value, own: &renat_ir::Expr) -> Result<(Vec<renat_dsp::rigid::Thing>, Vec<renat_ir::Expr>), String> {
    use renat_dsp::rigid::{Thing, ThingKind};
    let Some(a) = req["things"].as_array() else { return Ok((vec![], vec![own.clone()])) };
    let (mut things, mut forces) = (Vec::new(), vec![own.clone()]);
    for (k, t) in a.iter().enumerate() {
        // (a soft thing, "soft": moved per vertex in a Jolt world; its kind here only says it moves)
        let kind = match t["bodies"].as_str() { Some("whole") => ThingKind::Whole, Some("still") => ThingKind::Still, _ => ThingKind::Pieces };
        let src = t["src"].as_str().unwrap_or("").trim();
        let force = if k == 0 || src.is_empty() { 0 } else {
            if kind == ThingKind::Still { 0 } else {
                let e = renat_ir::compile_motion(src).map_err(|e| format!("thing {k} motion at {}: {}", e.at, e.message))?;
                if renat_ir::uses_neighbours(&e) { return Err(format!("thing {k}: bodies take a force of p, v, t, s, r (not l)")) }
                forces.push(e); forces.len() - 1
            }
        };
        // a thing without a force of its own (and not the view's own) is moved by nothing: a zero force
        let force = if k > 0 && src.is_empty() && kind != ThingKind::Still { forces.push(renat_ir::compile_motion("vec3(0.0, 0.0, 0.0)").map_err(|e| e.message)?); forces.len() - 1 } else { force };
        things.push(Thing { from: t["from"].as_u64().unwrap_or(0) as usize, count: t["count"].as_u64().unwrap_or(0) as usize, kind,
            bounce: t["bounce"].as_f64().unwrap_or(0.5) as f32, friction: t["friction"].as_f64().unwrap_or(0.0) as f32, force });
    }
    Ok((things, forces))
}

/// The sound of a world's contacts (mesh_view ≥ 0.1.41, `world_sound`): each body sounds as its thing's `sound`
/// material ("foley": {"things": [{"material","resonance","gain"}], "ground", "rate", "n", "forward": [x, y]}), its
/// size and mass from its own points (an extent's box, half filled, at the material's density); "foley_l",
/// "foley_r": base64 little-endian f32 at "rate"; "contacts": how many strikes and sliding steps sounded.
fn foley_into(out: &mut Value, req: &Value, events: &[renat_dsp::rigid::Event], owner: &[u32], rest: &[f32], things: &[renat_dsp::rigid::Thing], dt: f32) -> Result<(), String> {
    use renat_dsp::foley::{material, render, Contact, Sounding};
    let f = &req["foley"];
    let spec = f["things"].as_array().cloned().unwrap_or_default();
    let thing_of = |i: usize| things.iter().position(|t| i >= t.from && i < t.from + t.count).unwrap_or(0);
    let nb = owner.iter().map(|&b| b as usize + 1).max().unwrap_or(0);
    let (mut lo, mut hi, mut tk) = (vec![[f32::MAX; 3]; nb], vec![[f32::MIN; 3]; nb], vec![usize::MAX; nb]);
    for (i, &b) in owner.iter().enumerate() {
        let b = b as usize;
        if tk[b] == usize::MAX { tk[b] = thing_of(i) }
        for j in 0..3 { lo[b][j] = lo[b][j].min(rest[3 * i + j]); hi[b][j] = hi[b][j].max(rest[3 * i + j]) }
    }
    let density = |m: usize| renat_dsp::foley_data::DENSITY[m];
    let bodies: Vec<Option<Sounding>> = (0..nb).map(|b| {
        let t = &spec.get(tk[b]).cloned().unwrap_or(Value::Null);
        let m = material(t["material"].as_str().unwrap_or(""))?;
        let ext: Vec<f32> = (0..3).map(|j| (hi[b][j] - lo[b][j]).max(0.002)).collect();
        let mass = density(m) * ext[0] * ext[1] * ext[2] * 0.5;
        Some(Sounding { material: m, extent: ext.iter().sum(), mass, resonance: t["resonance"].as_f64().unwrap_or(1.0) as f32, gain: 0.05 * t["gain"].as_f64().unwrap_or(1.0) as f32 })
    }).collect();
    let ground = material(f["ground"].as_str().unwrap_or("")).map(|m| Sounding { material: m, extent: 5.0, mass: 1e4, resonance: 1.0, gain: 0.05 });
    let contacts: Vec<Contact> = merged(events).iter().map(|e| Contact { t: (e.step as f64 + e.frac as f64) * dt as f64, a: e.a, b: e.b, slide: e.slide, speed: e.speed, dur: dt, p: e.p }).collect();
    let rate = f["rate"].as_f64().unwrap_or(48000.0);
    let n = f["n"].as_u64().unwrap_or(0) as usize;
    let fw = f["forward"].as_array().map(|a| [a.first().and_then(|x| x.as_f64()).unwrap_or(0.0) as f32, a.get(1).and_then(|x| x.as_f64()).unwrap_or(1.0) as f32]).unwrap_or([0.0, 1.0]);
    let t0 = std::time::Instant::now();
    let (l, r) = renat_dsp::foley::render_in(&bodies, ground.as_ref(), &contacts, rate, n, fw, f["space"].as_str() == Some("binaural"));
    if std::env::var("RENAT_TIMING").is_ok() { eprintln!("foley: {} bodies, {} contacts, {} samples, {:.0} ms", nb, contacts.len(), n, t0.elapsed().as_secs_f64() * 1e3) }
    out["foley_l"] = json!(b64_f32(&l));
    out["foley_r"] = json!(b64_f32(&r));
    out["contacts"] = json!([contacts.iter().filter(|e| !e.slide).count(), contacts.iter().filter(|e| e.slide).count(), events.len()]);
    Ok(())
}
/// The world's ringing as a force (mesh_view 0.1.42): the law, and how long each body rings (its thing's `sound`
/// material at its size; a body of no material rings a tenth of a second)
fn ring_of(src: &str, req: &Value, owner: &[u32], rest: &[f32], things: &[renat_dsp::rigid::Thing]) -> Result<renat_dsp::rigid::Ring, String> {
    let law = renat_ir::compile_motion(src).map_err(|e| format!("ring_field at {}: {}", e.at, e.message))?;
    if renat_ir::uses_neighbours(&law) { return Err("ring_field is a force of p, v, t, s, r (not l)".into()) }
    let spec = req["things"].as_array().cloned().unwrap_or_default();
    let nb = owner.iter().map(|&b| b as usize + 1).max().unwrap_or(0);
    let (mut lo, mut hi, mut tk) = (vec![[f32::MAX; 3]; nb], vec![[f32::MIN; 3]; nb], vec![usize::MAX; nb]);
    for (i, &b) in owner.iter().enumerate() {
        let b = b as usize;
        if tk[b] == usize::MAX { tk[b] = things.iter().position(|t| i >= t.from && i < t.from + t.count).unwrap_or(0) }
        for j in 0..3 { lo[b][j] = lo[b][j].min(rest[3 * i + j]); hi[b][j] = hi[b][j].max(rest[3 * i + j]) }
    }
    let t60 = (0..nb).map(|b| {
        let m = spec.get(tk[b]).and_then(|t| t["sound"].as_str()).and_then(renat_dsp::foley::material);
        m.map(|m| renat_dsp::foley::ring_time(m, (0..3).map(|j| (hi[b][j] - lo[b][j]).max(0.0)).sum())).unwrap_or(0.1)
    }).collect();
    Ok(renat_dsp::rigid::Ring { law, t60, energy: vec![0.0; nb] })
}
/// One contact per pair, kind and step (a manifold's points, a soft thing's many touches: the hardest of them), in
/// time order
fn merged(events: &[renat_dsp::rigid::Event]) -> Vec<renat_dsp::rigid::Event> {
    let mut one = std::collections::BTreeMap::<(u32, i32, i32, bool), &renat_dsp::rigid::Event>::new();
    for e in events {
        let k = (e.step, e.a.min(e.b), e.a.max(e.b), e.slide);
        match one.get(&k) { Some(o) if o.speed >= e.speed => {}, _ => { one.insert(k, e); } }
    }
    one.into_values().cloned().collect()
}
/// A world's contacts as observed (mesh_view ≥ 0.1.35 worlds, "events": true): per contact its step, the two bodies
/// (−1: the floor or a still thing), 1 = sliding (0 = a strike), its speed (m/s, into the surface or along it) and
/// where (x, y, z); and per body the world part (thing) it belongs to
fn events_into(out: &mut Value, events: &[renat_dsp::rigid::Event], owner: &[u32], things: &[renat_dsp::rigid::Thing]) {
    let m = merged(events);
    let mut flat: Vec<f32> = Vec::with_capacity(m.len() * 8);
    for e in &m { flat.extend_from_slice(&[e.step as f32 + e.frac, e.a as f32, e.b as f32, if e.slide { 1.0 } else { 0.0 }, e.speed, e.p[0], e.p[1], e.p[2]]) }
    let nb = owner.iter().map(|&b| b as usize + 1).max().unwrap_or(0);
    let mut thing = vec![-1i32; nb];
    for (i, &b) in owner.iter().enumerate() { if thing[b as usize] < 0 { thing[b as usize] = things.iter().position(|t| i >= t.from && i < t.from + t.count).map(|k| k as i32).unwrap_or(0) } }
    out["events"] = json!(b64_f32(&flat));
    out["body_thing"] = json!(thing);
    out["raw_events"] = json!(events.len());
    // what merging keeps: the share of the raw contacts' summed speed² (strikes) that the kept ones carry
    let e2 = |v: &mut dyn Iterator<Item = f32>| v.map(|x| (x * x) as f64).sum::<f64>();
    let raw2 = e2(&mut events.iter().filter(|e| !e.slide).map(|e| e.speed));
    let kept2 = e2(&mut m.iter().filter(|e| !e.slide).map(|e| e.speed));
    out["kept_strike_energy"] = json!(if raw2 > 0.0 { kept2 / raw2 } else { 1.0 });
}
fn f32_of_b64(s: &str) -> Vec<f32> {
    let val = |c: u8| -> u32 { match c { b'A'..=b'Z' => (c - b'A') as u32, b'a'..=b'z' => (c - b'a' + 26) as u32, b'0'..=b'9' => (c - b'0' + 52) as u32, b'+' => 62, b'/' => 63, _ => 0 } };
    let b = s.as_bytes();
    let mut bytes = Vec::with_capacity(b.len() / 4 * 3);
    for c in b.chunks(4) {
        if c.len() < 4 { break }
        let n = val(c[0]) << 18 | val(c[1]) << 12 | val(c[2]) << 6 | val(c[3]);
        bytes.push((n >> 16) as u8);
        if c[2] != b'=' { bytes.push((n >> 8) as u8) }
        if c[3] != b'=' { bytes.push(n as u8) }
    }
    bytes.chunks_exact(4).map(|q| f32::from_le_bytes([q[0], q[1], q[2], q[3]])).collect()
}
fn b64_f32(x: &[f32]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = x.iter().flat_map(|v| v.to_le_bytes()).collect();
    let mut o = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        o.push(T[(n >> 18) as usize & 63] as char); o.push(T[(n >> 12) as usize & 63] as char);
        o.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' }); o.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    o
}

/// Per step, the world part (thing) of the body struck (−1: none; mesh_view ≥ 0.1.39 `struck_part`): a sound can give
/// each thing its own voice (glass, brass, silk). Without things: 0 for every strike.
fn struck_parts(struck: &[i32], owner: &[u32], things: &[renat_dsp::rigid::Thing]) -> Vec<i32> {
    let mut first = std::collections::BTreeMap::new();
    for (i, &b) in owner.iter().enumerate() { first.entry(b).or_insert(i); }
    struck.iter().map(|&b| {
        if b < 0 { return -1 }
        let i = first.get(&(b as u32)).copied().unwrap_or(0);
        things.iter().position(|t| i >= t.from && i < t.from + t.count).map(|k| k as i32).unwrap_or(0)
    }).collect()
}

/// A world's soft things (mesh_view ≥ 0.1.36: "things"[k] with "bodies": "soft", its "pin", "stretch", "limp",
/// "pressure"); None for the others.
fn soft_things_of(req: &Value) -> Result<Vec<Option<renat_dsp::jworld::SoftOf>>, String> {
    let Some(a) = req["things"].as_array() else { return Ok(vec![]) };
    a.iter().enumerate().map(|(k, t)| {
        if t["bodies"].as_str() != Some("soft") { return Ok(None) }
        let pin_src = t["pin"].as_str().unwrap_or("").trim();
        let pin = if pin_src.is_empty() { None } else { Some(renat_ir::compile(pin_src, renat_ir::Ty::F).map_err(|e| format!("thing {k} pin at {}: {}", e.at, e.message))?) };
        let g = |key: &str, d: f64| t[key].as_f64().unwrap_or(d) as f32;
        Ok(Some(renat_dsp::jworld::SoftOf { pin, stretch: g("stretch", 0.0), limp: g("limp", 0.5), pressure: g("pressure", 0.0) }))
    }).collect()
}

/// The joints of a rigid run ("joints": "balls" | "welds", "reach" in metres; mesh_view ≥ 0.1.21).
/// A soft form (mesh_view `bodies = soft`) from a motion request: Jolt soft body, the work's force per vertex.
fn soft_of(req: &Value, rest: &[f32], faces: &[u32], solid_e: Option<&renat_ir::Expr>, prev: [f32; 4], dt: f32, damp: f32) -> Result<renat_dsp::soft::Soft, String> {
    let pin_src = req["pin"].as_str().unwrap_or("").trim().to_string();
    let pin = if pin_src.is_empty() { None } else { Some(renat_ir::compile(&pin_src, renat_ir::Ty::F).map_err(|e| format!("pin at {}: {}", e.at, e.message))?) };
    let g = |k: &str, d: f64| req[k].as_f64().unwrap_or(d) as f32;
    // damping per step (motion's `damping` as kept per step) as a rate
    let damping = if damp > 0.0 && damp < 1.0 { -damp.ln() / dt } else { 0.05 };
    let stuff = renat_jolt::Stuff { compliance: g("stretch", 0.0).max(0.0) * 1e-3, shear: g("stretch", 0.0).max(0.0) * 1e-3, bend: g("limp", 0.5).max(0.0) * 1e-2, pressure: g("pressure", 0.0).max(0.0), iterations: 8, damping, friction: 0.0, restitution: 0.0 };
    renat_dsp::soft::Soft::new(rest, faces, solid_e, pin.as_ref(), prev, (g("bounce", 0.5)).clamp(0.0, 1.0), (g("friction", 0.0)).clamp(0.0, 1.0), damping, dt, stuff)
}

fn joints_of(req: &Value) -> renat_dsp::rigid::Joints {
    use renat_dsp::rigid::{JointKind, Joints};
    let kind = match req["joints"].as_str() { Some("balls") => JointKind::Ball, Some("welds") => JointKind::Weld, Some("hinges") => JointKind::Hinge, _ => JointKind::None };
    // a hinge's axis at rest (mesh_view ≥ 0.1.24 "hinge_axis": x | y | z)
    let axis = match req["axis"].as_str() { Some("x") => [1.0, 0.0, 0.0], Some("z") => [0.0, 0.0, 1.0], _ => [0.0, 1.0, 0.0] };
    Joints { kind, reach: (req["reach"].as_f64().unwrap_or(0.05) as f32).clamp(0.0, 1.0), axis }
}
