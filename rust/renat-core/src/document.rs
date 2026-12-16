//! Work document semantics in Rust: `apply_ops` = `applyOps` in src/core/document.ts (with the parameter
//! and port contract of src/core/contract.ts it needs), op for op and error for error. The only place
//! that changes work content; every editor (person, AI, tool) sends the same typed ops. Pure and
//! deterministic: JSON in, JSON out. Equivalence with the TypeScript version is checked on generated
//! command sequences by `test/rust-document.test.ts` (next content's hash, the changed keys, or the same
//! error code, message and place).
//!
//! JavaScript's semantics are kept where they decide a result: `undefined` (absent) differs from `null`,
//! template strings print numbers as ECMAScript does, string lengths count UTF-16 units, Math.round
//! rounds halves up, and object keys keep their insertion order (serde_json `preserve_order`).

use serde_json::{json, Map, Value};
use indexmap::IndexSet;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct OpError { pub code: String, pub message: String, pub at: Option<String> }
fn err<T>(code: &str, message: impl Into<String>, at: &str) -> Result<T, OpError> { Err(OpError { code: code.into(), message: message.into(), at: Some(at.into()) }) }

/// A registry entry as the document needs it: the manifest and whether it is a native primitive.
pub struct Entry { pub manifest: Value, pub native: bool }
pub type Registry = HashMap<String, Entry>;

const POLYMORPHIC: &str = "signal.domain-polymorphic";
/// In a node's `protected` list: its captured state is protected (src/core/document.ts STATE_KEY).
pub const STATE_KEY: &str = "@state";
fn restores(m: &Value) -> bool { m["lifecycle"]["supports"].as_array().is_some_and(|a| a.iter().any(|x| x == "restore")) }
/// A protected captured state may not be dropped by the way (a seed, a module, a domain, a clock, a rebuild value,
/// an agent's capture or clear) until a human lifts its protection.
fn keep_state(n: &Value, id: &str, what: &str, at: &str) -> Result<(), OpError> {
    if truthy(n.get("state")) && n["protected"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(STATE_KEY))) {
        return err("protected", format!("the captured state of {id} is protected: {what} would drop it; lift its protection first"), at)
    }
    Ok(())
}

// ---------------------------------------------------------------- JavaScript value helpers

/// `${v}` / String(v) for JSON values (undefined = None).
pub fn js_str(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => crate::es_number(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { js_str(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}
fn num(v: Option<&Value>) -> Option<f64> { v.and_then(|x| x.as_f64()) }
/// JavaScript truthiness (undefined, null, false, 0, NaN and "" are false)
fn truthy(v: Option<&Value>) -> bool {
    match v { None | Some(Value::Null) => false, Some(Value::Bool(b)) => *b, Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()), Some(Value::String(s)) => !s.is_empty(), _ => true }
}
/// Number.isFinite
fn finite(v: Option<&Value>) -> bool { num(v).is_some_and(f64::is_finite) }
/// Number.isSafeInteger
fn safe_int(v: Option<&Value>) -> bool { num(v).is_some_and(|x| x.fract() == 0.0 && x.abs() <= 9007199254740991.0) }
/// Number.isInteger
fn is_int(v: Option<&Value>) -> bool { num(v).is_some_and(|x| x.is_finite() && x.fract() == 0.0) }
fn utf16_len(s: &str) -> usize { s.encode_utf16().count() }
/// Math.round: halves go up
fn js_round(x: f64) -> f64 { let f = x.floor(); if x - f >= 0.5 { f + 1.0 } else { f } }
/// === between JSON primitives (objects and arrays are never === to a fresh value)
fn strict_eq(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(x)), Some(Value::Bool(y))) => x == y,
        (Some(Value::Number(x)), Some(Value::Number(y))) => x.as_f64() == y.as_f64(),
        (Some(Value::String(x)), Some(Value::String(y))) => x == y,
        _ => false,
    }
}
/// === between JSON primitives (for the store)
pub fn strict_eq_pub(a: Option<&Value>, b: Option<&Value>) -> bool { strict_eq(a, b) }
/// The ID pattern, tested on String(v) as RegExp.test does.
fn id_ok(v: Option<&Value>) -> bool {
    let s = js_str(v);
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-')
}
fn n_from(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9007199254740992.0 { json!(x as i64) } else { json!(x) }
}

// ---------------------------------------------------------------- contract (src/core/contract.ts)

fn params_of(m: &Value) -> &[Value] { m["parameters"].as_array().map(|v| v.as_slice()).unwrap_or(&[]) }
fn ports_of(m: &Value) -> &[Value] { m["ports"].as_array().map(|v| v.as_slice()).unwrap_or(&[]) }
pub fn param_spec<'a>(m: &'a Value, id: &str) -> Option<&'a Value> { params_of(m).iter().find(|p| p["id"].as_str() == Some(id)) }
pub fn port_spec<'a>(m: &'a Value, id: &str, dir: &str) -> Option<&'a Value> { ports_of(m).iter().find(|p| p["id"].as_str() == Some(id) && p["direction"].as_str() == Some(dir)) }
fn caps_has(m: &Value, c: &str) -> bool { m["capabilities"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(c))) }

/// The manifest as this node runs it (polymorphic primitives move control ports to node.domain).
pub fn effective_manifest<'a>(m: &'a Value, node: &Value) -> std::borrow::Cow<'a, Value> {
    use std::borrow::Cow;
    let Some(d) = node.get("domain").and_then(|d| d.as_str()) else { return Cow::Borrowed(m) };
    if !caps_has(m, POLYMORPHIC) { return Cow::Borrowed(m) }
    let mut out = m.clone();
    if let Some(ports) = out["ports"].as_array_mut() {
        for p in ports { if p["type"] == "signal" && p["time_domain"] == "control" { p["time_domain"] = json!(d) } }
    }
    Cow::Owned(out)
}
fn domain_rate(clock: &Value, d: &str) -> f64 {
    match d { "audio" => num(clock.get("audio_hz")).unwrap_or(48000.0), "frame" => num(clock.get("frame_hz")).unwrap_or(60.0), _ => num(clock.get("rate_hz")).unwrap_or(f64::NAN) }
}

pub fn check_param(p: &Value, v: Option<&Value>) -> Option<String> {
    let id = js_str(p.get("id"));
    match p["type"].as_str() {
        Some("integer") => if !safe_int(v) { return Some(format!("parameter {id} must be integer")) },
        Some("number") => if !finite(v) { return Some(format!("parameter {id} must be a finite number")) },
        Some("boolean") => if !matches!(v, Some(Value::Bool(_))) { return Some(format!("parameter {id} must be boolean")) },
        Some("string") => if !matches!(v, Some(Value::String(_))) { return Some(format!("parameter {id} must be string")) },
        Some("enum") => if !p["choices"].as_array().is_some_and(|c| c.iter().any(|x| strict_eq(Some(x), v))) { return Some(format!("parameter {id} not in choices")) },
        _ => {}
    }
    if matches!(p["type"].as_str(), Some("number" | "integer")) {
        if let Some(r) = p.get("range").and_then(|r| r.as_array()) {
            let (lo, hi) = (r.first(), r.get(1));
            let n = num(v).unwrap_or(f64::NAN);
            let below = lo.and_then(|x| x.as_f64()).is_some_and(|lo| n < lo);
            let above = hi.and_then(|x| x.as_f64()).is_some_and(|hi| n > hi);
            if below || above { return Some(format!("parameter {id}={} outside [{}, {}]", js_str(v), js_str(lo), js_str(hi))) }
        }
    }
    None
}

