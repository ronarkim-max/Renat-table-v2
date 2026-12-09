//! Motion: points that move under a force field written in the same expression language,
//! `a = force(p, v, t, s, r)` (`r`: where the point started, its rest position) (compile with [`crate::compile_motion`]). Each point is independent, so a stretch
//! of steps runs as one loop per point (one GPU thread each). Semi-implicit Euler in f32:
//!
//! ```text
//! for k in 0..steps:  t = f32(from + k) * dt
//!                     v = (v + force(p, v, t, s[k]) * dt) * damp
//!                     p = p + v * dt
//! ```
//!
//! The state starts at the mesh's vertices with zero velocity, so where the points are at step k is a
//! function of the work (the mesh, the expression, the signal values per step): the same from the start
//! or continued in pieces. [`run`] is the CPU reference; [`wgsl`] is the GPU kernel for the same steps.

use crate::{noise_wgsl_if, wgsl_fn_sig, Expr, Inputs};

/// State layout: 8 floats per point (p.xyz, 1, v.xyz, 0) — two vec4f on the GPU.
pub const STRIDE: usize = 8;

/// Initial state from positions (x, y, z per point): at rest.
pub fn start(positions: &[f32]) -> Vec<f32> {
    let n = positions.len() / 3;
    let mut s = vec![0f32; n * STRIDE];
    for i in 0..n { s[i * STRIDE..i * STRIDE + 3].copy_from_slice(&positions[i * 3..i * 3 + 3]); s[i * STRIDE + 3] = 1.0 }
    s
}

/// Advance every point `sig.len()` steps from step `from`. `dt` and `damp` are the f32 values the GPU gets.
/// `rest`: the rest positions (x, y, z per point; the mesh's vertices).
pub fn run(e: &Expr, state: &mut [f32], rest: &[f32], dt: f32, damp: f32, from: u32, sig: &[[f32; 4]]) {
    for (i, pt) in state.chunks_exact_mut(STRIDE).enumerate() {
        let (mut p, mut v) = ([pt[0], pt[1], pt[2]], [pt[4], pt[5], pt[6]]);
        let r = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
        for (k, s) in sig.iter().enumerate() {
            let t = (from + k as u32) as f32 * dt;
            let a = e.eval(&Inputs { p, n: v, t, s: *s, r }).as_v3();
            for c in 0..3 { v[c] = (v[c] + a[c] * dt) * damp; p[c] += v[c] * dt }
        }
        pt[0..3].copy_from_slice(&p); pt[4..7].copy_from_slice(&v);
    }
}

/// The compute shader: `@compute fn motion` over `st` (2 vec4f per point) with the signal values per step
/// in `sig` and `mu = { dt, damp, n, start, steps }`.
pub fn wgsl(e: &Expr) -> String {
    format!(r#"{}{}struct M {{ dt: f32, damp: f32, n: u32, start: u32, steps: u32 }}
@group(0) @binding(0) var<uniform> mu: M;
@group(0) @binding(1) var<storage, read_write> st: array<vec4f>;
@group(0) @binding(2) var<storage, read> sig: array<vec4f>;
@group(0) @binding(3) var<storage, read> rest: array<f32>;
@compute @workgroup_size(64) fn motion(@builtin(global_invocation_id) id: vec3u) {{
  let i = id.x;
  if (i >= mu.n) {{ return; }}
  var p = st[2u * i].xyz;
  var v = st[2u * i + 1u].xyz;
  let r = vec3f(rest[3u * i], rest[3u * i + 1u], rest[3u * i + 2u]);
  for (var k = 0u; k < mu.steps; k++) {{
    let t = f32(mu.start + k) * mu.dt;
    let a = force(p, v, t, sig[k], r);
    v = (v + a * mu.dt) * mu.damp;
    p = p + v * mu.dt;
  }}
  st[2u * i] = vec4f(p, 1.0);
  st[2u * i + 1u] = vec4f(v, 0.0);
}}
"#, noise_wgsl_if(e), wgsl_fn_sig(e, "force", true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile_motion;

    #[test]
    fn names_and_types() {
        assert!(compile_motion("-p * 4 - v * 0.5").is_ok());
        assert!(compile_motion("p + n").unwrap_err().message.contains("p, v, r, t"));
        assert!(compile_motion("length(v)").unwrap_err().message.contains("needed"));
        assert!(crate::compile("p + r", crate::Ty::V3).is_err(), "r is a motion's name only");
    }

    #[test]
    fn rest_pulls_back_to_the_form() {
        // a kick pushes every point outward, a spring toward its rest position brings the form back
        let e = compile_motion("(r - p) * 40 + normalize(r) * s1 * 30").unwrap();
        let x0 = [1.0, 0.0, 0.0, 0.0, 2.0, 0.0];
        let mut a = start(&x0);
        let mut sig = vec![[0f32; 4]; 240]; for s in sig.iter_mut().take(6) { s[0] = 1.0 }
        run(&e, &mut a, &x0, 1.0 / 60.0, (-3.0f32 / 60.0).exp(), 0, &sig[..10]);
        assert!(a[0] > 1.05, "pushed out: {}", a[0]);
        run(&e, &mut a, &x0, 1.0 / 60.0, (-3.0f32 / 60.0).exp(), 10, &sig[10..]);
        assert!((a[0] - 1.0).abs() < 0.01 && (a[9] - 2.0).abs() < 0.01, "back at rest: {} {}", a[0], a[9]);
    }

    #[test]
    fn spring_matches_its_closed_form_and_pieces_equal_one_run() {
        // a = -ω² p (no damping): x(t) ≈ x0 cos(ωt) for small dt
        let e = compile_motion("-p * 4").unwrap();
        let x0 = [1.0, 0.0, 0.0, 0.0, 0.5, 0.0];
        let mut a = start(&x0);
        let dt = 1.0f32 / 600.0;
        let sig = vec![[0f32; 4]; 600];
        run(&e, &mut a, &x0, dt, 1.0, 0, &sig);
        assert!((a[0] - (2.0f32).cos()).abs() < 2e-3, "{} vs {}", a[0], (2.0f32).cos());
        assert!((a[8 + 1] - 0.5 * (2.0f32).cos()).abs() < 2e-3);
        // the same steps in three pieces: bit for bit
        let mut b = start(&x0);
        run(&e, &mut b, &x0, dt, 1.0, 0, &sig[..100]); run(&e, &mut b, &x0, dt, 1.0, 100, &sig[100..350]); run(&e, &mut b, &x0, dt, 1.0, 350, &sig[350..]);
        assert_eq!(a, b);
    }

    #[test]
    fn signals_and_time_reach_the_force() {
        let e = compile_motion("vec3(s1, t, 0)").unwrap();
        let mut a = start(&[0.0, 0.0, 0.0]);
        run(&e, &mut a, &[0.0, 0.0, 0.0], 0.5, 1.0, 2, &[[2.0, 0.0, 0.0, 0.0]]);
        // t = 2 * 0.5 = 1; v = (0 + (2, 1, 0) * 0.5) = (1, 0.5, 0); p = v * 0.5
        assert_eq!(&a[0..3], &[0.5, 0.25, 0.0]); assert_eq!(&a[4..7], &[1.0, 0.5, 0.0]);
    }
}
