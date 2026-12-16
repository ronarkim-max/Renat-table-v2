//! Field expressions — a small, pure, typed expression language for Table (part of the Creative IR).
//!
//! A person or RENAT AI writes an expression such as
//!     p + n * (0.15 * sin(8 * p.z - 3 * t) * s1)
//! that maps each vertex (position `p`, normal `n`) at time `t` with live signals `s1..s4` to a new
//! position (or a number). It has no loops, no state, no I/O and a size limit, so it is safe to run on the
//! GPU every frame without isolation, and it means the same everywhere:
//!   * `eval` — the CPU reference (f32, like the GPU), used for batch output and for checking the GPU;
//!   * `wgsl` — the same expression as a WGSL function the workspace's vertex shader calls.
//! Values are f32 scalars or vec3. Arithmetic broadcasts a scalar over a vec3. Unknown names, wrong types
//! and wrong arity are compile errors with the position.

use serde::Serialize;

pub const MAX_LEN: usize = 4000;
pub const MAX_NODES: usize = 1024;
pub const MAX_DEPTH: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum Ty { F, V3 }

#[derive(Clone, Debug)]
enum Node {
    Num(f32),
    Var(Var),
    Neg(Box<Node>),
    Bin(char, Box<Node>, Box<Node>),
    Call(Func, Vec<Node>),
    Swz(Box<Node>, u8), // .x .y .z
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Var { P, N, T, S(u8), Pi, /** a motion's rest position (where the point started) */ R, /** a motion's neighbour term: (mean neighbour − p) now minus at rest */ L }

#[derive(Clone, Copy, Debug, PartialEq)]
enum Func { Sin, Cos, Tan, Exp, Log, Sqrt, Abs, Floor, Fract, Sign, Pow, Min, Max, Clamp, Mix, Step, Smooth, Length, Dot, Cross, Normalize, Vec3, Noise, Fbm, Cells }

const FUNCS: &[(&str, Func, usize)] = &[
    ("sin", Func::Sin, 1), ("cos", Func::Cos, 1), ("tan", Func::Tan, 1), ("exp", Func::Exp, 1), ("log", Func::Log, 1), ("sqrt", Func::Sqrt, 1),
    ("abs", Func::Abs, 1), ("floor", Func::Floor, 1), ("fract", Func::Fract, 1), ("sign", Func::Sign, 1), ("pow", Func::Pow, 2),
    ("min", Func::Min, 2), ("max", Func::Max, 2), ("clamp", Func::Clamp, 3), ("mix", Func::Mix, 3), ("step", Func::Step, 2), ("smoothstep", Func::Smooth, 3),
    ("length", Func::Length, 1), ("dot", Func::Dot, 2), ("cross", Func::Cross, 2), ("normalize", Func::Normalize, 1), ("vec3", Func::Vec3, 3), ("noise", Func::Noise, 1), ("fbm", Func::Fbm, 1), ("cells", Func::Cells, 1),
];

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CompileError { pub at: usize, pub message: String }

/// A checked expression.
#[derive(Clone, Debug)]
pub struct Expr { root: Node, tape: Vec<Op>, pub ty: Ty, pub nodes: usize, pub uses_time: bool, pub signals: Vec<u8>, plan: std::sync::OnceLock<Plan> }

// ---------------------------------------------------------------- parsing

struct P<'a> { s: &'a [u8], i: usize, nodes: usize, motion: bool }
impl<'a> P<'a> {
    fn err<T>(&self, m: impl Into<String>) -> Result<T, CompileError> { Err(CompileError { at: self.i, message: m.into() }) }
    fn ws(&mut self) { while self.i < self.s.len() && (self.s[self.i] as char).is_whitespace() { self.i += 1 } }
    fn eat(&mut self, c: u8) -> bool { self.ws(); if self.i < self.s.len() && self.s[self.i] == c { self.i += 1; true } else { false } }
    fn count(&mut self) -> Result<(), CompileError> { self.nodes += 1; if self.nodes > MAX_NODES { return self.err(format!("too large (over {MAX_NODES} parts)")) } Ok(()) }
    fn expr(&mut self, d: usize) -> Result<Node, CompileError> {
        if d > MAX_DEPTH { return self.err("nested too deeply") }
        let mut a = self.term(d + 1)?;
        loop { if self.eat(b'+') { self.count()?; a = Node::Bin('+', Box::new(a), Box::new(self.term(d + 1)?)) } else if self.eat(b'-') { self.count()?; a = Node::Bin('-', Box::new(a), Box::new(self.term(d + 1)?)) } else { return Ok(a) } }
    }
    fn term(&mut self, d: usize) -> Result<Node, CompileError> {
        let mut a = self.unary(d + 1)?;
        loop { if self.eat(b'*') { self.count()?; a = Node::Bin('*', Box::new(a), Box::new(self.unary(d + 1)?)) } else if self.eat(b'/') { self.count()?; a = Node::Bin('/', Box::new(a), Box::new(self.unary(d + 1)?)) } else { return Ok(a) } }
    }
    fn unary(&mut self, d: usize) -> Result<Node, CompileError> {
        if d > MAX_DEPTH { return self.err("nested too deeply") }
        if self.eat(b'-') { self.count()?; return Ok(Node::Neg(Box::new(self.unary(d + 1)?))) }
        if self.eat(b'+') { return self.unary(d + 1) }
        let mut a = self.primary(d + 1)?;
        while self.eat(b'.') {
            self.ws();
            let k = match self.s.get(self.i) { Some(b'x') => 0, Some(b'y') => 1, Some(b'z') => 2, _ => return self.err("after '.': x, y or z") };
            self.i += 1; self.count()?;
            a = Node::Swz(Box::new(a), k);
        }
        Ok(a)
    }
    fn primary(&mut self, d: usize) -> Result<Node, CompileError> {
        self.ws(); self.count()?;
        let Some(&c) = self.s.get(self.i) else { return self.err("expression ends too early") };
        if c == b'(' { self.i += 1; let e = self.expr(d + 1)?; if !self.eat(b')') { return self.err("missing ')'") } return Ok(e) }
        if c.is_ascii_digit() || c == b'.' {
            let st = self.i;
            while self.i < self.s.len() && (self.s[self.i].is_ascii_digit() || self.s[self.i] == b'.') { self.i += 1 }
            if self.i < self.s.len() && (self.s[self.i] == b'e' || self.s[self.i] == b'E') {
                let save = self.i; self.i += 1;
                if self.i < self.s.len() && (self.s[self.i] == b'-' || self.s[self.i] == b'+') { self.i += 1 }
                if self.i < self.s.len() && self.s[self.i].is_ascii_digit() { while self.i < self.s.len() && self.s[self.i].is_ascii_digit() { self.i += 1 } } else { self.i = save }
            }
            let t = std::str::from_utf8(&self.s[st..self.i]).unwrap();
            return match t.parse::<f32>() { Ok(v) if v.is_finite() => Ok(Node::Num(v)), _ => { self.i = st; self.err(format!("not a number: {t}")) } };
        }
        if c.is_ascii_alphabetic() || c == b'_' {
            let st = self.i;
            while self.i < self.s.len() && (self.s[self.i].is_ascii_alphanumeric() || self.s[self.i] == b'_') { self.i += 1 }
            let name = std::str::from_utf8(&self.s[st..self.i]).unwrap();
            self.ws();
            if self.s.get(self.i) == Some(&b'(') {
                let Some(&(_, f, arity)) = FUNCS.iter().find(|x| x.0 == name) else { self.i = st; return self.err(format!("unknown function {name}")) };
                self.i += 1;
                let mut args = vec![];
                if !self.eat(b')') {
                    loop { args.push(self.expr(d + 1)?); if self.eat(b',') { continue } if self.eat(b')') { break } return self.err("expected ',' or ')'") }
                }
                if args.len() != arity { self.i = st; return self.err(format!("{name} takes {arity} argument{}", if arity == 1 { "" } else { "s" })) }
                return Ok(Node::Call(f, args));
            }
            return Ok(Node::Var(match name {
                "p" => Var::P, "n" if !self.motion => Var::N, "v" if self.motion => Var::N, "r" => Var::R, "l" if self.motion => Var::L, "t" => Var::T, "pi" => Var::Pi,
                "s1" => Var::S(0), "s2" => Var::S(1), "s3" => Var::S(2), "s4" => Var::S(3),
                _ => { self.i = st; return self.err(format!("unknown name {name} ({})", if self.motion { "p, v, r, l, t, s1..s4, pi" } else { "p, n, r, t, s1..s4, pi" })) }
            }));
        }
        self.err(format!("unexpected '{}'", c as char))
    }
}

fn check(n: &Node, at: usize) -> Result<Ty, CompileError> {
    let e = |m: String| Err(CompileError { at, message: m });
    Ok(match n {
        Node::Num(_) => Ty::F,
        Node::Var(v) => match v { Var::P | Var::N | Var::R | Var::L => Ty::V3, _ => Ty::F },
        Node::Neg(a) => check(a, at)?,
        Node::Swz(a, _) => { if check(a, at)? != Ty::V3 { return e(".x/.y/.z needs a vec3".into()) } Ty::F }
        Node::Bin(_, a, b) => { let (x, y) = (check(a, at)?, check(b, at)?); if x == Ty::V3 || y == Ty::V3 { Ty::V3 } else { Ty::F } }
        Node::Call(f, args) => {
            let t: Vec<Ty> = args.iter().map(|a| check(a, at)).collect::<Result<_, _>>()?;
            let any_v = t.contains(&Ty::V3);
            match f {
                Func::Length => { if t[0] != Ty::V3 { return e("length needs a vec3".into()) } Ty::F }
                Func::Dot => { if t != [Ty::V3, Ty::V3] { return e("dot needs two vec3".into()) } Ty::F }
                Func::Cross => { if t != [Ty::V3, Ty::V3] { return e("cross needs two vec3".into()) } Ty::V3 }
                Func::Normalize => { if t[0] != Ty::V3 { return e("normalize needs a vec3".into()) } Ty::V3 }
                Func::Vec3 => { if any_v { return e("vec3 takes three numbers".into()) } Ty::V3 }
                Func::Noise | Func::Fbm | Func::Cells => { if t[0] != Ty::V3 { return e(format!("{} needs a vec3 (a point)", match f { Func::Fbm => "fbm", Func::Cells => "cells", _ => "noise" })) } Ty::F }
                Func::Pow => { if t[1] == Ty::V3 && t[0] == Ty::F { return e("pow(number, vec3) is not defined; use pow(vec3, number)".into()) } t[0] }
                _ => if any_v { Ty::V3 } else { Ty::F },
            }
        }
    })
}

