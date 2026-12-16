//! The work store in Rust (= WorkStore in src/core/store.ts), same files, same rules:
//!
//!   <work>/snapshots/<sha256>.json   immutable content snapshots (verified by hash on every load)
//!   <work>/journal.jsonl             append-only, fsync'd: init / commit / undo / redo
//!   <work>/work.json                 head pointer (atomic rename); the journal wins
//!   <work>/pending.jsonl             conflict-pending candidates and their resolution
//!   <work>/versions.jsonl            saved versions
//!
//! A torn last journal line (never acknowledged) is cut; a complete last record whose newline was never
//! written gets one. Undo is a new revision whose content is an earlier snapshot. An agent's command that
//! conflicts with the work is kept as a candidate, never applied and never dropped; only a person adopts
//! or rejects it. An agent undoes or redoes only its own step, and never over a person's move.
//! A store written by either implementation opens in the other (`test/rust-store.test.ts`).
//!
//! The caller admits modules and passes the registry.

use crate::document::{apply_ops, content_hash, validate, Registry};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
struct Step { from: String, to: String, label: String, origin: String, coalesce_key: Option<String>, last_seq: i64, first_seq: i64, moved: Option<String> }

pub struct Store {
    pub dir: PathBuf,
    pub registry: Registry,
    journal: Vec<Value>,
    undo: Vec<Step>,
    redo: Vec<Step>,
    by_command: HashMap<String, Value>,
    pending: Vec<Value>,
    pending_by_command: HashMap<String, usize>,
    pending_by_payload: HashMap<String, usize>,
    versions: Vec<Value>,
    cache: HashMap<String, std::rc::Rc<Value>>,
    head: Value,
    pub recovered: Value,
    /// delta steps by the hash they lead to (store.ts JournalEntry.delta: the middle of a continuous change)
    delta_of: HashMap<String, Value>,
    /// states of this session not yet written as snapshots
    unwritten: std::collections::HashSet<String>,
    run_steps: usize,
    in_run: bool,
    closed: bool,
}

/// A continuous change writes a full snapshot at least every this many steps (store.ts CHECKPOINT_STEPS).
pub const CHECKPOINT_STEPS: usize = 32;
const DELTA_MAX_BYTES: usize = 16384;

const CONFLICT_CODES: &[&str] = &["stale", "protected", "forbidden", "pinned", "constraint"];

fn sha_hex(s: &str) -> String { Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect() }
fn canon(v: &Value) -> String { crate::canonical_value(v) }
fn fail(code: &str, message: impl Into<String>, head: &Value) -> Value { json!({ "ok": false, "code": code, "message": message.into(), "head": head }) }

/// `new Date().toISOString()`
pub fn iso_now() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let (secs, ms) = (d.as_secs() as i64, d.subsec_millis());
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // civil from days (Howard Hinnant)
    let z = days + 719468; let era = z.div_euclid(146097); let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; let y = yoe + era * 400; let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153; let dd = doy - (153 * mp + 2) / 5 + 1; let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", if m <= 2 { y + 1 } else { y }, m, dd, rem / 3600, rem % 3600 / 60, rem % 60, ms)
}

fn fsync_dir(dir: &Path) { if let Ok(f) = File::open(dir) { let _ = f.sync_all(); } }

fn atomic_write(path: &Path, data: &str) -> std::io::Result<()> {
    let tmp = path.with_file_name(format!("{}.tmp-{}", path.file_name().unwrap().to_string_lossy(), std::process::id()));
    { let mut f = File::create(&tmp)?; f.write_all(data.as_bytes())?; f.sync_all()?; }
    fs::rename(&tmp, path)?;
    fsync_dir(path.parent().unwrap());
    Ok(())
}

/// Append one record; never join it to a previous line that lost its newline.
pub fn append_line(path: &Path, v: &Value) -> std::io::Result<()> {
    let mut f = OpenOptions::new().read(true).append(true).create(true).open(path)?;
    let size = f.metadata()?.len();
    let mut lead = "";
    if size > 0 { let mut b = [0u8; 1]; f.seek(SeekFrom::Start(size - 1))?; f.read_exact(&mut b)?; if b[0] != b'\n' { lead = "\n" } }
    f.write_all(format!("{lead}{}\n", serde_json::to_string(v).unwrap()).as_bytes())?;
    f.sync_all()?;
    if size == 0 { fsync_dir(path.parent().unwrap()) }
    Ok(())
}

/// readJsonl: records in order; a torn final line is cut off (the file is repaired), a complete final
/// record without its newline gets one. A bad line elsewhere is an error.
pub fn read_jsonl(path: &Path) -> Result<Vec<Value>, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    // A crash can cut through a UTF-8 character on the unfinished line.
    let raw = match std::str::from_utf8(&bytes) {
        Ok(s) => s,
        Err(e) if e.error_len().is_none() => {
            let prefix = &bytes[..e.valid_up_to()];
            let end = prefix.iter().rposition(|&v| v == b'\n').map_or(0, |i| i + 1);
            std::str::from_utf8(&prefix[..end]).unwrap()
        },
        Err(e) => return Err(e.to_string()),
    };
    let lines: Vec<&str> = raw.split('\n').collect();
    let (mut out, mut good) = (vec![], 0usize);
    for (i, line) in lines.iter().enumerate() {
        if line.trim().is_empty() { good += line.len() + if i < lines.len() - 1 { 1 } else { 0 }; continue }
        match serde_json::from_str::<Value>(line) {
            Ok(v) => { out.push(v); good += line.len() + 1 }
            Err(e) => { if i == lines.len() - 1 { break } return Err(format!("{}: line {}: {e}", path.display(), i + 1)) }
        }
    }
    let size = bytes.len();
    if good < size { let f = OpenOptions::new().write(true).open(path).map_err(|e| e.to_string())?; f.set_len(good as u64).map_err(|e| e.to_string())?; f.sync_all().map_err(|e| e.to_string())?; }
    else if good > size { let mut f = OpenOptions::new().append(true).open(path).map_err(|e| e.to_string())?; f.write_all(b"\n").map_err(|e| e.to_string())?; f.sync_all().map_err(|e| e.to_string())?; }
    Ok(out)
}

fn ops_targets(op: &Value) -> (Vec<String>, Vec<String>) {
    let s = |p: &str| crate::document::js_str(op.pointer(p));
    match op["op"].as_str().unwrap_or("") {
        "connect" => (vec![s("/edge/from/node"), s("/edge/to/node")], vec![]),
        "disconnect" => (vec![], vec![s("/id")]),
        "addNode" | "pinModule" | "unpinModule" | "setClock" => (vec![], vec![]),
        "removeNode" => (vec![s("/id")], vec![]),
        _ => (match op.get("node") { Some(Value::String(n)) => vec![n.clone()], _ => vec![] }, vec![]),
    }
}

