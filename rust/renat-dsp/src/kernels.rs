//! Native signal kernels — Rust port of `src/core/kernels.ts` (and the archived versions in
//! `src/core/primitives-archive`). Same algorithms, same state fields, same parameter names.
//!
//! Realtime contract: memory is allocated in `new`/init only; `process` and `set` never allocate.
//! Transcendental functions come from the `libm` crate (pure Rust), so every target (native, WASM)
//! computes the same bits. The JavaScript engines do not agree with each other (Node 22's V8 and
//! Chrome 158 differ in 4–10 % of sin/exp/pow results, measured 2026-12-10), so the TypeScript path
//! is matched within a tolerance, not bit for bit.

use serde_json::{json, Map, Value};
use std::any::Any;

pub const TAU: f64 = 2.0 * std::f64::consts::PI;

/// Inputs of one block: `None` when unconnected. `in_n[k]`: samples available on input k.
pub type Ins<'a> = [Option<&'a [f64]>];

/// a flat x, y, z, x, y, z … array as points, without copying ([f32; 3] has f32's alignment and no padding)
pub fn as3(v: &[f32]) -> &[[f32; 3]] { unsafe { std::slice::from_raw_parts(v.as_ptr() as *const [f32; 3], v.len() / 3) } }

pub trait Kernel: Send {
    /// live parameter change; must not allocate
    fn set(&mut self, id: &str, v: &Value);
    fn process(&mut self, ins: &Ins, in_n: &[usize], outs: &mut [&mut [f64]], n: usize);
    /// running state as the TypeScript STATE_FIELDS (exportState): field name → value
    fn fields(&self) -> Map<String, Value> { Map::new() }
    fn set_fields(&mut self, _f: &Map<String, Value>) {}
    /// a captured snapshot (the TypeScript `snapshot()` format), restored before the first block
    fn restore(&mut self, _s: &Value) {}
    fn as_any(&self) -> &dyn Any;
    /// copy the running state from a kernel of the same type (graph adopt; allocation-free)
    fn copy_state(&mut self, _from: &dyn Kernel) {}
    /// why the kernel could not start (it is then silent): a Faust program that does not instantiate
    fn error(&self) -> Option<String> { None }
}

// ---------------------------------------------------------------- parameter helpers (JS semantics)

pub fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Bool(b) => if *b { 1.0 } else { 0.0 },
        Value::Null => 0.0,
        Value::String(s) => js_number(s),
        _ => f64::NAN,
    }
}
fn p_num(p: &Map<String, Value>, k: &str) -> f64 { p.get(k).map(num).unwrap_or(f64::NAN) }
fn p_str<'a>(p: &'a Map<String, Value>, k: &str) -> &'a str { p.get(k).and_then(|v| v.as_str()).unwrap_or("") }
fn truthy(v: Option<&Value>) -> bool { matches!(v, Some(Value::Bool(true))) }
fn f(v: &Map<String, Value>, k: &str) -> f64 { v.get(k).map(num).unwrap_or(f64::NAN) }

/// JavaScript `Number(text)` for the tokens used in value lists (decimal, exponent, Infinity, hex).
pub fn js_number(t: &str) -> f64 {
    let s = t.trim();
    if s.is_empty() { return 0.0 }
    if let Some(h) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) { return u64::from_str_radix(h, 16).map(|x| x as f64).unwrap_or(f64::NAN) }
    match s { "Infinity" | "+Infinity" => return f64::INFINITY, "-Infinity" => return f64::NEG_INFINITY, _ => {} }
    // Rust accepts "inf"/"nan"; JavaScript does not
    if s.chars().any(|c| c.is_ascii_alphabetic() && c != 'e' && c != 'E') { return f64::NAN }
    s.parse::<f64>().unwrap_or(f64::NAN)
}
/// JavaScript Math.round (half toward +∞)
pub fn js_round(x: f64) -> f64 { let r = (x + 0.5).floor(); if r - x > 0.5 { r - 1.0 } else { r } }
fn sign(x: f64) -> f64 { if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x } }
fn split_tokens(s: &str) -> impl Iterator<Item = &str> { s.split(|c: char| c.is_whitespace() || c == ',').filter(|t| !t.is_empty()) }
fn val_str(v: Option<&Value>) -> String { match v { Some(Value::String(s)) => s.clone(), Some(Value::Null) | None => String::new(), Some(x) => x.to_string() } }

/// PolyBLEP residual for band-limited saw/square
pub fn blep(t: f64, dt: f64) -> f64 {
    if t < dt { let x = t / dt; return x + x - x * x - 1.0 }
    if t > 1.0 - dt { let x = (t - 1.0) / dt; return x * x + x + x + 1.0 }
    0.0
}

/// 32-bit hash of the seed and an index (the TypeScript `rand`/`u`: Math.imul, >>> 0) → [0, 1)
fn hash01(seed: u32, k: f64) -> f64 {
    let kk = (k as i64) as u32; // ToInt32 then imul: the low 32 bits
    let mut a = seed ^ kk.wrapping_mul(0x9e3779b1);
    a = a.wrapping_add(0x6d2b79f5);
    let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
    t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
    ((t ^ (t >> 14)) as f64) / 4294967296.0
}

// ---------------------------------------------------------------- kernels

#[derive(Clone, Copy, PartialEq)]
enum Shape { Sine, Triangle, Saw, Square }
fn shape_of(s: &str) -> Shape { match s { "sine" => Shape::Sine, "saw" => Shape::Saw, "square" => Shape::Square, _ => Shape::Triangle } }

/// Oscillator 0.1.2 (`phase_mod`); `v010`: 0.1.0 (wraps the phase once per block); `v011`: no phase input.
pub struct Oscillator { freq: f64, amp: f64, offset: f64, phase0: f64, shape: Shape, bandlimit: bool, pub phase: f64, rate: f64, v010: bool, phase_input: bool,
    // 0.1.3 dezipper (kernels.ts Oscillator): amp and offset go to a new value in a straight line over smooth_s
    dezip: bool, smooth_s: f64, a: f64, o: f64, da: f64, dof: f64, left: f64 }
impl Oscillator {
    pub fn new(p: &Map<String, Value>, rate: f64, version: &str) -> Self {
        let dezip = !matches!(version, "0.1.0" | "0.1.1" | "0.1.2");
        Oscillator { freq: p_num(p, "freq"), amp: p_num(p, "amp"), offset: p_num(p, "offset"), phase0: p_num(p, "phase"), shape: shape_of(p_str(p, "shape")),
            bandlimit: truthy(p.get("bandlimit")), phase: p_num(p, "phase"), rate, v010: version == "0.1.0", phase_input: version != "0.1.0" && version != "0.1.1",
            dezip, smooth_s: if dezip { p_num(p, "smooth_s") } else { 0.0 }, a: p_num(p, "amp"), o: p_num(p, "offset"), da: 0.0, dof: 0.0, left: 0.0 }
    }
    fn glide(&mut self) {
        let n = f64::max(0.0, (self.smooth_s * self.rate).round());
        if n < 1.0 { self.a = self.amp; self.o = self.offset; self.left = 0.0; return }
        self.left = n; self.da = (self.amp - self.a) / n; self.dof = (self.offset - self.o) / n;
    }
}
impl Kernel for Oscillator {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) {
        if let Some(o) = from.as_any().downcast_ref::<Oscillator>() { self.phase = o.phase; if self.dezip && o.dezip { self.a = o.a; self.o = o.o; self.da = o.da; self.dof = o.dof; self.left = o.left; } }
    }
    fn set(&mut self, id: &str, v: &Value) {
        match id { "freq" => self.freq = num(v), "amp" => self.amp = num(v), "offset" => self.offset = num(v), "phase" => self.phase0 = num(v),
            "shape" => self.shape = shape_of(v.as_str().unwrap_or("")), "bandlimit" => self.bandlimit = matches!(v, Value::Bool(true)),
            "smooth_s" if self.dezip => self.smooth_s = num(v), _ => {} }
        if self.dezip && (id == "amp" || id == "offset") { self.glide() }
    }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let fm = ins.first().copied().flatten();
        let pm = if self.phase_input { ins.get(1).copied().flatten() } else { None };
        let out = &mut *outs[0];
        for i in 0..n {
            let ph = match pm { Some(pm) => self.phase + pm[i], None => self.phase };
            let x = ph - ph.floor();
            let dt = f64::max(0.0, self.freq + fm.map_or(0.0, |f| f[i])) / self.rate;
            let w = match self.shape {
                Shape::Sine => libm::sin(TAU * x),
                Shape::Saw => 2.0 * x - 1.0 - if self.bandlimit { blep(x, dt) } else { 0.0 },
                Shape::Square => (if x < 0.5 { 1.0 } else { -1.0 }) + if self.bandlimit { blep(x, dt) - blep((x + 0.5) % 1.0, dt) } else { 0.0 },
                Shape::Triangle => 1.0 - 4.0 * (x - 0.5).abs(),
            };
            if self.dezip {
                if self.left > 0.0 { self.left -= 1.0; if self.left == 0.0 { self.a = self.amp; self.o = self.offset } else { self.a += self.da; self.o += self.dof } }
                out[i] = self.o + self.a * w;
            } else { out[i] = self.offset + self.amp * w; }
            self.phase += dt;
            if !self.v010 && self.phase >= 1.0 { self.phase -= self.phase.floor() }
        }
        if self.v010 { self.phase -= self.phase.floor() }
    }
    fn fields(&self) -> Map<String, Value> {
        if self.dezip { obj(json!({ "phase": self.phase, "a": self.a, "o": self.o, "da": self.da, "dof": self.dof, "left": self.left })) } else { obj(json!({ "phase": self.phase })) }
    }
    fn set_fields(&mut self, s: &Map<String, Value>) {
        self.phase = f(s, "phase");
        if self.dezip && s.contains_key("a") { self.a = f(s, "a"); self.o = f(s, "o"); self.da = f(s, "da"); self.dof = f(s, "dof"); self.left = f(s, "left"); }
    }
    fn restore(&mut self, s: &Value) {
        let Some(o) = s.as_object() else { return };
        self.phase = f(o, "phase");
        if !self.dezip { return }
        // (a state captured before 0.1.3 has only the phase: the values stand where they are set)
        if o.contains_key("a") { self.a = f(o, "a"); self.o = f(o, "o"); self.da = f(o, "da"); self.dof = f(o, "dof"); self.left = f(o, "left"); }
        else { self.a = self.amp; self.o = self.offset; self.left = 0.0; }
    }
}

pub struct Noise { amp: f64, nrate: f64, white: bool, seed: u32, pub t: f64, pub k: f64, rate: f64 }
impl Noise {
    pub fn new(p: &Map<String, Value>, seed: f64, rate: f64) -> Self {
        Noise { amp: p_num(p, "amp"), nrate: p_num(p, "rate"), white: p_str(p, "kind") == "white", seed: js_u32(seed), t: 0.0, k: 0.0, rate }
    }
}
fn js_u32(x: f64) -> u32 { if !x.is_finite() { 0 } else { (x.trunc() as i64) as u32 } }
impl Kernel for Noise {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Noise>() { self.t = o.t; self.k = o.k; } }
    fn set(&mut self, id: &str, v: &Value) { match id { "amp" => self.amp = num(v), "rate" => self.nrate = num(v), "kind" => self.white = v.as_str() == Some("white"), _ => {} } }
    fn process(&mut self, _ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let out = &mut *outs[0];
        if self.white {
            for o in out.iter_mut().take(n) { *o = self.amp * (hash01(self.seed, self.k) * 2.0 - 1.0); self.k += 1.0 }
            return;
        }
        for o in out.iter_mut().take(n) {
            let k = self.t.floor(); let fr = self.t - k;
            let u = (1.0 - libm::cos(std::f64::consts::PI * fr)) / 2.0;
            *o = self.amp * ((hash01(self.seed, k) * 2.0 - 1.0) * (1.0 - u) + (hash01(self.seed, k + 1.0) * 2.0 - 1.0) * u);
            self.t += self.nrate / self.rate;
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "t": self.t, "k": self.k })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.t = f(s, "t"); self.k = f(s, "k") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.t = f(o, "t"); self.k = o.get("k").map(num).unwrap_or(0.0) } }
}