/// Parse and type-check. `want`: the type the place needs (a position: V3; a number: F).
pub fn compile(src: &str, want: Ty) -> Result<Expr, CompileError> { compile_in(src, want, false) }
/// A motion (force field): the second input is the velocity, written `v` (there is no `n`). Gives a vec3.
pub fn compile_motion(src: &str) -> Result<Expr, CompileError> { compile_in(src, Ty::V3, true) }
fn compile_in(src: &str, want: Ty, motion: bool) -> Result<Expr, CompileError> {
    if src.len() > MAX_LEN { return Err(CompileError { at: MAX_LEN, message: format!("longer than {MAX_LEN} characters") }) }
    let mut p = P { s: src.as_bytes(), i: 0, nodes: 0, motion };
    let root = p.expr(0)?;
    p.ws();
    if p.i != p.s.len() { return p.err("unexpected text after the expression") }
    let ty = check(&root, 0)?;
    if ty != want { return Err(CompileError { at: 0, message: format!("gives a {} where a {} is needed", tyname(ty), tyname(want)) }) }
    let mut signals = vec![]; let mut uses_time = false;
    walk(&root, &mut |n| { if let Node::Var(Var::S(k)) = n { if !signals.contains(k) { signals.push(*k) } } if let Node::Var(Var::T) = n { uses_time = true } });
    signals.sort();
    let tape = tape_of(&root);
    Ok(Expr { root, tape, ty, nodes: p.nodes, uses_time, signals, plan: std::sync::OnceLock::new() })
}
/// The two sides of an expression that is `min(a, b)` at its top (a shape on a floor: the shape and the floor),
/// each as an expression of its own; None otherwise.
pub fn min_parts(e: &Expr) -> Option<(Expr, Expr)> {
    let Node::Call(Func::Min, args) = &e.root else { return None };
    if args.len() != 2 { return None }
    let part = |root: &Node| -> Option<Expr> {
        let ty = check(root, 0).ok()?;
        let mut signals = vec![]; let mut uses_time = false; let mut nodes = 0;
        walk(root, &mut |n| { nodes += 1; if let Node::Var(Var::S(k)) = n { if !signals.contains(k) { signals.push(*k) } } if let Node::Var(Var::T) = n { uses_time = true } });
        signals.sort();
        Some(Expr { tape: tape_of(root), root: root.clone(), ty, nodes, uses_time, signals, plan: std::sync::OnceLock::new() })
    };
    Some((part(&args[0])?, part(&args[1])?))
}
fn tyname(t: Ty) -> &'static str { match t { Ty::F => "number", Ty::V3 => "vec3 (x, y, z)" } }
fn walk(n: &Node, f: &mut impl FnMut(&Node)) {
    f(n);
    match n { Node::Neg(a) | Node::Swz(a, _) => walk(a, f), Node::Bin(_, a, b) => { walk(a, f); walk(b, f) } Node::Call(_, a) => for x in a { walk(x, f) }, _ => {} }
}

// ---------------------------------------------------------------- CPU reference (f32, like the GPU)

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Val { F(f32), V([f32; 3]) }
impl Val {
    fn lanes(self) -> [f32; 3] { match self { Val::F(x) => [x; 3], Val::V(v) => v } }
    pub fn as_v3(self) -> [f32; 3] { self.lanes() }
    pub fn as_f(self) -> f32 { match self { Val::F(x) => x, Val::V(v) => v[0] } }
}
/// `r`: the rest position, `l`: the neighbour term (motions only; elsewhere unused: `p` and zero).
pub struct Inputs { pub p: [f32; 3], pub n: [f32; 3], pub t: f32, pub s: [f32; 4], pub r: [f32; 3], pub l: [f32; 3] }

fn map1(v: Val, f: impl Fn(f32) -> f32) -> Val { match v { Val::F(x) => Val::F(f(x)), Val::V(a) => Val::V([f(a[0]), f(a[1]), f(a[2])]) } }
fn map2(a: Val, b: Val, f: impl Fn(f32, f32) -> f32) -> Val {
    match (a, b) { (Val::F(x), Val::F(y)) => Val::F(f(x, y)), _ => { let (x, y) = (a.lanes(), b.lanes()); Val::V([f(x[0], y[0]), f(x[1], y[1]), f(x[2], y[2])]) } }
}
fn map3(a: Val, b: Val, c: Val, f: impl Fn(f32, f32, f32) -> f32) -> Val {
    match (a, b, c) { (Val::F(x), Val::F(y), Val::F(z)) => Val::F(f(x, y, z)), _ => { let (x, y, z) = (a.lanes(), b.lanes(), c.lanes()); Val::V([f(x[0], y[0], z[0]), f(x[1], y[1], z[1]), f(x[2], y[2], z[2])]) } }
}
/// WGSL semantics where they differ from Rust's: fract(x) = x − floor(x); sign(0) = 0; smoothstep clamps.
fn wfract(x: f32) -> f32 { x - x.floor() }
fn wsign(x: f32) -> f32 { if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 } }
fn smooth(e0: f32, e1: f32, x: f32) -> f32 { let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0); t * t * (3.0 - 2.0 * t) }
/// The range of [`noise3`] (interpolations of hashes in [−1, 1]), with room for f32 rounding.
pub(crate) fn noise_bounds() -> (f64, f64) { (-1.000001, 1.000001) }
/// Value noise on the integer lattice with smooth interpolation, from an integer hash (same in WGSL).
pub fn noise3(p: [f32; 3]) -> f32 {
    let h = |x: i32, y: i32, z: i32| -> f32 {
        let mut n = (x as u32).wrapping_mul(0x8da6b343) ^ (y as u32).wrapping_mul(0xd8163841) ^ (z as u32).wrapping_mul(0xcb1ab31f);
        n = (n ^ (n >> 13)).wrapping_mul(0x5bd1e995); n ^= n >> 15;
        (n & 0x00ff_ffff) as f32 / 16_777_215.0 * 2.0 - 1.0
    };
    let i = [p[0].floor(), p[1].floor(), p[2].floor()];
    let f = [p[0] - i[0], p[1] - i[1], p[2] - i[2]];
    let u = [f[0] * f[0] * (3.0 - 2.0 * f[0]), f[1] * f[1] * (3.0 - 2.0 * f[1]), f[2] * f[2] * (3.0 - 2.0 * f[2])];
    let (x, y, z) = (i[0] as i32, i[1] as i32, i[2] as i32);
    let l = |a: f32, b: f32, t: f32| a + (b - a) * t;
    l(l(l(h(x, y, z), h(x + 1, y, z), u[0]), l(h(x, y + 1, z), h(x + 1, y + 1, z), u[0]), u[1]),
      l(l(h(x, y, z + 1), h(x + 1, y, z + 1), u[0]), l(h(x, y + 1, z + 1), h(x + 1, y + 1, z + 1), u[0]), u[1]), u[2])
}

