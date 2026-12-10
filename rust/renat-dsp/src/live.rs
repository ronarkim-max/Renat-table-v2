//! Plan swaps, jumps, repeats and monitoring while playing — Rust port of `LiveGraph`
//! (src/core/rtswap.ts). A new plan replaces the playing graph now (continuing its state), at a boundary
//! (`every` frames), at the first control sample after a rising edge of a gate (`edge`), at a timeline
//! position (`at`), or when fired (`hold`). Preparation happens in `set` (message side); `process` only
//! copies numbers at the swap.

use crate::graph::{AdoptPlan, Graph};
use serde_json::Value;

#[derive(Debug, PartialEq)]
pub enum SwapResult { Now { nodes: usize, rings: usize }, Fresh, Scheduled { at: f64 }, Armed { node: String, port: String }, Held, Error(String) }

#[derive(Default, Clone)]
pub struct SwapWhen { pub every: f64, pub edge: Option<(String, String)>, pub at: Option<f64> }

#[derive(Debug, PartialEq, Clone, Copy)]
pub struct Swapped { pub nodes: usize, pub rings: usize, pub at: f64, pub sought: bool }

struct Pending { left: f64, edge: bool, held: bool, next: Box<Graph>, prep: AdoptPlan }
struct Seeking { next: Box<Graph>, target: f64, scratch: [Vec<f32>; 2] }
struct XFade { from: Box<Graph>, left: usize, total: usize, scratch: [Vec<f32>; 2], gen: u64 }
pub struct Loop { pub a: f64, pub b: f64, start: Box<Graph>, prep: AdoptPlan, pub ready: bool, pub wrapped: bool }

pub struct LiveGraph {
    pub g: Option<Box<Graph>>,
    pending: Option<Pending>,
    seeking: Option<Seeking>,
    pub ff_blocks: usize,
    pub seek_fade: usize,
    xfade: Option<XFade>,
    gen: u64,
    pub lp: Option<Loop>,
    pub loop_fade: usize,
    loop_scratch: [Vec<f32>; 2],
    mon: Option<(String, Option<String>)>,
    pub monitor_fade: usize,
}

impl Default for LiveGraph { fn default() -> Self { Self::new() } }

impl LiveGraph {
    pub fn new() -> Self {
        LiveGraph { g: None, pending: None, seeking: None, ff_blocks: 16, seek_fade: 0, xfade: None, gen: 0, lp: None, loop_fade: 0, loop_scratch: [vec![0.0; 128], vec![0.0; 128]], mon: None, monitor_fade: 0 }
    }
    pub fn seeking(&self) -> bool { self.seeking.is_some() }
    pub fn pending(&self) -> bool { self.pending.is_some() }
    pub fn fast_forwarding(&self) -> bool { self.seeking.is_some() || (self.lp.as_ref().is_some_and(|l| !l.ready) && self.pending.is_none()) }
    pub fn loop_armed(&self) -> bool { self.lp.as_ref().is_some_and(|l| l.ready) }
    pub fn monitored(&self) -> Option<&str> { self.mon.as_ref().map(|m| m.0.as_str()) }

    /// Jump: a fresh graph runs silently to `target`, then takes over (exactly what playback from the start plays there).
    pub fn seek(&mut self, mut next: Box<Graph>, target: f64) {
        self.lp = None; self.xfade = None;
        if self.pending.as_ref().is_some_and(|p| p.edge) { if let Some(g) = self.g.as_mut() { g.unwatch() } }
        self.pending = None;
        self.keep_monitor(&mut next);
        next.taps_paused = true;
        let l = next.loop_len();
        let t = js_round(target);
        let target = f64::max(0.0, f64::min(t, if next.plan.looping && l > 0.0 { l - 1.0 } else { t }));
        let size = usize::max(next.max_block, 2048);
        self.seeking = Some(Seeking { next, target, scratch: [vec![0.0; size], vec![0.0; size]] });
        if self.g.is_none() { self.fast_forward_first() }
    }
    fn fast_forward_first(&mut self) {
        // nothing playing yet: run the new graph straight to its target and make it the playing one
        let mut sk = self.seeking.take().unwrap();
        while sk.next.position() < sk.target { let m = f64::min(sk.next.max_block as f64, sk.target - sk.next.position()) as usize; let [a, b] = &mut sk.scratch; sk.next.process(&mut [&mut a[..], &mut b[..]], m, None, 0) }
        let mut g = sk.next; g.resume_taps();
        if self.mon.is_some() && !g.monitoring() { self.mon = None }
        self.g = Some(g);
    }
    /// Advance the seeking graph by up to `blocks` blocks; true when it reached its target and took over.
    fn fast_forward(&mut self, blocks: usize) -> bool {
        let sk = self.seeking.as_mut().unwrap();
        let mut b = 0;
        while b < blocks && sk.next.position() < sk.target {
            let m = f64::min(sk.next.max_block as f64, sk.target - sk.next.position()) as usize;
            let [x, y] = &mut sk.scratch; sk.next.process(&mut [&mut x[..], &mut y[..]], m, None, 0); b += 1;
        }
        if sk.next.position() < sk.target { return false }
        let sk = self.seeking.take().unwrap();
        let old = self.g.take();
        if let Some(mut old) = old { if self.seek_fade > 0 { old.taps_paused = true; self.gen += 1; self.xfade = Some(XFade { from: old, left: self.seek_fade, total: self.seek_fade, scratch: sk.scratch, gen: self.gen }) } }
        let mut g = sk.next; g.resume_taps();
        if self.mon.is_some() && !g.monitoring() { self.mon = None }
        self.g = Some(g);
        true
    }