#[derive(Clone, Copy)]
enum Op { Add, Sub, Mul, Div, Min, Max, Pow }
fn op_of(s: &str) -> Op { match s { "add" => Op::Add, "sub" => Op::Sub, "mul" => Op::Mul, "div" => Op::Div, "min" => Op::Min, "max" => Op::Max, _ => Op::Pow } }
pub struct MathOp { op: Op, sa: f64, b: f64 }
impl MathOp { pub fn new(p: &Map<String, Value>) -> Self { MathOp { op: op_of(p_str(p, "op")), sa: p_num(p, "scale_a"), b: p_num(p, "b") } } }
fn js_min(x: f64, y: f64) -> f64 { if x.is_nan() || y.is_nan() { f64::NAN } else if x == 0.0 && y == 0.0 { if x.is_sign_negative() { x } else { y } } else { x.min(y) } }
fn js_max(x: f64, y: f64) -> f64 { if x.is_nan() || y.is_nan() { f64::NAN } else if x == 0.0 && y == 0.0 { if x.is_sign_positive() { x } else { y } } else { x.max(y) } }
impl Kernel for MathOp {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { match id { "op" => self.op = op_of(v.as_str().unwrap_or("")), "scale_a" => self.sa = num(v), "b" => self.b = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let a = ins.first().copied().flatten(); let b = ins.get(1).copied().flatten();
        let out = &mut *outs[0];
        for i in 0..n {
            let x = a.map_or(0.0, |a| a[i]) * self.sa; let y = b.map_or(self.b, |b| b[i]);
            out[i] = match self.op {
                Op::Add => x + y, Op::Sub => x - y, Op::Mul => x * y, Op::Div => if y == 0.0 { 0.0 } else { x / y },
                Op::Min => js_min(x, y), Op::Max => js_max(x, y), Op::Pow => libm::pow(x.abs(), y) * sign(x),
            };
        }
    }
}

pub struct MapRange { in_min: f64, in_max: f64, out_min: f64, out_max: f64, clamp: bool, curve: f64 }
impl MapRange { pub fn new(p: &Map<String, Value>) -> Self { MapRange { in_min: p_num(p, "in_min"), in_max: p_num(p, "in_max"), out_min: p_num(p, "out_min"), out_max: p_num(p, "out_max"), clamp: truthy(p.get("clamp")), curve: p_num(p, "curve") } } }
impl Kernel for MapRange {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { match id { "in_min" => self.in_min = num(v), "in_max" => self.in_max = num(v), "out_min" => self.out_min = num(v), "out_max" => self.out_max = num(v), "clamp" => self.clamp = matches!(v, Value::Bool(true)), "curve" => self.curve = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let out = &mut *outs[0];
        let d = self.in_max - self.in_min; let span = if d == 0.0 || d.is_nan() { 1.0 } else { d };
        for i in 0..n {
            let mut u = (x.map_or(0.0, |x| x[i]) - self.in_min) / span;
            if self.clamp { u = js_min(1.0, js_max(0.0, u)) }
            out[i] = self.out_min + sign(u) * libm::pow(u.abs(), self.curve) * (self.out_max - self.out_min);
        }
    }
}

pub struct Integrator { gain: f64, leak: f64, initial: f64, pub y: f64, dt: f64 }
impl Integrator { pub fn new(p: &Map<String, Value>, rate: f64) -> Self { Integrator { gain: p_num(p, "gain"), leak: p_num(p, "leak"), initial: p_num(p, "initial"), y: p_num(p, "initial"), dt: 1.0 / rate } } }
impl Kernel for Integrator {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Integrator>() { self.y = o.y; } }
    fn set(&mut self, id: &str, v: &Value) { match id { "gain" => self.gain = num(v), "leak" => self.leak = num(v), "initial" => self.initial = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let out = &mut *outs[0];
        for i in 0..n { self.y += (self.gain * x.map_or(0.0, |x| x[i]) - self.leak * self.y) * self.dt; out[i] = self.y }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "y": self.y })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.y = f(s, "y") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.y = f(o, "y") } }
}

#[derive(Clone, Copy, PartialEq)]
enum FType { Low, High, Band, Notch, Peak, LowShelf, HighShelf }
fn ftype_of(s: &str) -> FType { match s { "highpass" => FType::High, "bandpass" => FType::Band, "notch" => FType::Notch, "peak" => FType::Peak, "lowshelf" => FType::LowShelf, "highshelf" => FType::HighShelf, _ => FType::Low } }
pub struct Biquad { ty: FType, freq: f64, q: f64, gain_db: f64, rate: f64, b0: f64, b1: f64, b2: f64, a1: f64, a2: f64, pub x1: f64, pub x2: f64, pub y1: f64, pub y2: f64, last_f: f64 }
impl Biquad {
    pub fn new(p: &Map<String, Value>, rate: f64) -> Self {
        let mut b = Biquad { ty: ftype_of(p_str(p, "type")), freq: p_num(p, "freq"), q: p_num(p, "q"), gain_db: p_num(p, "gain_db"), rate, b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0, x1: 0.0, x2: 0.0, y1: 0.0, y2: 0.0, last_f: -1.0 };
        b.coef(b.freq); b
    }
    fn coef(&mut self, f0: f64) {
        let f = js_min(js_max(f0, 1e-3), self.rate * 0.499);
        self.last_f = f0;
        let w = TAU * f / self.rate; let cw = libm::cos(w); let sw = libm::sin(w);
        let a = libm::pow(10.0, self.gain_db / 40.0); let al = sw / (2.0 * js_max(self.q, 1e-4));
        let (b0, b1, b2, a0, a1, a2);
        match self.ty {
            FType::High => { b0 = (1.0 + cw) / 2.0; b1 = -(1.0 + cw); b2 = b0; a0 = 1.0 + al; a1 = -2.0 * cw; a2 = 1.0 - al }
            FType::Band => { b0 = al; b1 = 0.0; b2 = -al; a0 = 1.0 + al; a1 = -2.0 * cw; a2 = 1.0 - al }
            FType::Notch => { b0 = 1.0; b1 = -2.0 * cw; b2 = 1.0; a0 = 1.0 + al; a1 = -2.0 * cw; a2 = 1.0 - al }
            FType::Peak => { b0 = 1.0 + al * a; b1 = -2.0 * cw; b2 = 1.0 - al * a; a0 = 1.0 + al / a; a1 = -2.0 * cw; a2 = 1.0 - al / a }
            FType::LowShelf => { let s = 2.0 * a.sqrt() * al;
                b0 = a * ((a + 1.0) - (a - 1.0) * cw + s); b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cw); b2 = a * ((a + 1.0) - (a - 1.0) * cw - s);
                a0 = (a + 1.0) + (a - 1.0) * cw + s; a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cw); a2 = (a + 1.0) + (a - 1.0) * cw - s }
            FType::HighShelf => { let s = 2.0 * a.sqrt() * al;
                b0 = a * ((a + 1.0) + (a - 1.0) * cw + s); b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cw); b2 = a * ((a + 1.0) + (a - 1.0) * cw - s);
                a0 = (a + 1.0) - (a - 1.0) * cw + s; a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cw); a2 = (a + 1.0) - (a - 1.0) * cw - s }
            FType::Low => { b0 = (1.0 - cw) / 2.0; b1 = 1.0 - cw; b2 = b0; a0 = 1.0 + al; a1 = -2.0 * cw; a2 = 1.0 - al }
        }
        self.b0 = b0 / a0; self.b1 = b1 / a0; self.b2 = b2 / a0; self.a1 = a1 / a0; self.a2 = a2 / a0;
    }
}
impl Kernel for Biquad {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Biquad>() { self.x1 = o.x1; self.x2 = o.x2; self.y1 = o.y1; self.y2 = o.y2; } }
    fn set(&mut self, id: &str, v: &Value) {
        match id { "type" => self.ty = ftype_of(v.as_str().unwrap_or("")), "freq" => self.freq = num(v), "q" => self.q = num(v), "gain_db" => self.gain_db = num(v), _ => {} }
        self.coef(self.freq)
    }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let fm = ins.get(1).copied().flatten(); let out = &mut *outs[0];
        for i in 0..n {
            if let Some(fm) = fm { let fr = self.freq * libm::pow(2.0, fm[i]); if fr != self.last_f { self.coef(fr) } }
            let xi = x.map_or(0.0, |x| x[i]);
            let y = self.b0 * xi + self.b1 * self.x1 + self.b2 * self.x2 - self.a1 * self.y1 - self.a2 * self.y2;
            self.x2 = self.x1; self.x1 = xi; self.y2 = self.y1; self.y1 = y;
            out[i] = y;
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "x1": self.x1, "x2": self.x2, "y1": self.y1, "y2": self.y2 })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.x1 = f(s, "x1"); self.x2 = f(s, "x2"); self.y1 = f(s, "y1"); self.y2 = f(s, "y2") }
    fn restore(&mut self, s: &Value) {
        if let Some(a) = s.get("s").and_then(|v| v.as_array()) { let g = |i: usize| a.get(i).map(num).unwrap_or(f64::NAN); self.x1 = g(0); self.x2 = g(1); self.y1 = g(2); self.y2 = g(3) }
    }
}


/// in-place complex radix-2 FFT (same butterflies and order as kernels.ts cfft); inverse unscaled
fn cfft(re: &mut [f64], im: &mut [f64], inv: bool) {
    let n = re.len();
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 { j ^= bit; bit >>= 1 }
        j ^= bit;
        if i < j { re.swap(i, j); im.swap(i, j) }
    }
    let mut len = 2;
    let (mut c, mut sn) = (-1.0f64, 0.0f64);
    while len <= n {
        if len == 4 { c = 0.0; sn = 1.0 } else if len > 4 { let c2 = ((1.0 + c) / 2.0).sqrt(); sn /= 2.0 * c2; c = c2 }
        let (wr, wi) = (c, if inv { sn } else { -sn });
        let mut i = 0;
        while i < n {
            let (mut cr, mut ci) = (1.0f64, 0.0f64);
            for k in 0..len / 2 {
                let a = i + k; let b = a + len / 2;
                let xr = re[b] * cr - im[b] * ci; let xi = re[b] * ci + im[b] * cr;
                re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
                let t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
            }
            i += len;
        }
        len <<= 1;
    }
}

/// Convolution with a response arriving on `ir` (V2-IMPL-96; the twin of kernels.ts Convolve: uniformly
/// partitioned overlap-save, B = 128, latency B)
pub struct Convolve { mix: f64, gain: f64, l: usize, p: usize, ir: Vec<f64>, ir_n: usize, hr: Vec<Vec<f64>>, hi: Vec<Vec<f64>>, ready: usize,
    xr: Vec<Vec<f64>>, xi: Vec<Vec<f64>>, head: usize, blocks: usize, in_buf: Vec<f64>, fill: usize, out: Vec<f64>, dry: Vec<f64>, out_pos: usize,
    ar: Vec<f64>, ai: Vec<f64> }