/// Fractal noise: five octaves of [`noise3`], each twice the frequency and half the weight of the one before
/// (shifted so their lattices do not line up), divided by the weights' sum: in [−1, 1]. The same in WGSL.
pub fn fbm3(p: [f32; 3]) -> f32 {
    let (mut sum, mut w, mut f) = (0.0f32, 1.0f32, 1.0f32);
    for k in 0..5 {
        let o = k as f32 * 17.13;
        sum += w * noise3([p[0] * f + o, p[1] * f + o, p[2] * f + o]);
        w *= 0.5; f *= 2.0;
    }
    sum / 1.9375
}
/// Cells (Worley F1): the distance to the nearest of one hashed point per unit cell, over the 27 cells around p
/// (0 at a point, about 0.5 between two, at most √3). The same in WGSL.
pub fn cells3(p: [f32; 3]) -> f32 {
    let h = |x: i32, y: i32, z: i32| -> f32 {
        let mut n = (x as u32).wrapping_mul(0x8da6b343) ^ (y as u32).wrapping_mul(0xd8163841) ^ (z as u32).wrapping_mul(0xcb1ab31f);
        n = (n ^ (n >> 13)).wrapping_mul(0x5bd1e995); n ^= n >> 15;
        (n & 0x00ff_ffff) as f32 / 16_777_215.0
    };
    let i = [p[0].floor() as i32, p[1].floor() as i32, p[2].floor() as i32];
    let mut best = 3.0f32;
    for dz in -1..=1 { for dy in -1..=1 { for dx in -1..=1 {
        let (x, y, z) = (i[0] + dx, i[1] + dy, i[2] + dz);
        let q = [x as f32 + h(x, y, z), y as f32 + h(x + 101, y, z), z as f32 + h(x, y + 211, z)];
        let d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        best = best.min(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    } } }
    best.sqrt()
}

/// One step of an expression's tape: the expression as a list where each distinct part appears once, after the
/// parts it reads (a part written several times — `cos(s1) * p.x - sin(s1) * p.z` used three times — is computed
/// once per evaluation). The same operations in the same order per part as the tree: the same bits.
#[derive(Clone, Debug)]
enum Op { Num(f32), Var(Var), Neg(u32), Swz(u32, u8), Bin(char, u32, u32), Call(Func, [u32; 3], u8) }
fn tape_of(root: &Node) -> Vec<Op> {
    use std::collections::HashMap;
    fn key(o: &Op) -> String { match o { Op::Num(v) => format!("n{}", v.to_bits()), _ => format!("{o:?}") } }
    fn go(n: &Node, ops: &mut Vec<Op>, seen: &mut HashMap<String, u32>) -> u32 {
        let op = match n {
            Node::Num(v) => Op::Num(*v),
            Node::Var(v) => Op::Var(*v),
            Node::Neg(a) => Op::Neg(go(a, ops, seen)),
            Node::Swz(a, k) => Op::Swz(go(a, ops, seen), *k),
            Node::Bin(c, a, b) => { let (i, j) = (go(a, ops, seen), go(b, ops, seen)); Op::Bin(*c, i, j) }
            Node::Call(f, args) => { let mut a = [0u32; 3]; for (k, y) in args.iter().enumerate().take(3) { a[k] = go(y, ops, seen) } Op::Call(*f, a, args.len().min(3) as u8) }
        };
        let k = key(&op);
        if let Some(&i) = seen.get(&k) { return i }
        ops.push(op);
        let i = (ops.len() - 1) as u32;
        seen.insert(k, i);
        i
    }
    let (mut ops, mut seen) = (Vec::new(), HashMap::new());
    go(root, &mut ops, &mut seen);
    ops
}
thread_local! { static SCRATCH: std::cell::RefCell<Vec<Val>> = const { std::cell::RefCell::new(Vec::new()) }; }

impl Expr {
    pub fn eval(&self, x: &Inputs) -> Val {
        SCRATCH.with(|c| {
            // re-entrant use (an expression evaluated while another is) falls back to the tree
            let Ok(mut v) = c.try_borrow_mut() else { return ev(&self.root, x) };
            v.clear();
            for op in &self.tape {
                let r = match op {
                    Op::Num(n) => Val::F(*n),
                    Op::Var(w) => var(*w, x),
                    Op::Neg(a) => map1(v[*a as usize], |q| -q),
                    Op::Swz(a, k) => Val::F(v[*a as usize].lanes()[*k as usize]),
                    Op::Bin(c, a, b) => bin(*c, v[*a as usize], v[*b as usize]),
                    Op::Call(f, a, n) => { let mut g = [Val::F(0.0); 3]; for k in 0..*n as usize { g[k] = v[a[k] as usize] } call(*f, &g) }
                };
                v.push(r);
            }
            *v.last().unwrap_or(&Val::F(0.0))
        })
    }
}
/// Many points at once (V2-IMPL-66): the inputs of every point as columns; t and s are shared.
pub struct Batch<'a> { pub p: &'a [[f32; 3]], pub n: &'a [[f32; 3]], pub r: &'a [[f32; 3]], pub l: &'a [[f32; 3]], pub t: f32, pub s: [f32; 4] }

/// What a law needs to run over many points, decided once (V2-IMPL-68): each operation's static kind (scalar or
/// vector), whether it is uniform (constants, t, s, π only: computed once per call, not per point), and the column it
/// writes (columns are reused after their last reader: liveness).
#[derive(Debug, Clone)]
pub struct Plan { vecs: Vec<bool>, uniform: Vec<bool>, slot: Vec<usize>, nslots_s: usize, nslots_v: usize }

fn plan_of(tape: &[Op]) -> Plan {
    // kinds from one scalar evaluation at a neutral point (kinds do not depend on values)
    let x = Inputs { p: [0.0; 3], n: [0.0; 3], t: 0.0, s: [0.0; 4], r: [0.0; 3], l: [0.0; 3] };
    let mut v: Vec<Val> = Vec::with_capacity(tape.len());
    let (mut vecs, mut uniform) = (Vec::with_capacity(tape.len()), Vec::with_capacity(tape.len()));
    for op in tape {
        let (r, u) = match op {
            Op::Num(n) => (Val::F(*n), true),
            Op::Var(w) => (var(*w, &x), matches!(w, Var::T | Var::S(_) | Var::Pi)),
            Op::Neg(a) => (map1(v[*a as usize], |q| -q), uniform[*a as usize]),
            Op::Swz(a, k) => (Val::F(v[*a as usize].lanes()[*k as usize]), uniform[*a as usize]),
            Op::Bin(c, a, bb) => (bin(*c, v[*a as usize], v[*bb as usize]), uniform[*a as usize] && uniform[*bb as usize]),
            Op::Call(f, a, n) => { let mut g = [Val::F(0.0); 3]; for k in 0..*n as usize { g[k] = v[a[k] as usize] } (call(*f, &g), (0..*n as usize).all(|k| uniform[a[k] as usize])) }
        };
        vecs.push(matches!(r, Val::V(_))); uniform.push(u); v.push(r);
    }
    // liveness: an operation's column is free after the last operation that reads it
    let mut last = vec![0usize; tape.len()];
    for (o, op) in tape.iter().enumerate() {
        let mut see = |q: u32| last[q as usize] = o;
        match op { Op::Neg(a) | Op::Swz(a, _) => see(*a), Op::Bin(_, a, b) => { see(*a); see(*b) } Op::Call(_, a, n) => for k in 0..*n as usize { see(a[k]) }, _ => {} }
    }
    let end = tape.len().saturating_sub(1); last[end] = usize::MAX;
    let (mut free_s, mut free_v, mut ns, mut nv) = (Vec::<usize>::new(), Vec::<usize>::new(), 0usize, 0usize);
    let mut slot = vec![usize::MAX; tape.len()];
    let mut dying: Vec<Vec<usize>> = vec![Vec::new(); tape.len()];
    for (o, &l) in last.iter().enumerate() { if l != usize::MAX && l < tape.len() { dying[l].push(o) } }
    for o in 0..tape.len() {
        let direct = matches!(tape[o], Op::Var(Var::P | Var::N | Var::R | Var::L));
        if !uniform[o] && !direct {
            slot[o] = if vecs[o] { free_v.pop().unwrap_or_else(|| { nv += 1; nv - 1 }) } else { free_s.pop().unwrap_or_else(|| { ns += 1; ns - 1 }) };
        }
        // operands whose last reader is this operation give their columns back (after this one took its own)
        for &d in &dying[o] { if slot[d] != usize::MAX { if vecs[d] { free_v.push(slot[d]) } else { free_s.push(slot[d]) } } }
    }
    Plan { vecs, uniform, slot, nslots_s: ns, nslots_v: nv }
}

thread_local! { static WORK: std::cell::RefCell<(Vec<Vec<f32>>, Vec<Vec<[f32; 3]>>)> = const { std::cell::RefCell::new((Vec::new(), Vec::new())) }; }

/// An operand as the executor sees it: a value for every point, by kind (monomorphised loops per combination)
trait Lane { fn s(&self, i: usize) -> f32; fn v(&self, i: usize) -> [f32; 3]; }
struct Us(f32); struct Uv([f32; 3]); struct Sc<'a>(&'a [f32]); struct Vc<'a>(&'a [[f32; 3]]);
impl Lane for Us { #[inline(always)] fn s(&self, _: usize) -> f32 { self.0 } #[inline(always)] fn v(&self, _: usize) -> [f32; 3] { [self.0; 3] } }
impl Lane for Uv { #[inline(always)] fn s(&self, _: usize) -> f32 { self.0[0] } #[inline(always)] fn v(&self, _: usize) -> [f32; 3] { self.0 } }
impl Lane for Sc<'_> { #[inline(always)] fn s(&self, i: usize) -> f32 { self.0[i] } #[inline(always)] fn v(&self, i: usize) -> [f32; 3] { [self.0[i]; 3] } }
impl Lane for Vc<'_> { #[inline(always)] fn s(&self, i: usize) -> f32 { self.0[i][0] } #[inline(always)] fn v(&self, i: usize) -> [f32; 3] { self.0[i] } }

enum Src<'a> { Us(f32), Uv([f32; 3]), S(&'a [f32]), V(&'a [[f32; 3]]) }
/// dispatch an operand to its monomorphised accessor
macro_rules! lane { ($src:expr, $x:ident => $body:expr) => { match $src { Src::Us(v) => { let $x = Us(*v); $body } Src::Uv(v) => { let $x = Uv(*v); $body } Src::S(c) => { let $x = Sc(c); $body } Src::V(c) => { let $x = Vc(c); $body } } } }

#[inline(always)] fn run1<A: Lane>(a: &A, vec: bool, f: impl Fn(f32) -> f32, os: &mut [f32], ov: &mut [[f32; 3]], m: usize) {
    if vec { for i in 0..m { let x = a.v(i); ov[i] = [f(x[0]), f(x[1]), f(x[2])] } } else { for i in 0..m { os[i] = f(a.s(i)) } }
}
#[inline(always)] fn run2<A: Lane, B: Lane>(a: &A, b: &B, vec: bool, f: impl Fn(f32, f32) -> f32, os: &mut [f32], ov: &mut [[f32; 3]], m: usize) {
    if vec { for i in 0..m { let (x, y) = (a.v(i), b.v(i)); ov[i] = [f(x[0], y[0]), f(x[1], y[1]), f(x[2], y[2])] } } else { for i in 0..m { os[i] = f(a.s(i), b.s(i)) } }
}
#[inline(always)] fn run3<A: Lane, B: Lane, C: Lane>(a: &A, b: &B, c: &C, vec: bool, f: impl Fn(f32, f32, f32) -> f32, os: &mut [f32], ov: &mut [[f32; 3]], m: usize) {
    if vec { for i in 0..m { let (x, y, z) = (a.v(i), b.v(i), c.v(i)); ov[i] = [f(x[0], y[0], z[0]), f(x[1], y[1], z[1]), f(x[2], y[2], z[2])] } } else { for i in 0..m { os[i] = f(a.s(i), b.s(i), c.s(i)) } }
}

