//! Interval bounds of a number expression over a box of positions (the idea of Fidget, Matt Keeter's
//! implicit-surface kernel: evaluate the expression on intervals, and skip the parts of space where the
//! result cannot change sign). Used by the field mesher to evaluate only near the surface.
//!
//! Sound, not tight: the true values of the expression (and the f32 values `eval` computes, which the padding
//! covers) at every point of the box lie inside the returned bounds. Anything that could be NaN or infinite,
//! or that this does not bound well, gives (−∞, +∞) — never a wrong prune, only a missed one.

use super::{noise_bounds, Expr, Func, Node, Var};

#[derive(Clone, Copy, Debug)]
pub struct I(pub f64, pub f64);
const FULL: I = I(f64::NEG_INFINITY, f64::INFINITY);

impl I {
    fn pt(x: f64) -> I { I(x, x) }
    /// widened by a few f32 ulps of its size (the f32 arithmetic of `eval` and of the box corners)
    fn pad(self) -> I {
        if !(self.0.is_finite() && self.1.is_finite()) { return if self.0.is_nan() || self.1.is_nan() { FULL } else { self } }
        let m = self.0.abs().max(self.1.abs()) * 4.0e-7 + 1.0e-30;
        I(self.0 - m, self.1 + m)
    }
    fn contains(self, x: f64) -> bool { self.0 <= x && x <= self.1 }
    fn add(self, o: I) -> I { I(self.0 + o.0, self.1 + o.1).pad() }
    fn sub(self, o: I) -> I { I(self.0 - o.1, self.1 - o.0).pad() }
    fn mul(self, o: I) -> I {
        if !(self.0.is_finite() && self.1.is_finite() && o.0.is_finite() && o.1.is_finite()) { return FULL }
        let c = [self.0 * o.0, self.0 * o.1, self.1 * o.0, self.1 * o.1];
        I(c.iter().cloned().fold(f64::INFINITY, f64::min), c.iter().cloned().fold(f64::NEG_INFINITY, f64::max)).pad()
    }
    fn div(self, o: I) -> I { if o.contains(0.0) || !(o.0.is_finite() && o.1.is_finite()) { FULL } else { self.mul(I(1.0 / o.1, 1.0 / o.0)) } }
    fn neg(self) -> I { I(-self.1, -self.0) }
    fn mono(self, f: impl Fn(f64) -> f64) -> I { I(f(self.0), f(self.1)).pad() }
    fn sq(self) -> I { if self.contains(0.0) { I(0.0, self.0.powi(2).max(self.1.powi(2))).pad() } else { self.abs().mono(|x| x * x) } }
    fn abs(self) -> I { if self.0 >= 0.0 { self } else if self.1 <= 0.0 { self.neg() } else { I(0.0, (-self.0).max(self.1)) } }
    fn min(self, o: I) -> I { I(self.0.min(o.0), self.1.min(o.1)) }
    fn max(self, o: I) -> I { I(self.0.max(o.0), self.1.max(o.1)) }
    fn sin(self) -> I { self.shifted_sin(0.0) }
    fn cos(self) -> I { self.shifted_sin(std::f64::consts::FRAC_PI_2) }
    // sin(x + phase): the end values, and ±1 where a peak or trough lies inside
    fn shifted_sin(self, ph: f64) -> I {
        if !(self.0.is_finite() && self.1.is_finite()) || self.1 - self.0 >= 2.0 * std::f64::consts::PI { return I(-1.0, 1.0) }
        let (a, b) = (self.0 + ph, self.1 + ph);
        let (mut lo, mut hi) = (a.sin().min(b.sin()), a.sin().max(b.sin()));
        let tau = 2.0 * std::f64::consts::PI;
        let has = |at: f64| { let k = ((a - at) / tau).ceil(); at + k * tau <= b };
        if has(std::f64::consts::FRAC_PI_2) { hi = 1.0 }
        if has(-std::f64::consts::FRAC_PI_2) { lo = -1.0 }
        I(lo, hi).pad()
    }
}

