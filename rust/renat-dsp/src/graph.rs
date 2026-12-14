//! Realtime graph — Rust port of `RtGraph` (src/core/rtgraph.ts): native kernels block by block on the
//! common timeline; delayed edges through rings; feedback loops closed by a delay shorter than the block
//! run as clusters in sub-blocks of that delay (Tarjan SCC); time-range overrides split blocks; control
//! samples never run past round(duration·control_rate). All buffers are allocated in `new`; `process`
//! allocates nothing.

use crate::kernels::{self, Kernel};
use crate::plan::{Break, RtPlan};
use serde_json::{json, Map, Value};

pub const TAP_HEADER: usize = 4;
pub const TAP_HISTORY: usize = 128;
pub fn tap_buffer_size(n: usize) -> usize { TAP_HEADER + n + TAP_HISTORY * (2 + n) }

struct Ring { buf: Vec<f64>, w: usize }
/// A motion's output computed live on the host while the live input is on: control samples by absolute index in a
/// ring; collisions are 0 where none has come, the centre holds the rendered one (rtgraph.ts LiveExt).
struct LiveExt { buf: Vec<f64>, from: i64, to: i64, hold: bool }
const LIVE_EXT: usize = 4096;

struct Feed {
    src: isize,
    src_port: usize,
    delay: usize,
    ring: Option<Ring>,
    scratch: Vec<f64>,
    ext: Option<Vec<f64>>,
    ext_audio: bool,
    /// a live input replaces this external while one is given (its gain)
    live: Option<crate::plan::LiveInput>,
    /// a live take behind a delayed edge: what it played (live or recording), so the live input is delayed too
    hist: Option<Ring>,
    /// which external that is (node, port): carried over a plan swap only to the same one
    hist_of: Option<(String, String)>,
    /// a live motion's output (plan.live_motion): index into Graph::live_exts
    lx: Option<usize>,
    internal: bool,
    ahead: bool,
}

struct NodeRt {
    id: String,
    key: String,
    audio: bool,
    k: Box<dyn Kernel>,
    outs: Vec<Vec<f64>>,
    out_names: Vec<String>,
    in_names: Vec<String>,
    feeds: Vec<Feed>,
    /// this block's inputs: pointer + length (null = unconnected), and samples available
    ins: Vec<(*const f64, usize)>,
    in_n: Vec<usize>,
    consumes_other: bool,
    breaks: Vec<Break>,
}

struct Split { pos: f64, node: usize, param: String, value: Value }
struct Cluster { nodes: Vec<usize>, d: usize }

/// A monitor on a pre-rendered output: (EXT, index into `ext_audio`)
const EXT: usize = usize::MAX;

pub struct Graph {
    pub plan: RtPlan,
    /// what will not sound and why: the plan's problems and the kernels that could not start (rtgraph.ts problems)
    pub problems: Vec<crate::plan::Problem>,
    n: Vec<NodeRt>,
    sub: usize,
    order: Vec<isize>,
    clusters: Vec<Cluster>,
    /// for each node: its cluster index + 1, or 0
    cluster_of: Vec<usize>,
    /// device outputs resolved at build: (channel, node, port, gain)
    outputs: Vec<(usize, usize, usize, f64)>,
    t: f64,
    pub max_block: usize,
    splits: Vec<Split>,
    split_at: usize,
    c_start: f64,
    // device output: one node (monitor) or the speakers, cross-faded when switching
    pub monitor_fade: usize,
    mon: Option<(usize, usize)>,
    /// pre-rendered audio outputs one can listen to (a recorded take, a batch node): node, port, data; a monitor
    /// on one of them is (EXT, index)
    ext_audio: Vec<(String, String, Vec<f64>)>,
    /// the live input's gain for each of those a live input replaces (listening to a live take hears it)
    ext_live: Vec<Option<crate::plan::LiveInput>>,
    /// live motions' outputs pushed by the workspace (push_live_ext): node, port, samples
    live_exts: Vec<(String, String, LiveExt)>,
    mon_from: Option<(usize, usize)>,
    mon_left: usize,
    mon_total: usize,
    // edge watch
    watch_node: isize,
    watch_out: usize,
    watch_prev: f64,
    pub edge_seen: bool,
    // live view taps
    pub taps_paused: bool,
    tap_buf: Option<Vec<f64>>,
    /// node, output, external data, audio rate, live input gain (a live take watched directly)
    tap_src: Vec<(isize, isize, Option<Vec<f64>>, bool, Option<crate::plan::LiveInput>)>,
    /// test/verification only: record every output sample of one node (allocates while recording)
    pub record: Option<(usize, Vec<Vec<f64>>)>,
    /// this callback's live input (set_live_input), where the current sub-block starts in it, and whether one is given
    live_buf: Vec<f64>,
    live_on: bool,
    live_off: usize,
    live_len: usize,
}

// SAFETY: raw input pointers only point into buffers owned by the same Graph and are rebuilt before use.
unsafe impl Send for Graph {}

#[derive(Debug)]
pub struct PlanError(pub String);

/// The most frames of live input one callback carries (set_live_input).
pub const LIVE_MAX: usize = 8192;

impl Graph {
    /// This callback's live input (the next `process` call's frames), or none: then a take marked live plays its
    /// recording. Copies into a fixed buffer (no allocation).
    /// A live motion's next control samples (from the host): played from now on, after those not played yet; at
    /// most a quarter second ahead. No allocation. False when the plan has no such live output.
    pub fn push_live_ext(&mut self, node: &str, port: &str, values: &[f64]) -> bool {
        let now = ((self.t * self.plan.control_hz) / self.plan.audio_hz - 1e-9).ceil() as i64;
        let ahead = (self.plan.control_hz / 4.0).ceil() as i64;
        let Some((_, _, x)) = self.live_exts.iter_mut().find(|(n, p, _)| n == node && p == port) else { return false };
        // the timeline went back (a loop's wrap, a repeat, a jump) or the queue ran too far ahead: start again from now
        if now < x.from || x.to > now + ahead { x.from = now; x.to = now }
        let at = x.to.max(now);
        if at > x.to { x.from = at }
        let n = values.len().min(LIVE_EXT);
        for (i, v) in values.iter().take(n).enumerate() { x.buf[(at as usize + i) % LIVE_EXT] = *v }
        x.to = at + n as i64;
        if x.to - x.from > LIVE_EXT as i64 { x.from = x.to - LIVE_EXT as i64 }
        true
    }
    pub fn set_live_input(&mut self, x: Option<&[f32]>) {
        match x {
            Some(x) => {
                let n = x.len().min(LIVE_MAX); for i in 0..n { self.live_buf[i] = x[i] as f64 }
                // a shorter input than the last one: silence after it, not the last callback's samples
                for i in n..self.live_len { self.live_buf[i] = 0.0 }
                self.live_len = n; self.live_on = true
            }
            None => self.live_on = false,
        }
    }
    pub fn index(&self, id: &str) -> Option<usize> { self.n.iter().position(|x| x.id == id) }