impl Expr {
    /// The expression at every point of a batch, as `eval` would give it point by point (the same operations in the
    /// same order: the same bits). Compiled once (`Plan`): static kinds, uniform operations hoisted out of the points,
    /// point inputs read in place, scalar operations on one lane, every operand combination its own loop (vectorised by
    /// the compiler), columns reused after their last reader. `out[i]` gets the lanes (a scalar fills all three).
    pub fn eval_batch(&self, b: &Batch, out: &mut [[f32; 3]]) {
        let m = out.len();
        if m == 0 || self.tape.is_empty() { return }
        let pl = self.plan.get_or_init(|| plan_of(&self.tape));
        let nt = self.tape.len();
        // the uniform values, once
        let x0 = Inputs { p: [0.0; 3], n: [0.0; 3], t: b.t, s: b.s, r: [0.0; 3], l: [0.0; 3] };
        let mut uni: Vec<Val> = vec![Val::F(0.0); nt];
        for (o, op) in self.tape.iter().enumerate() {
            if !pl.uniform[o] { continue }
            uni[o] = match op { Op::Num(n) => Val::F(*n), Op::Var(w) => var(*w, &x0), Op::Neg(a) => map1(uni[*a as usize], |q| -q), Op::Swz(a, k) => Val::F(uni[*a as usize].lanes()[*k as usize]), Op::Bin(c, a, bb) => bin(*c, uni[*a as usize], uni[*bb as usize]), Op::Call(f, a, n) => { let mut g = [Val::F(0.0); 3]; for k in 0..*n as usize { g[k] = uni[a[k] as usize] } call(*f, &g) } };
        }
        WORK.with(|w| {
            let mut w = w.borrow_mut();
            let (cs, cv) = &mut *w;
            while cs.len() < pl.nslots_s { cs.push(Vec::new()) } while cv.len() < pl.nslots_v { cv.push(Vec::new()) }
            for c in cs.iter_mut().take(pl.nslots_s) { c.resize(m, 0.0) } for c in cv.iter_mut().take(pl.nslots_v) { c.resize(m, [0.0; 3]) }
            for o in 0..nt {
                if pl.uniform[o] { continue }
                let op = &self.tape[o];
                if let Op::Var(_) = op { continue }   // p, v, r, l: read in place
                // take this op's output column out (so operands can be borrowed from the rest)
                let vec = pl.vecs[o];
                let mut os = if vec { Vec::new() } else { std::mem::take(&mut cs[pl.slot[o]]) };
                let mut ov = if vec { std::mem::take(&mut cv[pl.slot[o]]) } else { Vec::new() };
                {
                    let src = |q: u32| -> Src { let q = q as usize;
                        if pl.uniform[q] { return match uni[q] { Val::F(x) => Src::Us(x), Val::V(x) => Src::Uv(x) } }
                        match &self.tape[q] { Op::Var(Var::P) => Src::V(&b.p[..m]), Op::Var(Var::N) => Src::V(&b.n[..m]), Op::Var(Var::R) => Src::V(&b.r[..m]), Op::Var(Var::L) => Src::V(&b.l[..m]),
                            _ => if pl.vecs[q] { Src::V(&cv[pl.slot[q]][..m]) } else { Src::S(&cs[pl.slot[q]][..m]) } } };
                    let (os, ov) = (&mut os[..], &mut ov[..]);
                    match op {
                        Op::Neg(a) => lane!(&src(*a), x => run1(&x, vec, |q| -q, os, ov, m)),
                        Op::Swz(a, k) => { let k = *k as usize; lane!(&src(*a), x => for i in 0..m { os[i] = x.v(i)[k] }) }
                        Op::Bin(c, a, bb) => { let (sa, sb) = (src(*a), src(*bb)); lane!(&sa, x => lane!(&sb, y => match c {
                            '+' => run2(&x, &y, vec, |p, q| p + q, os, ov, m), '-' => run2(&x, &y, vec, |p, q| p - q, os, ov, m),
                            '*' => run2(&x, &y, vec, |p, q| p * q, os, ov, m), _ => run2(&x, &y, vec, |p, q| p / q, os, ov, m) })) }
                        Op::Call(f, a, n) => {
                            let s0 = src(a[0]);
                            match (f, *n) {
                                (Func::Sin, _) => lane!(&s0, x => run1(&x, vec, libm::sinf, os, ov, m)), (Func::Cos, _) => lane!(&s0, x => run1(&x, vec, libm::cosf, os, ov, m)),
                                (Func::Exp, _) => lane!(&s0, x => run1(&x, vec, libm::expf, os, ov, m)), (Func::Sqrt, _) => lane!(&s0, x => run1(&x, vec, f32::sqrt, os, ov, m)),
                                (Func::Abs, _) => lane!(&s0, x => run1(&x, vec, f32::abs, os, ov, m)), (Func::Floor, _) => lane!(&s0, x => run1(&x, vec, f32::floor, os, ov, m)),
                                (Func::Fract, _) => lane!(&s0, x => run1(&x, vec, wfract, os, ov, m)),
                                (Func::Min, 2) => { let s1 = src(a[1]); lane!(&s0, x => lane!(&s1, y => run2(&x, &y, vec, f32::min, os, ov, m))) }
                                (Func::Max, 2) => { let s1 = src(a[1]); lane!(&s0, x => lane!(&s1, y => run2(&x, &y, vec, f32::max, os, ov, m))) }
                                (Func::Pow, 2) => { let s1 = src(a[1]); lane!(&s0, x => lane!(&s1, y => run2(&x, &y, vec, libm::powf, os, ov, m))) }
                                (Func::Step, 2) => { let s1 = src(a[1]); lane!(&s0, x => lane!(&s1, y => run2(&x, &y, vec, |e, v| if v < e { 0.0 } else { 1.0 }, os, ov, m))) }
                                (Func::Clamp, 3) => { let (s1, s2) = (src(a[1]), src(a[2])); lane!(&s0, x => lane!(&s1, y => lane!(&s2, z => run3(&x, &y, &z, vec, |v, lo, hi| v.max(lo).min(hi), os, ov, m)))) }
                                (Func::Mix, 3) => { let (s1, s2) = (src(a[1]), src(a[2])); lane!(&s0, x => lane!(&s1, y => lane!(&s2, z => run3(&x, &y, &z, vec, |p, q, t| p + (q - p) * t, os, ov, m)))) }
                                (Func::Vec3, 3) => { let (s1, s2) = (src(a[1]), src(a[2])); lane!(&s0, x => lane!(&s1, y => lane!(&s2, z => for i in 0..m { ov[i] = [x.s(i), y.s(i), z.s(i)] }))) }
                                (Func::Length, _) => lane!(&s0, x => for i in 0..m { let v = x.v(i); os[i] = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt() }),
                                (Func::Normalize, _) => lane!(&s0, x => for i in 0..m { let v = x.v(i); let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt(); ov[i] = [v[0] / l, v[1] / l, v[2] / l] }),
                                (Func::Dot, 2) => { let s1 = src(a[1]); lane!(&s0, x => lane!(&s1, y => for i in 0..m { let (p, q) = (x.v(i), y.v(i)); os[i] = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] })) }
                                _ => {
                                    // the rest (tan, log, sign, smoothstep, cross, noise …): the scalar code per point
                                    let srcs: Vec<Src> = (0..*n as usize).map(|k| src(a[k])).collect();
                                    let at = |s: &Src, i: usize| -> Val { match s { Src::Us(x) => Val::F(*x), Src::Uv(x) => Val::V(*x), Src::S(c) => Val::F(c[i]), Src::V(c) => Val::V(c[i]) } };
                                    for i in 0..m {
                                        let mut g = [Val::F(0.0); 3];
                                        for k in 0..srcs.len() { g[k] = at(&srcs[k], i) }
                                        match call(*f, &g) { Val::F(x) => if vec { ov[i] = [x; 3] } else { os[i] = x }, Val::V(x) => ov[i] = x }
                                    }
                                }
                            }
                        }
                        Op::Num(_) | Op::Var(_) => {}
                    }
                }
                if vec { cv[pl.slot[o]] = ov } else { cs[pl.slot[o]] = os }
            }
            // the last operation's value at every point
            let o = nt - 1;
            if pl.uniform[o] { let v = uni[o].lanes(); for x in out.iter_mut() { *x = v } }
            else { match &self.tape[o] {
                Op::Var(Var::P) => out.copy_from_slice(&b.p[..m]), Op::Var(Var::N) => out.copy_from_slice(&b.n[..m]), Op::Var(Var::R) => out.copy_from_slice(&b.r[..m]), Op::Var(Var::L) => out.copy_from_slice(&b.l[..m]),
                _ => if pl.vecs[o] { out.copy_from_slice(&cv[pl.slot[o]][..m]) } else { for (x, v) in out.iter_mut().zip(&cs[pl.slot[o]][..m]) { *x = [*v; 3] } } } }
        })
    }
}