/// resolveParams: defaults for missing ids, unknown ids refused. Err = (code, message).
pub fn resolve_params(m: &Value, given: &Value) -> Result<Map<String, Value>, (String, String)> {
    let empty = Map::new();
    let g = given.as_object().unwrap_or(&empty);
    for k in g.keys() { if param_spec(m, k).is_none() { return Err(("unknown-param".into(), format!("unknown parameter {k}"))) } }
    let mut out = Map::new();
    for p in params_of(m) {
        let id = js_str(p.get("id"));
        let v = g.get(&id).or_else(|| p.get("default"));
        if let Some(e) = check_param(p, v) { return Err(("param-invalid".into(), e)) }
        out.insert(id, v.cloned().unwrap_or(Value::Null));
    }
    Ok(out)
}

fn apply_override(x: f64, o: &Value) -> f64 {
    match o["mode"].as_str() {
        Some("mul") => x * num(o.get("amount")).unwrap_or(f64::NAN),
        Some("add") => x + num(o.get("amount")).unwrap_or(f64::NAN),
        _ => {
            let pts: Vec<(f64, f64)> = o["points"].as_array().map(|a| a.iter().map(|q| (q[0].as_f64().unwrap_or(f64::NAN), q[1].as_f64().unwrap_or(f64::NAN))).collect()).unwrap_or_default();
            if pts.is_empty() { return f64::NAN }
            if x <= pts[0].0 { return pts[0].1 }
            for i in 1..pts.len() {
                let ((x1, y1), (x0, y0)) = (pts[i], pts[i - 1]);
                if x <= x1 { return if x1 == x0 { y1 } else { y0 + ((x - x0) / (x1 - x0)) * (y1 - y0) } }
            }
            pts[pts.len() - 1].1
        }
    }
}

/// nodeParams: resolved values with a person's relative overrides (kept in range, integers rounded).
pub fn node_params(m: &Value, node: &Value) -> Result<Map<String, Value>, (String, String)> {
    let mut out = resolve_params(m, &node["params"])?;
    if let Some(ov) = node.get("overrides").and_then(|o| o.as_object()) {
        for (id, o) in ov {
            let Some(p) = param_spec(m, id) else { continue };
            let Some(x) = out.get(id).and_then(|v| v.as_f64()) else { continue };
            let mut v = apply_override(x, o);
            if let Some(r) = p.get("range").and_then(|r| r.as_array()) {
                if let Some(lo) = r.first().and_then(|x| x.as_f64()) { v = v.max(lo) }
                if let Some(hi) = r.get(1).and_then(|x| x.as_f64()) { v = v.min(hi) }
            }
            if p["type"] == "integer" { v = js_round(v) }
            out.insert(id.clone(), n_from(v));
        }
    }
    Ok(out)
}

const UNITS: &[(&str, &str, f64)] = &[("1", "none", 1.0), ("ratio", "none", 1.0), ("%", "none", 0.01), ("s", "time", 1.0), ("ms", "time", 0.001),
    ("Hz", "frequency", 1.0), ("kHz", "frequency", 1000.0), ("m", "length", 1.0), ("cm", "length", 0.01), ("mm", "length", 0.001),
    ("rad", "angle", 1.0), ("deg", "angle", std::f64::consts::PI / 180.0), ("dB", "level-db", 1.0), ("semitone", "pitch", 1.0), ("rgb", "color", 1.0),
    ("count", "count", 1.0), ("kg", "mass", 1.0), ("g", "mass", 0.001), ("N", "force", 1.0), ("m/s", "velocity", 1.0), ("m/s^2", "acceleration", 1.0),
    ("N/m", "stiffness", 1.0), ("N*s/m", "damping", 1.0), ("J", "energy", 1.0), ("K", "temperature", 1.0)];
fn unit(u: &str) -> Option<(&'static str, f64)> { UNITS.iter().find(|x| x.0 == u).map(|x| (x.1, x.2)) }

/// portCompatibility's first error (code, message), if any.
fn port_error(from: &Value, to: &Value) -> Option<(String, String)> { port_issues(from, to).0.into_iter().next() }
/// Number(x.toPrecision(6)) printed as ECMAScript does
fn to_precision6(x: f64) -> String {
    let s = format!("{:.5e}", x);
    crate::es_number(s.parse::<f64>().unwrap_or(x))
}

// ---------------------------------------------------------------- applyOps

fn obj_mut<'a>(v: &'a mut Value, k: &str) -> &'a mut Map<String, Value> {
    if !v[k].is_object() { v[k] = json!({}) }
    v[k].as_object_mut().unwrap()
}

