//! diffOps (src/core/diff.ts): the typed commands that turn one work into another, ordered so that a
//! person can apply them in sequence (pins, removals, additions, per-node changes with protection lifted
//! around protected value changes, connections, the rest, unpins last).

use crate::document::js_str;
use serde_json::{json, Map, Value};

fn canon(v: &Value) -> String { crate::canonical_value(v) }
fn same(a: &Value, b: &Value) -> bool { canon(a) == canon(b) }
fn obj(v: &Value) -> Map<String, Value> { v.as_object().cloned().unwrap_or_default() }
fn truthy(v: Option<&Value>) -> bool {
    match v { None | Some(Value::Null) => false, Some(Value::Bool(b)) => *b, Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0), Some(Value::String(s)) => !s.is_empty(), _ => true }
}
/// a value present and not undefined (Object.keys / `?? null` semantics on JSON)
fn or_null(v: Option<&Value>) -> Value { v.cloned().unwrap_or(Value::Null) }

pub fn diff_ops(from: &Value, to: &Value) -> Vec<Value> {
    let mut ops = vec![];
    let (fm, tm) = (obj(&from["modules"]), obj(&to["modules"]));
    for (h, pin) in &tm { if !truthy(fm.get(h)) { ops.push(json!({ "op": "pinModule", "pin": pin })) } }
    let (fe, te) = (obj(&from["edges"]), obj(&to["edges"]));
    for (id, e) in &fe { if !truthy(te.get(id)) || !same(e, &te[id]) { ops.push(json!({ "op": "disconnect", "id": id })) } }
    let (fnodes, tnodes) = (obj(&from["nodes"]), obj(&to["nodes"]));
    for id in fnodes.keys() { if !truthy(tnodes.get(id)) { ops.push(json!({ "op": "removeNode", "id": id })) } }
    // a protected captured state that anything below may drop: lift its protection first (the node's last op
    // puts the protection the target has), then the clock before the nodes
    let clock = !same(&or_null(from.get("clock")), &or_null(to.get("clock")));
    let mut lifted: Map<String, Value> = Map::new();
    for (id, f) in &fnodes {
        let Some(n) = tnodes.get(id).filter(|n| truthy(Some(n))) else { continue };
        let fprot = f["protected"].as_array().cloned().unwrap_or_default();
        if !truthy(f.get("state")) || !fprot.iter().any(|p| p.as_str() == Some(crate::document::STATE_KEY)) { continue }
        let dom = |x: &Value| or_null(x.get("domain"));
        if clock || f["module"] != n["module"] || !crate::document::strict_eq_pub(f.get("seed"), n.get("seed")) || !crate::document::strict_eq_pub(Some(&dom(n)), Some(&dom(f)))
            || !same(&or_null(f.get("params")), &or_null(n.get("params"))) || !same(&or_null(f.get("state")), &or_null(n.get("state"))) {
            let prot: Vec<Value> = fprot.into_iter().filter(|p| p.as_str() != Some(crate::document::STATE_KEY)).collect();
            ops.push(json!({ "op": "setProtected", "node": id, "params": prot }));
            lifted.insert(id.clone(), json!(prot));
        }
    }
    if clock { let mut o = Map::new(); o.insert("op".into(), json!("setClock")); for (k, v) in obj(&to["clock"]) { o.insert(k, v); } ops.push(Value::Object(o)) }
    for (id, n) in &tnodes {
        // a new node starts without state (addNode drops one): capture it after
        let Some(f) = fnodes.get(id).filter(|f| truthy(Some(f))) else { ops.push(json!({ "op": "addNode", "node": n })); if truthy(n.get("state")) { ops.push(json!({ "op": "captureState", "node": id, "state": n["state"] })) } continue };
        let mut prot: Vec<Value> = lifted.get(id).and_then(|p| p.as_array()).cloned().unwrap_or_else(|| f["protected"].as_array().cloned().unwrap_or_default());
        let mut state = if clock { Value::Null } else { or_null(f.get("state")) };
        // a new seed or a rebuild-class value clears the state too: after either, say the target's state outright
        let mut unsure = false;
        let (fp, np) = (obj(&f["params"]), obj(&n["params"]));
        let dropped = fp.keys().any(|k| !np.contains_key(k));
        if f["module"] != n["module"] || dropped {
            ops.push(json!({ "op": "replaceModule", "node": id, "to": n["module"], "params": n["params"] }));
            state = Value::Null;
        } else {
            let changed: Vec<&String> = np.keys().filter(|k| !same(&or_null(fp.get(*k)), &np[*k])).collect();
            if changed.iter().any(|k| prot.iter().any(|p| p.as_str() == Some(k.as_str()))) {
                prot.retain(|p| !changed.iter().any(|k| p.as_str() == Some(k.as_str())));
                ops.push(json!({ "op": "setProtected", "node": id, "params": prot }));
            }
            if !changed.is_empty() { unsure = true }
            for k in changed { ops.push(json!({ "op": "setParam", "node": id, "param": k, "value": np[k] })) }
        }
        let label_diff = f["label"] != n["label"];
        let at_diff = !same(&or_null(f.get("at")), &or_null(n.get("at")));
        if label_diff || at_diff {
            let mut o = Map::new();
            o.insert("op".into(), json!("setNodeMeta")); o.insert("node".into(), json!(id));
            if label_diff { o.insert("label".into(), n["label"].clone()); }
            if at_diff { o.insert("at".into(), n["at"].clone()); }
            ops.push(Value::Object(o));
        }
        if !crate::document::strict_eq_pub(f.get("seed"), n.get("seed")) { ops.push(json!({ "op": "setSeed", "node": id, "seed": n["seed"] })); unsure = true }
        if truthy(n.get("domain")) && !crate::document::strict_eq_pub(Some(&or_null(f.get("domain"))), n.get("domain")) { ops.push(json!({ "op": "setDomain", "node": id, "domain": n["domain"] })); state = Value::Null; }
        if (unsure && (truthy(Some(&state)) || truthy(n.get("state")))) || !same(&state, &or_null(n.get("state"))) { ops.push(if truthy(n.get("state")) { json!({ "op": "captureState", "node": id, "state": n["state"] }) } else { json!({ "op": "clearState", "node": id }) }) }
        let sorted = |v: &[Value]| { let mut s: Vec<String> = v.iter().map(|x| js_str(Some(x))).collect(); s.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16())); s };
        let nprot = n["protected"].as_array().cloned().unwrap_or_default();
        if sorted(&prot) != sorted(&nprot) { ops.push(json!({ "op": "setProtected", "node": id, "params": nprot })) }
        if truthy(f.get("pinned")) != truthy(n.get("pinned")) { ops.push(json!({ "op": "setPinned", "node": id, "pinned": truthy(n.get("pinned")) })) }
        for field in ["regions", "overrides"] {
            let (a, b) = (obj(&or_null(f.get(field))), obj(&or_null(n.get(field))));
            let mut keys: Vec<String> = a.keys().cloned().collect();
            for k in b.keys() { if !keys.contains(k) { keys.push(k.clone()) } }
            for k in keys {
                if field == "regions" {
                    let (x, y) = (a.get(&k).cloned().unwrap_or(json!([])), b.get(&k).cloned().unwrap_or(json!([])));
                    if !same(&x, &y) { ops.push(json!({ "op": "setRegions", "node": id, "param": k, "regions": y })) }
                } else {
                    let (x, y) = (or_null(a.get(&k)), or_null(b.get(&k)));
                    if same(&x, &y) { continue }
                    if truthy(Some(&y)) {
                        let mut o = Map::new();
                        o.insert("op".into(), json!("setOverride")); o.insert("node".into(), json!(id)); o.insert("param".into(), json!(k));
                        for (kk, vv) in obj(&y) { o.insert(kk, vv); }
                        ops.push(Value::Object(o));
                    } else { ops.push(json!({ "op": "clearOverride", "node": id, "param": k })) }
                }
            }
        }
    }
    for (id, e) in &te { if !truthy(fe.get(id)) || !same(&fe[id], e) { ops.push(json!({ "op": "connect", "edge": e })) } }
    if from["title"] != to["title"] { ops.push(json!({ "op": "setTitle", "title": to["title"] })) }
    let (fs, ts) = (obj(&from["surfaces"]), obj(&to["surfaces"]));
    for (id, s) in &ts { if !truthy(fs.get(id)) || !same(&fs[id], s) { ops.push(json!({ "op": "putSurface", "surface": s })) } }
    for id in fs.keys() { if !truthy(ts.get(id)) { ops.push(json!({ "op": "removeSurface", "id": id })) } }
    let (fk, tk) = (obj(&or_null(from.get("constraints"))), obj(&or_null(to.get("constraints"))));
    for (id, k) in &tk { if !same(&or_null(fk.get(id)), k) { ops.push(json!({ "op": "putConstraint", "constraint": k })) } }
    for id in fk.keys() { if !truthy(tk.get(id)) { ops.push(json!({ "op": "removeConstraint", "id": id })) } }
    for h in fm.keys() { if !truthy(tm.get(h)) { ops.push(json!({ "op": "unpinModule", "hash": h })) } }
    ops
}