fn var(v: Var, x: &Inputs) -> Val { match v { Var::P => Val::V(x.p), Var::N => Val::V(x.n), Var::T => Val::F(x.t), Var::S(k) => Val::F(x.s[k as usize]), Var::Pi => Val::F(std::f32::consts::PI), Var::R => Val::V(x.r), Var::L => Val::V(x.l) } }
fn bin(op: char, a: Val, b: Val) -> Val { map2(a, b, |p, q| match op { '+' => p + q, '-' => p - q, '*' => p * q, _ => p / q }) }
fn ev(n: &Node, x: &Inputs) -> Val {
    match n {
        Node::Num(v) => Val::F(*v),
        Node::Var(v) => var(*v, x),
        Node::Neg(a) => map1(ev(a, x), |v| -v),
        Node::Swz(a, k) => Val::F(ev(a, x).lanes()[*k as usize]),
        Node::Bin(op, a, b) => { let (a, b) = (ev(a, x), ev(b, x)); bin(*op, a, b) }
        Node::Call(f, args) => {
            // the arguments in place (at most three): no allocation per call, per point, per step
            let mut a = [Val::F(0.0); 3];
            for (i, y) in args.iter().enumerate().take(3) { a[i] = ev(y, x) }
            call(*f, &a)
        }
    }
}
fn call(f: Func, a: &[Val; 3]) -> Val {
    match f {
        Func::Sin => map1(a[0], libm::sinf), Func::Cos => map1(a[0], libm::cosf), Func::Tan => map1(a[0], libm::tanf),
        Func::Exp => map1(a[0], libm::expf), Func::Log => map1(a[0], libm::logf), Func::Sqrt => map1(a[0], f32::sqrt),
        Func::Abs => map1(a[0], f32::abs), Func::Floor => map1(a[0], f32::floor), Func::Fract => map1(a[0], wfract), Func::Sign => map1(a[0], wsign),
        Func::Pow => map2(a[0], a[1], libm::powf), Func::Min => map2(a[0], a[1], f32::min), Func::Max => map2(a[0], a[1], f32::max),
        Func::Clamp => map3(a[0], a[1], a[2], |v, lo, hi| v.max(lo).min(hi)),
        Func::Mix => map3(a[0], a[1], a[2], |p, q, t| p + (q - p) * t),
        Func::Step => map2(a[0], a[1], |e, v| if v < e { 0.0 } else { 1.0 }),
        Func::Smooth => map3(a[0], a[1], a[2], smooth),
        Func::Length => { let v = a[0].lanes(); Val::F((v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()) }
        Func::Dot => { let (p, q) = (a[0].lanes(), a[1].lanes()); Val::F(p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) }
        Func::Cross => { let (p, q) = (a[0].lanes(), a[1].lanes()); Val::V([p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]) }
        Func::Normalize => { let v = a[0].lanes(); let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt(); Val::V([v[0] / l, v[1] / l, v[2] / l]) }
        Func::Vec3 => Val::V([a[0].as_f(), a[1].as_f(), a[2].as_f()]),
        Func::Noise => Val::F(noise3(a[0].lanes())),
        Func::Fbm => Val::F(fbm3(a[0].lanes())),
        Func::Cells => Val::F(cells3(a[0].lanes())),
    }
}

// ---------------------------------------------------------------- WGSL

/// The expression as WGSL: `fn field(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f` (or `-> f32`),
/// plus the noise helper when used. The workspace's vertex shader calls `field`.
pub fn wgsl(e: &Expr) -> String {
    let mut s = String::new();
    if uses_noise(e) { s.push_str(NOISE_WGSL) }
    s.push_str(&wgsl_fn(e, "field"));
    s
}
/// Whether the expression calls `noise` (its WGSL then needs [`NOISE_WGSL`], once per shader).
/// The noise helper if the expression needs it, else "".
pub fn noise_wgsl_if(e: &Expr) -> &'static str { if uses_noise(e) { NOISE_WGSL } else { "" } }
/// Whether a motion uses its neighbours (`l`): then every step needs all points of the step before.
pub fn uses_neighbours(e: &Expr) -> bool { let mut u = false; walk(&e.root, &mut |n| if let Node::Var(Var::L) = n { u = true }); u }
/// The law reads `r`: in a motion, the point's own state; in a surface, bump or emission law the same state of the
/// field living at that point of the form (mesh_view bodies=field), zero where none lives — one variable, one meaning.
pub fn uses_state(e: &Expr) -> bool { let mut u = false; walk(&e.root, &mut |n| if let Node::Var(Var::R) = n { u = true }); u }
pub fn uses_noise(e: &Expr) -> bool {
    let mut u = false;
    walk(&e.root, &mut |n| if let Node::Call(Func::Noise | Func::Fbm | Func::Cells, _) = n { u = true });
    u
}
/// The expression as one WGSL function `fn <name>(p: vec3f, n: vec3f, t: f32, s: vec4f) -> …`, without the
/// noise helper: several fields (shape, colour) go in one shader and share it. `name` must be an identifier.
pub fn wgsl_fn(e: &Expr, name: &str) -> String { wgsl_fn_sig(e, name, false) }
/// With `rest`: the function also takes `r: vec3f, l: vec3f` (a motion's rest position and neighbour term).
pub fn wgsl_fn_sig(e: &Expr, name: &str, rest: bool) -> String {
    assert!(!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !name.starts_with(|c: char| c.is_ascii_digit()), "bad function name");
    let ret = match e.ty { Ty::F => "f32", Ty::V3 => "vec3f" };
    let sig = if rest { ", r: vec3f, l: vec3f" } else if uses_state(e) { ", r: vec3f" } else { "" };
    format!("fn {name}(p: vec3f, n: vec3f, t: f32, s: vec4f{sig}) -> {ret} {{\n{}}}\n", wgsl_body(e))
}
/// The function body from the expression's tape (V2-IMPL-74): each distinct part computed once, as a typed `let`
/// (its kind from the same static analysis the CPU batch uses) — the GPU no longer recomputes a part a law writes
/// twice. The same operations in the same order as the tree.
fn wgsl_body(e: &Expr) -> String {
    let pl = e.plan.get_or_init(|| plan_of(&e.tape));
    let (t, vs) = (&e.tape, &pl.vecs);
    let id = |i: u32| format!("v{i}");
    let mut b = String::new();
    for (i, op) in t.iter().enumerate() {
        let val = match op {
            // numbers and inputs are written where they are read (a `let` for each would only rename them)
            Op::Num(_) | Op::Var(_) => continue,
            Op::Neg(a) => format!("-{}", rf(t, *a)),
            Op::Swz(a, k) => format!("{}.{}", rf(t, *a), ["x", "y", "z"][*k as usize]),
            Op::Bin(c, a, bb) => format!("{} {c} {}", rf(t, *a), rf(t, *bb)),
            Op::Call(f, a, n) => {
                let args = &a[..*n as usize];
                let any_v = args.iter().any(|&k| vs[k as usize]);
                let arg = |k: u32| if any_v && !vs[k as usize] && !matches!(f, Func::Pow | Func::Vec3) { format!("vec3f({})", rf(t, k)) } else { rf(t, k) };
                let name = match f {
                    Func::Sin => "sin", Func::Cos => "cos", Func::Tan => "tan", Func::Exp => "exp", Func::Log => "log", Func::Sqrt => "sqrt", Func::Abs => "abs",
                    Func::Floor => "floor", Func::Fract => "fract", Func::Sign => "sign", Func::Min => "min", Func::Max => "max", Func::Clamp => "clamp",
                    Func::Mix => "mix", Func::Step => "step", Func::Smooth => "smoothstep", Func::Length => "length", Func::Dot => "dot", Func::Cross => "cross",
                    Func::Normalize => "normalize", Func::Vec3 => "vec3f", Func::Noise => "rn_noise", Func::Fbm => "rn_fbm", Func::Cells => "rn_cells",
                    Func::Pow => "pow",
                };
                if matches!(f, Func::Pow) && any_v && !vs[args[1] as usize] { format!("pow({}, vec3f({}))", arg(args[0]), rf(t, args[1])) }
                else { format!("{name}({})", args.iter().map(|&k| arg(k)).collect::<Vec<_>>().join(", ")) }
            }
        };
        b.push_str(&format!("  let {}: {} = {val};\n", id(i as u32), if vs[i] { "vec3f" } else { "f32" }));
    }
    let last = (t.len() - 1) as u32;
    let out = match e.ty { Ty::V3 => format!("vec3f({})", rf(t, last)), Ty::F => format!("f32({})", rf(t, last)) };
    b.push_str(&format!("  return {out};\n"));
    b
}
/// how a tape entry is read: a number or an input in place, else its `let`
fn rf(t: &[Op], i: u32) -> String {
    match &t[i as usize] {
        Op::Num(v) => format!("({})", lit(*v)),
        Op::Var(v) => match v { Var::P => "p".into(), Var::N => "n".into(), Var::T => "t".into(), Var::S(k) => format!("s.{}", ["x", "y", "z", "w"][*k as usize]), Var::Pi => "3.14159265358979".into(), Var::R => "r".into(), Var::L => "l".into() },
        _ => format!("v{i}"),
    }
}
fn lit(v: f32) -> String { let s = format!("{v:?}"); if s.contains('.') || s.contains('e') { s } else { format!("{s}.0") } }
fn ty_of(n: &Node) -> Ty { check(n, 0).unwrap_or(Ty::F) }
/// The WGSL of `noise` (integer hash, identical to the CPU evaluation).
pub const NOISE_WGSL: &str = r#"fn rn_hash(x: i32, y: i32, z: i32) -> f32 {
  var n: u32 = (u32(x) * 0x8da6b343u) ^ (u32(y) * 0xd8163841u) ^ (u32(z) * 0xcb1ab31fu);
  n = (n ^ (n >> 13u)) * 0x5bd1e995u; n = n ^ (n >> 15u);
  return f32(n & 0x00ffffffu) / 16777215.0 * 2.0 - 1.0;
}
fn rn_noise(q: vec3f) -> f32 {
  let i = floor(q); let f = q - i; let u = f * f * (3.0 - 2.0 * f);
  let x = i32(i.x); let y = i32(i.y); let z = i32(i.z);
  return mix(mix(mix(rn_hash(x, y, z), rn_hash(x + 1, y, z), u.x), mix(rn_hash(x, y + 1, z), rn_hash(x + 1, y + 1, z), u.x), u.y),
             mix(mix(rn_hash(x, y, z + 1), rn_hash(x + 1, y, z + 1), u.x), mix(rn_hash(x, y + 1, z + 1), rn_hash(x + 1, y + 1, z + 1), u.x), u.y), u.z);
}
fn rn_fbm(q: vec3f) -> f32 {
  var sum = 0.0; var w = 1.0; var f = 1.0;
  for (var k = 0; k < 5; k++) { let o = f32(k) * 17.13; sum += w * rn_noise(q * f + vec3f(o)); w *= 0.5; f *= 2.0; }
  return sum / 1.9375;
}
fn rn_cells(q: vec3f) -> f32 {
  let i = vec3i(floor(q)); var best = 3.0;
  for (var dz = -1; dz <= 1; dz++) { for (var dy = -1; dy <= 1; dy++) { for (var dx = -1; dx <= 1; dx++) {
    let c = i + vec3i(dx, dy, dz);
    let h = vec3f(rn_hash(c.x, c.y, c.z), rn_hash(c.x + 101, c.y, c.z), rn_hash(c.x, c.y + 211, c.z)) * 0.5 + 0.5;
    let d = vec3f(c) + h - q; best = min(best, dot(d, d));
  } } }
  return sqrt(best);
}
"#;

pub mod motion;
pub mod grammar;
pub mod interval;
pub mod polygon;

/// The expression language's version: shapes, colours and motions written in it mean the same in every
/// runtime that declares it (the host refuses an engine with another).
pub const LANGUAGE: &str = "renat-ir/0.1";