    pub fn new(plan: RtPlan, max_block: usize) -> Result<Graph, PlanError> {
        let ratio = plan.control_hz / plan.audio_hz;
        let ctl_max = (max_block as f64 * ratio).ceil() as usize + 2;
        let mut n: Vec<NodeRt> = Vec::with_capacity(plan.nodes.len());
        let mut problems = plan.problems.clone();
        if let Some(f) = plan.faust.as_ref().and_then(|v| v.as_object()) { for (key, v) in f { kernels::faust_register(key, v) } }
        for p in &plan.nodes {
            let audio = p.domain == "audio";
            let rate = if audio { plan.audio_hz } else { plan.control_hz };
            let mb = if audio { max_block } else { ctl_max };
            let base = p.kernel.split('@').next().unwrap_or("");
            let in_rate = match base { "ToControl" => Some(plan.audio_hz), "ToAudio" | "Faust" => Some(plan.control_hz), _ => None };
            let mut k = kernels::make(&p.kernel, &p.params, p.seed, rate, in_rate).ok_or_else(|| PlanError(format!("no realtime kernel {}", p.kernel)))?;
            if !p.state.is_null() { k.restore(&p.state) }
            if let Some(err) = k.error() { if !problems.iter().any(|x| x.node == p.id) { problems.push(crate::plan::Problem { node: p.id.clone(), message: err }) } }
            n.push(NodeRt {
                id: p.id.clone(), key: p.kernel.clone(), audio, k, outs: p.outs.iter().map(|_| vec![0.0; mb]).collect(), out_names: p.outs.clone(), in_names: p.ins.clone(),
                feeds: vec![], ins: vec![(std::ptr::null(), 0); p.ins.len()], in_n: vec![0; p.ins.len()], consumes_other: base == "ToControl", breaks: p.breaks.clone().unwrap_or_default(),
            });
        }
        let (ar, cr) = (plan.audio_hz, plan.control_hz);
        let mut splits = vec![];
        for (ni, node) in n.iter().enumerate() {
            for b in &node.breaks {
                for (i, &k) in b.at.iter().enumerate() {
                    if i == 0 && k == 0.0 { continue }
                    let pos = if node.audio { k } else { ((k * ar) / cr).floor() };
                    splits.push(Split { pos, node: ni, param: b.param.clone(), value: json!(b.values[i]) });
                }
            }
        }
        splits.sort_by(|x, y| x.pos.partial_cmp(&y.pos).unwrap());
        let scratch_len = usize::max(max_block, ctl_max);
        let mut live_exts: Vec<(String, String, LiveExt)> = vec![];
        for i in 0..n.len() {
            let mut feeds = vec![];
            for port in &plan.nodes[i].ins {
                let scratch = vec![0.0; scratch_len];
                let e = plan.edges.iter().find(|x| x.to == plan.nodes[i].id && &x.to_port == port);
                let none = |scratch| Feed { src: -1, src_port: 0, delay: 0, ring: None, scratch, ext: None, ext_audio: false, live: None, hist: None, hist_of: None, lx: None, internal: false, ahead: false };
                let Some(e) = e else { feeds.push(none(scratch)); continue };
                if let Some(x) = plan.externals.iter().find(|x| x.node == e.from && x.port == e.from_port) {
                    let live = plan.live_inputs.iter().find(|l| l.node == x.node && l.port == x.port && x.domain == "audio").cloned();
                    let lx = if x.domain == "control" && plan.live_motion.iter().any(|l| l.node == x.node && l.outs.contains(&x.port)) {
                        Some(match live_exts.iter().position(|(n, p, _): &(String, String, LiveExt)| *n == x.node && *p == x.port) { Some(i) => i, None => { live_exts.push((x.node.clone(), x.port.clone(), LiveExt { buf: vec![0.0; LIVE_EXT], from: 0, to: 0, hold: x.port.starts_with("centre") })); live_exts.len() - 1 } })
                    } else { None };
                    let hist = if live.is_some() && e.delay > 0.0 { Some(Ring { buf: vec![0.0; e.delay as usize + scratch_len + 1], w: 0 }) } else { None };
                    feeds.push(Feed { src: -1, src_port: 0, delay: e.delay as usize, ring: None, scratch, ext: Some(x.data.clone()), ext_audio: x.domain == "audio", live, hist_of: hist.as_ref().map(|_| (x.node.clone(), x.port.clone())), hist, lx, internal: false, ahead: false });
                    continue;
                }
                let Some(si) = plan.nodes.iter().position(|x| x.id == e.from) else {
                    // a source neither running here nor rendered: this input is silent; say so (once per source)
                    if !problems.iter().any(|x| x.node == e.from) { problems.push(crate::plan::Problem { node: e.from.clone(), message: format!("{} gives nothing here (so {}.{} hears nothing)", e.from, e.to, e.to_port) }) }
                    feeds.push(none(scratch)); continue
                };
                let Some(sp) = plan.nodes[si].outs.iter().position(|x| *x == e.from_port) else { return Err(PlanError(format!("{} has no output {} (edge to {}.{})", e.from, e.from_port, e.to, e.to_port))) };
                let d = e.delay as usize;
                let ring = if d > 0 { Some(Ring { buf: vec![0.0; d + scratch_len + 1], w: 0 }) } else { None };
                feeds.push(Feed { src: si as isize, src_port: sp, delay: d, ring, scratch, ext: None, ext_audio: false, live: None, hist: None, hist_of: None, lx: None, internal: false, ahead: false });
            }
            n[i].feeds = feeds;
        }
        let ext_audio: Vec<(String, String, Vec<f64>)> = plan.externals.iter().filter(|x| x.domain == "audio").map(|x| (x.node.clone(), x.port.clone(), x.data.clone())).collect();
        let ext_live: Vec<Option<crate::plan::LiveInput>> = ext_audio.iter().map(|(n, p, _)| plan.live_inputs.iter().find(|l| &l.node == n && &l.port == p).cloned()).collect();
        let mut g = Graph {
            plan, problems, n, sub: max_block, order: vec![], clusters: vec![], cluster_of: vec![], outputs: vec![], t: 0.0, max_block, splits, split_at: 0, c_start: 0.0,
            ext_audio, ext_live, live_exts,
            monitor_fade: 0, mon: None, mon_from: None, mon_left: 0, mon_total: 1, watch_node: -1, watch_out: 0, watch_prev: f64::NAN, edge_seen: false,
            taps_paused: false, tap_buf: None, tap_src: vec![], record: None,
            live_buf: vec![0.0; LIVE_MAX], live_on: false, live_off: 0, live_len: 0,
        };
        g.rewind_splits();
        g.plan_schedule()?;
        g.cluster_of = vec![0; g.n.len()];
        for (c, cl) in g.clusters.iter().enumerate() { for &i in &cl.nodes { g.cluster_of[i] = c + 1 } }
        g.outputs = g.plan.outputs.iter().filter_map(|o| { let ni = g.index(&o.node)?; let pi = g.n[ni].out_names.iter().position(|x| *x == o.port)?; Some((o.channel, ni, pi, o.gain)) }).collect();
        Ok(g)
    }