/// Apply ops to a copy. The first invalid op is an error; the input is never changed.
pub fn apply_ops(content: &Value, ops: &[Value], reg: &Registry, origin: &str) -> Result<(Value, IndexSet<String>), OpError> {
    let mut c = content.clone();
    let mut changed = IndexSet::new();
    let human = origin == "human";
    let manifest_of = |c: &Value, nid: &str| -> Result<std::borrow::Cow<'_, Value>, OpError> {
        let n = &c["nodes"][nid];
        let h = js_str(n.get("module"));
        match reg.get(&h) { Some(e) => Ok(effective_manifest(&e.manifest, n)), None => err("unknown-module", format!("module {h} not in registry"), nid) }
    };
    for (i, op) in ops.iter().enumerate() {
        let at = format!("ops[{i}]");
        let at = at.as_str();
        let kind = op.get("op").and_then(|x| x.as_str()).unwrap_or("");
        let node_exists = |c: &Value, id: &str| c["nodes"].get(id).is_some_and(|n| n.is_object());
        let need_node = |c: &Value, v: Option<&Value>| -> Result<String, OpError> {
            let id = js_str(v);
            if node_exists(c, &id) { Ok(id) } else { err("unknown-node", format!("no node {id}"), at) }
        };
        // Structural Pin
        if !human {
            let touched: Vec<String> = match kind {
                "connect" => vec![js_str(op.pointer("/edge/from/node")), js_str(op.pointer("/edge/to/node"))],
                "disconnect" => { let e = &c["edges"][js_str(op.get("id"))]; if e.is_object() { vec![js_str(e.pointer("/from/node")), js_str(e.pointer("/to/node"))] } else { vec![] } }
                "removeNode" => {
                    let id = js_str(op.get("id"));
                    let mut t = vec![id.clone()];
                    if let Some(es) = c["edges"].as_object() { for e in es.values() { if e["from"]["node"].as_str() == Some(&id) || e["to"]["node"].as_str() == Some(&id) { t.push(js_str(e.pointer("/from/node"))); t.push(js_str(e.pointer("/to/node"))) } } }
                    t
                }
                // another clock drops every captured state: it touches each node that holds one (checked before any
                // `node` field: an extra one on a clock op must not stand in for the nodes it really touches)
                "setClock" => c["nodes"].as_object().map(|ns| ns.iter().filter(|(_, n)| truthy(n.get("state"))).map(|(k, _)| k.clone()).collect()).unwrap_or_default(),
                _ => match op.get("node") {
                    Some(Value::String(s)) => vec![s.clone()],
                    _ => vec![],
                },
            };
            if let Some(hit) = touched.iter().find(|id| c["nodes"].get(id.as_str()).is_some_and(|n| truthy(n.get("pinned")))) {
                return err("pinned", format!("node {hit} is pinned; only a human can change it or its connections"), at);
            }
        }
        match kind {
            "pinModule" => {
                let h = js_str(op.pointer("/pin/hash"));
                let Some(e) = reg.get(&h) else { return Err(OpError { code: "unknown-module".into(), message: format!("module {h} not in registry"), at: None }) };
                let m = &e.manifest;
                let pin = json!({ "id": m["module"]["id"], "version": m["module"]["version"], "hash": m["module"]["hash"], "runtime": m["source"]["runtime"] });
                if !strict_eq(Some(&pin["id"]), op.pointer("/pin/id")) || !strict_eq(Some(&pin["version"]), op.pointer("/pin/version")) { return err("pin-mismatch", "pin does not match registry entry", at) }
                let ph = js_str(pin.get("hash"));
                obj_mut(&mut c, "modules").insert(ph.clone(), pin);
                changed.insert(format!("module:{ph}"));
            }
            "unpinModule" => {
                let h = js_str(op.get("hash"));
                if c["nodes"].as_object().is_some_and(|ns| ns.values().any(|n| n["module"].as_str() == Some(&h))) { return err("module-in-use", "module still used by a node", at) }
                obj_mut(&mut c, "modules").shift_remove(&h);
                changed.insert(format!("module:{h}"));
            }
            "addNode" => {
                let Some(n) = op.get("node").filter(|n| n.is_object()) else { return err("invalid-op", "addNode needs a node", at) };
                if !n["id"].is_string() || !id_ok(n.get("id")) { return err("invalid-id", format!("invalid node id {}", js_str(n.get("id"))), at) }
                if !n["label"].as_str().is_some_and(|l| utf16_len(l) <= 120) { return err("invalid-label", "label must be a string ≤120 chars", at) }
                let pos = n.get("at");
                if !truthy(pos) || !finite(pos.and_then(|p| p.get("x"))) || !finite(pos.and_then(|p| p.get("y"))) { return err("invalid-position", "bad position", at) }
                let protected = n.get("protected").and_then(|p| p.as_array());
                if protected.is_none_or(|p| p.iter().any(|x| !x.is_string())) { return err("invalid-op", "protected must be a list of parameter ids", at) }
                let protected = protected.unwrap();
                if !n.get("params").is_some_and(|p| p.is_object()) { return err("invalid-op", "params must be an object", at) }
                if !protected.is_empty() && !human { return err("forbidden", "only a human can protect parameters", at) }
                if let Some(p) = n.get("pinned") { if p != &json!(true) { return err("invalid-op", "pinned is true or absent", at) } if !human { return err("forbidden", "only a human can pin a node", at) } }
                if n.get("regions").is_some() && !human { return err("forbidden", "time-range overrides are set by a human", at) }
                if let Some(o) = n.get("overrides") { if !human || !o.is_object() { return err(if human { "invalid-op" } else { "forbidden" }, "overrides are set by a human, as an object", at) } }
                let module = js_str(n.get("module"));
                if let Some(d) = n.get("domain") {
                    if !matches!(d.as_str(), Some("control" | "audio")) || !reg.get(&module).is_some_and(|e| caps_has(&e.manifest, POLYMORPHIC)) {
                        return err("invalid-domain", "only domain-polymorphic signal modules take a domain (control|audio)", at);
                    }
                }
                let id = js_str(n.get("id"));
                if node_exists(&c, &id) { return err("duplicate-node", format!("node {id} exists"), at) }
                if !c["modules"].get(&module).is_some_and(|m| !m.is_null()) { return err("module-not-pinned", format!("module {module} not pinned in this work"), at) }
                let Some(e) = reg.get(&module) else { return err("unknown-module", format!("module {module} not in registry"), at) };
                let params = resolve_params(&e.manifest, &n["params"]).or_else(|(_, m)| err("param-invalid", m, at))?;
                if !safe_int(n.get("seed")) { return err("invalid-seed", "seed must be an integer", at) }
                for p in protected { let p = p.as_str().unwrap(); if if p == STATE_KEY { !restores(&e.manifest) } else { param_spec(&e.manifest, p).is_none() } { return err("unknown-param", format!("cannot protect unknown {p}"), at) } }
                let mut nn = n.clone();
                nn["params"] = Value::Object(params);
                nn["state"] = Value::Null;
                obj_mut(&mut c, "nodes").insert(id.clone(), nn);
                changed.insert(format!("node:{id}"));
            }
            "removeNode" => {
                let id = need_node(&c, op.get("id"))?;
                let rn = &c["nodes"][&id];
                if rn["protected"].as_array().is_some_and(|p| !p.is_empty()) && !human { return err("protected", format!("node {id} has protected parameters; only a human can remove it"), at) }
                let has = |k: &str| rn.get(k).and_then(|o| o.as_object()).is_some_and(|o| !o.is_empty());
                if !human && (has("overrides") || has("regions")) { return err("protected", format!("node {id} carries a person's overrides or time ranges; only a human can remove it"), at) }
                if !human { if let Some(ss) = c["surfaces"].as_object() { for (sid, sf) in ss { if sf["origin"] == "human" && sf["controls"].as_array().is_some_and(|cs| cs.iter().any(|ctl| control_nodes(ctl).contains(&id))) { return err("protected", format!("node {id} is on a person's surface {sid}; only a human can remove it"), at) } } } }
                obj_mut(&mut c, "nodes").shift_remove(&id);
                let edges = obj_mut(&mut c, "edges");
                let gone: Vec<String> = edges.iter().filter(|(_, e)| e["from"]["node"].as_str() == Some(&id) || e["to"]["node"].as_str() == Some(&id)).map(|(k, _)| k.clone()).collect();
                for k in gone { edges.shift_remove(&k); changed.insert(format!("edge:{k}")); }
                if let Some(ss) = c["surfaces"].as_object_mut() {
                    for s in ss.values_mut() {
                        if let Some(ctls) = s["controls"].as_array_mut() { ctls.retain(|ctl| !control_nodes(ctl).contains(&id)) }
                    }
                }
                changed.insert(format!("node:{id}"));
            }
            "setParam" => {
                let id = need_node(&c, op.get("node"))?;
                let m = manifest_of(&c, &id)?;
                let pid = js_str(op.get("param"));
                let Some(p) = param_spec(&m, &pid) else { return err("unknown-param", format!("unknown parameter {pid}"), at) };
                if c["nodes"][&id]["protected"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(&pid))) { return err("protected", format!("parameter {pid} is protected"), at) }
                if let Some(e) = check_param(p, op.get("value")) { return err("param-invalid", e, at) }
                let n = &mut c["nodes"][&id];
                obj_mut(n, "params").insert(pid.clone(), op.get("value").cloned().unwrap_or(Value::Null));
                let has_state = truthy(n.get("state"));
                if p["update"] == "rebuild" && has_state { keep_state(n, &id, &format!("changing {pid}"), at)?; n["state"] = Value::Null; changed.insert(format!("node:{id}")); }
                else { changed.insert(format!("node:{id}#{pid}")); }
            }
            "setProtected" => {
                if !human { return err("forbidden", "only a human can change protection", at) }
                let Some(ps) = op.get("params").and_then(|p| p.as_array()).filter(|a| a.iter().all(|x| x.is_string())) else { return err("invalid-op", "params must be a list", at) };
                let id = need_node(&c, op.get("node"))?;
                let m = manifest_of(&c, &id)?;
                for p in ps { let p = p.as_str().unwrap(); if if p == STATE_KEY { !restores(&m) } else { param_spec(&m, p).is_none() } { return err("unknown-param", format!("unknown parameter {p}"), at) } }
                let mut v: Vec<String> = ps.iter().map(|x| x.as_str().unwrap().to_string()).collect();
                v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16())); v.dedup();
                c["nodes"][&id]["protected"] = json!(v);
                changed.insert(format!("node:{id}"));
            }
            "setNodeMeta" => {
                let id = need_node(&c, op.get("node"))?;
                if let Some(l) = op.get("label") {
                    if !l.as_str().is_some_and(|s| utf16_len(s) <= 120) { return err("invalid-label", "label too long", at) }
                    c["nodes"][&id]["label"] = l.clone();
                }
                if let Some(p) = op.get("at").filter(|p| truthy(Some(p))) {
                    if !finite(p.get("x")) || !finite(p.get("y")) { return err("invalid-position", "bad position", at) }
                    c["nodes"][&id]["at"] = json!({ "x": n_from(js_round(p["x"].as_f64().unwrap())), "y": n_from(js_round(p["y"].as_f64().unwrap())) });
                }
                changed.insert(format!("layout:{id}"));
            }
            "setPinned" => {
                let id = need_node(&c, op.get("node"))?;
                if !human { return err("forbidden", "only a human can pin or unpin a node", at) }
                let Some(b) = op.get("pinned").and_then(|b| b.as_bool()) else { return err("invalid-op", "pinned must be true or false", at) };
                let n = c["nodes"][&id].as_object_mut().unwrap();
                if b { n.insert("pinned".into(), json!(true)); } else { n.shift_remove("pinned"); }
                changed.insert(format!("node:{id}"));
            }
            "setOverride" | "clearOverride" => {
                let id = need_node(&c, op.get("node"))?;
                if !human { return err("forbidden", "only a human sets or clears an override", at) }
                let m = manifest_of(&c, &id)?;
                let pid = js_str(op.get("param"));
                let Some(p) = param_spec(&m, &pid) else { return err("unknown-param", format!("unknown parameter {pid}"), at) };
                if kind == "setOverride" {
                    if !matches!(p["type"].as_str(), Some("number" | "integer")) { return err("invalid-op", "only number parameters take an override", at) }
                    let val = if op["mode"] == "map" {
                        if op["fn"] != "map-linear/1" { return err("invalid-op", format!("unknown mapping function {}", js_str(op.get("fn"))), at) }
                        let Some(pts) = op.get("points").and_then(|p| p.as_array()).filter(|a| (2..=64).contains(&a.len()) && a.iter().all(|q| q.as_array().is_some_and(|q| q.len() == 2 && q.iter().all(|x| finite(Some(x))))))
                            else { return err("invalid-op", "points: 2..64 pairs of finite numbers", at) };
                        if (1..pts.len()).any(|i| pts[i][0].as_f64() < pts[i - 1][0].as_f64()) { return err("invalid-op", "points must go in increasing input order", at) }
                        json!({ "mode": "map", "fn": op["fn"], "points": pts.iter().map(|q| json!([q[0], q[1]])).collect::<Vec<_>>() })
                    } else {
                        if op["mode"] != "add" && op["mode"] != "mul" { return err("invalid-op", "mode is add, mul or map", at) }
                        if !finite(op.get("amount")) { return err("invalid-op", "amount must be a finite number", at) }
                        json!({ "mode": op["mode"], "amount": op["amount"] })
                    };
                    obj_mut(&mut c["nodes"][&id], "overrides").insert(pid.clone(), val);
                } else if c["nodes"][&id].get("overrides").and_then(|o| o.get(&pid)).is_some_and(|x| !x.is_null()) {
                    let n = c["nodes"][&id].as_object_mut().unwrap();
                    let o = n.get_mut("overrides").unwrap().as_object_mut().unwrap();
                    o.shift_remove(&pid);
                    if o.is_empty() { n.shift_remove("overrides"); }
                }
                changed.insert(format!("node:{id}#{pid}~override"));
            }
            "setRegions" => {
                let id = need_node(&c, op.get("node"))?;
                if !human { return err("forbidden", "only a human sets time-range overrides", at) }
                let module = js_str(c["nodes"][&id].get("module"));
                let e = reg.get(&module);
                let m = manifest_of(&c, &id)?;
                let pid = js_str(op.get("param"));
                let Some(p) = param_spec(&m, &pid) else { return err("unknown-param", format!("unknown parameter {pid}"), at) };
                if !matches!(p["type"].as_str(), Some("number" | "integer")) { return err("invalid-op", "only number parameters take a time-range override", at) }
                if p["update"] != "live" { return err("invalid-op", format!("{pid} needs a restart to change; it cannot change within the timeline"), at) }
                let kernel = e.filter(|e| e.native).map(|e| e.manifest["source"]["entrypoint"].as_str().unwrap_or("").trim_start_matches("native:").to_string()).unwrap_or_default();
                let ver: Vec<f64> = m["module"]["version"].as_str().unwrap_or("").split('.').map(|x| x.parse::<f64>().unwrap_or(f64::NAN)).collect();
                let v = |i: usize| ver.get(i).copied().unwrap_or(f64::NAN);
                let at_least_014 = v(0) > 0.0 || v(1) > 1.0 || (v(1) == 1.0 && v(2) >= 4.0);
                let view_control = m["module"]["id"] == "renat.prim.mesh_view" && at_least_014 && ["turn", "scale", "swell", "hue", "s1", "s2", "s3", "s4", "roughness", "metalness", "clearcoat", "exposure", "grain", "sun_elevation", "sun_azimuth", "clouds", "haze", "aperture", "focus", "gi", "orbit", "tilt", "reflect", "bloom", "vignette", "film_grain", "fog", "godrays", "transmission", "ior", "thickness", "sheen", "iridescence", "aim", "zoom"].contains(&pid.as_str());
                if !view_control && (kernel.is_empty() || !ports_of(&m).iter().all(|x| x["type"] == "signal" && x["time_domain"] != "static") || kernel == "ToAudio" || kernel == "ToControl") {
                    return err("invalid-op", "time-range overrides run on native signal kernels and mesh view controls (not converters or worker modules) for now", at);
                }
                let Some(rs) = op.get("regions").and_then(|r| r.as_array()).filter(|a| a.len() <= 32) else { return err("invalid-op", "regions: a list of at most 32", at) };
                for r in rs {
                    let (f, t) = (num(r.get("from_s")), num(r.get("to_s")));
                    if !(finite(r.get("from_s")) && finite(r.get("to_s")) && f.unwrap() >= 0.0 && t.unwrap() > f.unwrap()) { return err("invalid-op", "a region needs 0 ≤ from_s < to_s", at) }
                    if !matches!(r["mode"].as_str(), Some("set" | "add" | "mul" | "ramp")) || !finite(r.get("amount")) { return err("invalid-op", "mode set|add|mul|ramp and a finite amount", at) }
                    if r["mode"] == "ramp" && !finite(r.get("to")) { return err("invalid-op", "a ramp needs a finite end value `to`", at) }
                    if let Some(cv) = r.get("curve") { if r["mode"] != "ramp" || !matches!(cv.as_str(), Some("linear" | "exp" | "smooth")) { return err("invalid-op", "curve: linear | exp | smooth, on a ramp", at) } }
                    if r.get("curve").and_then(|x| x.as_str()) == Some("exp") && !(num(r.get("amount")).unwrap() * num(r.get("to")).unwrap_or(f64::NAN) > 0.0) { return err("invalid-op", "an exp ramp needs both ends the same sign and not zero", at) }
                }
                if !rs.is_empty() {
                    let list: Vec<Value> = rs.iter().map(|r| {
                        let mut o = Map::new();
                        for k in ["from_s", "to_s", "mode", "amount"] { o.insert(k.into(), r[k].clone()); }
                        if r["mode"] == "ramp" { o.insert("to".into(), r["to"].clone()); }
                        if r["mode"] == "ramp" { if let Some(cv) = r.get("curve").and_then(|x| x.as_str()).filter(|c| *c != "linear") { o.insert("curve".into(), json!(cv)); } }
                        Value::Object(o)
                    }).collect();
                    obj_mut(&mut c["nodes"][&id], "regions").insert(pid.clone(), json!(list));
                } else if c["nodes"][&id].get("regions").and_then(|o| o.get(&pid)).is_some_and(|x| !x.is_null()) {
                    let n = c["nodes"][&id].as_object_mut().unwrap();
                    let o = n.get_mut("regions").unwrap().as_object_mut().unwrap();
                    o.shift_remove(&pid);
                    if o.is_empty() { n.shift_remove("regions"); }
                }
                changed.insert(format!("node:{id}#{pid}~regions"));
            }
            "putConstraint" | "removeConstraint" => {
                if !human { return err("forbidden", "only a human pins or unpins a relation", at) }
                if kind == "removeConstraint" {
                    let kid = js_str(op.get("id"));
                    if !c.get("constraints").and_then(|k| k.get(&kid)).is_some_and(|x| !x.is_null()) { return err("unknown-constraint", format!("no constraint {kid}"), at) }
                    let ks = c["constraints"].as_object_mut().unwrap();
                    ks.shift_remove(&kid);
                    if ks.is_empty() { c.as_object_mut().unwrap().shift_remove("constraints"); }
                    changed.insert(format!("constraint:{kid}"));
                    continue;
                }
                let k = op.get("constraint").filter(|k| k.is_object());
                let Some(k) = k.filter(|k| k["id"].is_string() && id_ok(k.get("id"))) else { return err("invalid-id", "invalid constraint id", at) };
                if !matches!(k["rel"].as_str(), Some("ratio" | "offset" | "order")) { return err("invalid-op", "rel is ratio, offset or order", at) }
                if k["rel"] != "order" && !finite(k.get("value")) { return err("invalid-op", format!("{} needs a finite value", js_str(k.get("rel"))), at) }
                if let Some(t) = k.get("tolerance") { if !(num(Some(t)).is_some_and(|x| x >= 0.0)) { return err("invalid-op", "tolerance must be ≥ 0", at) } }
                for side in [k.get("a"), k.get("b")] {
                    let nid = need_node(&c, side.and_then(|s| s.get("node")))?;
                    let m = manifest_of(&c, &nid)?;
                    let pid = js_str(side.and_then(|s| s.get("param")));
                    if !param_spec(&m, &pid).is_some_and(|p| matches!(p["type"].as_str(), Some("number" | "integer"))) { return err("unknown-param", format!("{nid}.{pid} is not a number parameter"), at) }
                }
                let mut o = Map::new();
                o.insert("id".into(), k["id"].clone()); o.insert("a".into(), k["a"].clone()); o.insert("b".into(), k["b"].clone()); o.insert("rel".into(), k["rel"].clone());
                if let Some(v) = k.get("value") { o.insert("value".into(), v.clone()); }
                if let Some(v) = k.get("tolerance") { o.insert("tolerance".into(), v.clone()); }
                let kid = js_str(k.get("id"));
                obj_mut(&mut c, "constraints").insert(kid.clone(), Value::Object(o));
                changed.insert(format!("constraint:{kid}"));
            }
            "setSeed" => {
                let id = need_node(&c, op.get("node"))?;
                if !safe_int(op.get("seed")) { return err("invalid-seed", "seed must be an integer", at) }
                keep_state(&c["nodes"][&id], &id, "a new seed", at)?;
                c["nodes"][&id]["seed"] = op["seed"].clone();
                c["nodes"][&id]["state"] = Value::Null;
                changed.insert(format!("node:{id}"));
            }
            "connect" => {
                let e = op.get("edge").cloned().unwrap_or(Value::Null);
                if !id_ok(e.get("id")) { return err("invalid-id", format!("invalid edge id {}", js_str(e.get("id"))), at) }
                let eid = js_str(e.get("id"));
                if c["edges"].get(&eid).is_some_and(|x| !x.is_null()) { return err("duplicate-edge", format!("edge {eid} exists"), at) }
                let a = need_node(&c, e.pointer("/from/node"))?;
                let b = need_node(&c, e.pointer("/to/node"))?;
                let (ma, mb) = (manifest_of(&c, &a)?, manifest_of(&c, &b)?);
                let (fp, tp) = (js_str(e.pointer("/from/port")), js_str(e.pointer("/to/port")));
                let (pa, pb) = (port_spec(&ma, &fp, "out"), port_spec(&mb, &tp, "in"));
                let (Some(pa), Some(pb)) = (pa, pb) else { return err("unknown-port", format!("unknown port {}", if pa.is_none() { &fp } else { &tp }), at) };
                if let Some((code, msg)) = port_error(pa, pb) { return err(&code, msg, at) }
                if let Some(d) = e.get("delay") {
                    let max_d = js_round(domain_rate(&c["clock"], pa["time_domain"].as_str().unwrap_or("")) * 60.0);
                    if !safe_int(Some(d)) || d.as_f64().unwrap() < 1.0 || d.as_f64().unwrap() > max_d { return err("invalid-delay", format!("delay must be an integer 1..{} samples", crate::es_number(max_d)), at) }
                    if pa["type"] != "signal" || pa["time_domain"] == "static" { return err("invalid-delay", "only timed signal edges can be delayed", at) }
                }
                if c["edges"].as_object().is_some_and(|es| es.values().any(|x| x["to"]["node"].as_str() == Some(&b) && x["to"]["port"].as_str() == Some(&tp))) {
                    return err("input-occupied", format!("input {b}.{tp} already connected (explicit merge node required)"), at);
                }
                obj_mut(&mut c, "edges").insert(eid.clone(), e.clone());
                if has_cycle(&c) { return err("cycle", "connection would create a zero-delay cycle", at) }
                changed.insert(format!("edge:{eid}"));
                changed.insert(format!("input:{b}.{tp}"));
            }
            "disconnect" => {
                let eid = js_str(op.get("id"));
                let Some(e) = c["edges"].get(&eid).filter(|x| truthy(Some(x))).cloned() else { return err("unknown-edge", format!("no edge {eid}"), at) };
                obj_mut(&mut c, "edges").shift_remove(&eid);
                changed.insert(format!("edge:{eid}"));
                changed.insert(format!("input:{}.{}", js_str(e.pointer("/to/node")), js_str(e.pointer("/to/port"))));
            }
            "captureState" => {
                let id = need_node(&c, op.get("node"))?;
                let m = manifest_of(&c, &id)?;
                if !m["lifecycle"]["supports"].as_array().is_some_and(|a| a.iter().any(|x| x == "restore")) { return err("stateless", format!("{} cannot restore state", js_str(m.pointer("/module/id"))), at) }
                let st = op.get("state").cloned().unwrap_or(Value::Null);
                if !strict_eq(st.get("module"), c["nodes"][&id].get("module")) { return err("state-module", "state belongs to another module version", at) }
                if !finite(st.get("at_s")) || st["at_s"].as_f64().unwrap() < 0.0 { return err("invalid-state", "bad capture time", at) }
                let canon = crate::canonical_value(&st["value"]);
                if utf16_len(&canon) > 1_000_000 { return err("state-too-large", "captured state over 1 MB", at) }
                if !human && c["nodes"][&id]["protected"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(STATE_KEY))) { return err("protected", format!("the captured state of {id} is protected: only a human captures it"), at) }
                c["nodes"][&id]["state"] = st;
                changed.insert(format!("node:{id}"));
            }
            "clearState" => {
                let id = need_node(&c, op.get("node"))?;
                if !human { keep_state(&c["nodes"][&id], &id, "clearing it", at)? }
                c["nodes"][&id]["state"] = Value::Null;
                changed.insert(format!("node:{}", js_str(op.get("node"))));
            }
            "replaceModule" => {
                let id = need_node(&c, op.get("node"))?;
                let to = js_str(op.get("to"));
                if !c["modules"].get(&to).is_some_and(|m| !m.is_null()) { return err("module-not-pinned", "target module not pinned", at) }
                let Some(e) = reg.get(&to) else { return err("unknown-module", "target module not in registry", at) };
                let m = &e.manifest;
                let np = resolve_params(m, op.get("params").unwrap_or(&Value::Null)).or_else(|(_, msg)| err("param-invalid", msg, at))?;
                let has = |k: &str| c["nodes"][&id].get(k).and_then(|o| o.as_object()).is_some_and(|o| !o.is_empty());
                if !human && (has("overrides") || has("regions")) { return err("protected", format!("node {id} carries a person's overrides or time ranges; only a human can replace its module"), at) }
                let prot: Vec<String> = c["nodes"][&id]["protected"].as_array().map(|a| a.iter().map(|x| js_str(Some(x))).collect()).unwrap_or_default();
                for p in &prot { if !human && (if p == STATE_KEY { !restores(m) } else { param_spec(m, p).is_none() || !strict_eq(np.get(p), c["nodes"][&id]["params"].get(p)) }) { return err("protected", format!("replacing the module would change protected {p}"), at) } }
                if !human { if let Some(ss) = c["surfaces"].as_object() { for (sid, sf) in ss { if sf["origin"] == "human" && sf["controls"].as_array().is_some_and(|cs| cs.iter().any(|ctl| control_nodes(ctl).contains(&id))) { return err("protected", format!("node {id} is on a person's surface {sid}; only a human can replace its module"), at) } } } }
                keep_state(&c["nodes"][&id], &id, "another module", at)?;
                {
                    let n = &mut c["nodes"][&id];
                    n["params"] = Value::Object(np);
                    n["module"] = json!(to);
                    n["state"] = Value::Null;
                    n["protected"] = json!(prot.iter().filter(|p| if p.as_str() == STATE_KEY { restores(m) } else { param_spec(m, p).is_some() }).collect::<Vec<_>>());
                }
                if let Some(es) = c["edges"].as_object() {
                    for (eid, e) in es {
                        let ok = if e["from"]["node"].as_str() == Some(&id) { port_spec(m, e["from"]["port"].as_str().unwrap_or(""), "out").is_some() }
                            else if e["to"]["node"].as_str() == Some(&id) { port_spec(m, e["to"]["port"].as_str().unwrap_or(""), "in").is_some() } else { true };
                        if !ok { return err("port-removed", format!("edge {eid} uses a port the new version removed; disconnect it first"), at) }
                    }
                }
                changed.insert(format!("node:{id}"));
            }
            "setDomain" => {
                let id = need_node(&c, op.get("node"))?;
                let module = js_str(c["nodes"][&id].get("module"));
                if !matches!(op["domain"].as_str(), Some("control" | "audio")) || !reg.get(&module).is_some_and(|e| caps_has(&e.manifest, POLYMORPHIC)) { return err("invalid-domain", "node is not domain-polymorphic", at) }
                keep_state(&c["nodes"][&id], &id, "another domain", at)?;
                c["nodes"][&id]["domain"] = op["domain"].clone();
                c["nodes"][&id]["state"] = Value::Null;
                changed.insert(format!("node:{id}"));
            }
            "setClock" => {
                let (r, d) = (num(op.get("rate_hz")).unwrap_or(f64::NAN), num(op.get("duration_s")).unwrap_or(f64::NAN));
                if !(r > 0.0 && r <= 48000.0) || !(d > 0.0 && d <= 3600.0) { return err("invalid-clock", "clock out of range", at) }
                if r * d > 2_000_000.0 { return err("invalid-clock", "render longer than 2M control samples", at) }
                let pick = |k: &str| op.get(k).filter(|x| !x.is_null()).or_else(|| c["clock"].get(k).filter(|x| !x.is_null())).cloned();
                let (ah, fh) = (pick("audio_hz"), pick("frame_hz"));
                if let Some(a) = &ah { if !is_int(Some(a)) || a.as_f64().unwrap() < 8000.0 || a.as_f64().unwrap() > 192000.0 { return err("invalid-clock", "audio_hz must be an integer 8000..192000", at) } }
                if let Some(f) = &fh { if !(num(Some(f)).is_some_and(|x| x > 0.0 && x <= 1000.0)) { return err("invalid-clock", "frame_hz out of range", at) } }
                if num(ah.as_ref()).unwrap_or(48000.0) * d > 60_000_000.0 { return err("invalid-clock", "audio render longer than 60M samples", at) }
                if let Some(ns) = c["nodes"].as_object() { for (nid, n) in ns { keep_state(n, nid, "another clock", at)? } }
                let mut ck = Map::new();
                ck.insert("rate_hz".into(), op["rate_hz"].clone()); ck.insert("duration_s".into(), op["duration_s"].clone());
                if let Some(a) = ah { ck.insert("audio_hz".into(), a); }
                if let Some(f) = fh { ck.insert("frame_hz".into(), f); }
                c["clock"] = Value::Object(ck);
                if let Some(ns) = c["nodes"].as_object_mut() { for n in ns.values_mut() { n["state"] = Value::Null } }
                changed.insert("clock".into());
            }
            "setTitle" => {
                if !op["title"].as_str().is_some_and(|t| utf16_len(t) <= 200) { return err("invalid-title", "bad title", at) }
                c["title"] = op["title"].clone();
                changed.insert("title".into());
            }
            "putSurface" => {
                let s = op.get("surface").cloned().unwrap_or(Value::Null);
                if !id_ok(s.get("id")) { return err("invalid-id", "invalid surface id", at) }
                if let Some(ctls) = s["controls"].as_array() { for ctl in ctls { check_control(&c, ctl, reg, at)?; } }
                let sid = js_str(s.get("id"));
                // a person's surface is theirs; an agent's surface carries the agent's origin, whatever it claims
                if !human && c["surfaces"].get(&sid).is_some_and(|x| x["origin"] == "human") { return err("protected", format!("surface {sid} is a person's; only a human can change it"), at) }
                let mut s2 = s.clone();
                let o = s.get("origin");
                s2["origin"] = if human && truthy(o) { o.unwrap().clone() } else { json!(origin) };
                obj_mut(&mut c, "surfaces").insert(sid.clone(), s2);
                changed.insert(format!("surface:{sid}"));
            }
            "removeSurface" => {
                let sid = js_str(op.get("id"));
                if !c["surfaces"].get(&sid).is_some_and(|x| !x.is_null()) { return err("unknown-surface", format!("no surface {sid}"), at) }
                if !human && c["surfaces"][&sid]["origin"] == "human" { return err("protected", format!("surface {sid} is a person's; only a human can remove it"), at) }
                obj_mut(&mut c, "surfaces").shift_remove(&sid);
                changed.insert(format!("surface:{sid}"));
            }
            _ => return err("unknown-op", format!("unknown op {}", js_str(op.get("op"))), at),
        }
    }
    // Constraint Pin: a command by anyone but a human may not break a relation that held before it
    if !human {
        if let Some(ks) = content.get("constraints").and_then(|k| k.as_object()) {
            for k in ks.values() {
                if constraint_holds(content, k, reg) && !constraint_holds(&c, k, reg) {
                    return Err(OpError { code: "constraint".into(), message: format!("breaks the pinned relation {} ({}.{} {}{} {}.{}); only a human can change it",
                        js_str(k.get("id")), js_str(k.pointer("/a/node")), js_str(k.pointer("/a/param")), js_str(k.get("rel")),
                        k.get("value").map(|v| format!(" {}", js_str(Some(v)))).unwrap_or_default(), js_str(k.pointer("/b/node")), js_str(k.pointer("/b/param"))), at: Some(js_str(k.get("id"))) });
                }
            }
        }
    }
    Ok((c, changed))
}