#[derive(Clone, Copy)]
enum IV { F(I), V([I; 3]) }
impl IV {
    fn lanes(self) -> [I; 3] { match self { IV::F(x) => [x; 3], IV::V(v) => v } }
    fn f(self) -> I { match self { IV::F(x) => x, IV::V(v) => v[0] } }
}
fn m1(a: IV, f: impl Fn(I) -> I) -> IV { match a { IV::F(x) => IV::F(f(x)), IV::V(v) => IV::V([f(v[0]), f(v[1]), f(v[2])]) } }
fn m2(a: IV, b: IV, f: impl Fn(I, I) -> I) -> IV {
    match (a, b) { (IV::F(x), IV::F(y)) => IV::F(f(x, y)), _ => { let (p, q) = (a.lanes(), b.lanes()); IV::V([f(p[0], q[0]), f(p[1], q[1]), f(p[2], q[2])]) } }
}
fn m3(a: IV, b: IV, c: IV, f: impl Fn(I, I, I) -> I) -> IV {
    match (a, b, c) { (IV::F(x), IV::F(y), IV::F(z)) => IV::F(f(x, y, z)), _ => { let (p, q, r) = (a.lanes(), b.lanes(), c.lanes()); IV::V([f(p[0], q[0], r[0]), f(p[1], q[1], r[1]), f(p[2], q[2], r[2])]) } }
}

/// What the box and the other inputs are: positions `lo..hi`, time `t`, signals `s` (exact); n, r, l are 0
/// (a field mesh has no normal, rest position or neighbours).
pub struct Box3 { pub lo: [f32; 3], pub hi: [f32; 3], pub t: f32, pub s: [f32; 4] }

impl Expr {
    /// Bounds of a number expression over the box (see the module doc).
    pub fn bound(&self, b: &Box3) -> (f64, f64) { let r = iv(&self.root, b).f(); (r.0, r.1) }
}

