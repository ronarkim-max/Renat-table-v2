//! Motion: points that move under a force field written in the same expression language,
//! `a = force(p, v, t, s, r, l)` (`r`: where the point started, its rest position; `l`: the neighbour term,
//! (mean of the mesh neighbours − p) now minus the same at rest — zero while the surface keeps its local shape) (compile with [`crate::compile_motion`]). Each point is independent, so a stretch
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

use crate::{noise_wgsl_if, uses_neighbours, wgsl_fn_sig, Expr, Inputs};

/// State layout: 8 floats per point (p.xyz, 1, v.xyz, 0) — two vec4f on the GPU.
pub const STRIDE: usize = 8;

/// Initial state from positions (x, y, z per point): at rest.
pub fn start(positions: &[f32]) -> Vec<f32> {
    let n = positions.len() / 3;
    let mut s = vec![0f32; n * STRIDE];
    for i in 0..n { s[i * STRIDE..i * STRIDE + 3].copy_from_slice(&positions[i * 3..i * 3 + 3]); s[i * STRIDE + 3] = 1.0 }
    s
}

/// The mesh neighbours of each point (CSR: `off` has n + 1 entries, `nbr` the neighbours of point i in
/// `off[i]..off[i+1]`, ascending, each once), from triangles. The GPU kernel gets the same lists.
pub fn neighbours(n: usize, tris: &[u32]) -> (Vec<u32>, Vec<u32>) {
    let mut sets: Vec<Vec<u32>> = vec![vec![]; n];
    for t in tris.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            if a == b || a as usize >= n || b as usize >= n { continue }
            sets[a as usize].push(b); sets[b as usize].push(a);
        }
    }
    let (mut off, mut nbr) = (vec![0u32], vec![]);
    for mut s in sets { s.sort_unstable(); s.dedup(); nbr.extend_from_slice(&s); off.push(nbr.len() as u32) }
    (off, nbr)
}

/// Advance every point `sig.len()` steps from step `from`. `dt` and `damp` are the f32 values the GPU gets.
/// `rest`: the rest positions (x, y, z per point; the mesh's vertices). `nb`: the neighbour lists, needed
/// when the force uses `l` (each step then reads every point of the step before; without lists `l` = 0).
pub fn run(e: &Expr, state: &mut [f32], rest: &[f32], nb: Option<(&[u32], &[u32])>, dt: f32, damp: f32, from: u32, sig: &[[f32; 4]]) {
    if uses_neighbours(e) {
        if let Some((off, nbr)) = nb { return run_coupled(e, state, rest, off, nbr, dt, damp, from, sig) }
    }
    for (i, pt) in state.chunks_exact_mut(STRIDE).enumerate() {
        let (mut p, mut v) = ([pt[0], pt[1], pt[2]], [pt[4], pt[5], pt[6]]);
        let r = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
        for (k, s) in sig.iter().enumerate() {
            let t = (from + k as u32) as f32 * dt;
            let a = e.eval(&Inputs { p, n: v, t, s: *s, r, l: [0.0; 3] }).as_v3();
            for c in 0..3 { v[c] = (v[c] + a[c] * dt) * damp; p[c] += v[c] * dt }
        }
        pt[0..3].copy_from_slice(&p); pt[4..7].copy_from_slice(&v);
    }
}

/// Every point reads its neighbours' positions of the step before (Jacobi), as the GPU's one dispatch per step.
#[allow(clippy::too_many_arguments)]
fn run_coupled(e: &Expr, state: &mut [f32], rest: &[f32], off: &[u32], nbr: &[u32], dt: f32, damp: f32, from: u32, sig: &[[f32; 4]]) {
    let n = state.len() / STRIDE;
    let mut prev = state.to_vec();
    for (k, s) in sig.iter().enumerate() {
        let t = (from + k as u32) as f32 * dt;
        for i in 0..n {
            let p = [prev[i * STRIDE], prev[i * STRIDE + 1], prev[i * STRIDE + 2]];
            let mut v = [prev[i * STRIDE + 4], prev[i * STRIDE + 5], prev[i * STRIDE + 6]];
            let r = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
            let (a0, a1) = (off[i] as usize, off[i + 1] as usize);
            let mut l = [0f32; 3];
            if a1 > a0 {
                let (mut sp, mut sr) = ([0f32; 3], [0f32; 3]);
                for &q in &nbr[a0..a1] { let q = q as usize; for c in 0..3 { sp[c] += prev[q * STRIDE + c]; sr[c] += rest[q * 3 + c] } }
                let cnt = (a1 - a0) as f32;
                for c in 0..3 { l[c] = (sp[c] / cnt - p[c]) - (sr[c] / cnt - r[c]) }
            }
            let a = e.eval(&Inputs { p, n: v, t, s: *s, r, l }).as_v3();
            let mut p2 = p;
            for c in 0..3 { v[c] = (v[c] + a[c] * dt) * damp; p2[c] += v[c] * dt }
            state[i * STRIDE..i * STRIDE + 3].copy_from_slice(&p2); state[i * STRIDE + 3] = 1.0;
            state[i * STRIDE + 4..i * STRIDE + 7].copy_from_slice(&v); state[i * STRIDE + 7] = 0.0;
        }
        prev.copy_from_slice(state);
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
    let a = force(p, v, t, sig[k], r, vec3f(0.0));
    v = (v + a * mu.dt) * mu.damp;
    p = p + v * mu.dt;
  }}
  st[2u * i] = vec4f(p, 1.0);
  st[2u * i + 1u] = vec4f(v, 0.0);
}}
"#, noise_wgsl_if(e), wgsl_fn_sig(e, "force", true))
}