    /// Repeat [a, b) (samples): the start state is made once; at every `b` it is copied back. False if it cannot be set now.
    pub fn set_loop(&mut self, mut start: Box<Graph>, a: f64, b: f64) -> bool {
        let a = f64::max(0.0, js_round(a)); let mut b = js_round(b);
        let Some(g) = self.g.as_ref() else { return false };
        if self.pending.is_some() || self.seeking.is_some() || !(b > a) { return false }
        if g.plan.looping && b > g.loop_len() { b = g.loop_len() }
        start.taps_paused = true;
        let prep = g.prepare_adopt(&start);
        self.lp = Some(Loop { a, b, start, prep, ready: false, wrapped: false });
        true
    }
    pub fn clear_loop(&mut self) { self.lp = None }
    fn loop_ready(&mut self) -> bool {
        let ff = self.ff_blocks;
        let l = self.lp.as_mut().unwrap();
        if l.ready { return true }
        let mut k = 0;
        while k < ff && l.start.position() < l.a {
            let m = f64::min(l.start.max_block as f64, l.a - l.start.position()) as usize;
            let [x, y] = &mut self.loop_scratch; l.start.process(&mut [&mut x[..], &mut y[..]], m, None, 0); k += 1;
        }
        if l.start.position() < l.a { return false }
        l.ready = true;
        let g = self.g.as_mut().unwrap(); let pos = g.position();
        if pos < l.a || pos >= l.b { g.finish_adopt(&l.start, &l.prep); }
        true
    }

    pub fn monitor(&mut self, node: Option<&str>, port: Option<&str>) -> bool {
        if let Some(g) = self.g.as_mut() { g.monitor_fade = self.monitor_fade }
        let ok = match self.g.as_mut() { Some(g) => g.monitor(node, port), None => node.is_none() };
        if !ok { return false }
        self.mon = node.map(|n| (n.to_string(), port.map(|p| p.to_string())));
        if let Some(p) = self.pending.as_mut() { p.next.monitor(node, port); }
        true
    }
    fn keep_monitor(&self, next: &mut Graph) {
        if let Some((n, p)) = &self.mon { if !next.monitor(Some(n), p.as_deref()) { next.monitor(None, None); } }
    }

