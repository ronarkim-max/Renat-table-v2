//! A sealed module directory, verified without Python (as `verifyStored` in src/core/registry.ts): the
//! manifest parses strictly and has its shape, every source file has its sha256, the manifest hash (JCS of
//! the manifest without `module.hash` and `evidence`) is the sealed one, and nothing else sits beside them
//! (a planted `__pycache__/*.pyc` would be run by Python). Same checks, same order, same answers.

use crate::document::{check_param, js_str};
use crate::{canonical_value, parse_strict, sha256_hex};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// (code, message) as ContractError
pub type Refusal = (String, String);
fn no(code: &str, message: impl Into<String>) -> Refusal { (code.into(), message.into()) }

/// The manifest's shape (as `checkManifestShape` in src/core/contract.ts).
pub fn check_shape(man: &Value) -> Result<(), Refusal> {
    let id_ok = man.pointer("/module/id").is_some_and(|v| match v { Value::String(s) => !s.is_empty(), Value::Null | Value::Bool(false) => false, Value::Number(n) => n.as_f64() != Some(0.0), _ => true });
    let hash_ok = man.pointer("/module/hash").and_then(|v| v.as_str()).is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
    if !id_ok || !hash_ok { return Err(no("manifest", "manifest without module id/hash")) }
    let mut seen = HashSet::new();
    for p in man["ports"].as_array().into_iter().flatten() {
        let k = format!("{}:{}", js_str(p.get("id")), js_str(p.get("direction")));
        if !seen.insert(k.clone()) { return Err(no("manifest", format!("duplicate port {k}"))) }
    }
    let mut pids = HashSet::new();
    for p in man["parameters"].as_array().into_iter().flatten() {
        let id = js_str(p.get("id"));
        if !pids.insert(id.clone()) { return Err(no("manifest", format!("duplicate parameter {id}"))) }
        if let Some(e) = check_param(p, p.get("default")) { return Err(no("manifest", format!("default invalid: {e}"))) }
    }
    if !man.pointer("/lifecycle/supports").and_then(|v| v.as_array()).is_some_and(|a| a.iter().any(|x| x == "init")) { return Err(no("manifest", "lifecycle must support init")) }
    Ok(())
}

/// The manifest's own hash: JCS of it without `module.hash` and `evidence`.
pub fn manifest_hash(man: &Value) -> String {
    let mut m = man.clone();
    if let Some(o) = m.get_mut("module").and_then(|x| x.as_object_mut()) { o.shift_remove("hash"); }
    if let Some(o) = m.as_object_mut() { o.shift_remove("evidence"); }
    sha256_hex(canonical_value(&m).as_bytes())
}

/// `resolve(dir, path)` stays inside `dir` (lexically, as Node's path.resolve)
fn inside(root: &Path, rel: &str) -> Option<PathBuf> {
    let mut out = root.to_path_buf();
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() { out = PathBuf::new() }
    for c in rel_path.components() {
        match c { Component::ParentDir => { if !out.pop() { return None } } Component::Normal(x) => out.push(x), Component::RootDir => out.push("/"), _ => {} }
    }
    if out.starts_with(root) && out != root { Some(out) } else { None }
}

pub fn verify_stored(dir: &Path) -> Result<Value, Refusal> {
    let text = fs::read_to_string(dir.join("module.json")).map_err(|e| no("manifest", format!("ENOENT: {e}")))?;
    if let Err(e) = parse_strict(&text) { return Err(no("manifest", format!("{} at {}", e.message, e.at))) }
    let man: Value = serde_json::from_str(&text).map_err(|e| no("manifest", e.to_string()))?;
    check_shape(&man)?;
    let root = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let files: Vec<String> = man.pointer("/source/files").and_then(|v| v.as_array()).map(|a| a.iter().map(|f| js_str(f.get("path"))).collect()).unwrap_or_default();
    for f in man.pointer("/source/files").and_then(|v| v.as_array()).into_iter().flatten() {
        let rel = js_str(f.get("path"));
        let Some(p) = inside(&root, &rel) else { return Err(no("manifest", format!("source path escapes module dir: {rel}"))) };
        let ok = fs::read(&p).ok().is_some_and(|b| Some(sha256_hex(&b).as_str()) == f.get("sha256").and_then(|x| x.as_str()));
        if !ok { return Err(no("hash", format!("source file hash mismatch: {rel}"))) }
    }
    if man.pointer("/module/hash").and_then(|v| v.as_str()) != Some(manifest_hash(&man).as_str()) { return Err(no("hash", "module.hash mismatch (manifest changed after sealing)")) }
    let mut allowed: HashSet<String> = ["module.json".to_string(), "fixture.json".to_string()].into_iter().collect();
    allowed.extend(files);
    fn walk(dir: &Path, rel: &str, allowed: &HashSet<String>) -> Result<(), Refusal> {
        let mut ents: Vec<_> = fs::read_dir(dir.join(rel)).map_err(|e| no("unlisted", e.to_string()))?.filter_map(|e| e.ok()).collect();
        ents.sort_by_key(|e| e.file_name());
        for e in ents {
            let name = e.file_name().to_string_lossy().to_string();
            let r = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) { walk(dir, &r, allowed)? } else if !allowed.contains(&r) { return Err(no("unlisted", format!("unlisted file in module dir: {r}"))) }
        }
        Ok(())
    }
    walk(dir, "", &allowed)?;
    Ok(man)
}