/// every parameter or port a control binds (macro and plane bind many)
fn control_binds(ctl: &Value) -> Vec<&Value> {
    match ctl["kind"].as_str().unwrap_or("") {
        "xy" => vec![&ctl["x"], &ctl["y"]],
        "macro" => ctl["bind"].as_array().map(|a| a.iter().collect()).unwrap_or_default(),
        "plane" => {
            let mut v = vec![&ctl["width"], &ctl["depth"]];
            if let Some(ps) = ctl["points"].as_array() { for q in ps { v.push(&q["x"]); v.push(&q["y"]); } }
            v
        }
        _ => vec![&ctl["bind"]],
    }
}

fn control_nodes(ctl: &Value) -> Vec<String> {
    control_binds(ctl).into_iter().map(|b| js_str(b.get("node"))).collect()
}

fn check_control(c: &Value, ctl: &Value, reg: &Registry, at: &str) -> Result<(), OpError> {
    let kind = js_str(ctl.get("kind"));
    if !["slider", "knob", "toggle", "select", "xy", "scope", "macro", "plane"].contains(&kind.as_str()) { return err("surface-catalog", format!("control kind {kind} is not in the catalog"), at) }
    let binds = control_binds(ctl);
    if (kind == "macro" || kind == "plane") && (binds.is_empty() || binds.len() > 32) { return err("surface-binding", format!("{kind} needs 1..32 bindings"), at) }
    if kind == "macro" && !binds.iter().all(|b| b.get("from").and_then(|v| v.as_f64()).is_some_and(f64::is_finite) && b.get("to").and_then(|v| v.as_f64()).is_some_and(f64::is_finite)) {
        return err("surface-binding", "a macro binding needs finite from and to", at)
    }
    for b in binds {
        if !b.get("node").is_some_and(|v| v.is_string()) { return err("surface-binding", "control binding without a node", at) }
        let nid = js_str(b.get("node"));
        let Some(n) = c["nodes"].get(&nid).filter(|n| n.is_object()) else { return err("surface-binding", format!("control binds unknown node {nid}"), at) };
        let m = &reg[&js_str(n.get("module"))].manifest;
        if b.get("param").is_some() {
            let pid = js_str(b.get("param"));
            let Some(p) = param_spec(m, &pid) else { return err("surface-binding", format!("control binds unknown parameter {pid}"), at) };
            let want: &[&str] = if kind == "toggle" { &["boolean"] } else if kind == "select" { &["enum"] } else { &["number", "integer"] };
            if !want.contains(&p["type"].as_str().unwrap_or("")) { return err("surface-binding", format!("{kind} cannot edit a {} parameter", js_str(p.get("type"))), at) }
        } else if port_spec(m, &js_str(b.get("port")), "out").is_none() {
            return err("surface-binding", format!("scope binds unknown output {}", js_str(b.get("port"))), at);
        }
    }
    Ok(())
}