const CB: usize = 128;
impl Convolve {
    pub fn new(p: &Map<String, Value>, rate: f64) -> Self {
        let l = ((p_num(p, "length_s") * rate).round().min((4.0 * rate).round()) as usize).max(CB);
        let parts = l.div_ceil(CB);
        Convolve { mix: p_num(p, "mix"), gain: p_num(p, "gain"), l, p: parts, ir: vec![0.0; parts * CB], ir_n: 0, hr: vec![vec![0.0; 2 * CB]; parts], hi: vec![vec![0.0; 2 * CB]; parts], ready: 0,
            xr: vec![vec![0.0; 2 * CB]; parts], xi: vec![vec![0.0; 2 * CB]; parts], head: 0, blocks: 0, in_buf: vec![0.0; 2 * CB], fill: 0, out: vec![0.0; CB], dry: vec![0.0; CB], out_pos: 0,
            ar: vec![0.0; 2 * CB], ai: vec![0.0; 2 * CB] }
    }
    fn partition(&mut self, k: usize) {
        let (hr, hi) = (&mut self.hr[k], &mut self.hi[k]);
        hr.iter_mut().for_each(|v| *v = 0.0); hi.iter_mut().for_each(|v| *v = 0.0);
        hr[..CB].copy_from_slice(&self.ir[k * CB..(k + 1) * CB]);
        cfft(hr, hi, false);
    }
    fn block(&mut self) {
        let n = 2 * CB;
        self.head = (self.head + self.p - 1) % self.p;
        { let (xr, xi) = (&mut self.xr[self.head], &mut self.xi[self.head]); xr.copy_from_slice(&self.in_buf); xi.iter_mut().for_each(|v| *v = 0.0); cfft(xr, xi, false); }
        self.ar.iter_mut().for_each(|v| *v = 0.0); self.ai.iter_mut().for_each(|v| *v = 0.0);
        let used = self.ready.min(self.blocks + 1);
        for k in 0..used {
            let f = (self.head + k) % self.p;
            for j in 0..n {
                let (xr, xi, hr, hi) = (self.xr[f][j], self.xi[f][j], self.hr[k][j], self.hi[k][j]);
                self.ar[j] = self.ar[j] + xr * hr - xi * hi; self.ai[j] = self.ai[j] + xr * hi + xi * hr;
            }
        }
        cfft(&mut self.ar, &mut self.ai, true);
        for i in 0..CB { self.out[i] = self.ar[CB + i] / n as f64; self.dry[i] = self.in_buf[CB + i] }
        self.in_buf.copy_within(CB.., 0); self.fill = 0; self.blocks += 1;
    }
}
impl Kernel for Convolve {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { match id { "mix" => self.mix = num(v), "gain" => self.gain = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let h = ins.get(1).copied().flatten();
        for i in 0..n {
            if self.ir_n < self.ir.len() {
                self.ir[self.ir_n] = if self.ir_n < self.l { h.map_or(0.0, |h| h[i]) } else { 0.0 };
                self.ir_n += 1;
                if self.ir_n % CB == 0 { let k = self.ir_n / CB - 1; self.partition(k); self.ready = self.ir_n / CB }
            }
            outs[0][i] = (1.0 - self.mix) * self.dry[self.out_pos] + self.mix * self.gain * self.out[self.out_pos];
            self.in_buf[CB + self.fill] = x.map_or(0.0, |x| x[i]);
            self.fill += 1; self.out_pos += 1;
            if self.fill == CB { self.block(); self.out_pos = 0 }
        }
    }
}

pub struct Delay { delay_s: f64, feedback: f64, mix: f64, pub buf: Vec<f64>, pub w: usize, rate: f64 }
impl Delay {
    pub fn new(p: &Map<String, Value>, rate: f64) -> Self {
        let len = f64::max(4.0, (p_num(p, "max_delay_s") * rate).ceil() + 4.0) as usize;
        Delay { delay_s: p_num(p, "delay_s"), feedback: p_num(p, "feedback"), mix: p_num(p, "mix"), buf: vec![0.0; len], w: 0, rate }
    }
}
impl Kernel for Delay {
    fn as_any(&self) -> &dyn Any { self }
    // the write position only with its line (a line of another length keeps its own start: no index past the end)
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Delay>() { if o.buf.len() == self.buf.len() { self.buf.copy_from_slice(&o.buf); self.w = o.w } } }
    fn set(&mut self, id: &str, v: &Value) { match id { "delay_s" => self.delay_s = num(v), "feedback" => self.feedback = num(v), "mix" => self.mix = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let tm = ins.get(1).copied().flatten(); let out = &mut *outs[0];
        let l = self.buf.len(); let max_d = (l - 3) as f64; let lf = l as f64;
        for i in 0..n {
            let d = js_min(max_d, js_max(1.0, (self.delay_s + tm.map_or(0.0, |t| t[i])) * self.rate));
            let mut r = self.w as f64 - d;
            while r < 0.0 { r += lf }
            let k = r.floor(); let fr = r - k; let k = k as usize;
            let a = self.buf[k]; let b = self.buf[(k + 1) % l];
            let wet = a + (b - a) * fr;
            let xi = x.map_or(0.0, |x| x[i]);
            self.buf[self.w] = xi + self.feedback * wet;
            self.w = (self.w + 1) % l;
            out[i] = (1.0 - self.mix) * xi + self.mix * wet;
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "w": self.w, "buf": self.buf })) }
    fn set_fields(&mut self, s: &Map<String, Value>) {
        // a write position outside the line (a state from a file or an agent): not taken (src/core/contract.ts restorable)
        if !index_ok(s.get("w"), self.buf.len()) { return }
        if let Some(b) = s.get("buf").and_then(|v| v.as_array()) { if b.len() == self.buf.len() { for (d, v) in self.buf.iter_mut().zip(b) { *d = num(v) } } }
        self.w = f(s, "w") as usize;
    }
    fn restore(&mut self, s: &Value) {
        if !index_ok(s.get("w"), self.buf.len()) { return }
        if let Some(b) = s.get("buf").and_then(|v| v.as_array()) { if b.len() == self.buf.len() { for (d, v) in self.buf.iter_mut().zip(b) { *d = num(v) } self.w = s.get("w").map(num).unwrap_or(0.0) as usize } }
    }
}

pub struct Adsr { a: f64, d: f64, s: f64, r: f64, pub v: f64, pub stage: f64, pub gate: bool, dt: f64 }
impl Adsr { pub fn new(p: &Map<String, Value>, rate: f64) -> Self { Adsr { a: p_num(p, "attack_s"), d: p_num(p, "decay_s"), s: p_num(p, "sustain"), r: p_num(p, "release_s"), v: 0.0, stage: 0.0, gate: false, dt: 1.0 / rate } } }
impl Kernel for Adsr {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Adsr>() { self.v = o.v; self.stage = o.stage; self.gate = o.gate; } }
    fn set(&mut self, id: &str, v: &Value) { match id { "attack_s" => self.a = num(v), "decay_s" => self.d = num(v), "sustain" => self.s = num(v), "release_s" => self.r = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let g = ins.first().copied().flatten(); let out = &mut *outs[0];
        for i in 0..n {
            let on = g.is_some_and(|g| g[i] > 0.5);
            if on && !self.gate { self.stage = 1.0 }
            if !on && self.gate { self.stage = 0.0 }
            self.gate = on;
            if self.stage == 1.0 { self.v += self.dt / js_max(self.a, 1e-6); if self.v >= 1.0 { self.v = 1.0; self.stage = 2.0 } }
            else if self.stage == 2.0 { self.v += (self.s - self.v) * js_min(1.0, self.dt / js_max(self.d, 1e-6) * 5.0) }
            else { self.v -= self.v * js_min(1.0, self.dt / js_max(self.r, 1e-6) * 5.0) }
            out[i] = self.v;
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "v": self.v, "stage": self.stage, "gate": self.gate })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.v = f(s, "v"); self.stage = f(s, "stage"); self.gate = matches!(s.get("gate"), Some(Value::Bool(true))) }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.v = f(o, "v"); self.stage = f(o, "stage"); self.gate = o.get("gate").is_some_and(|g| match g { Value::Bool(b) => *b, Value::Number(n) => n.as_f64() != Some(0.0), Value::String(s) => !s.is_empty(), _ => false }) } }
}

#[derive(Clone, Copy)]
enum SMode { Soft, Hard, Fold }
fn smode_of(s: &str) -> SMode { match s { "hard" => SMode::Hard, "fold" => SMode::Fold, _ => SMode::Soft } }
pub struct Shaper { mode: SMode, drive: f64, level: f64 }
impl Shaper { pub fn new(p: &Map<String, Value>) -> Self { Shaper { mode: smode_of(p_str(p, "mode")), drive: p_num(p, "drive"), level: p_num(p, "level") } } }
impl Kernel for Shaper {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { match id { "mode" => self.mode = smode_of(v.as_str().unwrap_or("")), "drive" => self.drive = num(v), "level" => self.level = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let out = &mut *outs[0];
        for i in 0..n {
            let u = x.map_or(0.0, |x| x[i]) * self.drive;
            let y = match self.mode { SMode::Hard => js_max(-1.0, js_min(1.0, u)), SMode::Fold => { let t = (u + 1.0) / 4.0; 4.0 * (t - (t + 0.5).floor()).abs() - 1.0 } SMode::Soft => libm::tanh(u) };
            out[i] = self.level * y;
        }
    }
}

/// Slew 0.1.1 (`fall_s`); `v010`: symmetric only.
pub struct Slew { time_s: f64, fall_s: f64, pub y: f64, dt: f64, v010: bool }
impl Slew { pub fn new(p: &Map<String, Value>, rate: f64, version: &str) -> Self { Slew { time_s: p_num(p, "time_s"), fall_s: p_num(p, "fall_s"), y: 0.0, dt: 1.0 / rate, v010: version == "0.1.0" } } }
impl Kernel for Slew {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Slew>() { self.y = o.y; } }
    fn set(&mut self, id: &str, v: &Value) { match id { "time_s" => self.time_s = num(v), "fall_s" => self.fall_s = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let out = &mut *outs[0];
        let k = 1.0 - libm::exp(-self.dt / js_max(self.time_s, 1e-9));
        if self.v010 { for i in 0..n { self.y += (x.map_or(0.0, |x| x[i]) - self.y) * k; out[i] = self.y } return }
        let kf = if self.fall_s > 0.0 { 1.0 - libm::exp(-self.dt / js_max(self.fall_s, 1e-9)) } else { k };
        for i in 0..n { let v = x.map_or(0.0, |x| x[i]); self.y += (v - self.y) * if v < self.y { kf } else { k }; out[i] = self.y }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "y": self.y })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.y = f(s, "y") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.y = f(o, "y") } }
}