    /// Feedback loops closed by short delays → clusters; the processing order (see rtgraph.ts planSchedule).
    fn plan_schedule(&mut self) -> Result<(), PlanError> {
        let nn = self.n.len(); let max_block = self.max_block;
        let mut succ: Vec<Vec<usize>> = vec![vec![]; nn];
        for (i, node) in self.n.iter().enumerate() { for f in &node.feeds { if f.src >= 0 { succ[f.src as usize].push(i) } } }
        let (mut comp, mut low, mut num) = (vec![-1isize; nn], vec![0isize; nn], vec![-1isize; nn]);
        let (mut stack, mut on) = (Vec::<usize>::new(), vec![false; nn]);
        let (mut counter, mut nc) = (0isize, 0isize);
        for r in 0..nn {
            if num[r] >= 0 { continue }
            let mut work: Vec<(usize, usize)> = vec![(r, 0)];
            num[r] = counter; low[r] = counter; counter += 1; stack.push(r); on[r] = true;
            while let Some(&(v, ix)) = work.last() {
                if ix < succ[v].len() {
                    work.last_mut().unwrap().1 += 1;
                    let w = succ[v][ix];
                    if num[w] < 0 { num[w] = counter; low[w] = counter; counter += 1; stack.push(w); on[w] = true; work.push((w, 0)) }
                    else if on[w] { low[v] = low[v].min(num[w]) }
                } else {
                    work.pop();
                    if let Some(&(u, _)) = work.last() { low[u] = low[u].min(low[v]) }
                    if low[v] == num[v] { loop { let w = stack.pop().unwrap(); on[w] = false; comp[w] = nc; if w == v { break } } nc += 1 }
                }
            }
        }
        let (ar, cr) = (self.plan.audio_hz, self.plan.control_hz);
        let mut global_short = max_block;
        let mut loop_d: Vec<(isize, usize)> = vec![]; // (component, delay), in first-seen order like a Map
        let audio: Vec<bool> = self.n.iter().map(|x| x.audio).collect();
        for i in 0..nn {
            for fi in 0..self.n[i].feeds.len() {
                let f = &self.n[i].feeds[fi];
                if f.src < 0 || f.delay == 0 { continue }
                let s = f.src as usize;
                let d = if audio[s] { f.delay } else { ((f.delay as f64 * ar) / cr).floor() as usize };
                if d >= max_block { if comp[s] != comp[i] { self.n[i].feeds[fi].ahead = true } continue }
                if comp[s] == comp[i] {
                    match loop_d.iter_mut().find(|x| x.0 == comp[i]) { Some(e) => e.1 = e.1.min(d), None => loop_d.push((comp[i], d.min(max_block))) }
                } else { self.n[i].feeds[fi].ahead = true }
            }
        }
        let members = |c: isize| -> Vec<usize> { (0..nn).filter(|&i| comp[i] == c).collect() };
        let eligible = |g: &Graph, nodes: &[usize]| nodes.iter().all(|&i| {
            let node = &g.n[i];
            if !node.audio || node.consumes_other { return false }
            node.feeds.iter().all(|f| if f.ext.is_some() { f.ext_audio } else { f.src < 0 || g.n[f.src as usize].audio })
        });
        let mut cand: Vec<(Vec<usize>, usize)> = vec![];
        for &(c, d) in &loop_d { let nodes = members(c); if eligible(self, &nodes) { cand.push((nodes, d)) } else { global_short = global_short.min(d) } }
        self.sub = usize::max(1, global_short);
        let chosen: Vec<(Vec<usize>, usize)> = cand.into_iter().filter(|x| x.1 < self.sub).collect();
        let mut unit_of = vec![0isize; nn];
        for (k, (nodes, d)) in chosen.iter().enumerate() {
            for &i in nodes {
                unit_of[i] = -(k as isize + 1);
                for f in self.n[i].feeds.iter_mut() { if f.src >= 0 && f.ring.is_some() && nodes.contains(&(f.src as usize)) { f.internal = true } }
            }
            self.clusters.push(Cluster { nodes: nodes.clone(), d: *d });
        }
        let unit_key = |i: usize| -> isize { if unit_of[i] < 0 { unit_of[i] } else { i as isize } };
        let mut units: Vec<(isize, Vec<usize>)> = vec![];
        for i in 0..nn { let k = unit_key(i); match units.iter_mut().find(|x| x.0 == k) { Some(u) => u.1.push(i), None => units.push((k, vec![i])) } }
        let deps: Vec<Vec<isize>> = units.iter().map(|(k, nodes)| {
            let mut d: Vec<isize> = vec![];
            for &i in nodes { for f in &self.n[i].feeds { if f.src >= 0 && (f.ring.is_none() || f.ahead) { let u = unit_key(f.src as usize); if u != *k && !d.contains(&u) { d.push(u) } } } }
            d
        }).collect();
        let mut keys: Vec<usize> = (0..units.len()).collect();
        keys.sort_by_key(|&u| *units[u].1.iter().min().unwrap());
        let mut done: Vec<isize> = vec![];
        while self.order.len() < units.len() {
            let Some(&u) = keys.iter().find(|&&u| !done.contains(&units[u].0) && deps[u].iter().all(|x| done.contains(x))) else { return Err(PlanError("realtime plan: zero-delay cycle".into())) };
            done.push(units[u].0); self.order.push(units[u].0);
        }
        Ok(())
    }

