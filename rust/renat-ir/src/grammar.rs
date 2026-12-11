//! The expression language as a typed grammar for constrained decoding (GBNF, the grammar format of llama.cpp,
//! which RENAT AI's local models run on; other decoders such as llguidance read the same shape).
//!
//! A model decoding under this grammar can only write expressions that [`crate::compile`] accepts with the type
//! the place needs: the types are in the grammar itself (`f` a number, `v` a vec3), so `length(1.0)` or
//! `vec3(p, 1, 2)` cannot be produced. The grammar is sound, not complete: everything it gives compiles, but a
//! few valid forms are not offered (a sign or a swizzle written twice, numbers with more than 12 digits). The
//! size limits ([`crate::MAX_LEN`], [`crate::MAX_NODES`], [`crate::MAX_DEPTH`]) are the decoder's token limit's
//! job and are still checked by `compile`. One definition renders the GBNF and drives the soundness test.

/// A grammar item: a literal, a character class, a rule, a choice, an optional or repeated item.
#[derive(Clone)]
enum G { Lit(&'static str), Class(&'static str), Rule(&'static str), Seq(Vec<G>), Alt(Vec<G>), Opt(Box<G>), Rep(Box<G>, u32, u32) }
use G::*;
fn l(s: &'static str) -> G { Lit(s) }
fn r(s: &'static str) -> G { Rule(s) }
fn seq(v: Vec<G>) -> G { Seq(v) }
fn alt(v: Vec<G>) -> G { Alt(v) }
fn opt(g: G) -> G { Opt(Box::new(g)) }
fn many(g: G) -> G { Rep(Box::new(g), 0, 8) }
fn call(name: &'static str, args: Vec<G>) -> G {
    let mut v = vec![l(name), l("("), r("ws")];
    for (i, a) in args.into_iter().enumerate() { if i > 0 { v.extend([r("ws"), l(","), r("ws")]) } v.push(a) }
    v.extend([r("ws"), l(")")]);
    seq(v)
}

const F1: [&str; 10] = ["sin", "cos", "tan", "exp", "log", "sqrt", "abs", "floor", "fract", "sign"];
const F2: [&str; 3] = ["min", "max", "step"];
const F3: [&str; 3] = ["clamp", "mix", "smoothstep"];

/// The rules (name, body) for a place of type `want`; `motion`: a force field (`v` the velocity, `r`, `l`).
fn rules(want: crate::Ty, motion: bool) -> Vec<(&'static str, G)> {
    let addop = || seq(vec![r("ws"), Class("+-"), r("ws")]);
    let mulop = || seq(vec![r("ws"), Class("*/"), r("ws")]);
    let fvars: Vec<G> = ["t", "pi", "s1", "s2", "s3", "s4"].into_iter().map(l).collect();
    let vvars: Vec<G> = if motion { vec![l("p"), l("v"), l("r"), l("l")] } else { vec![l("p"), l("n")] };
    let any = || alt(vec![r("v"), r("f")]);
    let mut fprim = vec![r("num")];
    fprim.extend(fvars);
    fprim.push(seq(vec![l("("), r("ws"), r("f"), r("ws"), l(")")]));
    fprim.extend(F1.iter().map(|f| call(f, vec![r("f")])));
    fprim.extend([call("length", vec![r("v")]), call("dot", vec![r("v"), r("v")]), call("noise", vec![r("v")]), call("pow", vec![r("f"), r("f")])]);
    fprim.extend(F2.iter().map(|f| call(f, vec![r("f"), r("f")])));
    fprim.extend(F3.iter().map(|f| call(f, vec![r("f"), r("f"), r("f")])));
    let mut vprim = vvars;
    vprim.push(seq(vec![l("("), r("ws"), r("v"), r("ws"), l(")")]));
    vprim.extend(F1.iter().map(|f| call(f, vec![r("v")])));
    vprim.extend([call("normalize", vec![r("v")]), call("cross", vec![r("v"), r("v")]), call("vec3", vec![r("f"), r("f"), r("f")]), call("pow", vec![r("v"), any()])]);
    for f in F2 { vprim.extend([call(f, vec![r("v"), any()]), call(f, vec![r("f"), r("v")])]) }
    for f in F3 { vprim.extend([call(f, vec![r("v"), any(), any()]), call(f, vec![r("f"), r("v"), any()]), call(f, vec![r("f"), r("f"), r("v")])]) }
    vec![
        ("root", r(if want == crate::Ty::V3 { "v" } else { "f" })),
        // a sum is a vec3 when any of its terms is; a product likewise
        ("f", seq(vec![r("ft"), many(seq(vec![addop(), r("ft")]))])),
        ("v", seq(vec![many(seq(vec![r("ft"), addop()])), r("vt"), many(seq(vec![addop(), alt(vec![r("vt"), r("ft")])]))])),
        ("ft", seq(vec![r("fu"), many(seq(vec![mulop(), r("fu")]))])),
        ("vt", seq(vec![many(seq(vec![r("fu"), mulop()])), r("vu"), many(seq(vec![mulop(), alt(vec![r("vu"), r("fu")])]))])),
        // one sign, then a primary; a vec3 primary with .x/.y/.z is a number
        ("fu", seq(vec![opt(l("-")), alt(vec![r("fprim"), seq(vec![r("vprim"), l("."), Class("xyz")])])])),
        ("vu", seq(vec![opt(l("-")), r("vprim")])),
        ("fprim", alt(fprim)),
        ("vprim", alt(vprim)),
        ("num", seq(vec![Rep(Box::new(Class("0-9")), 1, 12), opt(seq(vec![l("."), Rep(Box::new(Class("0-9")), 1, 8)])), opt(seq(vec![Class("eE"), opt(Class("-+")), Class("0-9")]))])),
        ("ws", opt(l(" "))),
    ]
}

fn render(g: &G) -> String {
    match g {
        Lit(s) => format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")),
        Class(c) => format!("[{c}]"),
        Rule(n) => n.to_string(),
        Seq(v) => v.iter().map(render).collect::<Vec<_>>().join(" "),
        Alt(v) => format!("({})", v.iter().map(render).collect::<Vec<_>>().join(" | ")),
        Opt(x) => format!("({})?", render(x)),
        Rep(x, 0, _) => format!("({})*", render(x)),
        Rep(x, a, b) => format!("({}){{{a},{b}}}", render(x)),
    }
}

/// The GBNF grammar of an expression for a place of type `want` (a shape or a motion: vec3; a number: f32).
/// `motion`: a force field's names (`p`, `v`, `r`, `l`, `t`, `s1..s4`, `pi`); otherwise a field's (`p`, `n`, ...).
pub fn gbnf(want: crate::Ty, motion: bool) -> String {
    rules(want, motion).iter().map(|(n, g)| format!("{n} ::= {}\n", render(g))).collect()
}

/// A random sentence of the grammar (for the soundness test and for examples), seeded; `depth` (0: 9) the rule
/// depth after which the shortest choices are taken.
pub fn sample(want: crate::Ty, motion: bool, seed: u64, depth: u32) -> String {
    let rs = rules(want, motion);
    let mut x = seed.wrapping_mul(0x9e3779b97f4a7c15) | 1;
    let mut rnd = move |n: u32| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x % n as u64) as u32 };
    fn go(g: &G, rs: &[(&'static str, G)], d: u32, cut: u32, rnd: &mut dyn FnMut(u32) -> u32, out: &mut String) {
        match g {
            Lit(s) => out.push_str(s),
            Class(c) => {
                let cs: Vec<char> = if c.contains('-') && c.len() == 3 && c != &"+-" { (c.as_bytes()[0]..=c.as_bytes()[2]).map(|b| b as char).collect() } else { c.chars().collect() };
                out.push(cs[rnd(cs.len() as u32) as usize])
            }
            Rule(n) => { let body = &rs.iter().find(|x| x.0 == *n).unwrap().1; go(body, rs, d + 1, cut, rnd, out) }
            Seq(v) => for x in v { go(x, rs, d, cut, rnd, out) },
            // deep: the first (shortest) alternative of a choice of primaries ends the recursion
            Alt(v) => { let k = if d > cut { 0 } else { rnd(v.len() as u32) as usize }; go(&v[k], rs, d, cut, rnd, out) }
            Opt(x) => if d < cut && rnd(2) == 0 { go(x, rs, d, cut, rnd, out) },
            Rep(x, a, b) => { let n = if d > cut { *a } else { a + rnd((b - a).min(2) + 1) }; for _ in 0..n { go(x, rs, d, cut, rnd, out) } }
        }
    }
    let mut out = String::new();
    go(&rs[0].1, &rs, 0, if depth == 0 { 9 } else { depth }, &mut rnd, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{compile, compile_motion, Ty};

    #[test]
    fn every_sentence_of_the_grammar_compiles_with_the_wanted_type() {
        for (want, motion) in [(Ty::V3, false), (Ty::F, false), (Ty::V3, true)] {
            let mut ok = 0;
            for seed in 1..3000u64 {
                let s = sample(want, motion, seed, 0);
                if s.len() > crate::MAX_LEN { continue }
                let r = if motion { compile_motion(&s) } else { compile(&s, want) };
                match r {
                    Ok(e) => { assert_eq!(e.ty, want, "{s}"); ok += 1 }
                    // the size limits are the decoder's (see the module doc); nothing else may fail
                    Err(e) => assert!(e.message.contains("too large") || e.message.contains("nested too deeply"), "{want:?} motion {motion}: {s}\n{e:?}"),
                }
            }
            assert!(ok > 2500, "{ok}");
        }
    }

    #[test]
    fn the_gbnf_names_every_rule_it_uses() {
        for (want, motion) in [(Ty::V3, false), (Ty::F, false), (Ty::V3, true)] {
            let g = gbnf(want, motion);
            assert!(g.starts_with("root ::= "));
            let defined: Vec<&str> = g.lines().map(|x| x.split(" ::= ").next().unwrap()).collect();
            for name in ["f", "v", "ft", "vt", "fu", "vu", "fprim", "vprim", "num", "ws"] { assert!(defined.contains(&name), "{name}") }
            assert!(g.contains("\"noise\"") && g.contains("[xyz]"));
            assert_eq!(g.contains("\"v\" |") || g.contains("| \"v\""), motion, "v is the velocity only in a motion");
        }
    }
}