/// Control → audio on the shared timeline (one control period of latency, chunk-independent).
pub struct ToAudio { ar: f64, cr: f64, pub ai: f64, pub c_base: f64, pub last: f64, pub before: f64 }
impl ToAudio { pub fn new(rate: f64, in_rate: Option<f64>) -> Self { ToAudio { ar: rate, cr: in_rate.unwrap_or(100.0), ai: 0.0, c_base: 0.0, last: 0.0, before: 0.0 } } }
impl Kernel for ToAudio {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<ToAudio>() { self.ai = o.ai; self.c_base = o.c_base; self.last = o.last; self.before = o.before; } }
    fn set(&mut self, _id: &str, _v: &Value) {}
    fn process(&mut self, ins: &Ins, in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten();
        let m = if x.is_some() { in_n.first().copied().unwrap_or(0) } else { 0 };
        let (cb, last, before) = (self.c_base, self.last, self.before);
        let at = |k: f64| -> f64 {
            if k < cb { if k == cb - 1.0 { last } else { before } }
            else if ((k - cb) as usize) < m { x.unwrap()[(k - cb) as usize] }
            else if m > 0 { x.unwrap()[m - 1] } else { last }
        };
        let out = &mut *outs[0];
        for (i, o) in out.iter_mut().enumerate().take(n) {
            let c = ((self.ai + i as f64) * self.cr) / self.ar;
            let k = c.floor(); let fr = c - k;
            let a = if k - 1.0 < 0.0 { 0.0 } else { at(k - 1.0) }; let b = at(k);
            *o = if k == 0.0 { b * fr } else { a + (b - a) * fr };
        }
        self.ai += n as f64;
        if m > 0 { let xs = x.unwrap(); self.before = if m >= 2 { xs[m - 2] } else { self.last }; self.last = xs[m - 1]; self.c_base += m as f64 }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "ai": self.ai, "cBase": self.c_base, "last": self.last, "before": self.before })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.ai = f(s, "ai"); self.c_base = f(s, "cBase"); self.last = f(s, "last"); self.before = f(s, "before") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.ai = f(o, "ai"); self.c_base = f(o, "cBase"); self.last = f(o, "last"); self.before = o.get("before").map(num).unwrap_or(self.last) } }
}

#[derive(Clone, Copy, PartialEq)]
enum CMode { Mean, Peak, Rms }
fn cmode_of(s: &str) -> CMode { match s { "peak" => CMode::Peak, "rms" => CMode::Rms, _ => CMode::Mean } }
/// Audio → control: control sample k summarises the audio samples of its window (mean, peak or RMS).
pub struct ToControl { mode: CMode, ar: f64, cr: f64, pub k: f64, pub ai: f64, pub acc: f64, pub peak: f64, pub cnt: f64, pub held: f64 }
impl ToControl { pub fn new(p: &Map<String, Value>, rate: f64, in_rate: Option<f64>) -> Self { ToControl { mode: cmode_of(p_str(p, "mode")), cr: rate, ar: in_rate.unwrap_or(48000.0), k: 0.0, ai: 0.0, acc: 0.0, peak: 0.0, cnt: 0.0, held: 0.0 } } }
impl ToControl {
    #[inline] fn take(&mut self, v: f64) { self.acc += if self.mode == CMode::Rms { v * v } else { v }; if v.abs() > self.peak { self.peak = v.abs() } self.cnt += 1.0; self.ai += 1.0 }
}
impl Kernel for ToControl {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<ToControl>() { self.k = o.k; self.ai = o.ai; self.acc = o.acc; self.peak = o.peak; self.cnt = o.cnt; self.held = o.held; } }
    fn set(&mut self, id: &str, v: &Value) { if id == "mode" { self.mode = cmode_of(v.as_str().unwrap_or("")) } }
    fn process(&mut self, ins: &Ins, in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let x = ins.first().copied().flatten(); let m = if x.is_some() { in_n.first().copied().unwrap_or(0) } else { 0 };
        let mut j = 0usize;
        for i in 0..n {
            let end = ((self.k * self.ar) / self.cr).ceil();
            while self.ai < end && j < m { let v = x.unwrap()[j]; j += 1; self.take(v) }
            if self.cnt > 0.0 { self.held = match self.mode { CMode::Peak => self.peak, CMode::Rms => (self.acc / self.cnt).sqrt(), CMode::Mean => self.acc / self.cnt } }
            outs[0][i] = self.held;
            self.acc = 0.0; self.peak = 0.0; self.cnt = 0.0;
            self.k += 1.0;
        }
        while j < m { let v = x.unwrap()[j]; j += 1; self.take(v) }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "k": self.k, "ai": self.ai, "acc": self.acc, "peak": self.peak, "cnt": self.cnt, "held": self.held })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.k = f(s, "k"); self.ai = f(s, "ai"); self.acc = f(s, "acc"); self.peak = f(s, "peak"); self.cnt = f(s, "cnt"); self.held = f(s, "held") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.set_fields(o) } }
}

/// Random events (gate and value) from the node seed and the sample index only.
pub struct Chance { rate_hz: f64, probability: f64, min_gap_s: f64, length_s: f64, lo: f64, hi: f64, list: Vec<f64>, seed: u32, rate: f64, pub k: f64, pub since: f64, pub left: f64, pub prev: f64, pub val: f64 }
impl Chance {
    pub fn new(p: &Map<String, Value>, seed: f64, rate: f64) -> Self {
        let list: Vec<f64> = split_tokens(&val_str(p.get("values"))).map(js_number).filter(|v| v.is_finite()).collect();
        let lo = p_num(p, "lo");
        let val = if list.is_empty() { lo } else { list[0] };
        Chance { rate_hz: p_num(p, "rate_hz"), probability: p_num(p, "probability"), min_gap_s: p_num(p, "min_gap_s"), length_s: p_num(p, "length_s"), lo, hi: p_num(p, "hi"), list, seed: js_u32(seed), rate, k: 0.0, since: 1e15, left: 0.0, prev: 0.0, val }
    }
}
impl Kernel for Chance {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Chance>() { self.k = o.k; self.since = o.since; self.left = o.left; self.prev = o.prev; self.val = o.val; } }
    fn set(&mut self, id: &str, v: &Value) { match id { "rate_hz" => self.rate_hz = num(v), "probability" => self.probability = num(v), "min_gap_s" => self.min_gap_s = num(v), "length_s" => self.length_s = num(v), "lo" => self.lo = num(v), "hi" => self.hi = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let clk = ins.first().copied().flatten(); let nc = if clk.is_some() { in_n.first().copied().unwrap_or(0) } else { 0 };
        let per_sample = self.rate_hz / self.rate; let gap = self.min_gap_s * self.rate;
        let len = js_max(1.0, js_round(self.length_s * self.rate)); let l = self.list.len();
        for i in 0..n {
            let k = self.k; self.k += 1.0;
            let fire = if let Some(c) = clk { let c = if i < nc { c[i] } else { 0.0 }; let fire = c > 0.5 && self.prev <= 0.5 && hash01(self.seed, 2.0 * k) < self.probability; self.prev = c; fire } else { hash01(self.seed, 2.0 * k) < per_sample };
            self.since += 1.0;
            if fire && self.since >= gap {
                self.since = 0.0; self.left = len;
                let r = hash01(self.seed, 2.0 * k + 1.0);
                self.val = if l > 0 { self.list[usize::min(l - 1, (r * l as f64).floor() as usize)] } else { self.lo + r * (self.hi - self.lo) };
            }
            outs[0][i] = if self.left > 0.0 { 1.0 } else { 0.0 };
            if self.left > 0.0 { self.left -= 1.0 }
            outs[1][i] = self.val;
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "k": self.k, "since": self.since, "left": self.left, "prev": self.prev, "val": self.val })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.k = f(s, "k"); self.since = f(s, "since"); self.left = f(s, "left"); self.prev = f(s, "prev"); self.val = f(s, "val") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.set_fields(o) } }
}

const MIX_GAINS: [&str; 8] = ["g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8"];
pub struct Mix { g: [f64; 8], gain: f64 }
impl Mix { pub fn new(p: &Map<String, Value>) -> Self { let mut g = [f64::NAN; 8]; for (k, id) in MIX_GAINS.iter().enumerate() { g[k] = p_num(p, id) } Mix { g, gain: p_num(p, "gain") } } }
impl Kernel for Mix {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { if id == "gain" { self.gain = num(v) } else if let Some(k) = MIX_GAINS.iter().position(|x| *x == id) { self.g[k] = num(v) } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let out = &mut *outs[0];
        for o in out.iter_mut().take(n) { *o = 0.0 }
        for k in 0..8 {
            let Some(x) = ins.get(k).copied().flatten() else { continue };
            let g = self.g[k] * self.gain;
            if g == 0.0 { continue }
            for i in 0..n { out[i] += x[i] * g }
        }
    }
}