    pub fn schedule(&self) -> (usize, Vec<(Vec<String>, usize)>) {
        (self.sub, self.clusters.iter().map(|c| (c.nodes.iter().map(|&i| self.n[i].id.clone()).collect(), c.d)).collect())
    }

    // ------------------------------------------------------------ playback state

    pub fn loop_len(&self) -> f64 { js_round(self.plan.duration_s * self.plan.audio_hz) }
    pub fn position(&self) -> f64 { self.t }
    pub fn time_s(&self) -> f64 { self.t / self.plan.audio_hz }

    fn rewind_splits(&mut self) {
        self.split_at = 0;
        for node in self.n.iter_mut() { for b in &node.breaks { if let Some(v) = b.values.first() { node.k.set(&b.param, &json!(*v)) } } }
    }

    pub fn set_param(&mut self, node: &str, id: &str, v: &Value) { if let Some(i) = self.index(node) { self.n[i].k.set(id, v) } }

    /// Listen to one audio-rate output (both channels) or back to the speakers (None). False if it cannot.
    pub fn monitor(&mut self, node: Option<&str>, port: Option<&str>) -> bool {
        let mut next = None;
        if let Some(id) = node {
            let Some(i) = self.index(id) else {
                // not running here: a pre-rendered audio output (the node's first when no port is named)
                let Some(j) = self.ext_audio.iter().position(|(n, p, _)| n == id && port.is_none_or(|q| q == p)) else { return false };
                let next = Some((EXT, j));
                if next != self.mon && self.monitor_fade > 0 && self.t > 0.0 { self.mon_from = self.mon; self.mon_left = self.monitor_fade; self.mon_total = self.monitor_fade }
                self.mon = next;
                return true
            };
            let k = match port { None => Some(0), Some(p) => self.n[i].out_names.iter().position(|x| x == p) };
            let Some(k) = k else { return false };
            if k >= self.n[i].outs.len() || !self.n[i].audio { return false }
            next = Some((i, k));
        }
        if next != self.mon && self.monitor_fade > 0 && self.t > 0.0 { self.mon_from = self.mon; self.mon_left = self.monitor_fade; self.mon_total = self.monitor_fade }
        self.mon = next;
        true
    }
    pub fn monitoring(&self) -> bool { self.mon.is_some() }

    pub fn watch(&mut self, node: &str, port: &str) -> bool {
        let Some(i) = self.index(node) else { return false };
        let Some(o) = self.n[i].out_names.iter().position(|x| x == port) else { return false };
        self.watch_node = i as isize; self.watch_out = o; self.watch_prev = f64::NAN; self.edge_seen = false; true
    }
    pub fn unwatch(&mut self) { self.watch_node = -1; self.edge_seen = false }
    pub fn next_control_start(&self) -> f64 {
        let (ar, cr) = (self.plan.audio_hz, self.plan.control_hz);
        let c = ((self.t * cr) / ar - 1e-9).ceil();
        f64::max(self.t, ((c * ar) / cr + 1e-9).floor())
    }
    pub fn control_chunk(&self) -> f64 {
        let (ar, cr) = (self.plan.audio_hz, self.plan.control_hz);
        let c = ((self.t * cr) / ar - 1e-9).ceil();
        f64::max(1.0, (((c + 1.0) * ar) / cr + 1e-9).floor() - self.t)
    }

    // ------------------------------------------------------------ rendering