#[cfg(test)]
mod tests {
    use super::*;
    fn at(p: [f32; 3], t: f32) -> Inputs { Inputs { p, n: [0.0, 0.0, 1.0], t, s: [0.5, 0.0, 0.0, 0.0], r: p, l: [0.0; 3] } }
    #[test] fn arithmetic_and_broadcast() {
        let e = compile("p + n * (0.5 * s1)", Ty::V3).unwrap();
        assert_eq!(e.eval(&at([1.0, 2.0, 3.0], 0.0)), Val::V([1.0, 2.0, 3.25]));
        assert_eq!(e.signals, vec![0]); assert!(!e.uses_time);
        let f = compile("-2 * p.x + 3", Ty::F).unwrap();
        assert_eq!(f.eval(&at([1.0, 0.0, 0.0], 0.0)), Val::F(1.0));
        assert_eq!(compile("1.5e2", Ty::F).unwrap().eval(&at([0.0; 3], 0.0)), Val::F(150.0));
    }
    #[test] fn errors_say_where() {
        let e = compile("p + foo", Ty::V3).unwrap_err(); assert_eq!(e.at, 4); assert!(e.message.contains("unknown name foo"));
        assert!(compile("sin(p", Ty::V3).unwrap_err().message.contains("')'"));
        assert!(compile("length(1)", Ty::F).unwrap_err().message.contains("vec3"));
        assert!(compile("p.x", Ty::V3).unwrap_err().message.contains("needed"));
        assert!(compile("clamp(1, 2)", Ty::F).unwrap_err().message.contains("3 arguments"));
        let long = "1+".repeat(2000) + "1"; assert!(compile(&long, Ty::F).is_err(), "size limit");
        let deep = "(".repeat(100) + "1" + &")".repeat(100); assert!(compile(&deep, Ty::F).unwrap_err().message.contains("deeply"));
    }
    #[test] fn wgsl_has_the_same_shape() {
        let e = compile("p + n * 0.2 * sin(8 * p.z - 3 * t) * s1 + noise(p * 2) * n", Ty::V3).unwrap();
        let w = wgsl(&e);
        assert!(w.contains("fn field(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f"));
        assert!(w.contains("rn_noise(") && w.contains("fn rn_hash"));
        assert!(w.contains("s.x") && w.contains("sin("));
    }
    #[test] fn fbm_and_cells_are_bounded_continuous_and_valid_wgsl() {
        let (mut flo, mut fhi, mut clo, mut chi) = (9f32, -9f32, 9f32, -9f32);
        for i in 0..4000 { let q = [i as f32 * 0.0371 - 40.0, i as f32 * 0.0113 + 3.0, (i % 97) as f32 * 0.29 - 7.0]; let (f, c) = (fbm3(q), cells3(q)); flo = flo.min(f); fhi = fhi.max(f); clo = clo.min(c); chi = chi.max(c) }
        assert!(flo >= -1.0 && fhi <= 1.0 && fhi - flo > 0.8, "fbm in [-1, 1] and varied: {flo}..{fhi}");
        assert!(clo >= 0.0 && chi <= 1.7321 && chi > 0.5, "cells in [0, sqrt 3]: {clo}..{chi}");
        for q in [[0.3f32, 1.7, -2.2], [5.5, 5.5, 5.5]] { let d = [q[0] + 1e-3, q[1], q[2]]; assert!((fbm3(q) - fbm3(d)).abs() < 0.05 && (cells3(q) - cells3(d)).abs() < 0.01, "continuous") }
        let e = compile("vec3(fbm(p * 3.0), cells(p * 4.0), noise(p))", Ty::V3).unwrap();
        let src = format!("{}{}", NOISE_WGSL, wgsl_fn(&e, "surface"));
        let m = naga::front::wgsl::parse_str(&src).unwrap_or_else(|er| panic!("{}", er.emit_to_string(&src)));
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).expect("valid WGSL");
    }
    /// WGSL from the tape (V2-IMPL-74): every kind of operation, valid to naga; a part written twice is one `let`
    #[test] fn tape_wgsl_is_valid_and_shares_parts() {
        let valid = |src: &str| { let m = naga::front::wgsl::parse_str(src).unwrap_or_else(|er| panic!("{}", er.emit_to_string(src)));
            naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).expect("valid WGSL"); };
        for (law, ty) in [
            ("-p * 2.0 + vec3(sin(t), cos(p.x), tan(0.1)) - pow(abs(p), 1.5) / max(length(n), 0.5)", Ty::V3),
            ("mix(vec3(0.1, 0.2, 0.3), normalize(cross(p, n) + vec3(1.0, 0.0, 0.0)), smoothstep(0.0, 1.0, fract(p.y))) * step(0.2, s1)", Ty::V3),
            ("clamp(floor(p.z * 3.0) + sign(p.x) - exp(-dot(p, p)) + log(2.0 + s2) + sqrt(abs(p.y)), -1.0, 1.0) * pi", Ty::F),
            ("min(p, vec3(0.5, 0.5, 0.5)) + max(p, n) * clamp(p, -1.0, 1.0) + fbm(p * 2.0) + cells(p) - noise(p + n)", Ty::V3),
            ("mix(vec3(0.9, 0.8, 0.7), vec3(0.2, 0.3, 0.6), smoothstep(0.04, 0.24, r.y)) * (0.75 + 0.35 * r.x)", Ty::V3),
        ] {
            let e = compile(law, ty).unwrap();
            valid(&format!("{}{}", NOISE_WGSL, wgsl_fn(&e, "surface")));
        }
        // Body Touch's law: the feed term written twice is computed once
        let feed = "(0.022 + 0.05 * s1 * exp(-9.0 * ((p.x - s2) * (p.x - s2) + (p.z - s3) * (p.z - s3))))";
        let law = format!("vec3(0.64 * l.x - r.x * r.y * r.y + {feed} * (1.0 - r.x), 0.32 * l.y + r.x * r.y * r.y - ({feed} + 0.055) * r.y, 0.0) * 480.0");
        let m = crate::compile_motion(&law).unwrap();
        let w = wgsl_fn_sig(&m, "force", true);
        valid(&w);
        assert_eq!(w.matches("exp(").count(), 1, "{w}");
        // (the tree had the feed — 14 operations — twice; the tape has every part once)
        let mut tree = 0; walk(&m.root, &mut |_| tree += 1);
        assert!(m.tape.len() + 20 <= tree, "tape {} vs tree {}", m.tape.len(), tree);
    }
    #[test] fn noise_is_smooth_and_bounded() {
        let mut lo = f32::MAX; let mut hi = f32::MIN;
        for i in 0..2000 { let q = [i as f32 * 0.037, i as f32 * 0.011, 0.3]; let v = noise3(q); lo = lo.min(v); hi = hi.max(v) }
        assert!(lo >= -1.0 && hi <= 1.0 && hi - lo > 0.5);
        assert!((noise3([1.0, 2.0, 3.0]) - noise3([1.0001, 2.0, 3.0])).abs() < 0.01, "continuous");
    }
}

#[cfg(test)]
mod tape_tests {
    use super::*;
    /// The tape (each part once) gives the same bits as the tree, shared parts or not.
    #[test]
    fn the_tape_gives_the_trees_bits() {
        let srcs = [
            ("(sin(s1) * p.x + cos(s1) * p.z) + 0.4 - 0.4 * ((cos(s1) * p.x - sin(s1) * p.z) * (cos(s1) * p.x - sin(s1) * p.z) + p.y * p.y)", Ty::F),
            ("min(max(abs(p.x) - 0.6, abs(p.y) - 0.17), max(abs(p.x - 0.4) - 0.17, abs(p.z) - 0.12))", Ty::F),
            ("p + n * noise(p * 3 + vec3(0, 0, t)) * smoothstep(0, 1, length(p))", Ty::V3),
            ("normalize(cross(p, n) + vec3(1e-3, 0, 0)) * pow(abs(s2) + 1, 1.5) - mix(p, n, fract(t))", Ty::V3),
            ("exp(-length(p - vec3(0.3, 0, 0))) + log(abs(p.x) + 1) * tan(0.3 * p.y) + step(0.5, p.z) + clamp(p.x, -1, 1)", Ty::F),
        ];
        let mut seed: u32 = 12345;
        let mut rnd = move || { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); (seed >> 8) as f32 / 16_777_216.0 * 4.0 - 2.0 };
        for (src, ty) in srcs {
            let e = compile(src, ty).unwrap();
            assert!(e.tape.len() <= e.nodes, "{src}: the tape is no longer than the tree");
            for _ in 0..500 {
                let x = Inputs { p: [rnd(), rnd(), rnd()], n: [rnd(), rnd(), rnd()], t: rnd(), s: [rnd(), rnd(), rnd(), rnd()], r: [rnd(), rnd(), rnd()], l: [0.0; 3] };
                let (a, b) = (e.eval(&x).lanes(), ev(&e.root, &x).lanes());
                assert_eq!(a.map(f32::to_bits), b.map(f32::to_bits), "{src}");
            }
        }
        let dish = compile(srcs[0].0, Ty::F).unwrap();
        assert!(dish.tape.len() * 2 < dish.nodes, "shared parts once: {} of {}", dish.tape.len(), dish.nodes);
    }
}