/// Pan (space): equal-power left–right placement and 1/max(1, d) distance level (= Pan in kernels.ts).
pub struct Pan { pos: f64, dist: f64 }
impl Pan { pub fn new(p: &Map<String, Value>) -> Self { Pan { pos: p_num(p, "pos"), dist: p_num(p, "dist") } } }
impl Kernel for Pan {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { match id { "pos" => self.pos = num(v), "dist" => self.dist = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let (x, pi, di) = (ins.first().copied().flatten(), ins.get(1).copied().flatten(), ins.get(2).copied().flatten());
        let (l, r) = outs.split_at_mut(1);
        let (l, r) = (&mut *l[0], &mut *r[0]);
        for i in 0..n {
            let v = x.map_or(0.0, |x| x[i]);
            let q = f64::min(1.0, f64::max(-1.0, self.pos + pi.map_or(0.0, |a| a[i])));
            let d = f64::max(1.0, self.dist + di.map_or(0.0, |a| a[i]));
            let th = (q + 1.0) * (std::f64::consts::PI / 4.0);
            let g = v / d;
            l[i] = g * libm::cos(th); r[i] = g * libm::sin(th);
        }
    }
}

/// A sound at a point in 3D (listener at the origin facing +y, z up): direction, arrival and level all at the retarded
/// time τ = d(t − τ)/c (three fixed-point steps on a distance history: Doppler f·c/(c+v)), level 1/d, position gliding in two one-pole stages.
pub struct Place { x: f64, y: f64, z: f64, room: [f64; 3], absorb: f64, head: f64, speed: f64, pub hl: [f64; 2], pub hr: [f64; 2], pinna: f64, pub pn: [f64; 10], tail: f64, pub fb: Vec<f64>, pub fw: [usize; 8], flen: [usize; 8], glide_s: f64, rate: f64, k0: f64, pub buf: Vec<f64>, pub dh: Vec<f64>, pub qh: Vec<f64>, pub w: usize, pub sx: f64, pub sy: f64, pub sz: f64, pub ux: f64, pub uy: f64, pub uz: f64, pub primed: f64 }
impl Place {
    /// `version`: an archived pin's ("0.1.0".."0.1.4": the travel line is max_dist_m long), "" = current
    pub fn new(p: &Map<String, Value>, rate: f64, version: &str) -> Self {
        let mut k = Self::base(p, rate, !matches!(version, "0.1.0" | "0.1.1" | "0.1.2" | "0.1.3" | "0.1.4"));
        // 0.1.3 tail: 8 lines from the room's mean free path (all three sizes needed)
        let [w, d, h] = k.room;
        if w > 0.0 && d > 0.0 && h > 0.0 {
            let mfp = (4.0 * w * d * h) / (2.0 * (w * d + w * h + d * h));
            for (j, f) in [0.73, 0.81, 0.89, 0.97, 1.03, 1.11, 1.19, 1.27].iter().enumerate() { k.flen[j] = f64::max(2.0, js_round((mfp * f * rate) / k.speed)) as usize }
            k.fb = vec![0.0; k.flen.iter().sum()];
        }
        k
    }
    fn base(p: &Map<String, Value>, rate: f64, reach_room: bool) -> Self {
        let speed = p_num(p, "speed_ms");
        // 0.1.5: up to the farthest first reflection (a mirror image is up to a room size beyond the source per axis)
        let room_sum = if reach_room { ["room_w", "room_d", "room_h"].iter().map(|k| { let v = p_num(p, k); if v > 0.0 { v } else { 0.0 } }).sum::<f64>() } else { 0.0 };
        let len = f64::max(4.0, ((p_num(p, "max_dist_m") + room_sum) / speed * rate).ceil() + 4.0) as usize;
        // 0.1.1 room (absent in 0.1.0 pins: NaN = no walls)
        let z0 = |k: &str| { let v = p_num(p, k); if v.is_nan() { 0.0 } else { v } };
        Place { x: p_num(p, "x"), y: p_num(p, "y"), z: p_num(p, "z"), room: [z0("room_w"), z0("room_d"), z0("room_h")], absorb: z0("absorb"), head: z0("head"), speed, hl: [0.0; 2], hr: [0.0; 2], pinna: z0("pinna"), pn: [0.0; 10], tail: z0("tail"), fb: vec![], fw: [0; 8], flen: [0; 8], glide_s: p_num(p, "glide_s"), rate, k0: rate / speed, buf: vec![0.0; len], dh: vec![0.0; len], qh: vec![0.0; len], w: 0, sx: 0.0, sy: 0.0, sz: 0.0, ux: 0.0, uy: 0.0, uz: 0.0, primed: 0.0 }
    }
}
/// A restored position: an integer in 0..len (anything else is not taken).
fn index_ok(v: Option<&Value>, len: usize) -> bool { v.and_then(|x| x.as_f64()).is_some_and(|x| x.is_finite() && x >= 0.0 && x.fract() == 0.0 && (x as usize) < len) }
fn line_at(a: &[f64], w: usize, tau: f64) -> f64 {
    let bl = a.len();
    let mut r = w as f64 - tau;
    if r < 0.0 { r += bl as f64 } // −1e-14 + len can round to len: wrap the index too
    let kf = r.floor(); let fr = r - kf; let k = kf as usize; let k = if k >= bl { k - bl } else { k };
    let (u, v) = (a[k], a[(k + 1) % bl]);
    u + (v - u) * fr
}
impl Kernel for Place {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) {
        if let Some(o) = from.as_any().downcast_ref::<Place>() { if o.buf.len() == self.buf.len() { self.buf.copy_from_slice(&o.buf); self.dh.copy_from_slice(&o.dh); self.qh.copy_from_slice(&o.qh); self.w = o.w } self.hl = o.hl; self.hr = o.hr; self.pn = o.pn; if o.fb.len() == self.fb.len() { self.fb.copy_from_slice(&o.fb); self.fw = o.fw } self.sx = o.sx; self.sy = o.sy; self.sz = o.sz; self.ux = o.ux; self.uy = o.uy; self.uz = o.uz; self.primed = o.primed; }
    }
    fn set(&mut self, id: &str, v: &Value) { match id { "x" => self.x = num(v), "y" => self.y = num(v), "z" => self.z = num(v), "glide_s" => self.glide_s = num(v),
        "head" => self.head = num(v), "pinna" => self.pinna = num(v), "tail" => self.tail = num(v), "room_w" => self.room[0] = num(v), "room_d" => self.room[1] = num(v), "room_h" => self.room[2] = num(v), "absorb" => self.absorb = num(v), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let (x, xi, yi, zi) = (ins.first().copied().flatten(), ins.get(1).copied().flatten(), ins.get(2).copied().flatten(), ins.get(3).copied().flatten());
        let (l, r) = outs.split_at_mut(1);
        let (l, r) = (&mut *l[0], &mut *r[0]);
        let bl = self.buf.len(); let max_d = (bl - 3) as f64; let k0 = self.k0;
        let gl = if self.glide_s > 0.0 { libm::exp(-1.0 / (self.glide_s * self.rate)) } else { 0.0 };
        // each tail line's loss per pass, once per block (the room's values do not change inside one)
        let mut fg = [0.0f64; 8];
        if self.tail > 0.0 && !self.fb.is_empty() {
            let [w, dd, hh] = self.room;
            let vol = w * dd * hh; let surf = 2.0 * (w * dd + w * hh + dd * hh); let rt = (0.161 * vol) / (surf * js_max(0.01, self.absorb));
            for j in 0..8 { fg[j] = libm::pow(10.0, (-3.0 * self.flen[j] as f64) / (self.rate * rt)) }
        }
        for i in 0..n {
            let tx = self.x + xi.map_or(0.0, |a| a[i]); let ty = self.y + yi.map_or(0.0, |a| a[i]); let tz = self.z + zi.map_or(0.0, |a| a[i]);
            if self.primed != 0.0 {
                self.ux = tx + (self.ux - tx) * gl; self.uy = ty + (self.uy - ty) * gl; self.uz = tz + (self.uz - tz) * gl;
                self.sx = self.ux + (self.sx - self.ux) * gl; self.sy = self.uy + (self.sy - self.uy) * gl; self.sz = self.uz + (self.sz - self.uz) * gl;
            } else { self.ux = tx; self.sx = tx; self.uy = ty; self.sy = ty; self.uz = tz; self.sz = tz }
            let (px, py, pz) = (self.sx, self.sy, self.sz);
            let h = (px * px + py * py).sqrt(); let d = (h * h + pz * pz).sqrt();
            let q = if h > 0.0 { px / h } else { 0.0 };
            if self.primed == 0.0 { self.dh.fill(d); self.qh.fill(q); self.primed = 1.0 }
            self.buf[self.w] = x.map_or(0.0, |x| x[i]);
            self.dh[self.w] = d;
            self.qh[self.w] = q;
            let mut tau = js_min(max_d, d * k0);
            for _ in 0..3 { tau = js_min(max_d, line_at(&self.dh, self.w, tau) * k0) }
            let g = line_at(&self.buf, self.w, tau) / js_max(1.0, tau / k0);
            let th = (line_at(&self.qh, self.w, tau) + 1.0) * (std::f64::consts::PI / 4.0);
            let (mut lo, mut ro) = (g * libm::cos(th), g * libm::sin(th));
            if self.head > 0.0 {
                // a head between the ears (0.1.2, Brown & Duda): shadow filter and time around the head per ear
                let cx = if d > 0.0 { px / d } else { 0.0 };
                let a_r = 0.0875; let beta = 2.0 * self.speed / a_r; let kk = 2.0 * self.rate; let att = 1.0 / js_max(1.0, tau / k0);
                for e in 0..2usize {
                    let c = js_min(1.0, js_max(-1.0, if e == 1 { cx } else { -cx })); let th2 = libm::acos(c);
                    let itd = (a_r / self.speed) * (if th2 < std::f64::consts::PI / 2.0 { 1.0 - c } else { 1.0 + th2 - std::f64::consts::PI / 2.0 });
                    let xe = att * line_at(&self.buf, self.w, js_min(max_d, tau + itd * self.rate)); let al = 1.05 + 0.95 * libm::cos(1.2 * th2);
                    let den = 1.0 + kk / beta; let b0 = (1.0 + (al * kk) / beta) / den; let b1 = (1.0 - (al * kk) / beta) / den; let a1 = (1.0 - kk / beta) / den;
                    let m = if e == 1 { &mut self.hr } else { &mut self.hl };
                    let y = b0 * xe + b1 * m[0] - a1 * m[1];
                    m[0] = xe; m[1] = y;
                    if e == 1 { ro = y } else { lo = y }
                }
            }
            if self.pinna > 0.0 {
                // the outer ear (0.1.6): a notch rising with the height, and a duller sound from behind, on the direct sound
                let el = libm::atan2(pz, h); let f = js_min(0.45 * self.rate, 8000.0 + 2800.0 * libm::sin(el)); let w0 = (2.0 * std::f64::consts::PI * f) / self.rate;
                let cw = libm::cos(w0); let al = libm::sin(w0) / 4.0; let a0 = 1.0 + al; let amt = self.pinna;
                let back = if d > 0.0 { js_max(0.0, -py / d) * amt } else { 0.0 }; let cl = libm::exp((-2.0 * std::f64::consts::PI * 4000.0) / self.rate);
                for e in 0..2usize {
                    let o = e * 4; let xv = if e == 1 { ro } else { lo }; let pn = &mut self.pn;
                    let y = (xv - 2.0 * cw * pn[o] + pn[o + 1] + 2.0 * cw * pn[o + 2] - (1.0 - al) * pn[o + 3]) / a0;
                    pn[o + 1] = pn[o]; pn[o] = xv; pn[o + 3] = pn[o + 2]; pn[o + 2] = y;
                    let v = xv + amt * (y - xv);
                    pn[8 + e] = (1.0 - cl) * v + cl * pn[8 + e];
                    let out = v + back * (pn[8 + e] - v);
                    if e == 1 { ro = out } else { lo = out }
                }
            }
            let keep = 1.0 - self.absorb;
            if self.room.iter().any(|&s| s > 0.0) {
                for m in 0..6usize {
                    let ax = m >> 1; let size = self.room[ax];
                    if !(size > 0.0) { continue }
                    let sg = if m & 1 == 1 { -1.0 } else { 1.0 };
                    let ix = if ax == 0 { sg * size - px } else { px }; let iy = if ax == 1 { sg * size - py } else { py }; let iz = if ax == 2 { sg * size - pz } else { pz };
                    let ih = (ix * ix + iy * iy).sqrt(); let id = (ih * ih + iz * iz).sqrt();
                    let gm = keep * line_at(&self.buf, self.w, js_min(max_d, id * k0)) / js_max(1.0, id);
                    let tm = ((if ih > 0.0 { ix / ih } else { 0.0 }) + 1.0) * (std::f64::consts::PI / 4.0);
                    lo += gm * libm::cos(tm); ro += gm * libm::sin(tm);
                }
            }
            if self.tail > 0.0 && !self.fb.is_empty() {
                let mut v = [0.0f64; 8]; let mut sum = 0.0; let mut off = 0;
                for j in 0..8 { let n = self.flen[j]; v[j] = self.fb[off + self.fw[j]] * fg[j]; sum += v[j]; off += n }
                let inp = self.tail * line_at(&self.buf, self.w, tau) / js_max(1.0, tau / k0);
                let (mut tl, mut tr) = (0.0, 0.0); off = 0;
                for j in 0..8 {
                    let n = self.flen[j]; let y = v[j] - sum / 4.0;
                    if j & 1 == 1 { tr += v[j] } else { tl += v[j] }
                    self.fb[off + self.fw[j]] = y + inp;
                    self.fw[j] = (self.fw[j] + 1) % n; off += n;
                }
                lo += tl * 0.25; ro += tr * 0.25;
            }
            self.w = (self.w + 1) % bl;
            l[i] = lo; r[i] = ro;
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "w": self.w, "buf": self.buf, "dh": self.dh, "qh": self.qh, "sx": self.sx, "sy": self.sy, "sz": self.sz, "ux": self.ux, "uy": self.uy, "uz": self.uz, "primed": self.primed, "hl": self.hl, "hr": self.hr, "pn": self.pn, "fb": self.fb, "fw": self.fw })) }
    fn set_fields(&mut self, s: &Map<String, Value>) {
        // positions outside their lines (a state from a file or an agent): not taken
        if !index_ok(s.get("w"), self.buf.len()) { return }
        if !self.fb.is_empty() && s.get("fb").and_then(|v| v.as_array()).is_some_and(|b| b.len() == self.fb.len())
            && !s.get("fw").and_then(|v| v.as_array()).is_some_and(|w| w.len() >= 8 && (0..8).all(|j| index_ok(w.get(j), self.flen[j]))) { return }
        let fill = |dst: &mut Vec<f64>, k: &str| if let Some(b) = s.get(k).and_then(|v| v.as_array()) { if b.len() == dst.len() { for (d, v) in dst.iter_mut().zip(b) { *d = num(v) } } };
        fill(&mut self.buf, "buf"); fill(&mut self.dh, "dh"); fill(&mut self.qh, "qh");
        self.w = f(s, "w") as usize; self.sx = f(s, "sx"); self.sy = f(s, "sy"); self.sz = f(s, "sz"); self.ux = f(s, "ux"); self.uy = f(s, "uy"); self.uz = f(s, "uz"); self.primed = f(s, "primed");
        let pair = |k: &str| s.get(k).and_then(|v| v.as_array()).map(|a| [a.first().map(num).unwrap_or(0.0), a.get(1).map(num).unwrap_or(0.0)]).unwrap_or([0.0; 2]);
        self.hl = pair("hl"); self.hr = pair("hr");
        self.pn = s.get("pn").and_then(|v| v.as_array()).filter(|a| a.len() == 10).map(|a| std::array::from_fn(|j| num(&a[j]))).unwrap_or([0.0; 10]);
        if let Some(b) = s.get("fb").and_then(|v| v.as_array()) { if b.len() == self.fb.len() { for (d, v) in self.fb.iter_mut().zip(b) { *d = num(v) } if let Some(w) = s.get("fw").and_then(|v| v.as_array()) { for (j, x) in w.iter().take(8).enumerate() { self.fw[j] = num(x) as usize } } } }
    }
    fn restore(&mut self, s: &Value) {
        if let Some(m) = s.as_object() { if m.get("buf").and_then(|v| v.as_array()).map(|b| b.len()) == Some(self.buf.len()) { self.set_fields(m) } }
    }
}