    /// Render `frames` samples into the channel buffers from `offset`. `clock`: device time at the start.
    pub fn process(&mut self, out: &mut [&mut [f32]], frames: usize, clock: Option<f64>, offset: usize) {
        let t0 = self.t;
        for ch in out.iter_mut() { for x in ch[offset..offset + frames].iter_mut() { *x = 0.0 } }
        let mut done = 0usize;
        while done < frames {
            while self.split_at < self.splits.len() && self.splits[self.split_at].pos <= self.t {
                let s = &self.splits[self.split_at]; let (node, v) = (s.node, s.value.clone());
                let param = std::mem::take(&mut self.splits[self.split_at].param);
                self.n[node].k.set(&param, &v);
                self.splits[self.split_at].param = param;
                self.split_at += 1;
            }
            let mut m = usize::min(self.sub, frames - done);
            if self.split_at < self.splits.len() { m = usize::min(m, (self.splits[self.split_at].pos - self.t) as usize) }
            if self.plan.looping { m = usize::min(m, f64::max(1.0, self.loop_len() - self.t) as usize) }
            self.live_off = offset + done; // the live input is this whole callback's: a split callback reads on
            self.step(m);
            let fading = self.mon_left > 0; let f0 = self.mon_total - self.mon_left;
            for side in 0..(if fading { 2 } else { 1 }) {
                let src = if side == 0 { self.mon } else { self.mon_from };
                let total = self.mon_total as f64;
                let w0 = if side == 0 { if fading { (f0 + 1) as f64 / total } else { 1.0 } } else { 1.0 - (f0 + 1) as f64 / total };
                let dw = if fading { (if side == 0 { 1.0 } else { -1.0 }) / total } else { 0.0 };
                let wt = |i: usize, left: usize| if i < left { w0 + dw * i as f64 } else if side == 0 { 1.0 } else { 0.0 };
                if let Some((EXT, j)) = src {
                    let data = &self.ext_audio[j].2; let t0 = self.t as usize;
                    // a live take while a live input is given: that input, at the take's gain
                    let live = if self.live_on { self.ext_live[j].as_ref() } else { None };
                    for ch in out.iter_mut() { for i in 0..m { let w = wt(i, self.mon_left); let x = match live.and_then(|l| l.gain_at((t0 + i) as f64)) { Some(g) => g * self.live_buf.get(offset + done + i).copied().unwrap_or(0.0), None => data.get(t0 + i).copied().unwrap_or(0.0) }; ch[offset + done + i] = (ch[offset + done + i] as f64 + x * w) as f32 } }
                } else if let Some((ni, k)) = src {
                    let buf = &self.n[ni].outs[k];
                    for ch in out.iter_mut() { for i in 0..m { let w = wt(i, self.mon_left); ch[offset + done + i] = (ch[offset + done + i] as f64 + buf[i] * w) as f32 } }
                } else {
                    for &(chn, ni, pi, gain) in &self.outputs {
                        let Some(ch) = out.get_mut(chn) else { continue };
                        let buf = &self.n[ni].outs[pi];
                        for i in 0..m { let w = wt(i, self.mon_left); ch[offset + done + i] = (ch[offset + done + i] as f64 + buf[i] * gain * w) as f32 }
                    }
                }
            }
            if fading { self.mon_left = self.mon_left.saturating_sub(m) }
            done += m;
            self.t += m as f64;
            if self.plan.looping && self.t >= self.loop_len() {
                self.t = 0.0; self.rewind_splits();
                // live motions' values are by position in this pass: none carries into the next
                for (_, _, x) in self.live_exts.iter_mut() { x.from = 0; x.to = 0 }
            }
        }
        if !self.taps_paused {
            let ar = self.plan.audio_hz; let t_end = self.t / ar; let n = self.tap_src.len();
            if let Some(tb) = self.tap_buf.as_mut() {
                let h = tb[2] as usize;
                if h > 0 {
                    let at = tb[3] as usize + ((tb[0] as usize % h) * (2 + n));
                    tb[at] = match clock { Some(c) => c + frames as f64 / ar, None => (t0 + frames as f64) / ar };
                    tb[at + 1] = t_end;
                    for i in 0..n { tb[at + 2 + i] = tb[TAP_HEADER + i] }
                }
                tb[1] = t_end; tb[0] += 1.0;
            }
        }
    }

    fn step(&mut self, m: usize) {
        let (ar, cr) = (self.plan.audio_hz, self.plan.control_hz);
        let mut c_start = ((self.t * cr) / ar - 1e-9).ceil(); let mut c_end = (((self.t + m as f64) * cr) / ar - 1e-9).ceil();
        let n_ctl = js_round(self.plan.duration_s * cr);
        if c_end > n_ctl && self.t < self.loop_len() { c_end = f64::max(c_start, n_ctl); c_start = f64::min(c_start, c_end) }
        let ctl = (c_end - c_start) as usize;
        self.c_start = c_start;
        for u in 0..self.order.len() {
            let o = self.order[u];
            if o < 0 { self.step_cluster((-o - 1) as usize, m); continue }
            let o = o as usize;
            let n = if self.n[o].audio { m } else { ctl };
            self.read_inputs(o, m, ctl);
            if n > 0 || self.n[o].consumes_other { self.run(o, n, 0) }
            self.check_watch(o, n);
        }
        for i in 0..self.n.len() {
            for fi in 0..self.n[i].feeds.len() {
                let (src, port, internal, has) = { let f = &self.n[i].feeds[fi]; (f.src, f.src_port, f.internal, f.ring.is_some()) };
                if !has || internal { continue }
                let s = src as usize; let sn = if self.n[s].audio { m } else { ctl };
                let o: *const f64 = self.n[s].outs[port].as_ptr();
                let ring = self.n[i].feeds[fi].ring.as_mut().unwrap(); let l = ring.buf.len();
                for j in 0..sn { ring.buf[ring.w] = unsafe { *o.add(j) }; ring.w = (ring.w + 1) % l }
            }
        }
        self.publish_taps(m, c_end, ctl);
    }

    /// Call node `o`'s kernel on `n` samples with its prepared inputs, writing outputs from `off`.
    fn run(&mut self, o: usize, n: usize, off: usize) {
        let node = &mut self.n[o];
        let mut ins: [Option<&[f64]>; 8] = [None; 8];
        for (k, &(p, len)) in node.ins.iter().enumerate().take(8) { if !p.is_null() { ins[k] = Some(unsafe { std::slice::from_raw_parts(p, len) }) } }
        let no = node.outs.len().min(4);
        let mut ptrs: [(*mut f64, usize); 4] = [(std::ptr::null_mut(), 0); 4];
        for (k, v) in node.outs.iter_mut().enumerate().take(no) { ptrs[k] = (unsafe { v.as_mut_ptr().add(off) }, v.len() - off) }
        let mut outs: [&mut [f64]; 4] = [&mut [], &mut [], &mut [], &mut []];
        for k in 0..no { outs[k] = unsafe { std::slice::from_raw_parts_mut(ptrs[k].0, ptrs[k].1) } }
        node.k.process(&ins[..node.feeds.len().min(8)], &node.in_n, &mut outs[..no], n);
        if let Some((rn, rec)) = self.record.as_mut() { if *rn == o { for (k, r) in rec.iter_mut().enumerate().take(no) { r.extend_from_slice(&outs[k][..n]) } } }
    }
    /// Start recording a node's outputs (verification).
    pub fn record_node(&mut self, id: &str) -> bool { match self.index(id) { Some(i) => { self.record = Some((i, vec![vec![]; self.n[i].outs.len()])); true } None => false } }
    pub fn out_names(&self, id: &str) -> Vec<String> { self.index(id).map(|i| self.n[i].out_names.clone()).unwrap_or_default() }