// ------------------------------------------------------------------ the JAX backend (V2-IMPL-53)
/// The expression as a JAX function — the language's third backend after the CPU tape and WGSL — so every law written
/// in it (a shape, a surface, a light, a deformation, a force) can be differentiated and fitted. Every number literal
/// becomes `k[i]` (in the order the source writes them; their values are returned), so a fit moves the numbers a person
/// wrote, and `source_with` writes the fitted numbers back as an expression a person reads and edits. The function is
/// `name(p, n, t, s, r, l, k)` over a batch: vectors are (..., 3) arrays, scalars (...); `noise`, `fbm` and `cells`
/// use the same integer hash as the CPU and WGSL (`JAX_PRELUDE`). With `motion`, the second input is `v`.
pub fn jax_fn(e: &Expr, name: &str) -> (String, Vec<f32>) {
    assert!(!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !name.starts_with(|c: char| c.is_ascii_digit()), "bad function name");
    let mut lits = Vec::new();
    let body = jx(&e.root, &mut lits);
    let body = match e.ty { Ty::V3 => format!("_vec({body})"), Ty::F => format!("_sca({body})") };
    (format!("def {name}(p, n, t, s, r, l, k):\n    return {body}\n"), lits)
}
/// The expression's source with its number literals replaced, in order, by `lits` (a fit written back).
pub fn source_with(e: &Expr, lits: &[f32], motion: bool) -> String { let mut i = 0; src(&e.root, lits, &mut i, motion) }
fn jx(n: &Node, lits: &mut Vec<f32>) -> String {
    match n {
        Node::Num(v) => { lits.push(*v); format!("k[{}]", lits.len() - 1) }
        Node::Var(v) => match v { Var::P => "p".into(), Var::N => "n".into(), Var::T => "t".into(), Var::S(k) => format!("s[..., {k}]"), Var::Pi => "3.14159265358979".into(), Var::R => "r".into(), Var::L => "l".into() },
        Node::Neg(a) => format!("(-{})", jx(a, lits)),
        Node::Swz(a, k) => format!("({})[..., {k}]", jx(a, lits)),
        Node::Bin(op, a, b) => {
            let (ta, tb) = (ty_of(a), ty_of(b));
            let (x, y) = (jx(a, lits), jx(b, lits));
            let (x, y) = if ta == Ty::V3 && tb == Ty::F { (x, format!("_up({y})")) } else if ta == Ty::F && tb == Ty::V3 { (format!("_up({x})"), y) } else { (x, y) };
            format!("({x} {op} {y})")
        }
        Node::Call(f, args) => {
            let any_v = args.iter().any(|a| ty_of(a) == Ty::V3);
            let mut a: Vec<String> = Vec::new();
            for x in args { let c = jx(x, lits); a.push(if any_v && ty_of(x) == Ty::F && !matches!(f, Func::Pow | Func::Vec3 | Func::Step | Func::Smooth | Func::Mix | Func::Clamp) { format!("_up({c})") } else { c }) }
            let up = |i: usize| if any_v && ty_of(&args[i]) == Ty::F { format!("_up({})", a[i]) } else { a[i].clone() };
            match f {
                Func::Sin => format!("jnp.sin({})", a[0]), Func::Cos => format!("jnp.cos({})", a[0]), Func::Tan => format!("jnp.tan({})", a[0]),
                Func::Exp => format!("jnp.exp({})", a[0]), Func::Log => format!("jnp.log({})", a[0]), Func::Sqrt => format!("_sqrt({})", a[0]),
                Func::Abs => format!("jnp.abs({})", a[0]), Func::Floor => format!("jnp.floor({})", a[0]), Func::Fract => format!("_fract({})", a[0]),
                Func::Sign => format!("jnp.sign({})", a[0]), Func::Min => format!("jnp.minimum({}, {})", a[0], a[1]), Func::Max => format!("jnp.maximum({}, {})", a[0], a[1]),
                Func::Pow => if any_v && ty_of(&args[1]) == Ty::F { format!("jnp.power({}, _up({}))", a[0], a[1]) } else { format!("jnp.power({}, {})", a[0], a[1]) },
                Func::Clamp => format!("jnp.clip({}, {}, {})", up(0), up(1), up(2)),
                Func::Mix => format!("_mix({}, {}, {})", up(0), up(1), up(2)),
                Func::Step => format!("_step({}, {})", up(0), up(1)),
                Func::Smooth => format!("_smooth({}, {}, {})", up(0), up(1), up(2)),
                Func::Length => format!("_len({})", a[0]), Func::Dot => format!("jnp.sum({} * {}, axis=-1)", a[0], a[1]),
                Func::Cross => format!("jnp.cross({}, {})", a[0], a[1]), Func::Normalize => format!("_norm({})", a[0]),
                Func::Vec3 => format!("_vec3({}, {}, {})", a[0], a[1], a[2]),
                Func::Noise => format!("rn_noise({})", a[0]), Func::Fbm => format!("rn_fbm({})", a[0]), Func::Cells => format!("rn_cells({})", a[0]),
            }
        }
    }
}
fn src(n: &Node, lits: &[f32], i: &mut usize, motion: bool) -> String {
    match n {
        Node::Num(v) => { let x = lits.get(*i).copied().unwrap_or(*v); *i += 1; let s = format!("{:.6}", x); let s = s.trim_end_matches('0').to_string(); let s = if s.ends_with('.') { format!("{s}0") } else { s }; if x < 0.0 { format!("({s})") } else { s } }
        Node::Var(v) => match v { Var::P => "p".into(), Var::N => if motion { "v".into() } else { "n".into() }, Var::T => "t".into(), Var::S(k) => format!("s{}", k + 1), Var::Pi => "pi".into(), Var::R => "r".into(), Var::L => "l".into() },
        Node::Neg(a) => format!("(-{})", src(a, lits, i, motion)),
        Node::Swz(a, k) => format!("{}.{}", src(a, lits, i, motion), ["x", "y", "z"][*k as usize]),
        Node::Bin(op, a, b) => { let x = src(a, lits, i, motion); let y = src(b, lits, i, motion); format!("({x} {op} {y})") }
        Node::Call(f, args) => {
            let name = FUNCS.iter().find(|x| x.1 == *f).map(|x| x.0).unwrap_or("?");
            let a: Vec<String> = args.iter().map(|x| src(x, lits, i, motion)).collect();
            format!("{name}({})", a.join(", "))
        }
    }
}
/// The helpers a `jax_fn` needs (once per module): broadcasting, safe roots, and the language's own noise.
pub const JAX_PRELUDE: &str = r#"import jax.numpy as jnp
def _up(x): return jnp.asarray(x)[..., None]
def _vec(x):
    x = jnp.asarray(x)
    return x if x.ndim and x.shape[-1] == 3 else jnp.broadcast_to(_up(x), x.shape + (3,))
def _sca(x): return jnp.asarray(x)
def _sqrt(x): return jnp.sqrt(jnp.maximum(x, 0.0) + 1e-20)
def _len(x): return jnp.sqrt(jnp.sum(x * x, axis=-1) + 1e-20)
def _norm(x): return x / _up(_len(x))
def _fract(x): return x - jnp.floor(x)
def _mix(a, b, u): return a + (b - a) * u
def _step(e, x): return jnp.where(x >= e, 1.0, 0.0)
def _smooth(a, b, x):
    u = jnp.clip((x - a) / (b - a), 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)
def _vec3(a, b, c):
    a, b, c = jnp.broadcast_arrays(jnp.asarray(a, jnp.float32), jnp.asarray(b, jnp.float32), jnp.asarray(c, jnp.float32))
    return jnp.stack([a, b, c], axis=-1)
def rn_hash(x, y, z):
    u = lambda v: v.astype(jnp.int32).astype(jnp.uint32)
    n = (u(x) * jnp.uint32(0x8da6b343)) ^ (u(y) * jnp.uint32(0xd8163841)) ^ (u(z) * jnp.uint32(0xcb1ab31f))
    n = (n ^ (n >> 13)) * jnp.uint32(0x5bd1e995)
    n = n ^ (n >> 15)
    return (n & jnp.uint32(0x00ffffff)).astype(jnp.float32) / 16777215.0 * 2.0 - 1.0
def rn_noise(q):
    i = jnp.floor(q); f = q - i; u = f * f * (3.0 - 2.0 * f)
    x, y, z = i[..., 0], i[..., 1], i[..., 2]
    h = lambda dx, dy, dz: rn_hash(x + dx, y + dy, z + dz)
    lx = lambda a, b: a + (b - a) * u[..., 0]
    ly = lambda a, b: a + (b - a) * u[..., 1]
    return ly(lx(h(0, 0, 0), h(1, 0, 0)), lx(h(0, 1, 0), h(1, 1, 0))) + (ly(lx(h(0, 0, 1), h(1, 0, 1)), lx(h(0, 1, 1), h(1, 1, 1))) - ly(lx(h(0, 0, 0), h(1, 0, 0)), lx(h(0, 1, 0), h(1, 1, 0)))) * u[..., 2]
def rn_fbm(q):
    s, w, f = 0.0, 1.0, 1.0
    for k in range(5):
        s = s + w * rn_noise(q * f + k * 17.13); w *= 0.5; f *= 2.0
    return s / 1.9375
def rn_cells(q):
    i = jnp.floor(q); best = jnp.full(q.shape[:-1], 3.0)
    for dz in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                c = i + jnp.array([dx, dy, dz], jnp.float32)
                h = jnp.stack([rn_hash(c[..., 0], c[..., 1], c[..., 2]), rn_hash(c[..., 0] + 101, c[..., 1], c[..., 2]), rn_hash(c[..., 0], c[..., 1] + 211, c[..., 2])], -1) * 0.5 + 0.5
                d = c + h - q
                best = jnp.minimum(best, jnp.sum(d * d, -1))
    return jnp.sqrt(best)
"#;