    pub fn set(&mut self, mut next: Box<Graph>, fresh: bool, hold: bool, when: SwapWhen) -> SwapResult {
        self.lp = None;
        if !fresh { if let Some(target) = self.seeking.as_ref().map(|s| s.target) { self.seek(next, target); return SwapResult::Scheduled { at: target } } }
        self.seeking = None;
        self.keep_monitor(&mut next);
        if self.pending.as_ref().is_some_and(|p| p.edge) { if let Some(g) = self.g.as_mut() { g.unwatch() } }
        self.pending = None;
        if !fresh && hold { if let Some(g) = self.g.as_ref() { let prep = next.prepare_adopt(g); self.pending = Some(Pending { left: f64::INFINITY, edge: false, held: true, next, prep }); return SwapResult::Held } }
        self.schedule(next, fresh, when, None)
    }
    /// A held plan goes in now, at the next boundary, at the next edge, or at a position.
    pub fn fire(&mut self, when: SwapWhen) -> SwapResult {
        match self.pending.take() {
            Some(p) if p.held => self.schedule(p.next, false, when, Some(p.prep)),
            other => { self.pending = other; SwapResult::Error("nothing is held".into()) }
        }
    }
    fn schedule(&mut self, next: Box<Graph>, fresh: bool, o: SwapWhen, prep: Option<AdoptPlan>) -> SwapResult {
        if let (Some(g), false, Some(at)) = (self.g.as_ref(), fresh, o.at) {
            if at.is_finite() {
                let pos = g.position(); let len = js_round(g.plan.duration_s * g.plan.audio_hz);
                let left = if at >= pos { at - pos } else if g.plan.looping { at + len - pos } else { 0.0 };
                let prep = prep.unwrap_or_else(|| next.prepare_adopt(g));
                self.pending = Some(Pending { left, edge: false, held: false, next, prep });
                return SwapResult::Scheduled { at: if left == 0.0 { pos } else { at } };
            }
        }
        if let (true, false, Some((node, port))) = (self.g.is_some(), fresh, o.edge.clone()) {
            if !self.g.as_mut().unwrap().watch(&node, &port) { return SwapResult::Error(format!("no output {node}.{port} in the playing graph to wait for")) }
            let prep = prep.unwrap_or_else(|| next.prepare_adopt(self.g.as_ref().unwrap()));
            self.pending = Some(Pending { left: f64::INFINITY, edge: true, held: false, next, prep });
            return SwapResult::Armed { node, port };
        }
        if let (Some(g), false) = (self.g.as_ref(), fresh) {
            if o.every > 0.0 {
                let pos = g.position(); let left = o.every - (pos % o.every);
                let prep = prep.unwrap_or_else(|| next.prepare_adopt(g));
                self.pending = Some(Pending { left, edge: false, held: false, next, prep });
                return SwapResult::Scheduled { at: pos + left };
            }
        }
        if let (Some(g), false, Some(prep)) = (self.g.as_ref(), fresh, prep) {
            let pos = g.position();
            self.pending = Some(Pending { left: 0.0, edge: false, held: false, next, prep });
            return SwapResult::Scheduled { at: pos };
        }
        let prev = self.g.take();
        let mut next = next;
        let r = match (&prev, fresh) {
            (Some(p), false) => { let a = next.prepare_adopt(p); let (nodes, rings) = next.finish_adopt(p, &a); SwapResult::Now { nodes, rings } }
            _ => SwapResult::Fresh,
        };
        if self.mon.is_some() && !next.monitoring() { self.mon = None }
        self.g = Some(next);
        r
    }

    /// This callback's live input for the playing graph (and one waiting to take over); a jump's silent run gets none.
    /// A live motion's next control samples (Graph::push_live_ext), to the graph playing and the one coming.
    pub fn push_live_ext(&mut self, node: &str, port: &str, values: &[f64]) {
        if let Some(g) = self.g.as_mut() { g.push_live_ext(node, port, values); }
        if let Some(p) = self.pending.as_mut() { p.next.push_live_ext(node, port, values); }
    }
    pub fn set_live_input(&mut self, x: Option<&[f32]>) {
        if let Some(g) = self.g.as_mut() { g.set_live_input(x) }
        if let Some(p) = self.pending.as_mut() { p.next.set_live_input(x) }
        // the old graph still sounding through a cross-fade hears the same room
        if let Some(f) = self.xfade.as_mut() { f.from.set_live_input(x) }
    }
    pub fn set_param(&mut self, node: &str, id: &str, v: &Value) {
        if let Some(g) = self.g.as_mut() { g.set_param(node, id, v) }
        if let Some(p) = self.pending.as_mut() { p.next.set_param(node, id, v) }
        if let Some(s) = self.seeking.as_mut() { s.next.set_param(node, id, v) }
    }

    /// Render one callback; returns the swap if one happened in it.
    pub fn process(&mut self, out: &mut [&mut [f32]], frames: usize, clock: Option<f64>, sr: f64) -> Option<Swapped> {
        let gen_before = self.xfade.as_ref().map(|x| x.gen);
        let r = self.process_inner(out, frames, clock, sr);
        if let (Some(gb), Some(x)) = (gen_before, self.xfade.as_mut()) {
            if x.gen == gb {
                let n = usize::min(frames, usize::min(x.left, x.scratch[0].len()));
                { let [a, b] = &mut x.scratch; x.from.process(&mut [&mut a[..], &mut b[..]], n, None, 0) }
                for i in 0..n {
                    let k = (x.total - x.left + i + 1) as f64 / x.total as f64;
                    for (c, ch) in out.iter_mut().enumerate() { let s = x.scratch.get(c).unwrap_or(&x.scratch[0])[i]; ch[i] = (ch[i] as f64 * k + s as f64 * (1.0 - k)) as f32 }
                }
                x.left -= n;
                if x.left == 0 { self.xfade = None }
            }
        }
        r
    }