    /// An external's block into its scratch (`len` samples from `start`, `delay` earlier). A take marked live plays
    /// the live input in place of its recording, sample for sample with this callback; behind a delayed edge it keeps
    /// what it played (live or recording) so the live input is delayed like the recording.
    fn read_ext(f: &mut Feed, len: usize, start: isize, live_on: bool, live_buf: &[f64], live_off: usize, lx: Option<&LiveExt>) {
        let ext = f.ext.as_ref().unwrap();
        let live = if live_on { f.live.as_ref() } else { None };
        let rec = |q: isize| if q >= 0 && (q as usize) < ext.len() { ext[q as usize] } else { 0.0 };
        // the live input at its gain there, or where the take's time ranges switch it off, its recording
        let lv = |l: &crate::plan::LiveInput, q: isize, i: usize| match l.gain_at(q as f64) { Some(g) => g * live_buf.get(live_off + i).copied().unwrap_or(0.0), None => rec(q) };
        if let Some(h) = f.hist.as_mut() {
            let l = h.buf.len();
            for i in 0..len {
                let q = start + i as isize;
                h.buf[(h.w + i) % l] = match live { Some(x) => lv(x, q, i), None => rec(q) };
            }
            if live.is_some() { for i in 0..len { f.scratch[i] = h.buf[(h.w + i + l - f.delay % l) % l] } }
            h.w = (h.w + len) % l;
            if live.is_some() { return }
        } else if let Some(x) = live { for i in 0..len { f.scratch[i] = lv(x, start + i as isize, i) } return }
        if let (Some(x), true) = (lx, live_on) {
            // a motion the audience moves: what the host computed, where it has come; else no collision / the rendered centre
            for i in 0..len {
                let j = start as i64 + i as i64; let jd = j - f.delay as i64;
                f.scratch[i] = if jd >= x.from && jd < x.to { x.buf[(jd as usize) % LIVE_EXT] } else if x.hold && jd >= 0 && (jd as usize) < ext.len() { ext[jd as usize] } else { 0.0 };
            }
            return
        }
        for i in 0..len { let j = start + i as isize - f.delay as isize; f.scratch[i] = if j >= 0 && (j as usize) < ext.len() { ext[j as usize] } else { 0.0 } }
    }

    fn read_inputs(&mut self, o: usize, m: usize, ctl: usize) {
        let c_start = self.c_start as isize; let t = self.t as isize;
        for k in 0..self.n[o].feeds.len() {
            if self.n[o].feeds[k].ext.is_some() {
                let f = &mut self.n[o].feeds[k];
                let audio = f.ext_audio; let len = if audio { m } else { ctl }; let start = if audio { t } else { c_start };
                let lx = f.lx.map(|i| &self.live_exts[i].2);
                Self::read_ext(f, len, start, self.live_on, &self.live_buf, self.live_off, lx);
                let p = f.scratch.as_ptr(); let sl = f.scratch.len();
                self.n[o].ins[k] = (p, sl); self.n[o].in_n[k] = len;
                continue;
            }
            let (src, port, has_ring) = { let f = &self.n[o].feeds[k]; (f.src, f.src_port, f.ring.is_some()) };
            if src < 0 { self.n[o].ins[k] = (std::ptr::null(), 0); self.n[o].in_n[k] = 0; continue }
            let s = src as usize; let sn = if self.n[s].audio { m } else { ctl };
            let cur = self.n[s].outs[port].as_ptr(); let cur_len = self.n[s].outs[port].len();
            if !has_ring { self.n[o].ins[k] = (cur, cur_len); self.n[o].in_n[k] = sn; continue }
            Self::read_ring(&mut self.n[o].feeds[k], cur, sn);
            let f = &self.n[o].feeds[k];
            let p = (f.scratch.as_ptr(), f.scratch.len());
            self.n[o].ins[k] = p; self.n[o].in_n[k] = sn;
        }
    }

    /// sample i of the scratch = the producer's output `delay` samples earlier (ring, or its current block if `ahead`)
    fn read_ring(f: &mut Feed, cur: *const f64, sn: usize) {
        let ring = f.ring.as_ref().unwrap(); let l = ring.buf.len() as isize;
        for i in 0..sn {
            let j = i as isize - f.delay as isize;
            f.scratch[i] = if j >= 0 && f.ahead { unsafe { *cur.add(j as usize) } } else { let r = (((ring.w as isize + j) % l) + l) % l; ring.buf[r as usize] };
        }
    }

    fn check_watch(&mut self, o: usize, n: usize) {
        if self.watch_node >= 0 && self.watch_node as usize == o {
            let out = &self.n[o].outs[self.watch_out];
            for &v in out.iter().take(n) { if v > 0.5 && self.watch_prev <= 0.5 { self.edge_seen = true } self.watch_prev = if self.watch_prev.is_nan() && v > 0.5 { 1.0 } else { v } }
        }
    }