/// A snapshot as a patch on another, at entity granularity, for a client that holds `from` already:
/// `{ top: { key: value } , maps: { key: { set: { id: value }, del: [id] } } }`. A top-level object present in
/// both is sent as a map patch only when applying it (delete, update in place, append new keys in order)
/// gives the same key order as `to`; otherwise it is sent whole in `top`. No semantics: a structural copy.
pub fn patch(from: &Value, to: &Value) -> Value {
    let (Some(a), Some(b)) = (from.as_object(), to.as_object()) else { return json!({ "whole": to }) };
    let mut top = Map::new();
    let mut maps = Map::new();
    // top-level key order: as `to` only when no top-level key is added or removed (the usual case); else whole
    if !a.keys().eq(b.keys()) { return json!({ "whole": to }) }
    for (k, v) in b {
        match (a.get(k), v) {
            (Some(Value::Object(x)), Value::Object(y)) => {
                // same order after: the kept keys in their old order, then the new ones
                let kept: Vec<&String> = x.keys().filter(|id| y.contains_key(*id)).collect();
                let new_keys: Vec<&String> = y.keys().filter(|id| !x.contains_key(*id)).collect();
                let order_ok = kept.iter().copied().chain(new_keys.iter().copied()).eq(y.keys());
                if !order_ok { top.insert(k.clone(), v.clone()); continue }
                let mut set = Map::new();
                for (id, val) in y { if x.get(id) != Some(val) { set.insert(id.clone(), val.clone()); } }
                let del: Vec<Value> = x.keys().filter(|id| !y.contains_key(*id)).map(|id| json!(id)).collect();
                if !set.is_empty() || !del.is_empty() { maps.insert(k.clone(), json!({ "set": set, "del": del })); }
            }
            (Some(x), y) if x == y => {}
            _ => { top.insert(k.clone(), v.clone()); }
        }
    }
    json!({ "top": top, "maps": maps })
}