    fn process_inner(&mut self, out: &mut [&mut [f32]], frames: usize, clock: Option<f64>, sr: f64) -> Option<Swapped> {
        self.g.as_ref()?;
        let at = |o: usize| clock.map(|c| c + o as f64 / sr);
        if self.seeking.is_some() {
            self.g.as_mut().unwrap().process(out, frames, clock, 0);
            let target = self.seeking.as_ref().unwrap().target;
            let ff = self.ff_blocks;
            return if self.fast_forward(ff) { Some(Swapped { nodes: 0, rings: 0, at: target, sought: true }) } else { None };
        }
        if self.lp.is_some() && self.pending.is_none() && self.loop_ready() {
            let l = self.lp.as_mut().unwrap(); let g = self.g.as_mut().unwrap();
            let f = usize::min(self.loop_fade, ((l.b - l.a) / 4.0).floor() as usize) as f64;
            let mut done = 0usize;
            while done < frames {
                let pos = g.position();
                let m = if pos < l.b { usize::min(frames - done, (l.b - pos) as usize) } else { frames - done };
                g.process(out, m, at(done), done);
                if f > 0.0 {
                    for i in 0..m {
                        let p = pos + i as f64;
                        let k = if p >= l.b - f && p < l.b { (l.b - p) / f } else if p >= l.a && p < l.a + f && l.wrapped { (p - l.a + 1.0) / f } else { 1.0 };
                        if k != 1.0 { for ch in out.iter_mut() { ch[done + i] = (ch[done + i] as f64 * k) as f32 } }
                    }
                }
                done += m;
                if pos < l.b && pos + m as f64 == l.b { g.finish_adopt(&l.start, &l.prep); l.wrapped = true }
            }
            return None;
        }
        if self.pending.as_ref().is_some_and(|p| p.edge) {
            let mut done = 0usize;
            {
                let g = self.g.as_mut().unwrap();
                let p = self.pending.as_mut().unwrap();
                while done < frames {
                    let m = usize::min(frames - done, g.control_chunk() as usize);
                    g.process(out, m, at(done), done);
                    done += m;
                    if g.edge_seen { g.unwatch(); p.edge = false; p.left = g.next_control_start() - g.position(); break }
                }
                if p.edge { return None }
                if p.left > (frames - done) as f64 {
                    if done < frames { g.process(out, frames - done, at(done), done) }
                    p.left -= (frames - done) as f64;
                    return None;
                }
                if p.left > 0.0 { let l = p.left as usize; g.process(out, l, at(done), done) }
            }
            let left = self.pending.as_ref().unwrap().left as usize;
            return Some(self.swap(out, done + left, frames, at(done + left)));
        }
        if self.pending.as_ref().is_some_and(|p| p.held) { self.g.as_mut().unwrap().process(out, frames, clock, 0); return None }
        if let Some(p) = self.pending.as_mut() {
            if p.left < frames as f64 {
                let l = p.left as usize;
                if l > 0 { self.g.as_mut().unwrap().process(out, l, clock, 0) }
                return Some(self.swap(out, l, frames, at(l)));
            }
            p.left -= frames as f64;
        }
        self.g.as_mut().unwrap().process(out, frames, clock, 0);
        None
    }

    fn swap(&mut self, out: &mut [&mut [f32]], done: usize, frames: usize, clock: Option<f64>) -> Swapped {
        let mut prev = self.g.take().unwrap(); prev.unwatch();
        let p = self.pending.take().unwrap();
        let mut next = p.next;
        let (nodes, rings) = next.finish_adopt(&prev, &p.prep);
        let pos = next.position();
        if self.mon.is_some() && !next.monitoring() { self.mon = None }
        if done < frames { next.process(out, frames - done, clock, done) }
        self.g = Some(next);
        Swapped { nodes, rings, at: pos, sought: false }
    }
}

fn js_round(x: f64) -> f64 { crate::kernels::js_round(x) }