/// What differentiating a law means for each of its number literals (V2-IMPL-54), from the path between the literal
/// and the result: `smooth` (every operation on the way is differentiable there), `piecewise` (a kink on the way: abs,
/// min, max, clamp, sign-free roots, cells — a gradient exists almost everywhere but jumps), `flat` (the literal only
/// reaches the result through floor, step or sign — its gradient is zero almost everywhere: differentiating it is
/// meaningless, it must be searched), with its type (in a scalar or a vec3 position), whether the same value is written
/// elsewhere (`shared_with`: literals a person may want moved together) and whether it is inside `noise`/`fbm`/`cells`
/// (rugged: local gradients only).
#[derive(Debug, Clone, Serialize)]
pub struct LiteralInfo { pub index: usize, pub value: f32, pub class: &'static str, pub in_vec3: bool, pub rugged: bool, pub shared_with: Vec<usize> }
pub fn literal_info(e: &Expr) -> Vec<LiteralInfo> {
    let mut out = Vec::new();
    lwalk(&e.root, 0, false, false, false, &mut out);
    let vals: Vec<f32> = out.iter().map(|x: &LiteralInfo| x.value).collect();
    for i in 0..out.len() { out[i].shared_with = (0..vals.len()).filter(|&j| j != i && vals[j] == vals[i]).collect() }
    out
}
fn lwalk(n: &Node, level: u8, in_vec3: bool, rugged: bool, _parent_vec: bool, out: &mut Vec<LiteralInfo>) {
    // level: 0 smooth, 1 piecewise, 2 flat (the worst so far on the way down)
    match n {
        Node::Num(v) => { let class = ["smooth", "piecewise", "flat"][level as usize]; out.push(LiteralInfo { index: out.len(), value: *v, class, in_vec3, rugged, shared_with: vec![] }) }
        Node::Var(_) => {}
        Node::Neg(a) | Node::Swz(a, _) => lwalk(a, level, in_vec3, rugged, false, out),
        Node::Bin(op, a, b) => {
            // a quotient's denominator and a power's base near 0 are the user's business; ops stay smooth
            let _ = op; lwalk(a, level, in_vec3, rugged, false, out); lwalk(b, level, in_vec3, rugged, false, out)
        }
        Node::Call(f, args) => {
            let l = match f {
                Func::Floor | Func::Step | Func::Sign => 2,
                Func::Abs | Func::Min | Func::Max | Func::Clamp | Func::Cells | Func::Fract | Func::Smooth => 1,
                _ => 0,
            };
            let lvl = level.max(l);
            let rug = rugged || matches!(f, Func::Noise | Func::Fbm | Func::Cells);
            for a in args.iter() { lwalk(a, lvl, in_vec3 || matches!(f, Func::Vec3), rug, false, out) }
        }
    }
}
#[cfg(test)]
mod batch_tests {
    use super::*;
    /// the batch gives every point the same bits as eval, for laws with vectors, scalars, swizzles and calls
    #[test]
    fn batch_equals_point_by_point() {
        let m = 517;
        let pts: Vec<[f32; 3]> = (0..m).map(|i| [i as f32 * 0.013, (i as f32 * 0.7).sin(), 0.3 - i as f32 * 0.001]).collect();
        let nn: Vec<[f32; 3]> = (0..m).map(|i| [(i as f32).cos(), 0.2, -0.1]).collect();
        let rr: Vec<[f32; 3]> = (0..m).map(|i| [0.5 + 0.001 * i as f32, 0.25, 1.0]).collect();
        let ll: Vec<[f32; 3]> = (0..m).map(|i| [0.01 * (i % 7) as f32, -0.02, 0.0]).collect();
        for src in ["vec3(clamp(r.x + 0.2 * l.x + r.z * r.x * r.x - 0.096 * r.x + 0.08 * p.x, 0.0, 2.0), r.x * (0.3 + 0.7 * noise(vec3(p.z * 50.0, t * 0.3, 1.0))), clamp(r.z + 0.4 * l.z - r.z * r.x * r.x + 0.034 * (1.0 - r.z), 0.0, 2.0))",
                    "vec3(0.0, 0.0, -9.8) - 0.02 * v + s1 * normalize(p) * sin(t)", "p * 2.0 - v / (1.0 + length(r)) + vec3(pow(abs(p.x), 1.5), step(0.5, s2), mix(1.0, 2.0, fract(t)))"] {
            let e = compile_motion(src).unwrap();
            let b = Batch { p: &pts, n: &nn, r: &rr, l: &ll, t: 1.7, s: [0.3, 0.8, 0.0, 0.0] };
            let mut out = vec![[0f32; 3]; m];
            e.eval_batch(&b, &mut out);
            for i in 0..m {
                let want = e.eval(&Inputs { p: pts[i], n: nn[i], t: 1.7, s: [0.3, 0.8, 0.0, 0.0], r: rr[i], l: ll[i] }).as_v3();
                assert_eq!(out[i].map(f32::to_bits), want.map(f32::to_bits), "{src} at {i}: {:?} vs {:?}", out[i], want);
            }
        }
    }
}
#[cfg(test)]
mod batch_bench {
    use super::*;
    pub fn laws() -> Vec<(&'static str, &'static str)> { vec![
        ("gray-scott", "vec3(clamp(r.x + 0.2 * l.x + r.z * r.x * r.x - 0.096 * r.x + 0.08 * p.x, 0.0, 2.0), r.x * (0.3 + 0.7 * noise(vec3(p.z * 50.0, t * 0.3, 1.0))), clamp(r.z + 0.4 * l.z - r.z * r.x * r.x + 0.034 * (1.0 - r.z), 0.0, 2.0))"),
        ("force", "vec3(0.0, 0.0, -9.8) - 0.02 * v + s1 * normalize(p) * sin(t)"),
        ("arith", "vec3(r.x * 0.97 + p.x * 0.3 - 0.45 * (v.x + v.y), r.y * 0.95 + p.y * 0.2, (r.z + l.z) * 0.5)"),
    ] }
    pub fn time(e: &Expr, m: usize, reps: usize) -> f64 {
        let pts: Vec<[f32; 3]> = (0..m).map(|i| [i as f32 * 0.001, 0.5, 0.25]).collect();
        let b = Batch { p: &pts, n: &pts, r: &pts, l: &pts, t: 1.0, s: [0.3; 4] };
        let mut out = vec![[0f32; 3]; m];
        e.eval_batch(&b, &mut out);
        let t0 = std::time::Instant::now();
        for _ in 0..reps { e.eval_batch(&b, &mut out) }
        t0.elapsed().as_secs_f64() / reps as f64 * 1e6
    }
    #[test]
    fn bench() { for (n, src) in laws() { let e = compile_motion(src).unwrap(); eprintln!("BENCH {n}: {} tape ops, {:.1} µs per 2048 points", e.tape.len(), time(&e, 2048, 300)) } }
}

#[cfg(test)]
mod state_in_surfaces {
    use super::*;
    /// A surface law reads the field's state r with the meaning it has in the motion: the same value in the CPU
    /// evaluator, in the WGSL signature (only when used: other laws' WGSL is unchanged) and in the JAX function.
    #[test]
    fn surface_reads_r() {
        let e = compile("mix(vec3(0.1, 0.2, 0.3), vec3(1.0, 0.6, 0.2), clamp(r.x, 0.0, 1.0)) * (1.0 + r.y)", Ty::V3).unwrap();
        assert!(uses_state(&e));
        let w = wgsl_fn(&e, "surface");
        assert!(w.starts_with("fn surface(p: vec3f, n: vec3f, t: f32, s: vec4f, r: vec3f) -> vec3f"), "{w}");
        let plain = compile("p * 2.0", Ty::V3).unwrap();
        assert!(!uses_state(&plain) && wgsl_fn(&plain, "surface").starts_with("fn surface(p: vec3f, n: vec3f, t: f32, s: vec4f) -> vec3f"));
        let x = |r: [f32; 3]| e.eval(&Inputs { p: [0.0; 3], n: [0.0; 3], t: 0.0, s: [0.0; 4], r, l: [0.0; 3] }).as_v3();
        assert_eq!(x([0.0; 3]), [0.1, 0.2, 0.3]);
        let v = x([1.0, 1.0, 0.0]);
        assert!((v[0] - 2.0).abs() < 1e-6 && (v[1] - 1.2).abs() < 1e-6 && (v[2] - 0.4).abs() < 1e-6, "{v:?}");
        assert!(jax_fn(&e, "surface").0.starts_with("def surface(p, n, t, s, r, l, k):"));
        // l stays a motion's (a surface has no neighbour term)
        assert!(compile("l", Ty::V3).is_err());
    }
}

// ---------------------------------------------------------------- laws over signals (V2-IMPL-77)

/// A law over signals (the `law` node): the same language as forms, colours and motions, run once per sample with a
/// state of its own. Each step reads `p` = (s1, s2, s3), `s` = (s1, s2, s3, s4), `t` (seconds), `r` = its state
/// before, `n` = 0, and the law's value becomes the state (a vec3 law: the whole state; a number: r.x, the rest
/// kept). Out: r.x and r.y per step. Memory, hysteresis, oscillation, any nonlinear map: one expression. This one
/// function runs in the batch engine (native) and in the browser's audio thread (the same code as WebAssembly):
/// the same bits in both.
pub fn compile_law(src: &str) -> Result<Expr, CompileError> {
    let e = compile(src, Ty::V3).or_else(|_| compile(src, Ty::F))?;
    let mut bad = false;
    walk(&e.root, &mut |n| if let Node::Var(Var::L) = n { bad = true });
    if bad { return Err(CompileError { at: 0, message: "a law over signals has no neighbours (l)".into() }) }
    Ok(e)
}
/// `n` steps: `s` holds 4 signals per step, `k0` the first step's index, `rate` steps per second; `r` the state (read
/// and written); `out` 2 values per step (r.x, r.y). Non-finite values become 0 in the state (a law never poisons
/// the graph downstream; the step is still counted).
pub fn run_law(e: &Expr, s: &[f32], n: usize, k0: f64, rate: f64, r: &mut [f32; 3], out: &mut [f32]) {
    for k in 0..n {
        let sv = [s[4 * k], s[4 * k + 1], s[4 * k + 2], s[4 * k + 3]];
        let t = ((k0 + k as f64) / rate) as f32;
        let v = e.eval(&Inputs { p: [sv[0], sv[1], sv[2]], n: [0.0; 3], t, s: sv, r: *r, l: [0.0; 3] });
        match v { Val::V(a) => *r = a, Val::F(x) => r[0] = x }
        for q in r.iter_mut() { if !q.is_finite() { *q = 0.0 } }
        out[2 * k] = r[0]; out[2 * k + 1] = r[1];
    }
}

#[cfg(test)]
mod law_tests {
    use super::*;
    #[test]
    fn laws_over_signals_have_memory_and_state() {
        // a smoothing with hysteresis: follows s1 slowly, faster when it rises (a law, not a mapping)
        let e = compile_law("r.x + (s1 - r.x) * (0.05 + 0.3 * step(r.x, s1))").unwrap();
        let mut r = [0.0f32; 3]; let mut out = vec![0.0f32; 2 * 4];
        let s = [1.0, 0., 0., 0., 1.0, 0., 0., 0., 0.0, 0., 0., 0., 0.0, 0., 0., 0.];
        run_law(&e, &s, 4, 0.0, 100.0, &mut r, &mut out);
        assert!((out[0] - 0.35).abs() < 1e-6 && (out[2] - 0.5775).abs() < 1e-5, "{out:?}");
        assert!(out[4] < out[2] && out[4] > out[2] * 0.9, "falls slowly: {out:?}");
        // an oscillator in the state (rotation of r.xy by s1 radians per step): the law is the instrument
        let o = compile_law("vec3(r.x * cos(s1) - r.y * sin(s1), r.x * sin(s1) + r.y * cos(s1), 0.0)").unwrap();
        let mut r = [1.0f32, 0.0, 0.0]; let mut out = vec![0.0f32; 2 * 100];
        let s: Vec<f32> = (0..100).flat_map(|_| [0.1f32, 0., 0., 0.]).collect();
        run_law(&o, &s, 100, 0.0, 48000.0, &mut r, &mut out);
        let a = (out[198] * out[198] + out[199] * out[199]).sqrt();
        assert!((a - 1.0).abs() < 1e-3 && (out[198] - (10.0f32).cos()).abs() < 1e-3, "{a} {}", out[198]);
        // a scalar law keeps the rest of the state; time is the step's own; l is refused; a blow-up becomes 0
        let c = compile_law("t").unwrap(); let mut r = [0.0f32, 7.0, 0.0]; let mut out = vec![0.0f32; 4];
        run_law(&c, &[0.0; 8], 2, 48.0, 48.0, &mut r, &mut out);
        assert_eq!(out, vec![1.0, 7.0, 1.0 + 1.0 / 48.0, 7.0]);
        assert!(compile_law("l.x").is_err());
        let b = compile_law("r.x * 1e30 + 1e30").unwrap(); let mut r = [1e30f32, 0.0, 0.0]; let mut out = vec![0.0f32; 2];
        run_law(&b, &[0.0; 4], 1, 0.0, 1.0, &mut r, &mut out); assert_eq!(out[0], 0.0);
    }
}