/// Step sequencer; `v010`: a shorter list adopted mid-playback is not wrapped (steps 0.1.0).
pub struct Steps { vals: Vec<f64>, on: Vec<u8>, len: usize, pub idx: f64, pub prev: f64, pub prev_r: f64, v010: bool }
impl Steps {
    pub fn new(p: &Map<String, Value>, version: &str) -> Self {
        let mut vals: Vec<f64> = vec![]; let mut on: Vec<u8> = vec![]; let mut last = f64::NAN;
        for t in split_tokens(&val_str(p.get("values"))) {
            let v = js_number(t);
            if t == "-" || t == "_" || !v.is_finite() { vals.push(last); on.push(0) }
            else { vals.push(v); on.push(1); if last.is_nan() { for x in vals.iter_mut() { if x.is_nan() { *x = v } } } last = v }
        }
        if vals.is_empty() { vals.push(0.0); on.push(0) }
        for x in vals.iter_mut() { if x.is_nan() { *x = 0.0 } }
        let len = vals.len();
        Steps { vals, on, len, idx: -1.0, prev: 0.0, prev_r: 0.0, v010: version == "0.1.0" }
    }
}
impl Kernel for Steps {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Steps>() { self.idx = o.idx; self.prev = o.prev; self.prev_r = o.prev_r; } }
    fn set(&mut self, _id: &str, _v: &Value) {}
    fn process(&mut self, ins: &Ins, in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let clk = ins.first().copied().flatten(); let rst = ins.get(1).copied().flatten();
        let nc = if clk.is_some() { in_n.first().copied().unwrap_or(0) } else { 0 }; let nr = if rst.is_some() { in_n.get(1).copied().unwrap_or(0) } else { 0 };
        let len = self.len as f64;
        if !self.v010 && self.idx >= len { self.idx %= len }
        for i in 0..n {
            let c = if i < nc { clk.unwrap()[i] } else { 0.0 }; let r = if i < nr { rst.unwrap()[i] } else { 0.0 };
            if r > 0.5 && self.prev_r <= 0.5 { self.idx = -1.0 }
            if c > 0.5 && self.prev <= 0.5 { self.idx = (self.idx + 1.0) % len }
            self.prev = c; self.prev_r = r;
            let k = if self.idx < 0.0 { 0 } else { self.idx as usize };
            // 0.1.0 does not wrap a position past a shorter list: NaN there (as TypeScript), never out of bounds
            outs[0][i] = self.vals.get(k).copied().unwrap_or(f64::NAN);
            outs[1][i] = if self.idx >= 0.0 && c > 0.5 && self.on.get(k).is_some_and(|x| *x != 0) { 1.0 } else { 0.0 };
        }
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "idx": self.idx, "prev": self.prev, "prevR": self.prev_r })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.idx = f(s, "idx"); self.prev = f(s, "prev"); self.prev_r = f(s, "prevR") }
    fn restore(&mut self, s: &Value) { if let Some(o) = s.as_object() { self.idx = f(o, "idx"); self.prev = f(o, "prev"); self.prev_r = o.get("prevR").map(num).unwrap_or(0.0) } }
}

/// Device output: left/right through with a gain.
pub struct AudioOut { gain: f64, mute: bool }
impl AudioOut { pub fn new(p: &Map<String, Value>) -> Self { AudioOut { gain: p_num(p, "gain"), mute: truthy(p.get("mute")) } } }
impl Kernel for AudioOut {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) { match id { "gain" => self.gain = num(v), "mute" => self.mute = matches!(v, Value::Bool(true)), _ => {} } }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let l = ins.first().copied().flatten(); let r = ins.get(1).copied().flatten().or(l);
        let g = if self.mute { 0.0 } else { self.gain };
        for i in 0..n { outs[0][i] = l.map_or(0.0, |x| x[i]) * g; outs[1][i] = r.map_or(0.0, |x| x[i]) * g }
    }
}

// ---------------------------------------------------------------- Mutable Instruments' voices (renat-mi, V2-IMPL-57)

pub const PLAITS_ENGINES: [&str; 24] = ["virtual_analog_vcf", "phase_distortion", "six_op_fm_1", "six_op_fm_2", "six_op_fm_3", "wave_terrain", "string_machine", "chiptune",
    "virtual_analog", "waveshaping", "fm", "grain", "additive", "wavetable", "chord", "speech", "swarm", "noise", "particle", "string", "modal", "bass_drum", "snare_drum", "hi_hat"];
pub const RINGS_MODELS: [&str; 6] = ["modal", "sympathetic_strings", "inharmonic_string", "fm_voice", "sympathetic_quantized", "string_and_reverb"];
fn idx(list: &[&str], v: &str) -> usize { list.iter().position(|x| *x == v).unwrap_or(0) }
/// per-block f32 scratch for the C shim (allocated once at the largest block, never in the audio callback after)
struct Scratch { b: Vec<Vec<f32>> }
impl Scratch {
    fn new(k: usize) -> Self { Scratch { b: (0..k).map(|_| vec![0f32; 4096]).collect() } }
    fn fill(&mut self, j: usize, x: Option<&[f64]>, n: usize) -> bool { match x { Some(v) => { for i in 0..n.min(4096) { self.b[j][i] = v[i] as f32 } true } None => false } }
}

/// Plaits (macro_voice): params engine, note, harmonics, timbre, morph, decay, colour, fm/timbre/morph amounts; ins note,
/// harmonics, timbre, morph, trigger, level; outs out, aux
pub struct MacroVoice { v: renat_mi::Plaits, k: [f32; 10], s: Scratch, o: Vec<f32>, a: Vec<f32> }
impl MacroVoice {
    pub fn new(p: &Map<String, Value>, seed: f64) -> Self {
        let k = [idx(&PLAITS_ENGINES, p_str(p, "engine")) as f32, p_num(p, "note") as f32, p_num(p, "harmonics") as f32, p_num(p, "timbre") as f32, p_num(p, "morph") as f32,
            p_num(p, "decay") as f32, p_num(p, "colour") as f32, p_num(p, "fm_amount") as f32, p_num(p, "timbre_amount") as f32, p_num(p, "morph_amount") as f32];
        MacroVoice { v: renat_mi::Plaits::new(seed as u32), k: k.map(|x| if x.is_finite() { x } else { 0.0 }), s: Scratch::new(6), o: vec![0f32; 4096], a: vec![0f32; 4096] }
    }
}
impl Kernel for MacroVoice {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) {
        let i = match id { "engine" => { self.k[0] = idx(&PLAITS_ENGINES, v.as_str().unwrap_or("")) as f32; return } "note" => 1, "harmonics" => 2, "timbre" => 3, "morph" => 4, "decay" => 5, "colour" => 6, "fm_amount" => 7, "timbre_amount" => 8, "morph_amount" => 9, _ => return };
        self.k[i] = num(v) as f32;
    }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let n = n.min(4096);
        let mut has = [false; 6];
        for j in 0..6 { has[j] = self.s.fill(j, ins.get(j).copied().flatten(), n) }
        fn g<'s>(has: &[bool], j: usize, s: &'s Scratch, n: usize) -> Option<&'s [f32]> { if has[j] { Some(&s.b[j][..n]) } else { None } }
        let (o, a) = (&mut self.o[..n], &mut self.a[..n]);
        self.v.render(&self.k, g(&has, 0, &self.s, n), g(&has, 1, &self.s, n), g(&has, 2, &self.s, n), g(&has, 3, &self.s, n), g(&has, 4, &self.s, n), g(&has, 5, &self.s, n), o, a);
        for i in 0..n { outs[0][i] = o[i] as f64; outs[1][i] = a[i] as f64 }
    }
}

/// Rings (resonator): params model, polyphony, tonic, structure, brightness, damping, position, chord; ins in, strum, note,
/// structure, brightness, damping, position; outs out, aux
pub struct RingsVoice { v: renat_mi::Rings, k: [f32; 6], s: Scratch, o: Vec<f32>, a: Vec<f32> }
impl RingsVoice {
    pub fn new(p: &Map<String, Value>, seed: f64) -> Self {
        let poly = p_num(p, "polyphony"); let poly = if poly.is_finite() { poly as i32 } else { 2 };
        let k = [p_num(p, "tonic") as f32, p_num(p, "structure") as f32, p_num(p, "brightness") as f32, p_num(p, "damping") as f32, p_num(p, "position") as f32, p_num(p, "chord") as f32];
        RingsVoice { v: renat_mi::Rings::new(poly, idx(&RINGS_MODELS, p_str(p, "model")) as i32, seed as u32), k: k.map(|x| if x.is_finite() { x } else { 0.0 }), s: Scratch::new(7), o: vec![0f32; 4096], a: vec![0f32; 4096] }
    }
}
impl Kernel for RingsVoice {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) {
        let i = match id { "tonic" => 0, "structure" => 1, "brightness" => 2, "damping" => 3, "position" => 4, "chord" => 5, _ => return };
        self.k[i] = num(v) as f32;
    }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let n = n.min(4096);
        let mut has = [false; 7];
        for j in 0..7 { has[j] = self.s.fill(j, ins.get(j).copied().flatten(), n) }
        fn g<'s>(has: &[bool], j: usize, s: &'s Scratch, n: usize) -> Option<&'s [f32]> { if has[j] { Some(&s.b[j][..n]) } else { None } }
        let (o, a) = (&mut self.o[..n], &mut self.a[..n]);
        self.v.process(&self.k, g(&has, 0, &self.s, n), g(&has, 1, &self.s, n), g(&has, 2, &self.s, n), g(&has, 3, &self.s, n), g(&has, 4, &self.s, n), g(&has, 5, &self.s, n), g(&has, 6, &self.s, n), o, a);
        for i in 0..n { outs[0][i] = o[i] as f64; outs[1][i] = a[i] as f64 }
    }
}

fn obj(v: Value) -> Map<String, Value> { match v { Value::Object(m) => m, _ => Map::new() } }

/// Build a kernel by its plan key (`Oscillator`, `Oscillator@0.1.0`, …). `in_rate`: the other side's rate for converters.
/// spectral_field: params law, start (field language), size (frame); ins in1, in2, s1..s4; outs out, aux (V2-IMPL-58)
pub struct SpectralField { sp: crate::spectral::Spectral }
impl SpectralField {
    pub fn new(p: &Map<String, Value>, rate: f64) -> Self {
        let size = p_num(p, "size"); let size = if size.is_finite() && size > 0.0 { size as usize } else { 2048 };
        { let mut sp = crate::spectral::Spectral::new(p_str(p, "law"), p_str(p, "start"), size, rate); sp.moves = p_str(p, "frequency") == "law"; sp.lock = p_str(p, "phase") == "peaks"; if p_str(p, "space") == "binaural" { sp.ears = Some(crate::binaural::ear_spectra(sp.size)) } SpectralField { sp } }
    }
}
impl Kernel for SpectralField {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, _id: &str, _v: &Value) {}
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let get = |j: usize, i: usize| ins.get(j).copied().flatten().map_or(0.0, |v| v[i] as f32);
        for i in 0..n {
            let s = [get(2, i), get(3, i), get(4, i), get(5, i)];
            let (o, a) = self.sp.tick(get(0, i), get(1, i), &s);
            outs[0][i] = o as f64; outs[1][i] = a as f64;
        }
    }
    fn error(&self) -> Option<String> { self.sp.error.clone() }
}