    fn step_cluster(&mut self, ci: usize, m: usize) {
        let d = self.clusters[ci].d; let count = self.clusters[ci].nodes.len(); let me = ci + 1;
        let t = self.t as isize;
        for a in 0..count {
            let i = self.clusters[ci].nodes[a];
            for k in 0..self.n[i].feeds.len() {
                let (internal, src, ring, port) = { let f = &self.n[i].feeds[k]; (f.internal, f.src, f.ring.is_some(), f.src_port) };
                if internal || (src >= 0 && self.n[src as usize].audio && !ring && self.cluster_of[src as usize] == me) { continue }
                if self.n[i].feeds[k].ext.is_some() {
                    let f = &mut self.n[i].feeds[k];
                    let lx = f.lx.map(|q| &self.live_exts[q].2);
                    Self::read_ext(f, m, t, self.live_on, &self.live_buf, self.live_off, lx);
                    continue;
                }
                if ring { let cur = self.n[src as usize].outs[port].as_ptr(); Self::read_ring(&mut self.n[i].feeds[k], cur, m) }
            }
        }
        let mut off = 0usize;
        while off < m {
            let len = usize::min(d, m - off);
            for a in 0..count {
                let i = self.clusters[ci].nodes[a];
                for k in 0..self.n[i].feeds.len() {
                    let f = &self.n[i].feeds[k];
                    let (ptr, avail): (*const f64, usize) = if f.internal {
                        let f = &mut self.n[i].feeds[k]; let ring = f.ring.as_ref().unwrap(); let l = ring.buf.len() as isize;
                        for j in 0..len { let r = (((ring.w as isize - f.delay as isize + j as isize) % l) + l) % l; f.scratch[j] = ring.buf[r as usize] }
                        self.n[i].in_n[k] = len;
                        self.n[i].ins[k] = (self.n[i].feeds[k].scratch.as_ptr(), len);
                        continue;
                    } else if f.src >= 0 && f.ring.is_none() {
                        // a loop member's same sub-block, or a zero-delay source outside the loop: its output at this offset
                        let b = &self.n[f.src as usize].outs[f.src_port]; (unsafe { b.as_ptr().add(off) }, b.len() - off)
                    } else if f.src < 0 && f.ext.is_none() { (std::ptr::null(), 0) }
                    else { (unsafe { f.scratch.as_ptr().add(off) }, f.scratch.len() - off) };
                    self.n[i].ins[k] = (ptr, avail);
                    self.n[i].in_n[k] = if ptr.is_null() { 0 } else { len };
                }
                self.run(i, len, off);
            }
            for a in 0..count {
                let i = self.clusters[ci].nodes[a];
                for k in 0..self.n[i].feeds.len() {
                    if !self.n[i].feeds[k].internal { continue }
                    let (src, port) = (self.n[i].feeds[k].src as usize, self.n[i].feeds[k].src_port);
                    let o: *const f64 = self.n[src].outs[port].as_ptr();
                    let ring = self.n[i].feeds[k].ring.as_mut().unwrap(); let l = ring.buf.len();
                    for j in 0..len { ring.buf[ring.w] = unsafe { *o.add(off + j) }; ring.w = (ring.w + 1) % l }
                }
            }
            off += d;
        }
        for a in 0..count { let i = self.clusters[ci].nodes[a]; self.check_watch(i, m) }
    }

    fn publish_taps(&mut self, m: usize, c_end: f64, ctl: usize) {
        if self.taps_paused { return }
        let Some(tb) = self.tap_buf.as_mut() else { return };
        for (i, (node, out, ext, audio, live)) in self.tap_src.iter().enumerate() {
            if let (Some(g), true) = (live.as_ref().and_then(|l| l.gain_at(self.t + m as f64 - 1.0)), self.live_on) { tb[TAP_HEADER + i] = g * self.live_buf.get(self.live_off + m - 1).copied().unwrap_or(0.0) }
            else if let Some(e) = ext {
                let j = if *audio { self.t + m as f64 - 1.0 } else { c_end - 1.0 };
                if j >= 0.0 && (j as usize) < e.len() { tb[TAP_HEADER + i] = e[j as usize] }
            } else if *node >= 0 && *out >= 0 {
                let nd = &self.n[*node as usize]; let c = if nd.audio { m } else { ctl };
                if c > 0 { tb[TAP_HEADER + i] = nd.outs[*out as usize][c - 1] }
            }
        }
    }

    /// Attach a tap buffer (the live view's layout, tapBufferSize). `header` false: layout written later.
    pub fn set_tap_buffer(&mut self, buf: Option<Vec<f64>>, header: bool) {
        let taps = self.plan.taps.clone().unwrap_or_default();
        self.tap_buf = buf.filter(|b| b.len() >= TAP_HEADER + taps.len());
        if self.tap_buf.is_some() && header { self.write_tap_header() }
        self.tap_src = taps.iter().map(|tp| {
            if tp.ext == Some(true) {
                let e = self.plan.externals.iter().find(|x| x.node == tp.node && x.port == tp.port).map(|x| x.data.clone());
                let live = if tp.domain == "audio" { self.plan.live_inputs.iter().find(|l| l.node == tp.node && l.port == tp.port).cloned() } else { None };
                (-1, -1, e, tp.domain == "audio", live)
            } else {
                match self.index(&tp.node) { Some(i) => (i as isize, self.n[i].out_names.iter().position(|x| *x == tp.port).map_or(-1, |x| x as isize), None, tp.domain == "audio", None), None => (-1, -1, None, tp.domain == "audio", None) }
            }
        }).collect();
    }
    pub fn tap_buffer(&self) -> Option<&[f64]> { self.tap_buf.as_deref() }
    fn write_tap_header(&mut self) {
        let n = self.plan.taps.as_ref().map_or(0, |t| t.len());
        let tb = self.tap_buf.as_mut().unwrap();
        let b = TAP_HEADER + n; let h = usize::min(TAP_HISTORY, (tb.len() - b) / (2 + n));
        if tb[3] != b as f64 || tb[2] != h as f64 { tb[2] = h as f64; tb[3] = b as f64 }
    }
    pub fn resume_taps(&mut self) { self.taps_paused = false; if self.tap_buf.is_some() { self.write_tap_header() } }

    // ------------------------------------------------------------ continuing from another graph