/// A zero-delay cycle (delayed edges break cycles).
pub fn has_cycle(c: &Value) -> bool {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    if let Some(es) = c["edges"].as_object() {
        for e in es.values() {
            let delayed = truthy(e.get("delay"));
            if !delayed { out.entry(js_str(e.pointer("/from/node"))).or_default().push(js_str(e.pointer("/to/node"))) }
        }
    }
    let mut state: HashMap<String, u8> = HashMap::new();
    fn visit(n: &str, out: &HashMap<String, Vec<String>>, state: &mut HashMap<String, u8>) -> bool {
        match state.get(n) { Some(1) => return true, Some(2) => return false, _ => {} }
        state.insert(n.to_string(), 1);
        for m in out.get(n).map(|v| v.as_slice()).unwrap_or(&[]) { if visit(m, out, state) { return true } }
        state.insert(n.to_string(), 2);
        false
    }
    c["nodes"].as_object().is_some_and(|ns| ns.keys().any(|k| visit(k, &out, &mut state)))
}

/// Does the relation hold on the values the nodes run with? (a missing node or parameter: no)
pub fn constraint_holds(c: &Value, k: &Value, reg: &Registry) -> bool {
    let val = |side: Option<&Value>| -> f64 {
        let side = side.unwrap_or(&Value::Null);
        let n = &c["nodes"][js_str(side.get("node"))];
        let Some(e) = n.get("module").and_then(|h| reg.get(&js_str(Some(h)))) else { return f64::NAN };
        match node_params(&effective_manifest(&e.manifest, n), n) { Ok(p) => p.get(&js_str(side.get("param"))).and_then(|v| v.as_f64()).unwrap_or(f64::NAN), Err(_) => f64::NAN }
    };
    let (a, b) = (val(k.get("a")), val(k.get("b")));
    let tol = num(k.get("tolerance")).unwrap_or_else(|| 1e-9 * 1f64.max(a.abs()).max(b.abs()));
    if !a.is_finite() || !b.is_finite() { return false }
    let v = num(k.get("value")).unwrap_or(f64::NAN);
    match k["rel"].as_str() { Some("order") => a <= b + tol, Some("ratio") => (b - a * v).abs() <= tol, _ => (b - (a + v)).abs() <= tol }
}