/// a kernel that cannot run here: silent, and says why
pub struct Refuse(String);
impl Kernel for Refuse {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, _id: &str, _v: &Value) {}
    fn process(&mut self, _ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) { for o in outs.iter_mut() { for x in o[..n].iter_mut() { *x = 0.0 } } }
    fn error(&self) -> Option<String> { Some(self.0.clone()) }
}

/// time_lens (V2-IMPL-61): a lens on a sound's own past — a read head that moves at `rate` through what has sounded
/// (slower, held at 0, backwards below 0, never ahead of the present), heard through Signalsmith Stretch at its own
/// pitch (`pitch` semitones, `formant` semitones apart). params rate, pitch, formant, memory_s; ins in1, in2, rate,
/// pitch; outs out1, out2
pub struct TimeLens { st: renat_stretch::Stretch, hist: [Vec<f32>; 2], w: u64, pos: f64, rate: f64, pitch: f64, formant: f64, last_pitch: f32, ia: Vec<f32>, ib: Vec<f32>, oa: Vec<f32>, ob: Vec<f32> }
impl TimeLens {
    pub fn new(p: &Map<String, Value>, seed: f64, rate: f64) -> Self {
        let mem = p_num(p, "memory_s"); let mem = if mem.is_finite() && mem > 0.0 { mem.min(600.0) } else { 60.0 };
        let cap = (mem * rate) as usize;
        let g = |k: &str, d: f64| { let v = p_num(p, k); if v.is_finite() { v } else { d } };
        let mut st = renat_stretch::Stretch::new(rate as f32, seed as i64);
        st.formant(g("formant", 0.0) as f32);
        TimeLens { st, hist: [vec![0.0; cap.max(4096)], vec![0.0; cap.max(4096)]], w: 0, pos: 0.0, rate: g("rate", 1.0), pitch: g("pitch", 0.0), formant: g("formant", 0.0), last_pitch: f32::NAN,
            ia: vec![0.0; 1 << 16], ib: vec![0.0; 1 << 16], oa: vec![0.0; 4096], ob: vec![0.0; 4096] }
    }
}
impl Kernel for TimeLens {
    fn as_any(&self) -> &dyn Any { self }
    fn set(&mut self, id: &str, v: &Value) {
        match id { "rate" => self.rate = num(v), "pitch" => self.pitch = num(v), "formant" => { self.formant = num(v); self.st.formant(self.formant as f32) } _ => {} }
    }
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let n = n.min(4096);
        let cap = self.hist[0].len() as u64;
        let at = |j: usize, i: usize| ins.get(j).copied().flatten().map(|v| v[i]);
        // the present enters the history
        for i in 0..n { let k = ((self.w + i as u64) % cap) as usize; self.hist[0][k] = at(0, i).unwrap_or(0.0) as f32; self.hist[1][k] = at(1, i).unwrap_or(0.0) as f32 }
        self.w += n as u64;
        let r = at(2, 0).unwrap_or(self.rate);
        let p = at(3, 0).unwrap_or(self.pitch) as f32;
        if p != self.last_pitch { self.st.transpose(p); self.last_pitch = p }
        // the read head: never ahead of the present, never further back than the memory
        let lo = self.w.saturating_sub(cap) as f64;
        let next = (self.pos + r * n as f64).clamp(lo, self.w as f64);
        let k = next - self.pos;
        let m = (k.abs().round() as usize).min(self.ia.len());
        for i in 0..m {
            let x = if k >= 0.0 { self.pos + i as f64 } else { self.pos - 1.0 - i as f64 };
            let j = ((x.max(0.0) as u64) % cap) as usize;
            self.ia[i] = self.hist[0][j]; self.ib[i] = self.hist[1][j];
        }
        self.pos = next;
        let (oa, ob) = (&mut self.oa[..n], &mut self.ob[..n]);
        self.st.process(&self.ia[..m], &self.ib[..m], oa, ob);
        for i in 0..n { outs[0][i] = oa[i] as f64; outs[1][i] = ob[i] as f64 }
    }
}

// ---------------------------------------------------------------- Law (kernels.ts Law): a law over signals
/// The `law` node (V2-IMPL-77): renat-ir's run_law over s1..s4, once per sample of its domain, with its own state r;
/// out = r.x, aux = r.y. The audio thread runs the same function as WebAssembly (rust/renat-law): the same bits.
/// A law that does not compile is silent, with its message (the node fails in the render; never a panic).
pub struct Law { e: Option<renat_ir::Expr>, pub r: [f32; 3], r0: [f32; 3], pub k: f64, rate: f64, s: Vec<f32>, o: Vec<f32>, pub err: Option<String> }
impl Law {
    pub fn new(p: &Map<String, Value>, rate: f64) -> Self {
        let r0 = [p_num(p, "r0x") as f32, p_num(p, "r0y") as f32, p_num(p, "r0z") as f32];
        let (e, err) = match renat_ir::compile_law(p_str(p, "law")) { Ok(e) => (Some(e), None), Err(x) => (None, Some(format!("law at {}: {}", x.at, x.message))) };
        Law { e, r: r0, r0, k: 0.0, rate, s: Vec::new(), o: Vec::new(), err }
    }
}
impl Kernel for Law {
    fn as_any(&self) -> &dyn Any { self }
    fn copy_state(&mut self, from: &dyn Kernel) { if let Some(o) = from.as_any().downcast_ref::<Law>() { self.r = o.r; self.k = o.k } }
    fn set(&mut self, _id: &str, _v: &Value) {}
    fn process(&mut self, ins: &Ins, _in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        let Some(e) = &self.e else { for o in outs.iter_mut() { o[..n].fill(0.0) } self.k += n as f64; return };
        if self.s.len() < 4 * n { self.s.resize(4 * n, 0.0); self.o.resize(2 * n, 0.0) }
        for i in 0..n { for j in 0..4 { self.s[4 * i + j] = ins.get(j).copied().flatten().map_or(0.0, |x| x[i] as f32) } }
        renat_ir::run_law(e, &self.s[..4 * n], n, self.k, self.rate, &mut self.r, &mut self.o[..2 * n]);
        for i in 0..n { outs[0][i] = self.o[2 * i] as f64; outs[1][i] = self.o[2 * i + 1] as f64 }
        self.k += n as f64;
    }
    fn fields(&self) -> Map<String, Value> { obj(json!({ "r": self.r.to_vec(), "k": self.k })) }
    fn set_fields(&mut self, s: &Map<String, Value>) { self.restore(&Value::Object(s.clone())) }
    fn restore(&mut self, s: &Value) {
        if let Some(o) = s.as_object() {
            if let Some(a) = o.get("r").and_then(|v| v.as_array()) { for j in 0..3 { self.r[j] = a.get(j).and_then(|x| x.as_f64()).unwrap_or(0.0) as f32 } }
            self.k = o.get("k").and_then(|v| v.as_f64()).unwrap_or(0.0);
        }
    }
    fn error(&self) -> Option<String> { self.err.clone() }
}