fn iv(n: &Node, b: &Box3) -> IV {
    match n {
        Node::Num(v) => IV::F(I::pt(*v as f64)),
        Node::Var(v) => match v {
            Var::P => IV::V([0, 1, 2].map(|k| I(b.lo[k] as f64, b.hi[k] as f64))),
            Var::N | Var::R | Var::L => IV::V([I::pt(0.0); 3]),
            Var::T => IV::F(I::pt(b.t as f64)), Var::S(k) => IV::F(I::pt(b.s[*k as usize] as f64)),
            Var::Pi => IV::F(I::pt(std::f32::consts::PI as f64)),
        },
        Node::Neg(a) => m1(iv(a, b), I::neg),
        Node::Swz(a, k) => IV::F(iv(a, b).lanes()[*k as usize]),
        Node::Bin(op, x, y) => { let (x, y) = (iv(x, b), iv(y, b)); m2(x, y, |p, q| match op { '+' => p.add(q), '-' => p.sub(q), '*' => p.mul(q), _ => p.div(q) }) }
        Node::Call(f, args) => {
            let a: Vec<IV> = args.iter().map(|y| iv(y, b)).collect();
            match f {
                Func::Sin => m1(a[0], I::sin), Func::Cos => m1(a[0], I::cos),
                Func::Tan => m1(a[0], |x| { if !(x.0.is_finite() && x.1.is_finite()) { return FULL } let k = ((x.0 - std::f64::consts::FRAC_PI_2) / std::f64::consts::PI).ceil(); if std::f64::consts::FRAC_PI_2 + k * std::f64::consts::PI <= x.1 { FULL } else { x.mono(f64::tan) } }),
                Func::Exp => m1(a[0], |x| if x.1 > 80.0 { FULL } else { x.mono(f64::exp) }),
                Func::Log => m1(a[0], |x| if x.0 <= 0.0 { FULL } else { x.mono(f64::ln) }),
                Func::Sqrt => m1(a[0], |x| if x.0 < 0.0 { FULL } else { x.mono(f64::sqrt) }),
                Func::Abs => m1(a[0], I::abs),
                Func::Floor => m1(a[0], |x| if x.0.is_finite() && x.1.is_finite() { I(x.0.floor(), x.1.floor()) } else { FULL }),
                Func::Fract => m1(a[0], |x| if x.0.is_finite() && x.1.is_finite() && x.0.floor() == x.1.floor() { x.mono(|v| v - v.floor()) } else { I(0.0, 1.0) }),
                Func::Sign => m1(a[0], |x| I(sgn(x.0), sgn(x.1))),
                Func::Pow => m2(a[0], a[1], |x, y| if x.0 > 0.0 && x.1.is_finite() { let l = x.mono(f64::ln).mul(y); if l.1 > 80.0 { FULL } else { l.mono(f64::exp) } } else { FULL }),
                Func::Min => m2(a[0], a[1], I::min), Func::Max => m2(a[0], a[1], I::max),
                Func::Clamp => m3(a[0], a[1], a[2], |v, lo, hi| v.max(lo).min(hi)),
                Func::Mix => m3(a[0], a[1], a[2], |p, q, t| p.add(q.sub(p).mul(t))),
                Func::Step => m2(a[0], a[1], |e, v| if v.1 < e.0 { I::pt(0.0) } else if v.0 >= e.1 { I::pt(1.0) } else { I(0.0, 1.0) }),
                Func::Smooth => m3(a[0], a[1], a[2], |e0, e1, x| {
                    // with fixed edges it is monotone in x; otherwise unknown (e0 = e1 divides by zero)
                    if e0.0 != e0.1 || e1.0 != e1.1 || e0.0 == e1.0 || !(x.0.is_finite() && x.1.is_finite()) { return FULL }
                    let s = |v: f64| { let t = ((v - e0.0) / (e1.0 - e0.0)).clamp(0.0, 1.0); t * t * (3.0 - 2.0 * t) };
                    I(s(x.0).min(s(x.1)), s(x.0).max(s(x.1))).pad()
                }),
                Func::Length => { let v = a[0].lanes(); IV::F(v[0].sq().add(v[1].sq()).add(v[2].sq()).mono(f64::sqrt)) }
                Func::Dot => { let (p, q) = (a[0].lanes(), a[1].lanes()); IV::F(p[0].mul(q[0]).add(p[1].mul(q[1])).add(p[2].mul(q[2]))) }
                Func::Cross => { let (p, q) = (a[0].lanes(), a[1].lanes()); IV::V([p[1].mul(q[2]).sub(p[2].mul(q[1])), p[2].mul(q[0]).sub(p[0].mul(q[2])), p[0].mul(q[1]).sub(p[1].mul(q[0]))]) }
                Func::Normalize => { let v = a[0].lanes(); let l = v[0].sq().add(v[1].sq()).add(v[2].sq()).mono(f64::sqrt); IV::V(v.map(|c| c.div(l).max(I::pt(-1.0)).min(I::pt(1.0)))) }
                Func::Vec3 => IV::V([a[0].f(), a[1].f(), a[2].f()]),
                Func::Noise | Func::Fbm => { let (lo, hi) = noise_bounds(); IV::F(I(lo, hi)) }
                Func::Cells => IV::F(I(0.0, 1.7321)),
            }
        }
    }
}
fn sgn(x: f64) -> f64 { if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 } }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{compile, Inputs, Ty};

    /// Random boxes and points inside them: every f32 value `eval` gives lies inside the bounds.
    #[test]
    fn bounds_hold_for_every_point_eval_gives() {
        let srcs = ["length(p) - 1.0", "length(p) - 1.0 + 0.1 * sin(p.x * 6.0) * sin(p.y * 6.0)", "p.z - noise(p * 3.0) * 0.4", "max(abs(p.x), max(abs(p.y), abs(p.z))) - 0.8",
            "min(length(p - vec3(0.5, 0.0, 0.0)) - 0.4, length(p + vec3(0.5, 0.0, 0.0)) - 0.4)", "dot(normalize(p + vec3(0.1, 0.2, 0.3)), vec3(0.0, 0.0, 1.0)) - 0.2",
            "smoothstep(-1.0, 1.0, p.x) - fract(p.y * 2.0) + floor(p.z) * 0.1", "length(cross(p, vec3(0.0, 0.0, 1.0))) - 0.5 + cos(t + s1 * p.z)", "pow(abs(p.x) + 0.1, 1.5) + exp(p.y) - 2.0 + tan(p.z * 0.3)",
            "clamp(p.x, -0.5, 0.5) * mix(1.0, 2.0, p.y) - step(0.0, p.z) + sign(p.x) * sqrt(abs(p.y)) + log(abs(p.z) + 1.0)"];
        let mut x: u64 = 0x1234_5678_9abc_def1;
        let mut r = move || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x >> 11) as f64 / (1u64 << 53) as f64 };
        for src in srcs {
            let e = compile(src, Ty::F).unwrap();
            for _ in 0..400 {
                let c = [0, 1, 2].map(|_| (r() * 4.0 - 2.0) as f32);
                let w = (r() * r() * 2.0) as f32;
                let b = Box3 { lo: c, hi: c.map(|v| v + w), t: 0.7, s: [0.3, 0.0, 0.0, 0.0] };
                let (lo, hi) = e.bound(&b);
                for _ in 0..20 {
                    let p = [0, 1, 2].map(|k| b.lo[k] + (b.hi[k] - b.lo[k]) * r() as f32);
                    let v = e.eval(&Inputs { p, n: [0.0; 3], t: b.t, s: b.s, r: [0.0; 3], l: [0.0; 3] }).as_f() as f64;
                    assert!(v.is_nan() && lo == f64::NEG_INFINITY || (lo <= v && v <= hi), "{src}: {v} not in [{lo}, {hi}] at {p:?} in {:?}..{:?}", b.lo, b.hi);
                }
            }
        }
    }
}
