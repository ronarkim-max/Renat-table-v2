//! The generated WGSL is valid WGSL (naga, the shader compiler wgpu uses), for a spread of expressions,
//! wrapped in a vertex shader like the workspace's.
use renat_ir::{compile, uses_noise, wgsl, wgsl_fn, Ty, NOISE_WGSL};

fn validate(src: &str, ty: Ty) {
    let e = compile(src, ty).unwrap_or_else(|e| panic!("{src}: {e:?}"));
    let call = match ty { Ty::V3 => "let q = field(p, n, u.t, u.s);", Ty::F => "let q = vec3f(field(p, n, u.t, u.s));" };
    let shader = format!("{}\nstruct U {{ t: f32, s: vec4f }}\n@group(0) @binding(0) var<uniform> u: U;\n@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f) -> @builtin(position) vec4f {{ {call} return vec4f(q, 1.0); }}\n", wgsl(&e));
    let m = naga::front::wgsl::parse_str(&shader).unwrap_or_else(|e| panic!("{src}: WGSL does not parse:\n{}\n{shader}", e.emit_to_string(&shader)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).unwrap_or_else(|e| panic!("{src}: invalid WGSL: {e:?}\n{shader}"));
}

#[test]
fn generated_wgsl_validates() {
    for (src, ty) in [
        ("p", Ty::V3), ("p + n * (0.15 * sin(8 * p.z - 3 * t) * s1)", Ty::V3), ("p * (1 + 0.3 * s2)", Ty::V3),
        ("vec3(p.x * cos(t), p.y * sin(t), p.z)", Ty::V3), ("normalize(p) * mix(1, length(p), s3)", Ty::V3),
        ("p + n * noise(p * 3 + vec3(0, 0, t))", Ty::V3), ("cross(p, n) * 0.1 + p", Ty::V3), ("clamp(p, -1, 1)", Ty::V3),
        ("pow(abs(p), 1.5) * sign(p)", Ty::V3), ("smoothstep(0, 1, p) + step(0.5, p) * 0.1", Ty::V3), ("max(p, 0.2) - min(p, -0.2)", Ty::V3),
        ("fract(p * 2) + floor(p)", Ty::V3), ("exp(-length(p)) + log(2) + sqrt(4) + tan(0.1) + dot(p, n)", Ty::F), ("-p.x", Ty::F), ("pi * 2", Ty::F),
        ("p + n * 1e-3 * s4", Ty::V3),
    ] { validate(src, ty) }
}

/// Random well-typed expressions (seeded): every one that compiles gives WGSL that validates.
#[test]
fn random_expressions_give_valid_wgsl() {
    let mut x: u64 = 0x9e3779b97f4a7c15;
    let mut r = move || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; x };
    fn gen(r: &mut impl FnMut() -> u64, d: u32, v: bool) -> String {
        let k = r() % if d > 3 { 3 } else { 9 };
        if v {
            match k {
                0 => "p".into(), 1 => "n".into(), 2 => format!("vec3({}, {}, {})", gen(r, d + 1, false), gen(r, d + 1, false), gen(r, d + 1, false)),
                3 => { let b = r() % 2 == 0; format!("({} + {})", gen(r, d + 1, true), gen(r, d + 1, b)) }, 4 => format!("({} * {})", gen(r, d + 1, false), gen(r, d + 1, true)),
                5 => format!("sin({})", gen(r, d + 1, true)), 6 => { let b = r() % 2 == 0; format!("mix({}, {}, {})", gen(r, d + 1, true), gen(r, d + 1, b), gen(r, d + 1, false)) },
                7 => format!("normalize({} + vec3(1, 2, 3))", gen(r, d + 1, true)), _ => format!("clamp({}, {}, 1)", gen(r, d + 1, true), gen(r, d + 1, false)),
            }
        } else {
            match k {
                0 => format!("{}", (r() % 100) as f32 / 10.0), 1 => "t".into(), 2 => format!("s{}", 1 + r() % 4), 3 => format!("{}.{}", gen(r, d + 1, true), ["x", "y", "z"][(r() % 3) as usize]),
                4 => format!("length({})", gen(r, d + 1, true)), 5 => format!("noise({})", gen(r, d + 1, true)), 6 => format!("({} - {})", gen(r, d + 1, false), gen(r, d + 1, false)),
                7 => format!("pow(abs({}), 0.5)", gen(r, d + 1, false)), _ => format!("dot({}, {})", gen(r, d + 1, true), gen(r, d + 1, true)),
            }
        }
    }
    let mut n = 0;
    for _ in 0..400 { let s = gen(&mut r, 0, true); if compile(&s, Ty::V3).is_ok() { validate(&s, Ty::V3); n += 1 } }
    assert!(n > 300, "{n} compiled");
}