impl Store {
    fn new(dir: &Path, registry: Registry) -> Store {
        Store { dir: dir.to_path_buf(), registry, journal: vec![], undo: vec![], redo: vec![], by_command: HashMap::new(), pending: vec![], pending_by_command: HashMap::new(),
            pending_by_payload: HashMap::new(), versions: vec![], cache: HashMap::new(), head: Value::Null, recovered: Value::Null,
            delta_of: HashMap::new(), unwritten: Default::default(), run_steps: 0, in_run: false, closed: false }
    }

    fn lock(&self) -> Result<(), String> {
        let p = self.dir.join("work.lock");
        match OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(mut f) => {
                if let Err(e) = write!(f, "{}", std::process::id()) {
                    drop(f);
                    let _ = fs::remove_file(&p);
                    return Err(e.to_string())
                }
                Ok(())
            }
            Err(_) => {
                let pid: u32 = fs::read_to_string(&p).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
                if pid == 0 { return Err("work lock is incomplete".into()) }
                let alive = pid_alive(pid);
                if alive { return Err(format!("work is open in process {pid}")) }
                fs::write(&p, std::process::id().to_string()).map_err(|e| e.to_string())
            }
        }
    }
    pub fn close(&mut self) {
        if self.closed { return }
        let _ = self.settle_head(); // (the journal can rebuild it if this fails)
        self.closed = true;
        let _ = fs::remove_file(self.dir.join("work.lock"));
    }

    pub fn create(dir: &Path, work_id: &str, title: &str, registry: Registry) -> Result<Store, String> {
        if dir.join("journal.jsonl").exists() { return Err(format!("a work already exists in {}", dir.display())) }
        fs::create_dir_all(dir.join("snapshots")).map_err(|e| e.to_string())?;
        fs::create_dir_all(dir.join("modules")).map_err(|e| e.to_string())?;
        let mut s = Store::new(dir, registry);
        s.lock()?;
        let result: Result<(), String> = (|| {
            if dir.join("journal.jsonl").exists() { return Err("work already exists".into()) }
            let c = json!({ "schema": "renat.work/0.1", "workId": work_id, "title": title, "clock": { "rate_hz": 100, "duration_s": 8 }, "modules": {}, "nodes": {}, "edges": {}, "surfaces": {} });
            let h = s.write_snapshot(c)?;
            s.append(json!({ "seq": 0, "kind": "init", "from": null, "to": h, "at": iso_now(), "origin": "tool:create", "label": "create work" }))?;
            s.head = json!({ "workId": work_id, "branch": "main", "revision": 0, "hash": h });
            s.write_head()?;
            Ok(())
        })();
        if let Err(e) = result { s.close(); return Err(e) }
        Ok(s)
    }

    pub fn open(dir: &Path, recover: bool, registry: Registry) -> Result<Store, String> {
        let mut s = Store::new(dir, registry);
        s.lock()?;
        let r = (|| -> Result<(), String> {
            let jp = dir.join("journal.jsonl");
            let all = read_jsonl(&jp)?;
            let mut k = 0;
            while k < all.len() {
                let e = &all[k];
                let hash = e["to"].as_str().unwrap_or("");
                let kind = e["kind"].as_str().unwrap_or("");
                let delta = e.get("delta").is_some_and(truthy);
                if e["seq"].as_u64() != Some(k as u64) || hash.len() != 64 ||
                    !hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) ||
                    (k == 0 && (kind != "init" || e.get("from") != Some(&Value::Null))) ||
                    (k > 0 && (e["from"] != all[k-1]["to"] || !matches!(kind, "commit" | "undo" | "redo"))) ||
                    (delta && (kind != "commit" || !e["ops"].is_array())) {
                    return Err(format!("journal discontinuity at revision {k}"))
                }
                let earlier = if delta { s.delta_of.insert(hash.into(), e.clone()) } else { None };
                if s.load(hash).is_err() {
                    if delta {
                        s.delta_of.remove(hash);
                        if let Some(prev) = earlier { s.delta_of.insert(hash.into(), prev); }
                    }
                    break
                }
                s.replay(e.clone())?;
                k += 1
            }
            if k == 0 { return Err("snapshot of the first revision is corrupt or missing: no revision of this work can be read".into()) }
            if k < all.len() {
                let short: String = all[k]["to"].as_str().unwrap_or("").chars().take(12).collect();
                if !recover { return Err(format!("snapshot {short}… of revision {} is corrupt or missing; the work was not opened. Opening with recovery (host --recover) continues from revision {}: the {} unreadable journal record(s) are moved to a side file, not deleted.", all[k]["seq"], all[k - 1]["seq"], all.len() - k)) }
                // Preserve the damaged file and free the address for a future identical edit.
                let hash = all[k]["to"].as_str().unwrap();
                let snapshots = dir.join("snapshots");
                let broken = snapshots.join(format!("{hash}.json"));
                if broken.exists() {
                    let suffix = iso_now().replace([':', '.'], "-");
                    fs::rename(&broken, snapshots.join(format!("{hash}.json.damaged-{suffix}"))).map_err(|e| e.to_string())?;
                    fsync_dir(&snapshots);
                }
                let file = move_tail(&jp, k)?;
                s.recovered = json!({ "file": file, "from_revision": all[k]["seq"], "entries": all.len() - k, "versions": [] });
            }
            let pp = dir.join("pending.jsonl");
            if pp.exists() { for e in read_jsonl(&pp)? { s.replay_pending(e)?; } }
            // a stop between an adoption's commit and its "resolve" record: the journal says it was adopted
            for e in &all[..k] {
                let Some(a) = e.get("adopts").filter(|a| a.is_object()) else { continue };
                let id = a["pending"].as_str().unwrap_or("").to_string();
                if s.pending_status(&id).as_deref() == Some("pending") {
                    s.append_pending(json!({ "kind": "resolve", "id": id, "decision": "adopted", "at": e["at"], "ops": a["ops"], "revision": e["seq"] }))?;
                }
            }
            let vp = dir.join("versions.jsonl");
            if vp.exists() {
                let mut broken = vec![];
                for v in read_jsonl(&vp)? { if s.load(v["hash"].as_str().unwrap_or("")).is_ok() { s.versions.push(v) } else { broken.push(v) } }
                if !broken.is_empty() {
                    if !recover { return Err(format!("snapshot of saved version \"{}\" is corrupt or missing; the work was not opened. Opening with recovery (host --recover) sets {} unreadable version(s) aside in a side file.", crate::document::js_str(broken[0].get("label")), broken.len())) }
                    let file = format!("versions.recovered-{}.jsonl", iso_now().replace([':', '.'], "-"));
                    atomic_write(&dir.join(&file), &(broken.iter().map(|v| serde_json::to_string(v).unwrap()).collect::<Vec<_>>().join("\n") + "\n")).map_err(|e| e.to_string())?;
                    atomic_write(&vp, &s.versions.iter().map(|v| serde_json::to_string(v).unwrap() + "\n").collect::<String>()).map_err(|e| e.to_string())?;
                    let mut rec = if s.recovered.is_null() { json!({ "file": "", "from_revision": -1, "entries": 0 }) } else { s.recovered.clone() };
                    rec["versions"] = json!(broken.iter().map(|v| v["label"].clone()).collect::<Vec<_>>());
                    rec["versions_file"] = json!(file);
                    s.recovered = rec;
                }
            }
            let last = s.journal.last().cloned().ok_or("empty journal")?;
            let c = s.load(last["to"].as_str().unwrap())?;
            s.head = json!({ "workId": c["workId"], "branch": "main", "revision": last["seq"], "hash": last["to"] });
            // stopped in the middle of a continuous change: its last state is written at the next step or close
            let lt = last["to"].as_str().unwrap_or("").to_string();
            if s.delta_of.contains_key(&lt) && !dir.join("snapshots").join(format!("{lt}.json")).exists() { s.unwritten.insert(lt); }
            s.write_head()?;
            Ok(())
        })();
        if let Err(e) = r { s.close(); return Err(e) }
        Ok(s)
    }

    fn write_snapshot(&mut self, c: Value) -> Result<String, String> {
        if self.closed { return Err("work store is closed".into()) }
        let h = content_hash(&c);
        let p = self.dir.join("snapshots").join(format!("{h}.json"));
        if !p.exists() { atomic_write(&p, &serde_json::to_string(&c).unwrap()).map_err(|e| e.to_string())? }
        self.unwritten.remove(&h);
        self.run_steps = 0;
        if self.cache.len() >= 256 { self.cache.clear() }
        self.cache.insert(h.clone(), std::rc::Rc::new(c));
        Ok(h)
    }
    /// The head's snapshot written if it is a delta step's (the end of a continuous change).
    fn settle_head(&mut self) -> Result<(), String> {
        let Some(h) = self.head.get("hash").and_then(|x| x.as_str()).map(String::from) else { return Ok(()) };
        if !self.unwritten.contains(&h) { return Ok(()) }
        let c = self.load(&h)?;
        self.write_snapshot((*c).clone()).map(|_| ())
    }
    /// Follow revision order, not the hash graph: revisiting a value in a drag can form a cycle.
    pub fn load(&mut self, hash: &str) -> Result<std::rc::Rc<Value>, String> {
        if let Some(c) = self.cache.get(hash) { return Ok(c.clone()) }
        let mut path = Vec::new();
        let mut key = hash;
        let mut step = self.delta_of.get(hash);
        let mut c = loop {
            if let Some(hit) = self.cache.get(key) { break hit.clone() }
            let file = self.dir.join("snapshots").join(format!("{key}.json"));
            if let Some(e) = step.filter(|v| v["delta"] == true && !file.exists()) {
                path.push(e);
                key = e["from"].as_str().ok_or("missing delta base")?;
                let seq = e["seq"].as_u64().ok_or("missing delta sequence")? as usize;
                step = seq.checked_sub(1).and_then(|i| self.journal.get(i));
            } else {
                let txt = fs::read_to_string(&file).map_err(|e| e.to_string())?;
                let v = serde_json::from_str(&txt).map_err(|e| e.to_string())?;
                if content_hash(&v) != key { return Err(format!("snapshot {key} is corrupt")) }
                break std::rc::Rc::new(v)
            }
        };
        for e in path.into_iter().rev() {
            let ops = e["ops"].as_array().ok_or("missing delta ops")?;
            let (next, _) = apply_ops(&c, ops, &self.registry, &crate::document::js_str(e.get("origin"))).map_err(|x| x.message)?;
            if content_hash(&next) != e["to"].as_str().unwrap_or("") { return Err(format!("revision {} does not rebuild to its hash (delta step)", e["seq"])) }
            c = std::rc::Rc::new(next);
        }
        if self.cache.len() >= 256 { self.cache.clear() }
        self.cache.insert(hash.into(), c.clone());
        Ok(c)
    }
    fn write_head(&self) -> Result<(), String> {
        // JSON.stringify(head, null, 1)
        let h = &self.head;
        let txt = format!("{{\n \"workId\": {},\n \"branch\": \"main\",\n \"revision\": {},\n \"hash\": {}\n}}", serde_json::to_string(&h["workId"]).unwrap(), h["revision"], serde_json::to_string(&h["hash"]).unwrap());
        atomic_write(&self.dir.join("work.json"), &txt).map_err(|e| e.to_string())
    }
    fn append(&mut self, e: Value) -> Result<(), String> {
        if self.closed { return Err("work store is closed".into()) }
        let delta = e.get("delta").is_some_and(truthy);
        // anything but the next step of a continuous change ends it: its last state is written
        if !delta && !self.in_run { self.settle_head()?; }
        self.in_run = false;
        append_line(&self.dir.join("journal.jsonl"), &e).map_err(|x| x.to_string())?;
        if delta { let t = e["to"].as_str().unwrap_or("").to_string(); self.delta_of.insert(t.clone(), e.clone()); self.unwritten.insert(t); self.run_steps += 1; }
        self.replay(e)
    }
    fn append_pending(&mut self, e: Value) -> Result<(), String> {
        if self.closed { return Err("work store is closed".into()) }
        append_line(&self.dir.join("pending.jsonl"), &e).map_err(|x| x.to_string())?;
        self.replay_pending(e)
    }

    fn replay(&mut self, e: Value) -> Result<(), String> {
        let prev = self.journal.last().cloned();
        self.journal.push(e.clone());
        if let Some(id) = e.get("commandId").and_then(|x| x.as_str()) { self.by_command.insert(id.into(), e.clone()); }
        let seq = e["seq"].as_i64().unwrap_or(0);
        let s = |k: &str| e[k].as_str().unwrap_or("").to_string();
        match e["kind"].as_str() {
            Some("commit") => {
                let ck = e.get("coalesceKey").and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from);
                let merge = match (self.undo.last(), &ck, &prev) {
                    (Some(top), Some(k), Some(p)) => top.coalesce_key.as_deref() == Some(k) && top.origin == s("origin") && top.last_seq == p["seq"].as_i64().unwrap_or(-1) && p["kind"] == "commit",
                    _ => false,
                };
                if merge { let top = self.undo.last_mut().unwrap(); top.to = s("to"); top.last_seq = seq; }
                else { self.undo.push(Step { from: s("from"), to: s("to"), label: s("label"), origin: s("origin"), coalesce_key: ck, last_seq: seq, first_seq: seq, moved: None }); }
                self.redo.clear();
            }
            Some("undo") => {
                let st = self.undo.pop().filter(|x| x.to == s("from") && x.from == s("to")).ok_or(format!("journal undo at {seq} does not match history"))?;
                self.redo.push(Step { moved: Some(s("origin")), ..st });
            }
            Some("redo") => {
                let st = self.redo.pop().filter(|x| x.from == s("from") && x.to == s("to")).ok_or(format!("journal redo at {seq} does not match history"))?;
                self.undo.push(Step { last_seq: seq, moved: Some(s("origin")), ..st });
            }
            _ => {}
        }
        Ok(())
    }

    fn pending_status(&self, id: &str) -> Option<String> { self.pending.iter().find(|x| x["id"].as_str() == Some(id)).and_then(|x| x["status"].as_str().map(String::from)) }
    fn replay_pending(&mut self, e: Value) -> Result<(), String> {
        if e["kind"] == "pending" {
            let mut c = e["cand"].clone();
            c["status"] = json!("pending");
            let i = self.pending.len();
            let (id, cmd) = (c["id"].as_str().unwrap_or("").to_string(), c["commandId"].as_str().unwrap_or("").to_string());
            let payload = sha_hex(&canon(&json!({ "origin": c["origin"], "ops": c["ops"] })));
            // a candidate with the same id replaces the earlier one in the lists (as a Map keyed by id)
            if let Some(j) = self.pending.iter().position(|x| x["id"].as_str() == Some(&id)) { self.pending[j] = c; self.pending_by_command.insert(cmd, j); self.pending_by_payload.insert(payload, j); return Ok(()) }
            self.pending.push(c);
            self.pending_by_command.insert(cmd, i);
            self.pending_by_payload.insert(payload, i);
        } else {
            let id = e["id"].as_str().unwrap_or("");
            let c = self.pending.iter_mut().find(|x| x["id"].as_str() == Some(id)).filter(|x| x["status"] == "pending").ok_or(format!("pending journal: resolve of unknown or resolved {id}"))?;
            c["status"] = e["decision"].clone();
            let mut r = Map::new();
            r.insert("decision".into(), e["decision"].clone()); r.insert("at".into(), e["at"].clone());
            if let Some(o) = e.get("ops") { if truthy(o) { r.insert("ops".into(), o.clone()); } }
            if let Some(v) = e.get("revision") { r.insert("revision".into(), v.clone()); }
            c["resolved"] = Value::Object(r);
        }
        Ok(())
    }

    pub fn head(&self) -> Value { self.head.clone() }
    pub fn content(&mut self) -> Result<std::rc::Rc<Value>, String> { let h = self.head["hash"].as_str().unwrap().to_string(); self.load(&h) }

    pub fn history(&self) -> Value {
        let v = |s: &Step| json!({ "label": s.label, "origin": s.origin, "first": s.first_seq, "last": s.last_seq });
        let start = self.journal.len().saturating_sub(200);
        json!({ "undo": self.undo.iter().map(v).collect::<Vec<_>>(), "redo": self.redo.iter().map(v).collect::<Vec<_>>(), "journal": &self.journal[start..] })
    }

    /// preview: validate and compute without writing.
    pub fn preview(&mut self, cmd: &Value) -> Result<(Value, Vec<String>), (String, String, Option<String>)> {
        let head = self.head.clone();
        if !crate::document::strict_eq_pub(cmd.get("expectedRevision"), head.get("revision")) || !crate::document::strict_eq_pub(cmd.get("expectedHash"), head.get("hash")) {
            return Err(("stale".into(), format!("command expects revision {}; work is at {}", crate::document::js_str(cmd.get("expectedRevision")), head["revision"]), None));
        }
        let Some(ops) = cmd.get("ops").and_then(|o| o.as_array()).filter(|o| !o.is_empty() && o.len() <= 500) else { return Err(("invalid-command".into(), "a command carries 1..500 ops".into(), None)) };
        let content = self.content().map_err(|e| ("snapshot-corrupt".into(), e, None))?;
        match apply_ops(&content, ops, &self.registry, &crate::document::js_str(cmd.get("origin"))) {
            Ok((next, changed)) => {
                let (errors, _) = validate(&next, &self.registry);
                if let Some(e) = errors.first() { return Err((e.code.clone(), e.message.clone(), None)) }
                Ok((next, changed.into_iter().collect()))
            }
            Err(e) => Err((e.code, e.message, e.at)),
        }
    }

    fn command_hash(cmd: &Value) -> String {
        let mut o = Map::new();
        if let Some(v) = cmd.get("ops") { o.insert("ops".into(), v.clone()); }
        if let Some(v) = cmd.get("origin") { o.insert("origin".into(), v.clone()); }
        if let Some(v) = cmd.get("label") { o.insert("label".into(), v.clone()); }
        sha_hex(&canon(&Value::Object(o)))
    }

    pub fn commit(&mut self, cmd: &Value) -> Value { self.commit_with(cmd, None) }

    fn commit_with(&mut self, cmd: &Value, adopts: Option<Value>) -> Value {
        let head = self.head.clone();
        let cid = cmd.get("commandId").and_then(|x| x.as_str()).filter(|c| (1..=80).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b)));
        let Some(cid) = cid else { return fail("invalid-command", "commandId required", &head) };
        let ch = Self::command_hash(cmd);
        if let Some(seen) = self.by_command.get(cid) {
            if seen.get("commandHash").and_then(|x| x.as_str()).is_some_and(|h| h != ch) { return fail("command-id-reused", "commandId was already used for a different command", &head) }
            let mut h = head.clone(); h["revision"] = seen["seq"].clone(); h["hash"] = seen["to"].clone();
            return json!({ "ok": true, "head": h, "changed": seen.get("changed").cloned().unwrap_or(json!([])), "reused": true });
        }
        let (next, changed) = match self.preview(cmd) {
            Ok(x) => x,
            // (commit's answer carries no `at`, as in store.ts)
            Err((code, message, _at)) => return fail(&code, message, &head),
        };
        // the middle of a continuous change (it joins the undo step before it): keep its ops, not a whole snapshot,
        // until the next recovery checkpoint (store.ts commitWith)
        let ck = cmd.get("coalesceKey").filter(|k| truthy(k));
        let continues = adopts.is_none() && ck.is_some() && self.journal.last().is_some_and(|p| p["kind"] == "commit" && p.get("coalesceKey") == ck && p.get("origin") == cmd.get("origin") && p.get("to") == head.get("hash"));
        let ops = cmd.get("ops").cloned().unwrap_or(Value::Null);
        let delta = continues && self.run_steps < CHECKPOINT_STEPS - 1 && canon(&ops).len() <= DELTA_MAX_BYTES;
        self.in_run = continues;
        let to = if delta {
            let h = content_hash(&next);
            if self.cache.len() >= 256 { self.cache.clear() }
            self.cache.insert(h.clone(), std::rc::Rc::new(next));
            h
        } else { match self.write_snapshot(next) { Ok(h) => h, Err(e) => { self.in_run = false; return fail("io", e, &head) } } };
        let seq = head["revision"].as_i64().unwrap_or(0) + 1;
        let mut e = Map::new();
        e.insert("seq".into(), json!(seq)); e.insert("kind".into(), json!("commit")); e.insert("from".into(), head["hash"].clone()); e.insert("to".into(), json!(to));
        e.insert("at".into(), json!(iso_now())); e.insert("origin".into(), cmd["origin"].clone()); e.insert("label".into(), cmd.get("label").cloned().unwrap_or(Value::Null));
        e.insert("commandId".into(), json!(cid)); e.insert("commandHash".into(), json!(ch));
        if let Some(k) = cmd.get("coalesceKey").filter(|k| truthy(k)) { e.insert("coalesceKey".into(), k.clone()); }
        e.insert("changed".into(), json!(changed));
        if let Some(a) = adopts { e.insert("adopts".into(), a); }
        if delta { e.insert("delta".into(), json!(true)); e.insert("ops".into(), ops); }
        if let Err(x) = self.append(Value::Object(e)) { return fail("io", x, &head) }
        self.head["revision"] = json!(seq); self.head["hash"] = json!(to);
        if let Err(x) = self.write_head() { return fail("io", x, &self.head.clone()) }
        json!({ "ok": true, "head": self.head, "changed": changed })
    }

    pub fn commit_or_quarantine(&mut self, cmd: &Value) -> Value {
        let origin = crate::document::js_str(cmd.get("origin"));
        let cid = crate::document::js_str(cmd.get("commandId"));
        if let Some(&i) = self.pending_by_command.get(&cid) {
            if origin != "human" {
                let known = &self.pending[i];
                if Self::command_hash(cmd) != known["commandHash"].as_str().unwrap_or("") { return fail("command-id-reused", "commandId was already used for a different command", &self.head) }
                return json!({ "ok": false, "code": "conflict-pending", "message": format!("kept as conflict-pending candidate {} ({})", crate::document::js_str(known.get("id")), crate::document::js_str(known.get("status"))), "pending": known["id"], "reason": known["reason"], "head": self.head });
            }
        }
        // an offer (V2-IMPL-89): an agent's change that must not land until the person adopts it — checked as a
        // commit would be, then kept as a candidate (listen to it, adopt it, or reject it)
        let offer = origin != "human" && cmd.get("offer") == Some(&Value::Bool(true));
        let r = if offer {
            match self.preview(cmd) {
                Ok(_) => json!({ "ok": false, "code": "offered", "message": match cmd.get("rationale") { Some(Value::String(t)) if !t.is_empty() => t.chars().take(400).collect::<String>(), _ => "offered by the AI: not applied until the person adopts it".to_string() } }),
                Err((code, message, at)) => { let mut f = fail(&code, &message, &self.head); if let Some(a) = at { f["at"] = json!(a); } return f }
            }
        } else { self.commit(cmd) };
        let code = r["code"].as_str().unwrap_or("").to_string();
        if r["ok"] == true || origin == "human" || !(offer || CONFLICT_CODES.contains(&code.as_str())) { return r }
        let Some(ops) = cmd.get("ops").and_then(|o| o.as_array()).filter(|o| !o.is_empty() && o.len() <= 500) else { return r };
        let payload = sha_hex(&canon(&json!({ "origin": origin, "ops": ops })));
        if let Some(&i) = self.pending_by_payload.get(&payload) {
            let same = &self.pending[i];
            if same["status"] == "pending" { return json!({ "ok": false, "code": "conflict-pending", "message": format!("same change already waits as candidate {}", crate::document::js_str(same.get("id"))), "pending": same["id"], "reason": same["reason"], "head": self.head, "duplicate": true }) }
        }
        let id = format!("pc-{}", &sha_hex(&cid)[..12]);
        let mut reason = Map::new();
        reason.insert("code".into(), json!(code)); reason.insert("message".into(), r["message"].clone());
        if let Some(a) = r.get("at").filter(|a| truthy(a)) { reason.insert("at".into(), a.clone()); }
        let cand = json!({ "id": id, "origin": origin, "label": match cmd.get("label") { None | Some(Value::Null) => String::new(), Some(l) => crate::document::js_str(Some(l)) }, "commandId": cid,
            "commandHash": Self::command_hash(cmd), "ops": ops, "base": { "revision": cmd["expectedRevision"], "hash": cmd["expectedHash"] }, "reason": reason, "created": iso_now() });
        if let Err(e) = self.append_pending(json!({ "kind": "pending", "cand": cand })) { return fail("io", e, &self.head) }
        json!({ "ok": false, "code": "conflict-pending", "message": format!("not applied ({code}: {}); kept as conflict-pending candidate {id} for a human to adopt or reject", crate::document::js_str(r.get("message"))), "pending": id, "reason": cand["reason"], "head": self.head, "offered": offer })
    }

    /// Candidates (waiting ones, or all), with `orphaned` and `needs` derived against the current head.
    pub fn pending(&mut self, all: bool) -> Vec<Value> {
        let content = self.content().unwrap_or_else(|_| std::rc::Rc::new(Value::Null));
        self.pending.iter().filter(|c| all || c["status"] == "pending").map(|c| {
            let mut x = c.clone();
            if x["status"] == "pending" {
                let (mut added_n, mut added_e): (HashMap<String, usize>, HashMap<String, usize>) = (HashMap::new(), HashMap::new());
                let mut needs = Map::new();
                let mut orphaned = vec![];
                for (i, op) in x["ops"].as_array().cloned().unwrap_or_default().iter().enumerate() {
                    let (ns, es) = ops_targets(op);
                    let has_n = |n: &str| content["nodes"].get(n).is_some_and(truthy);
                    let has_e = |e: &str| content["edges"].get(e).is_some_and(truthy);
                    let mut dep: Vec<usize> = vec![];
                    for n in &ns { if !has_n(n) { if let Some(&j) = added_n.get(n) { if !dep.contains(&j) { dep.push(j) } } } }
                    for e in &es { if !has_e(e) { if let Some(&j) = added_e.get(e) { if !dep.contains(&j) { dep.push(j) } } } }
                    if !dep.is_empty() { dep.sort(); needs.insert(i.to_string(), json!(dep)); }
                    let lost = ns.iter().any(|n| !has_n(n) && !added_n.contains_key(n)) || es.iter().any(|e| !has_e(e) && !added_e.contains_key(e));
                    if op["op"] == "addNode" { added_n.insert(crate::document::js_str(op.pointer("/node/id")), i); }
                    if op["op"] == "connect" { added_e.insert(crate::document::js_str(op.pointer("/edge/id")), i); }
                    if lost { orphaned.push(i) }
                }
                if !orphaned.is_empty() { x["orphaned"] = json!(orphaned) }
                if !needs.is_empty() { x["needs"] = Value::Object(needs) }
            }
            x
        }).collect()
    }

    pub fn adopt_pending(&mut self, id: &str, by: &str, expected: &Value, ops: Option<Vec<i64>>) -> Value {
        let head = self.head.clone();
        if by != "human" { return fail("forbidden", "only a human resolves a conflict-pending candidate", &head) }
        let Some(c) = self.pending.iter().find(|x| x["id"].as_str() == Some(id)).cloned() else { return fail("unknown-pending", format!("no candidate {id}"), &head) };
        if c["status"] != "pending" { return fail("already-resolved", format!("candidate {id} is {}", crate::document::js_str(c.get("status"))), &head) }
        let cops = c["ops"].as_array().cloned().unwrap_or_default();
        let pick = ops.unwrap_or_else(|| (0..cops.len() as i64).collect());
        let mut uniq = pick.clone(); uniq.sort(); uniq.dedup();
        if pick.is_empty() || pick.iter().any(|&i| i < 0 || i >= cops.len() as i64) || uniq.len() != pick.len() {
            return fail("invalid-command", format!("ops must be distinct indices in 0..{}", cops.len() as i64 - 1), &head);
        }
        let chosen = uniq;
        let need = self.pending(true).into_iter().find(|x| x["id"].as_str() == Some(id)).and_then(|x| x.get("needs").cloned()).unwrap_or(json!({}));
        let mut missing: Vec<i64> = chosen.iter().flat_map(|i| need.get(i.to_string()).and_then(|v| v.as_array()).cloned().unwrap_or_default().into_iter().filter_map(|j| j.as_i64()).filter(|j| !chosen.contains(j)).collect::<Vec<_>>()).collect();
        missing.sort(); missing.dedup();
        if !missing.is_empty() {
            let mut f = fail("needs-ops", format!("the chosen ops rely on op(s) {} of this candidate (they create what is used); choose them too", missing.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ")), &head);
            f["needs"] = json!(missing); return f;
        }
        let cid: String = format!("adopt-{id}-{}", chosen.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(".")).chars().take(80).collect();
        let label = format!("adopt {}: {}{}", crate::document::js_str(c.get("origin")), crate::document::js_str(c.get("label")), if chosen.len() < cops.len() { format!(" ({}/{} ops)", chosen.len(), cops.len()) } else { String::new() });
        let cmd = json!({ "commandId": cid, "expectedRevision": expected["revision"], "expectedHash": expected["hash"], "origin": "human", "label": label, "ops": chosen.iter().map(|&i| cops[i as usize].clone()).collect::<Vec<_>>() });
        let r = self.commit_with(&cmd, Some(json!({ "pending": id, "proposer": c["origin"], "ops": chosen })));
        if r["ok"] != true { return r }
        if let Err(e) = self.append_pending(json!({ "kind": "resolve", "id": id, "decision": "adopted", "at": iso_now(), "ops": chosen, "revision": r["head"]["revision"] })) { return fail("io", e, &self.head) }
        r
    }

    pub fn reject_pending(&mut self, id: &str, by: &str) -> Value {
        if by != "human" { return json!({ "ok": false, "code": "forbidden", "message": "only a human resolves a conflict-pending candidate" }) }
        let Some(c) = self.pending.iter().find(|x| x["id"].as_str() == Some(id)) else { return json!({ "ok": false, "code": "unknown-pending", "message": format!("no candidate {id}") }) };
        if c["status"] != "pending" { return json!({ "ok": false, "code": "already-resolved", "message": format!("candidate {id} is {}", crate::document::js_str(c.get("status"))) }) }
        if let Err(e) = self.append_pending(json!({ "kind": "resolve", "id": id, "decision": "rejected", "at": iso_now() })) { return json!({ "ok": false, "code": "io", "message": e }) }
        json!({ "ok": true })
    }

    pub fn save_version(&mut self, label: &str, origin: &str) -> Result<Value, String> {
        if self.closed { return Err("work store is closed".into()) }
        self.settle_head()?; // a saved version stands on its own snapshot, not on the journal
        let h = self.head.clone();
        let hash = h["hash"].as_str().unwrap_or("").to_string();
        let lab: String = label.encode_utf16().take(120).collect::<Vec<_>>().pipe(|u| String::from_utf16_lossy(&u));
        let v = json!({ "id": format!("v{}-{}", self.versions.len() + 1, &hash[..8]), "label": if lab.is_empty() { format!("r{}", h["revision"]) } else { lab }, "hash": hash, "revision": h["revision"], "at": iso_now(), "origin": origin });
        append_line(&self.dir.join("versions.jsonl"), &v).map_err(|e| e.to_string())?;
        self.versions.push(v.clone());
        Ok(v)
    }
    pub fn versions(&self) -> Vec<Value> { self.versions.clone() }

    fn move_step(&mut self, kind: &str, origin: &str) -> Value {
        let head = self.head.clone();
        let s = if kind == "undo" { self.undo.last().cloned() } else { self.redo.last().cloned() };
        let Some(s) = s else { return fail(&format!("nothing-to-{kind}"), format!("nothing to {kind}"), &head) };
        let (from, to) = if kind == "undo" { (s.to.clone(), s.from.clone()) } else { (s.from.clone(), s.to.clone()) };
        if head["hash"].as_str() != Some(&from) { return fail("history-mismatch", "head is not the history top", &head) }
        if origin != "human" && s.origin != origin { return fail("forbidden", format!("only a human or {} can {kind} \"{}\"", s.origin, s.label), &head) }
        if origin != "human" { if let Some(m) = s.moved.as_deref().filter(|m| *m != origin) { return fail("forbidden", format!("{m} {} \"{}\"; only a human can {kind} it now", if kind == "redo" { "undid" } else { "redid" }, s.label), &head) } }
        if let Err(e) = self.load(&to) { return fail("snapshot-corrupt", e, &head) }
        let seq = head["revision"].as_i64().unwrap_or(0) + 1;
        if let Err(e) = self.append(json!({ "seq": seq, "kind": kind, "from": from, "to": to, "at": iso_now(), "origin": origin, "label": format!("{kind}: {}", s.label) })) { return fail("io", e, &head) }
        self.head["revision"] = json!(seq); self.head["hash"] = json!(to);
        if let Err(e) = self.write_head() { return fail("io", e, &self.head.clone()) }
        json!({ "ok": true, "head": self.head, "changed": ["*"] })
    }
    pub fn undo(&mut self, origin: &str) -> Value { self.move_step("undo", origin) }
    pub fn redo(&mut self, origin: &str) -> Value { self.move_step("redo", origin) }
}

/// Two change keys touch the same thing: equal, or one is a part of the other ("node:a" ⊃ "node:a#freq").
pub fn keys_overlap(a: &str, b: &str) -> bool { a == b || a == "*" || b == "*" || a.starts_with(&format!("{b}#")) || b.starts_with(&format!("{a}#")) }

/// Copy the item a change key names from `src` into `dst` (or remove it when `src` has none).
fn restore_key(dst: &mut Value, src: &Value, key: &str) -> Result<(), String> {
    let (kind, rest) = key.split_once(':').unwrap_or((key, ""));
    let (id, part) = match rest.split_once('#') { Some((a, b)) => (a, Some(b)), None => (rest, None) };
    let put = |dst: &mut Value, field: &str, v: Option<&Value>| {
        if !dst[field].is_object() { dst[field] = json!({}) }
        let m = dst[field].as_object_mut().unwrap();
        match v.filter(|x| !x.is_null()) { Some(x) => { m.insert(id.to_string(), x.clone()); } None => { m.shift_remove(id); } }
    };
    match kind {
        "node" => {
            if let Some(part) = part {
                if !dst["nodes"].get(id).is_some_and(truthy) { return Ok(()) }
                let s = src["nodes"].get(id).cloned();
                for (suffix, field) in [("~regions", "regions"), ("~override", "overrides")] {
                    if let Some(k) = part.strip_suffix(suffix) {
                        let sv = s.as_ref().and_then(|s| s.get(field)).and_then(|o| o.get(k)).filter(|x| truthy(x)).cloned();
                        let d = &mut dst["nodes"][id];
                        if let Some(v) = sv { if !d[field].is_object() { d[field] = json!({}) } d[field].as_object_mut().unwrap().insert(k.into(), v); }
                        else if d.get(field).and_then(|o| o.get(k)).is_some_and(truthy) {
                            let o = d[field].as_object_mut().unwrap(); o.shift_remove(k);
                            if o.is_empty() { d.as_object_mut().unwrap().shift_remove(field); }
                        }
                        return Ok(());
                    }
                }
                let d = &mut dst["nodes"][id];
                match s.as_ref().and_then(|s| s["params"].get(part)) {
                    Some(v) => { d["params"][part] = v.clone(); }
                    None => { if let Some(p) = d["params"].as_object_mut() { p.shift_remove(part); } }
                }
            } else { put(dst, "nodes", src["nodes"].get(id)) }
            Ok(())
        }
        "layout" => {
            if dst["nodes"].get(id).is_some_and(truthy) { if let Some(s) = src["nodes"].get(id).filter(|x| truthy(x)) { let (at, label) = (s["at"].clone(), s["label"].clone()); dst["nodes"][id]["at"] = at; dst["nodes"][id]["label"] = label; } }
            Ok(())
        }
        "edge" => { put(dst, "edges", src["edges"].get(id)); Ok(()) }
        "module" => { put(dst, "modules", src["modules"].get(id)); Ok(()) }
        "surface" => { put(dst, "surfaces", src["surfaces"].get(id)); Ok(()) }
        "clock" => { dst["clock"] = src["clock"].clone(); Ok(()) }
        "title" => { dst["title"] = src["title"].clone(); Ok(()) }
        "input" => Ok(()),
        "constraint" => {
            let v = src.get("constraints").and_then(|k| k.get(id)).filter(|x| truthy(x)).cloned();
            if let Some(v) = v { if !dst["constraints"].is_object() { dst["constraints"] = json!({}) } dst["constraints"].as_object_mut().unwrap().insert(id.into(), v); }
            else if dst.get("constraints").and_then(|k| k.get(id)).is_some_and(truthy) {
                let o = dst["constraints"].as_object_mut().unwrap(); o.shift_remove(id);
                if o.is_empty() { dst.as_object_mut().unwrap().shift_remove("constraints"); }
            }
            Ok(())
        }
        _ => Err(format!("cannot restore {key}")),
    }
}
fn same_item(a: &Value, b: &Value, key: &str) -> Result<bool, String> {
    let (mut x, mut y) = (a.clone(), b.clone());
    restore_key(&mut x, b, key)?;
    if canon(&x) == canon(a) { return Ok(true) }
    restore_key(&mut y, a, key)?;
    Ok(canon(&y) == canon(b))
}

impl Store {
    /// revertStep (store.ts): put back what one earlier step changed, as a new human revision.
    pub fn revert_step(&mut self, seq: i64, by: &str, expected: &Value, include_later: bool, through: i64) -> Value {
        let head = self.head.clone();
        if by != "human" { return fail("forbidden", "only a human can revert a past step selectively (an AI or tool may undo its own last step)", &head) }
        if !crate::document::strict_eq_pub(expected.get("revision"), head.get("revision")) || !crate::document::strict_eq_pub(expected.get("hash"), head.get("hash")) { return fail("stale", "work changed; re-read before reverting", &head) }
        let Some(target) = self.journal.iter().find(|e| e["seq"].as_i64() == Some(seq)).cloned().filter(|e| e["kind"] == "commit") else { return fail("not-revertible", format!("revision {seq} is not a committed step"), &head) };
        let after: Vec<Value> = self.journal.iter().filter(|e| e["seq"].as_i64().unwrap_or(-1) > seq).cloned().collect();
        if after.iter().any(|e| e["kind"] != "commit") { return fail("not-revertible", "an undo or redo happened after that step; use undo/redo instead", &head) }
        let keys_of = |e: &Value| -> Vec<String> { e.get("changed").and_then(|c| c.as_array()).map(|a| a.iter().map(|x| crate::document::js_str(Some(x))).collect()).unwrap_or_else(|| vec!["*".into()]) };
        let tch = target.get("changed").and_then(|c| c.as_array()).cloned().unwrap_or_default();
        if tch.is_empty() || tch.iter().any(|x| x == "*") { return fail("not-revertible", "that step records no revertible changes", &head) }
        let mut steps = vec![target.clone()];
        let mut keys: Vec<String> = vec![];
        for k in keys_of(&target) { if !keys.contains(&k) { keys.push(k) } }
        let mut later = vec![];
        for e in &after {
            let es = e["seq"].as_i64().unwrap_or(-1);
            if es <= through { steps.push(e.clone()); for k in keys_of(e) { if !keys.contains(&k) { keys.push(k) } } continue }
            let hit: Vec<String> = keys_of(e).into_iter().filter(|k| keys.iter().any(|t| keys_overlap(k, t))).collect();
            if hit.is_empty() { continue }
            later.push(json!({ "seq": es, "label": e["label"], "origin": e["origin"], "keys": hit }));
            if include_later { steps.push(e.clone()); for k in keys_of(e) { if !keys.contains(&k) { keys.push(k) } } }
        }
        if !later.is_empty() && !include_later {
            let mut f = fail("revert-conflict", format!("{} later step(s) changed the same things; revert them too or leave it", later.len()), &head);
            f["later"] = json!(later); return f;
        }
        if keys.iter().any(|k| k == "*") { return fail("not-revertible", "a later step records no change keys", &head) }
        let cur = match self.content() { Ok(c) => c, Err(e) => return fail("snapshot-corrupt", e, &head) };
        let mut next = (*cur).clone();
        let rev: Vec<Value> = steps.iter().rev().cloned().collect();
        for e in &rev {
            let (before, left) = match (self.load(e["from"].as_str().unwrap_or("")), self.load(e["to"].as_str().unwrap_or(""))) { (Ok(a), Ok(b)) => (a, b), (Err(x), _) | (_, Err(x)) => return fail("snapshot-corrupt", x, &head) };
            let es = e["seq"].as_i64().unwrap_or(-1);
            for k in keys_of(e) {
                let owner = rev.iter().any(|x| x["seq"].as_i64().unwrap_or(-1) > es && keys_of(x).iter().any(|y| keys_overlap(y, &k)));
                if !owner {
                    match same_item(&next, &left, &k) { Ok(true) => {} Ok(false) => return fail("not-revertible", format!("{k} no longer matches what step {es} left; nothing was changed"), &head), Err(x) => return fail("not-revertible", x, &head) }
                }
                if let Err(x) = restore_key(&mut next, &before, &k) { return fail("not-revertible", x, &head) }
            }
        }
        let (errors, _) = validate(&next, &self.registry);
        if let Some(e) = errors.first() { return fail(&e.code, format!("reverting would leave the work invalid: {}", e.message), &head) }
        let to = match self.write_snapshot(next) { Ok(h) => h, Err(e) => return fail("io", e, &head) };
        if head["hash"].as_str() == Some(&to) { return fail("nothing-to-revert", "the work already looks like that", &head) }
        let mut reverts: Vec<i64> = steps.iter().map(|e| e["seq"].as_i64().unwrap_or(-1)).collect();
        reverts.sort();
        let label = format!("revert: {}{}", crate::document::js_str(target.get("label")), if reverts.len() > 1 { format!(" (+{} later)", reverts.len() - 1) } else { String::new() });
        let s2 = head["revision"].as_i64().unwrap_or(0) + 1;
        let rs: Vec<String> = reverts.iter().map(|x| x.to_string()).collect();
        let entry = json!({ "seq": s2, "kind": "commit", "from": head["hash"], "to": to, "at": iso_now(), "origin": "human", "label": label,
            "commandId": format!("revert-{}-{s2}", rs.join(".")), "commandHash": sha_hex(&canon(&json!({ "reverts": reverts, "from": head["hash"] }))), "changed": keys, "reverts": reverts });
        if let Err(x) = self.append(entry) { return fail("io", x, &head) }
        self.head["revision"] = json!(s2); self.head["hash"] = json!(to);
        if let Err(x) = self.write_head() { return fail("io", x, &self.head.clone()) }
        json!({ "ok": true, "head": self.head, "changed": keys })
    }

    /// offerVersion (store.ts): bring a saved version back as a candidate (diffOps), adopted by a person.
    pub fn offer_version(&mut self, id: &str, by: &str) -> Value {
        let head = self.head.clone();
        let Some(v) = self.versions.iter().find(|x| x["id"].as_str() == Some(id)).cloned() else { return fail("unknown-version", format!("no version {id}"), &head) };
        let (cur, old) = match (self.content(), self.load(v["hash"].as_str().unwrap_or(""))) { (Ok(a), Ok(b)) => (a, b), (Err(x), _) | (_, Err(x)) => return fail("snapshot-corrupt", x, &head) };
        let ops = crate::diff::diff_ops(&cur, &old);
        if ops.is_empty() { return fail("nothing-to-revert", "the work already matches that version", &head) }
        if ops.len() > 500 { return fail("invalid-command", format!("bringing it back takes {} commands (max 500)", ops.len()), &head) }
        let vid = crate::document::js_str(v.get("id"));
        let origin = format!("tool:version({vid})");
        let payload = sha_hex(&canon(&json!({ "origin": origin, "ops": ops })));
        if let Some(&i) = self.pending_by_payload.get(&payload) {
            let same = &self.pending[i];
            if same["status"] == "pending" { return json!({ "ok": false, "code": "conflict-pending", "message": format!("already offered as candidate {}", crate::document::js_str(same.get("id"))), "pending": same["id"], "reason": same["reason"], "head": head, "duplicate": true }) }
        }
        let command_id = format!("version-{vid}-r{}", head["revision"]);
        let cid = format!("pc-{}", &sha_hex(&command_id)[..12]);
        let vo = crate::document::js_str(v.get("origin"));
        let cand = json!({ "id": cid, "origin": origin, "label": format!("back to \"{}\" (r{})", crate::document::js_str(v.get("label")), v["revision"]), "commandId": command_id,
            "commandHash": sha_hex(&canon(&json!({ "ops": ops, "origin": origin, "label": v["label"] }))), "ops": ops, "base": { "revision": head["revision"], "hash": head["hash"] },
            "reason": { "code": "version", "message": format!("{} change(s) from now back to the version saved at r{} by {vo}{}", ops.len(), v["revision"], if by != vo { format!(" (offered by {by})") } else { String::new() }) },
            "created": iso_now() });
        if let Err(x) = self.append_pending(json!({ "kind": "pending", "cand": cand })) { return fail("io", x, &head) }
        json!({ "ok": false, "code": "conflict-pending", "message": format!("offered as candidate {cid}: adopt all or part of it"), "pending": cid, "reason": cand["reason"], "head": head })
    }
}

trait Pipe: Sized { fn pipe<T>(self, f: impl FnOnce(Self) -> T) -> T { f(self) } }
impl<X> Pipe for X {}

fn truthy(v: &Value) -> bool {
    match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0), Value::String(s) => !s.is_empty(), _ => true }
}