/// The kernel for a force that uses `l`: one step per dispatch, reading the state of the step before
/// (`src`) and writing the next (`dst`), the two buffers swapped between steps. `mu` (a dynamic offset per
/// step) = { dt, damp, n, step (absolute), k (index into `sig`) }; `off`/`nbr` the lists of [`neighbours`].
pub fn wgsl_coupled(e: &Expr) -> String {
    format!(r#"{}{}struct M {{ dt: f32, damp: f32, n: u32, step: u32, k: u32 }}
@group(0) @binding(0) var<uniform> mu: M;
@group(0) @binding(1) var<storage, read> src: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(3) var<storage, read> sig: array<vec4f>;
@group(0) @binding(4) var<storage, read> rest: array<f32>;
@group(0) @binding(5) var<storage, read> off: array<u32>;
@group(0) @binding(6) var<storage, read> nbr: array<u32>;
@compute @workgroup_size(64) fn motion_step(@builtin(global_invocation_id) id: vec3u) {{
  let i = id.x;
  if (i >= mu.n) {{ return; }}
  let p = src[2u * i].xyz;
  var v = src[2u * i + 1u].xyz;
  let r = vec3f(rest[3u * i], rest[3u * i + 1u], rest[3u * i + 2u]);
  var l = vec3f(0.0);
  let a0 = off[i]; let a1 = off[i + 1u];
  if (a1 > a0) {{
    var sp = vec3f(0.0); var sr = vec3f(0.0);
    for (var j = a0; j < a1; j++) {{ let q = nbr[j]; sp = sp + src[2u * q].xyz; sr = sr + vec3f(rest[3u * q], rest[3u * q + 1u], rest[3u * q + 2u]); }}
    let c = f32(a1 - a0);
    l = (sp / c - p) - (sr / c - r);
  }}
  let t = f32(mu.step) * mu.dt;
  let a = force(p, v, t, sig[mu.k], r, l);
  v = (v + a * mu.dt) * mu.damp;
  dst[2u * i] = vec4f(p + v * mu.dt, 1.0);
  dst[2u * i + 1u] = vec4f(v, 0.0);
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
        assert!(compile_motion("p + n").unwrap_err().message.contains("p, v, r, l, t"));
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
        run(&e, &mut a, &x0, None, 1.0 / 60.0, (-3.0f32 / 60.0).exp(), 0, &sig[..10]);
        assert!(a[0] > 1.05, "pushed out: {}", a[0]);
        run(&e, &mut a, &x0, None, 1.0 / 60.0, (-3.0f32 / 60.0).exp(), 10, &sig[10..]);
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
        run(&e, &mut a, &x0, None, dt, 1.0, 0, &sig);
        assert!((a[0] - (2.0f32).cos()).abs() < 2e-3, "{} vs {}", a[0], (2.0f32).cos());
        assert!((a[8 + 1] - 0.5 * (2.0f32).cos()).abs() < 2e-3);
        // the same steps in three pieces: bit for bit
        let mut b = start(&x0);
        run(&e, &mut b, &x0, None, dt, 1.0, 0, &sig[..100]); run(&e, &mut b, &x0, None, dt, 1.0, 100, &sig[100..350]); run(&e, &mut b, &x0, None, dt, 1.0, 350, &sig[350..]);
        assert_eq!(a, b);
    }

    #[test]
    fn signals_and_time_reach_the_force() {
        let e = compile_motion("vec3(s1, t, 0)").unwrap();
        let mut a = start(&[0.0, 0.0, 0.0]);
        run(&e, &mut a, &[0.0, 0.0, 0.0], None, 0.5, 1.0, 2, &[[2.0, 0.0, 0.0, 0.0]]);
        // t = 2 * 0.5 = 1; v = (0 + (2, 1, 0) * 0.5) = (1, 0.5, 0); p = v * 0.5
        assert_eq!(&a[0..3], &[0.5, 0.25, 0.0]); assert_eq!(&a[4..7], &[1.0, 0.5, 0.0]);
    }

    #[test]
    fn neighbours_keep_the_surface_together() {
        // a strip of 4 points (2 triangles); the first is kicked; l pulls its neighbours along
        let x0 = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0];
        let tris = [0u32, 1, 2, 1, 3, 2];
        let (off, nbr) = neighbours(4, &tris);
        assert_eq!(off, vec![0, 2, 5, 8, 10]); assert_eq!(nbr, vec![1, 2, 0, 2, 3, 0, 1, 3, 1, 2]);
        let e = compile_motion("l * 50 + vec3(0, 0, s1) * step(0.5, -p.x + 0.5) * step(0.5, -p.y + 0.5)").unwrap();
        let mut sig = vec![[0f32; 4]; 30]; for s in sig.iter_mut().take(5) { s[0] = 20.0 }
        let mut a = start(&x0);
        run(&e, &mut a, &x0, Some((&off, &nbr)), 1.0 / 60.0, 0.98, 0, &sig);
        assert!(a[2] > 0.05, "kicked point moved: {}", a[2]);
        assert!(a[8 + 2] > 0.01 && a[24 + 2] > 0.0, "neighbours pulled along: {} {}", a[8 + 2], a[24 + 2]);
        // without the lists l = 0: the others stay
        let mut b = start(&x0);
        run(&e, &mut b, &x0, None, 1.0 / 60.0, 0.98, 0, &sig);
        assert_eq!(b[8 + 2], 0.0);
        // pieces = one run (coupled)
        let mut c = start(&x0);
        run(&e, &mut c, &x0, Some((&off, &nbr)), 1.0 / 60.0, 0.98, 0, &sig[..11]); run(&e, &mut c, &x0, Some((&off, &nbr)), 1.0 / 60.0, 0.98, 11, &sig[11..]);
        assert_eq!(a, c);
    }
}