/// Two fields in one shader (shape and colour), both using noise: the helper goes in once.
#[test]
fn two_fields_share_the_noise_helper() {
    let a = compile("p + n * noise(p * 2)", Ty::V3).unwrap();
    let b = compile("mix(vec3(1, 0.2, 0.1), vec3(0.1, 0.4, 1), noise(p * 4 + vec3(t, 0, 0)))", Ty::V3).unwrap();
    assert!(uses_noise(&a) && uses_noise(&b));
    let shader = format!("{NOISE_WGSL}{}{}\nstruct U {{ t: f32, s: vec4f }}\n@group(0) @binding(0) var<uniform> u: U;\nstruct O {{ @builtin(position) pos: vec4f, @location(0) c: vec3f }}\n@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f) -> O {{ var o: O; o.pos = vec4f(field(p, n, u.t, u.s), 1.0); o.c = colour(p, n, u.t, u.s); return o; }}\n",
        wgsl_fn(&a, "field"), wgsl_fn(&b, "colour"));
    let m = naga::front::wgsl::parse_str(&shader).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&shader)));
    naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).unwrap();
}

/// The motion kernel (rust/renat-ir motion.rs) is valid WGSL for a spread of force fields.
#[test]
fn motion_kernel_validates() {
    for src in ["-p * 4 - v * 0.5", "(r - p) * 9 - v", "l * 40 + (r - p) * 2 - v", "vec3(0, 0, -9.8) + n3(p)", "cross(v, vec3(0, 0, 1)) * s1 - p * (1 + s2)", "normalize(p + vec3(1e-3, 0, 0)) * sin(t * 3)"] {
        let src = src.replace("n3(p)", "vec3(noise(p), noise(p * 2), 0)");
        let e = renat_ir::compile_motion(&src).unwrap_or_else(|e| panic!("{src}: {e:?}"));
        for shader in [renat_ir::motion::wgsl(&e), renat_ir::motion::wgsl_coupled(&e)] {
        let m = naga::front::wgsl::parse_str(&shader).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&shader)));
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).unwrap_or_else(|e| panic!("{src}: {e:?}\n{shader}"));
        }
    }
}

/// With a solid (its own function, the collision after each step; noise once when both use it).
#[test]
fn motion_kernel_with_a_solid_validates() {
    for (force, solid) in [("vec3(0, 0, -9.8)", "p.z + 1"), ("vec3(noise(p), 0, -9.8)", "length(p) - 0.5 + noise(p * 3) * 0.1"), ("l * 40 - v", "p.z - s1 * 0.2 + 1")] {
        let e = renat_ir::compile_motion(force).unwrap();
        let s = renat_ir::compile(solid, renat_ir::Ty::F).unwrap();
        for (moving, rev) in [(false, 0), (true, 0), (true, 1), (true, 2)] {
        let sd = renat_ir::motion::Solid { e: Some(&s), bounce: 0.6, moving, prev: [0.0; 4], friction: if moving { 0.2 } else { 0.0 }, spacing: if moving { 0.1 } else { 0.0 }, rev };
        for shader in [renat_ir::motion::wgsl_in(&e, Some(&sd)), renat_ir::motion::wgsl_coupled_in(&e, Some(&sd))] {
            let m = naga::front::wgsl::parse_str(&shader).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&shader)));
            naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).unwrap_or_else(|e| panic!("{force} / {solid}: {e:?}\n{shader}"));
        }
        }
    }
}