/// The work's hash: SHA-256 of its canonical JSON (= contentHash).
pub fn content_hash(c: &Value) -> String { crate::sha256_hex(crate::canonical_value(c).as_bytes()) }

/// One finding of [`validate`].
#[derive(Debug, Clone, PartialEq)]
pub struct Issue { pub code: String, pub message: String, pub at: Option<String> }

/// Whole-document validation (= validate in document.ts): errors and warnings, in the same order.
pub fn validate(c: &Value, reg: &Registry) -> (Vec<Issue>, Vec<Issue>) {
    let (mut errors, mut warnings) = (vec![], vec![]);
    let issue = |code: &str, message: String, at: Option<String>| Issue { code: code.into(), message, at };
    if let Some(ks) = c.get("constraints").and_then(|k| k.as_object()) {
        for k in ks.values() {
            if !constraint_holds(c, k, reg) {
                warnings.push(issue("constraint-broken", format!("pinned relation {} does not hold now ({}.{} {}{} {}.{})", js_str(k.get("id")), js_str(k.pointer("/a/node")), js_str(k.pointer("/a/param")), js_str(k.get("rel")),
                    k.get("value").map(|v| format!(" {}", js_str(Some(v)))).unwrap_or_default(), js_str(k.pointer("/b/node")), js_str(k.pointer("/b/param"))), Some(js_str(k.get("id")))));
            }
        }
    }
    if c["schema"] != "renat.work/0.1" { errors.push(issue("schema", format!("unsupported work schema {}", js_str(c.get("schema"))), None)) }
    if let Some(ns) = c["nodes"].as_object() {
        for n in ns.values() {
            let (id, h) = (js_str(n.get("id")), js_str(n.get("module")));
            if !c["modules"].get(&h).is_some_and(|m| truthy(Some(m))) { errors.push(issue("module-not-pinned", format!("node {id} uses unpinned module"), Some(id.clone()))) }
            let Some(e) = reg.get(&h) else {
                let short: String = h.encode_utf16().take(12).collect::<Vec<_>>().iter().map(|u| char::from_u32(*u as u32).unwrap_or('?')).collect();
                errors.push(issue("module-missing", format!("node {id}: module {short} missing from registry"), Some(id))); continue
            };
            if let Err((_, m)) = resolve_params(&e.manifest, &n["params"]) { errors.push(issue("param-invalid", format!("{id}: {m}"), Some(id))) }
        }
    }
    if let Some(es) = c["edges"].as_object() {
        for e in es.values() {
            let eid = js_str(e.get("id"));
            let side = |k: &str| -> Option<std::borrow::Cow<'_, Value>> { let n = c["nodes"].get(js_str(e.pointer(&format!("/{k}/node"))))?; let en = reg.get(&js_str(n.get("module")))?; Some(effective_manifest(&en.manifest, n)) };
            let (Some(ma), Some(mb)) = (side("from"), side("to")) else { errors.push(issue("edge-dangling", format!("edge {eid} endpoint missing"), Some(eid))); continue };
            let (pa, pb) = (port_spec(&ma, &js_str(e.pointer("/from/port")), "out"), port_spec(&mb, &js_str(e.pointer("/to/port")), "in"));
            let (Some(pa), Some(pb)) = (pa, pb) else { errors.push(issue("unknown-port", format!("edge {eid} port missing"), Some(eid))); continue };
            let (es2, ws2) = port_issues(pa, pb);
            errors.extend(es2.into_iter().map(|(code, message)| issue(&code, message, Some(eid.clone()))));
            warnings.extend(ws2.into_iter().map(|(code, message)| issue(&code, message, Some(eid.clone()))));
        }
    }
    if has_cycle(c) { errors.push(issue("cycle", "zero-delay cycle".into(), None)) }
    (errors, warnings)
}