/// Move journal lines from the k-th non-empty one on to a side file, then cut the journal there.
fn move_tail(path: &Path, k: usize) -> Result<String, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let lines: Vec<&str> = raw.split('\n').collect();
    let (mut seen, mut offset, mut i) = (0, 0usize, 0);
    while i < lines.len() { if !lines[i].trim().is_empty() { if seen == k { break } seen += 1 } offset += lines[i].len() + 1; i += 1 }
    let file = format!("journal.recovered-{}.jsonl", iso_now().replace([':', '.'], "-"));
    atomic_write(&path.parent().unwrap().join(&file), &(lines[i..].iter().filter(|l| !l.trim().is_empty()).cloned().collect::<Vec<_>>().join("\n") + "\n")).map_err(|e| e.to_string())?;
    let f = OpenOptions::new().write(true).open(path).map_err(|e| e.to_string())?;
    f.set_len(offset as u64).map_err(|e| e.to_string())?; f.sync_all().map_err(|e| e.to_string())?;
    Ok(file)
}

/// Is process `pid` still running? A lock left by a process that is gone (a crashed engine) is taken over.
/// Linux: /proc; Windows: the process can be opened and has not exited; other Unix: kill(pid, 0).
fn pid_alive(pid: u32) -> bool {
    #[cfg(target_os = "linux")]
    { Path::new(&format!("/proc/{pid}")).exists() }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        // SAFETY: plain Win32 calls on a handle we open and close here
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            // Access denied is not proof that the other writer went away.
            if h.is_null() {
                return std::io::Error::last_os_error().raw_os_error() !=
                    Some(windows_sys::Win32::Foundation::ERROR_INVALID_PARAMETER as i32)
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(h, &mut code) != 0;
            CloseHandle(h);
            !ok || code == STILL_ACTIVE as u32
        }
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        // SAFETY: signal 0 only checks that the process exists
        let r = unsafe { libc::kill(pid as i32, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(any(unix, windows)))]
    { let _ = pid; true }
}