pub fn make(key: &str, p: &Map<String, Value>, seed: f64, rate: f64, in_rate: Option<f64>) -> Option<Box<dyn Kernel>> {
    let (base, version) = match key.split_once('@') { Some((b, v)) => (b, v), None => (key, "") };
    Some(match base {
        "AudioOut" => Box::new(AudioOut::new(p)),
        "Oscillator" => Box::new(Oscillator::new(p, rate, version)),
        "Noise" => Box::new(Noise::new(p, seed, rate)),
        "MathOp" => Box::new(MathOp::new(p)),
        "MapRange" => Box::new(MapRange::new(p)),
        "Integrator" => Box::new(Integrator::new(p, rate)),
        "Biquad" => Box::new(Biquad::new(p, rate)),
        "Delay" => Box::new(Delay::new(p, rate)),
        "Convolve" => Box::new(Convolve::new(p, rate)),
        "Adsr" => Box::new(Adsr::new(p, rate)),
        "Shaper" => Box::new(Shaper::new(p)),
        "Slew" => Box::new(Slew::new(p, rate, version)),
        "ToAudio" => Box::new(ToAudio::new(rate, in_rate)),
        "ToControl" => Box::new(ToControl::new(p, rate, in_rate)),
        "Steps" => Box::new(Steps::new(p, version)),
        "Mix" => Box::new(Mix::new(p)),
        "Pan" => Box::new(Pan::new(p)),
        "Place" => Box::new(Place::new(p, rate, version)),
        "Chance" => Box::new(Chance::new(p, seed, rate)),
        "Faust" => Box::new(Faust::new(p, rate, in_rate)),
        // the Mutable Instruments voices are tuned to 48 kHz: at another rate they refuse (silent, with the reason)
        "MacroVoice" | "RingsVoice" if rate != 48000.0 => Box::new(Refuse(format!("{base} runs at 48 kHz (this work's audio is {rate} Hz)"))),
        "MacroVoice" => Box::new(MacroVoice::new(p, seed)),
        "RingsVoice" => Box::new(RingsVoice::new(p, seed)),
        "SpectralField" => Box::new(SpectralField::new(p, rate)),
        "TimeLens" => Box::new(TimeLens::new(p, seed, rate)),
        "Law" => Box::new(Law::new(p, rate)),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn js_helpers() {
        assert_eq!(js_round(2.5), 3.0); assert_eq!(js_round(-2.5), -2.0); assert_eq!(js_round(-2.6), -3.0);
        assert_eq!(js_number("0x10"), 16.0); assert!(js_number("inf").is_nan()); assert_eq!(js_number("1e3"), 1000.0); assert_eq!(js_number("Infinity"), f64::INFINITY);
    }
}

// ---------------------------------------------------------------- Faust (kernels.ts Faust)

/// A compiled Faust program (WebAssembly bytes) and what the node needs of its meta.
pub struct FaustCompiled { pub bytes: Vec<u8>, pub size: usize, pub inputs: usize, pub outputs: usize, pub controls: Vec<(i32, bool)> }
static FAUST: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<FaustCompiled>>>> = std::sync::OnceLock::new();
fn faust_map() -> &'static std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<FaustCompiled>>> { FAUST.get_or_init(Default::default) }
/// FNV-1a 64 over the UTF-16 code units of the program text (kernels.ts faustKey)
pub fn faust_key(code: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for u in code.encode_utf16() { h ^= u as u64; h = h.wrapping_mul(0x100000001b3) }
    format!("f{h:016x}")
}
/// Register a plan's compiled programs (RtPlan.faust); before any kernel is made, never in a callback.
pub fn faust_register(key: &str, v: &Value) {
    let bytes: Vec<u8> = v["bytes"].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default();
    let m = &v["meta"];
    let controls = m["controls"].as_array().map(|a| a.iter().map(|c| (c["index"].as_i64().unwrap_or(0) as i32, c["button"].as_bool().unwrap_or(false))).collect()).unwrap_or_default();
    let c = FaustCompiled { bytes, size: m["size"].as_u64().unwrap_or(0) as usize, inputs: m["inputs"].as_u64().unwrap_or(0) as usize, outputs: m["outputs"].as_u64().unwrap_or(0) as usize, controls };
    faust_map().lock().unwrap().insert(key.to_string(), std::sync::Arc::new(c));
}

const FAUST_SUB: u64 = 32;
/// The WebAssembly runtime the Faust kernel uses: wasmi (an interpreter, small, everywhere) or, with the `jit`
/// feature, wasmtime (Cranelift compiles the program; the same bytes and math module, the same floats).
#[cfg(not(feature = "jit"))] use wasmi as wrt;
#[cfg(feature = "jit")] use wasmtime as wrt;
#[cfg(feature = "jit")]
fn wrt_engine() -> &'static wrt::Engine { static E: std::sync::OnceLock<wrt::Engine> = std::sync::OnceLock::new(); E.get_or_init(wrt::Engine::default) }
#[cfg(not(feature = "jit"))]
fn wrt_engine() -> wrt::Engine { wrt::Engine::default() }
/// compiled modules by program key (Cranelift compiles once per program, not per node)
#[cfg(feature = "jit")]
fn wrt_module(engine: &wrt::Engine, key: &str, bytes: &[u8]) -> Result<wrt::Module, String> {
    static M: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, wrt::Module>>> = std::sync::OnceLock::new();
    let map = M.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Some(m) = map.lock().unwrap().get(key) { return Ok(m.clone()) }
    let m = wrt::Module::new(engine, bytes).map_err(|e| e.to_string())?;
    map.lock().unwrap().insert(key.to_string(), m.clone());
    Ok(m)
}
#[cfg(not(feature = "jit"))]
fn wrt_module(engine: &wrt::Engine, _key: &str, bytes: &[u8]) -> Result<wrt::Module, String> { wrt::Module::new(engine, bytes).map_err(|e| e.to_string()) }
/// rust/renat-fmath built for wasm32 (Rust libm); src/core/fmath-wasm.ts holds the same bytes for the TS host.
static FMATH: &[u8] = include_bytes!("../../renat-fmath/fmath.wasm");
const FMATH_NAMES: [&str; 40] = ["_acosf", "_acoshf", "_asinf", "_asinhf", "_atan2f", "_atanf", "_atanhf", "_cosf", "_coshf", "_expf",
    "_fmodf", "_log10f", "_logf", "_powf", "_remainderf", "_roundf", "_sinf", "_sinhf", "_tanf", "_tanhf",
    "_acos", "_acosh", "_asin", "_asinh", "_atan", "_atan2", "_atanh", "_cos", "_cosh", "_exp", "_fmod", "_log", "_log10", "_pow", "_remainder", "_round", "_sin", "_sinh", "_tan", "_tanh"];
pub struct Faust {
    store: Option<wrt::Store<()>>, mem: Option<wrt::Memory>,
    compute: Option<wrt::TypedFunc<(i32, i32, i32, i32), ()>>, set_param: Option<wrt::TypedFunc<(i32, i32, f32), ()>>,
    c: Option<std::sync::Arc<FaustCompiled>>, ptrs: usize, bufs: Vec<usize>, t: u64, ar: f64, cr: f64, c_base: [f64; 4], c_last: [f64; 4],
    err: Option<String>,
}
impl Faust {
    pub fn new(p: &Map<String, Value>, rate: f64, in_rate: Option<f64>) -> Faust {
        let mut k = Faust { store: None, mem: None, compute: None, set_param: None, c: None, ptrs: 0, bufs: vec![], t: 0, ar: rate, cr: in_rate.unwrap_or(100.0), c_base: [0.0; 4], c_last: [0.0; 4], err: None };
        let code = p.get("code").and_then(|v| v.as_str()).unwrap_or("");
        let Some(c) = faust_map().lock().unwrap().get(&faust_key(code)).cloned() else { k.err = Some("its Faust program is not compiled".into()); return k };
        let engine = wrt_engine();
        #[allow(clippy::needless_borrow)]
        let engine = &engine;
        let module = match wrt_module(engine, &faust_key(code), &c.bytes[..]) { Ok(m) => m, Err(e) => { k.err = Some(format!("its Faust program is not valid WebAssembly: {e}")); return k } };
        let mut store = wrt::Store::new(engine, ());
        // the math the program imports (sinf, powf, …): the same wasm module the TS host links (rust/renat-fmath)
        let Ok(fm) = wrt_module(engine, "\u{0}fmath", FMATH) else { k.err = Some("the math module does not load".into()); return k };
        #[cfg(not(feature = "jit"))]
        let fi = wrt::Linker::<()>::new(engine).instantiate_and_start(&mut store, &fm);
        #[cfg(feature = "jit")]
        let fi = wrt::Linker::<()>::new(engine).instantiate(&mut store, &fm);
        let Ok(fi) = fi else { k.err = Some("the math module does not start".into()); return k };
        let mut linker = wrt::Linker::<()>::new(engine);
        for name in FMATH_NAMES {
            if let Some(f) = fi.get_func(&mut store, name) {
                #[cfg(not(feature = "jit"))]
                let _ = linker.define("env", name, f);
                #[cfg(feature = "jit")]
                let _ = linker.define(&store, "env", name, f);
            }
        }
        #[cfg(not(feature = "jit"))]
        let inst = linker.instantiate_and_start(&mut store, &module);
        #[cfg(feature = "jit")]
        let inst = linker.instantiate(&mut store, &module);
        let inst = match inst { Ok(i) => i, Err(e) => { k.err = Some(format!("its Faust program does not start: {e}")); return k } };
        let (Some(mem), Ok(init), Ok(compute), Ok(set_param)) = (inst.get_memory(&mut store, "memory"), inst.get_typed_func::<(i32, i32), ()>(&mut store, "init"), inst.get_typed_func::<(i32, i32, i32, i32), ()>(&mut store, "compute"), inst.get_typed_func::<(i32, i32, f32), ()>(&mut store, "setParamValue")) else { k.err = Some("its Faust program lacks memory/init/compute/setParamValue".into()); return k };
        let chans = c.inputs + c.outputs;
        let base = (c.size + 15) & !15;
        let need = base + 8 * chans + 4 * FAUST_SUB as usize * chans + 16;
        let have = mem.data(&store).len();
        if have < need && mem.grow(&mut store, ((need - have + 65535) / 65536) as u64).is_err() { k.err = Some("its Faust program's memory cannot grow".into()); return k }
        let mut bufs = vec![];
        for ch in 0..chans {
            let b = base + 8 * chans + 4 * FAUST_SUB as usize * ch;
            bufs.push(b);
            mem.data_mut(&mut store)[base + 4 * ch..base + 4 * ch + 4].copy_from_slice(&(b as i32).to_le_bytes());
        }
        if init.call(&mut store, (0, js_round(rate) as i32)).is_err() { k.err = Some("its Faust program's init failed".into()); return k }
        k.ptrs = base; k.bufs = bufs; k.mem = Some(mem); k.compute = Some(compute); k.set_param = Some(set_param); k.c = Some(c); k.store = Some(store);
        k
    }
}
impl Kernel for Faust {
    fn error(&self) -> Option<String> { self.err.clone() }
    fn set(&mut self, _id: &str, _v: &Value) {}
    fn process(&mut self, ins: &Ins, in_n: &[usize], outs: &mut [&mut [f64]], n: usize) {
        #[allow(clippy::clone_on_copy)] // wasmi's handles are Copy, wasmtime's are Clone
        let (Some(store), Some(mem), Some(compute), Some(set_param), Some(c)) = (self.store.as_mut(), self.mem, self.compute.clone(), self.set_param.clone(), self.c.clone()) else { for o in outs.iter_mut() { o[..n].fill(0.0) } return };
        let mut i = 0;
        while i < n {
            let m = (n - i).min((FAUST_SUB - self.t % FAUST_SUB) as usize);
            if self.t % FAUST_SUB == 0 {
                for k in 0..4.min(c.controls.len()) {
                    let Some(x) = ins.get(2 + k).copied().flatten() else { continue };
                    let xn = in_n.get(2 + k).copied().unwrap_or(0);
                    let at = ((self.t as f64 * self.cr) / self.ar).floor() - self.c_base[k];
                    let v = if at < 0.0 { self.c_last[k] } else if xn > 0 { x[(at as usize).min(xn - 1)] } else { self.c_last[k] };
                    let (idx, button) = c.controls[k];
                    let _ = set_param.call(&mut *store, (0, idx, if button { if v > 0.5 { 1.0 } else { 0.0 } } else { v as f32 }));
                }
            }
            {
                let d = mem.data_mut(&mut *store);
                for ch in 0..c.inputs {
                    let x = if ch < 2 { ins.get(ch).copied().flatten() } else { None };
                    let o = self.bufs[ch];
                    for j in 0..m { let v = x.map_or(0.0, |x| x[i + j]) as f32; d[o + 4 * j..o + 4 * j + 4].copy_from_slice(&v.to_le_bytes()) }
                }
            }
            let _ = compute.call(&mut *store, (0, m as i32, self.ptrs as i32, (self.ptrs + 4 * c.inputs) as i32));
            let d = mem.data(&*store);
            for ch in 0..2 {
                if ch < c.outputs { let o = self.bufs[c.inputs + ch]; for j in 0..m { outs[ch][i + j] = f32::from_le_bytes(d[o + 4 * j..o + 4 * j + 4].try_into().unwrap()) as f64 } }
                else { outs[ch][i..i + m].fill(0.0) }
            }
            i += m; self.t += m as u64;
        }
        for k in 0..4 { if let Some(x) = ins.get(2 + k).copied().flatten() { let xn = in_n.get(2 + k).copied().unwrap_or(0); if xn > 0 { self.c_last[k] = x[xn - 1]; self.c_base[k] += xn as f64 } } }
    }
    fn fields(&self) -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("t".into(), json!(self.t as f64)); m.insert("cBase".into(), json!(self.c_base.to_vec())); m.insert("cLast".into(), json!(self.c_last.to_vec()));
        m.insert("dsp".into(), match (self.store.as_ref(), self.mem, self.c.as_ref()) { (Some(st), Some(mem), Some(c)) => json!(mem.data(st)[..c.size].to_vec()), _ => Value::Null });
        m
    }
    fn set_fields(&mut self, f: &Map<String, Value>) { self.restore(&Value::Object(f.clone())) }
    fn copy_state(&mut self, from: &dyn Kernel) {
        let Some(o) = from.as_any().downcast_ref::<Faust>() else { return };
        self.t = o.t; self.c_base = o.c_base; self.c_last = o.c_last;
        // the same program (same size): its memory into ours (allocation-free)
        if let (Some(st), Some(mem), Some(c), Some(ost), Some(omem), Some(oc)) = (self.store.as_mut(), self.mem, self.c.as_ref(), o.store.as_ref(), o.mem, o.c.as_ref()) {
            if c.size == oc.size { let n = c.size; mem.data_mut(st)[..n].copy_from_slice(&omem.data(ost)[..n]) }
        }
    }
    fn restore(&mut self, s: &Value) {
        self.t = s["t"].as_f64().unwrap_or(0.0) as u64;
        if let Some(a) = s["cBase"].as_array() { for k in 0..4 { self.c_base[k] = a.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0) } }
        if let Some(a) = s["cLast"].as_array() { for k in 0..4 { self.c_last[k] = a.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0) } }
        if let (Some(store), Some(mem), Some(dsp), Some(c)) = (self.store.as_mut(), self.mem, s["dsp"].as_array(), self.c.as_ref()) {
            if dsp.len() == c.size { let d = mem.data_mut(store); for (j, v) in dsp.iter().enumerate() { d[j] = v.as_u64().unwrap_or(0) as u8 } }
        }
    }
    fn as_any(&self) -> &dyn Any { self }
}