/// portCompatibility: all errors and warnings.
fn port_issues(from: &Value, to: &Value) -> (Vec<(String, String)>, Vec<(String, String)>) {
    let mut warnings = vec![];
    let mut errors: Vec<(String, String)> = vec![];
    if from["direction"] != "out" || to["direction"] != "in" { errors.push(("port-direction".into(), "connections run from an output to an input".into())) }
    if from["type"] != to["type"] { errors.push(("port-type".into(), format!("type {} cannot feed {}; insert an explicit converter", js_str(from.get("type")), js_str(to.get("type"))))) }
    if from["time_domain"] != to["time_domain"] && from["time_domain"] != "static" && !(to["time_domain"] == "static" && to["buffering"] == "whole") {
        errors.push(("time-domain".into(), format!("time domain {} cannot feed {} without an explicit resampler", js_str(from.get("time_domain")), js_str(to.get("time_domain")))))
    }
    let (fu, tu) = (from.get("unit").and_then(|u| u.as_str()), to.get("unit").and_then(|u| u.as_str()));
    match (fu, tu) {
        (Some(fu), Some(tu)) if fu == tu => {}
        (Some(fu), Some(tu)) => match (unit(fu), unit(tu)) {
            (Some((da, fa)), Some((db, fb))) => {
                if da != db {
                    if da == "none" || db == "none" {
                        let (which, other) = if da == "none" { ("output", tu) } else { ("input", fu) };
                        warnings.push(("unit-assumed".into(), format!("dimensionless {which} connected to {other}: value passes unchanged")))
                    } else { errors.push(("unit-mismatch".into(), format!("unit {fu} ({da}) cannot feed {tu} ({db})"))) }
                } else { errors.push(("unit-convert-required".into(), format!("unit {fu} → {tu} needs an explicit ×{} conversion node", to_precision6(fa / fb)))) }
            }
            _ => warnings.push(("unit-unknown".into(), format!("unit relation {fu} → {tu} unknown: value passes unchanged"))),
        },
        _ => warnings.push(("unit-unknown".into(), format!("unit relation {} → {} unknown: value passes unchanged", js_str(from.get("unit")), js_str(to.get("unit"))))),
    }
    (errors, warnings)
}