    /// Prepare continuing from `prev` (a rebuilt plan during playback): which kernel states and rings carry.
    pub fn prepare_adopt(&self, prev: &Graph) -> AdoptPlan {
        let mut copies = vec![]; let mut rings = vec![]; let mut hists = vec![];
        for (i, node) in self.n.iter().enumerate() {
            let Some(j) = prev.index(&node.id) else { continue };
            let old = &prev.n[j];
            if old.key != node.key || old.audio != node.audio { continue }
            if has_state(&node.key) { copies.push((i, j)) }
            for (k, f) in node.feeds.iter().enumerate() {
                if f.hist.is_some() {
                    // a live take behind a delayed edge: what it played carries over (else silence for the delay)
                    let Some(ok) = old.in_names.iter().position(|x| *x == node.in_names[k]) else { continue };
                    let of = &old.feeds[ok];
                    if of.hist.is_some() && of.hist_of == f.hist_of && of.delay == f.delay { hists.push(((i, k), (j, ok), f.delay)) }
                    continue;
                }
                if f.ring.is_none() { continue }
                let Some(ok) = old.in_names.iter().position(|x| *x == node.in_names[k]) else { continue };
                let of = &old.feeds[ok];
                if of.ring.is_none() || of.delay != f.delay || of.src < 0 || f.src < 0 { continue }
                let (ps, ns) = (&prev.n[of.src as usize], &self.n[f.src as usize]);
                if ps.id != ns.id || ps.out_names[of.src_port] != ns.out_names[f.src_port] { continue }
                rings.push(((i, k), (j, ok), f.delay));
            }
        }
        AdoptPlan { nodes: copies.len(), rings_n: rings.len() + hists.len(), copies, rings, hists }
    }
    /// Copy the prepared state over now (allocation-free).
    pub fn finish_adopt(&mut self, prev: &Graph, a: &AdoptPlan) -> (usize, usize) {
        self.t = prev.t;
        if self.plan.looping && self.t >= self.loop_len() { self.t = 0.0 }
        if !self.splits.is_empty() { self.rewind_splits() }
        for &(i, j) in &a.copies { let from = &*prev.n[j].k; self.n[i].k.copy_state(from) }
        for &((i, k), (j, ok), delay) in &a.rings {
            let from = prev.n[j].feeds[ok].ring.as_ref().unwrap(); let (fl, fw) = (from.buf.len() as isize, from.w as isize);
            let to = self.n[i].feeds[k].ring.as_mut().unwrap(); let ml = to.buf.len() as isize;
            for q in 0..delay as isize { let r = (((fw - delay as isize + q) % fl) + fl) % fl; to.buf[((to.w as isize - delay as isize + q + ml * 2) % ml) as usize] = from.buf[r as usize] }
        }
        for &((i, k), (j, ok), delay) in &a.hists {
            let from = prev.n[j].feeds[ok].hist.as_ref().unwrap(); let (fl, fw) = (from.buf.len() as isize, from.w as isize);
            let to = self.n[i].feeds[k].hist.as_mut().unwrap(); let ml = to.buf.len() as isize;
            for q in 0..delay as isize { let r = (((fw - delay as isize + q) % fl) + fl) % fl; to.buf[((to.w as isize - delay as isize + q + ml * 2) % ml) as usize] = from.buf[r as usize] }
        }
        if self.tap_buf.is_some() { self.write_tap_header() }
        (a.nodes, a.rings_n)
    }

    /// The whole running state as plain values (the TypeScript exportState layout: interchangeable).
    pub fn export_state(&self) -> Value {
        let mut kernels = vec![]; let mut rings = vec![];
        for (i, node) in self.n.iter().enumerate() {
            if has_state(&node.key) { kernels.push(json!({ "node": i, "id": node.id, "v": Value::Object(node.k.fields()) })) }
            for (k, f) in node.feeds.iter().enumerate() { if let Some(r) = &f.ring { rings.push(json!({ "node": i, "feed": k, "buf": r.buf, "w": r.w })) } }
        }
        json!({ "plan_nodes": self.n.len(), "t": self.t, "kernels": kernels, "rings": rings })
    }
    /// Take over an exported state (same plan); false (and nothing changed) if it does not fit.
    pub fn import_state(&mut self, s: &Value) -> bool {
        let empty = vec![];
        let kernels = s.get("kernels").and_then(|v| v.as_array()).unwrap_or(&empty);
        let rings = s.get("rings").and_then(|v| v.as_array()).unwrap_or(&empty);
        if s.get("plan_nodes").and_then(|v| v.as_u64()) != Some(self.n.len() as u64) { return false }
        for k in kernels { let i = k["node"].as_u64().unwrap_or(u64::MAX) as usize; if self.n.get(i).map(|x| x.id.as_str()) != k["id"].as_str() { return false } }
        for r in rings {
            let (i, k) = (r["node"].as_u64().unwrap_or(u64::MAX) as usize, r["feed"].as_u64().unwrap_or(u64::MAX) as usize);
            let ok = self.n.get(i).and_then(|n| n.feeds.get(k)).and_then(|f| f.ring.as_ref()).map(|ring| Some(ring.buf.len()) == r["buf"].as_array().map(|b| b.len()));
            if ok != Some(true) { return false }
        }
        self.t = s["t"].as_f64().unwrap_or(0.0);
        if !self.splits.is_empty() { self.rewind_splits() }
        for k in kernels { let i = k["node"].as_u64().unwrap() as usize; if let Some(v) = k["v"].as_object() { self.n[i].k.set_fields(v) } }
        for r in rings {
            let (i, k) = (r["node"].as_u64().unwrap() as usize, r["feed"].as_u64().unwrap() as usize);
            let ring = self.n[i].feeds[k].ring.as_mut().unwrap();
            for (d, v) in ring.buf.iter_mut().zip(r["buf"].as_array().unwrap()) { *d = kernels::num(v) }
            ring.w = r["w"].as_u64().unwrap_or(0) as usize;
        }
        true
    }
}

pub struct AdoptPlan { copies: Vec<(usize, usize)>, rings: Vec<((usize, usize), (usize, usize), usize)>, hists: Vec<((usize, usize), (usize, usize), usize)>, pub nodes: usize, pub rings_n: usize }

fn has_state(key: &str) -> bool {
    matches!(key.split('@').next().unwrap_or(""), "Oscillator" | "Noise" | "Integrator" | "Biquad" | "Delay" | "Adsr" | "Slew" | "ToAudio" | "ToControl" | "Steps" | "Chance" | "Place" | "Faust" | "MacroVoice" | "RingsVoice" | "SpectralField" | "TimeLens")
}
fn js_round(x: f64) -> f64 { kernels::js_round(x) }
#[allow(dead_code)]
fn _unused(_: Map<String, Value>) {}
