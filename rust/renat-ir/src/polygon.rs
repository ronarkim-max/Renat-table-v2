//! Shape from a field: the surface where a number field written in the same language is zero
//! (`length(p) - 1` a ball, `max(abs(p.x), abs(p.y)) - 0.5` a column, any blend or noise of them), as a
//! triangle mesh. A form whose topology the expression decides — holes, parts that join or split — which a
//! fixed mesh moved vertex by vertex cannot give.
//!
//! Marching tetrahedra on a cube grid (each cell cut into six tetrahedra along its main diagonal: no case
//! tables, no ambiguous faces). Vertices on grid edges are shared between the triangles that meet there (one
//! per edge, by its two grid corners), so the mesh is connected: smooth normals and the motion's neighbour
//! term work on it. Faces wind outward (the field grows outward). The field is read at t = 0 with s = 0.

use crate::{Expr, Inputs};
use std::collections::HashMap;

/// The surface f(p) = 0 inside the cube [-half, half]³ sampled on res³ cells: (x, y, z per vertex, 3 indices per triangle).
pub fn polygonize(e: &Expr, half: f32, res: usize) -> (Vec<f32>, Vec<u32>) { polygonize_with(e, half, res, [0.0; 4]) }
/// [`polygonize`] with s1..s4 (the node's own values: sliders, so a person can morph the form and its topology).
pub fn polygonize_with(e: &Expr, half: f32, res: usize, s: [f32; 4]) -> (Vec<f32>, Vec<u32>) { polygonize_at(e, half, res, s, 0.0) }
/// [`polygonize_with`] at time t (a view drawing a field whose form changes over the piece).
pub fn polygonize_at(e: &Expr, half: f32, res: usize, s: [f32; 4], t: f32) -> (Vec<f32>, Vec<u32>) {
    let n = res + 1;
    let step = 2.0 * half / res as f32;
    let pos = |i: usize, j: usize, k: usize| [-half + i as f32 * step, -half + j as f32 * step, -half + k as f32 * step];
    let id = |i: usize, j: usize, k: usize| (i * n + j) * n + k;
    // which cells can hold the surface: boxes of cells whose interval bound (interval.rs) keeps one sign are
    // skipped whole, split in eight otherwise, down to 4 cells a side (Fidget's pruning). A skipped cell has
    // corners of one sign and makes no triangles, so the mesh is the same as evaluating everywhere.
    let mut active = vec![false; res * res * res];
    let mut stack = vec![([0usize; 3], [res; 3])];
    while let Some((a, b)) = stack.pop() {
        let (lo, hi) = (pos(a[0], a[1], a[2]), pos(b[0], b[1], b[2]));
        let (l, h) = e.bound(&crate::interval::Box3 { lo, hi, t, s });
        if l > 0.0 || h < 0.0 { continue }
        if (0..3).all(|c| b[c] - a[c] <= 4) {
            for i in a[0]..b[0] { for j in a[1]..b[1] { for k in a[2]..b[2] { active[(i * res + j) * res + k] = true } } }
            continue
        }
        let m = [0, 1, 2].map(|c| if b[c] - a[c] > 4 { (a[c] + b[c]) / 2 } else { b[c] });
        for q in 0..8 {
            let sel = |c: usize| (q >> c) & 1 == 1;
            let (mut na, mut nb) = (a, b);
            let mut empty = false;
            for c in 0..3 {
                if m[c] == b[c] { if sel(c) { empty = true } continue }
                if sel(c) { na[c] = m[c] } else { nb[c] = m[c] }
            }
            if !empty { stack.push((na, nb)) }
        }
    }
    // the field at the corners of the active cells only
    let mut val = vec![0f32; n * n * n];
    let mut have = vec![false; n * n * n];
    const C: [[usize; 3]; 8] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    for i in 0..res { for j in 0..res { for k in 0..res {
        if !active[(i * res + j) * res + k] { continue }
        for c in C {
            let g = id(i + c[0], j + c[1], k + c[2]);
            if !have[g] { val[g] = e.eval(&Inputs { p: pos(i + c[0], j + c[1], k + c[2]), n: [0.0; 3], t, s, r: [0.0; 3], l: [0.0; 3] }).as_f(); have[g] = true }
        }
    } } }
    let (mut verts, mut faces) = (Vec::new(), Vec::new());
    let mut on_edge: HashMap<(usize, usize), u32> = HashMap::new();
    let mut cut = |a: usize, b: usize, pa: [f32; 3], pb: [f32; 3], va: f32, vb: f32, verts: &mut Vec<f32>| -> u32 {
        let key = if a < b { (a, b) } else { (b, a) };
        *on_edge.entry(key).or_insert_with(|| {
            let u = va / (va - vb);
            for c in 0..3 { verts.push(pa[c] + (pb[c] - pa[c]) * u) }
            (verts.len() / 3 - 1) as u32
        })
    };
    const T: [[usize; 4]; 6] = [[0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6]];
    for i in 0..res { for j in 0..res { for k in 0..res {
        if !active[(i * res + j) * res + k] { continue }
        let g: [usize; 8] = C.map(|c| id(i + c[0], j + c[1], k + c[2]));
        let p: [[f32; 3]; 8] = C.map(|c| pos(i + c[0], j + c[1], k + c[2]));
        for t in T {
            let (mut ins, mut outs) = ([0usize; 4], [0usize; 4]);
            let (mut ni, mut no) = (0, 0);
            for q in t { if val[g[q]] < 0.0 { ins[ni] = q; ni += 1 } else if val[g[q]] >= 0.0 { outs[no] = q; no += 1 } }
            if ni == 0 || no == 0 { continue }
            let det = |a: usize, b: usize, c: usize, d: usize| {
                let (u, v, w) = ([p[b][0] - p[a][0], p[b][1] - p[a][1], p[b][2] - p[a][2]], [p[c][0] - p[a][0], p[c][1] - p[a][1], p[c][2] - p[a][2]], [p[d][0] - p[a][0], p[d][1] - p[a][1], p[d][2] - p[a][2]]);
                u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])
            };
            let mut e = |a: usize, b: usize| cut(g[a], g[b], p[a], p[b], val[g[a]], val[g[b]], &mut verts);
            match ni {
                1 => {
                    let (a, mut b, mut c, d) = (ins[0], outs[0], outs[1], outs[2]);
                    if det(a, b, c, d) < 0.0 { std::mem::swap(&mut b, &mut c) }
                    let (x, y, z) = (e(a, b), e(a, c), e(a, d)); faces.extend([x, y, z]);
                }
                3 => {
                    let (o, mut b, mut c, d) = (outs[0], ins[0], ins[1], ins[2]);
                    if det(o, b, c, d) < 0.0 { std::mem::swap(&mut b, &mut c) }
                    let (x, y, z) = (e(o, b), e(o, c), e(o, d)); faces.extend([x, z, y]);
                }
                _ => {
                    let (a, b, mut c, mut d) = (ins[0], ins[1], outs[0], outs[1]);
                    if det(a, b, c, d) < 0.0 { std::mem::swap(&mut c, &mut d) }
                    let (ac, ad, bc, bd) = (e(a, c), e(a, d), e(b, c), e(b, d));
                    faces.extend([ac, ad, bd, ac, bd, bc]);
                }
            }
        }
    } } }
    (verts, faces)
}

/// Each vertex moved onto the surface itself (two Newton steps along the field's gradient, measured `h` each way;
/// no step longer than `h`): a surface sampled on a grid and cut linearly lies off a curved or sharp surface by up
/// to a cell's size, which shows as rings and fluting where light grazes. For drawing.
pub fn refine(e: &Expr, verts: &mut [f32], s: [f32; 4], t: f32, h: f32) {
    let f = |p: [f32; 3]| e.eval(&Inputs { p, n: [0.0; 3], t, s, r: p, l: [0.0; 3] }).as_f();
    for v in verts.chunks_exact_mut(3) {
        let mut p = [v[0], v[1], v[2]];
        for _ in 0..2 {
            let d = f(p);
            if !d.is_finite() { break }
            let g = [0, 1, 2].map(|c| { let (mut a, mut b) = (p, p); a[c] += h * 0.25; b[c] -= h * 0.25; (f(a) - f(b)) / (h * 0.5) });
            let g2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
            if !(g2 > 1e-12) || !g2.is_finite() { break }
            let k = d / g2;
            let step = [g[0] * k, g[1] * k, g[2] * k];
            let len = (step[0] * step[0] + step[1] * step[1] + step[2] * step[2]).sqrt();
            let sc = if len > h { h / len } else { 1.0 };
            for c in 0..3 { p[c] -= step[c] * sc }
        }
        v.copy_from_slice(&p);
    }
}

#[cfg(test)]
pub(crate) fn polygonize_dense(e: &Expr, half: f32, res: usize, s: [f32; 4], t: f32) -> (Vec<f32>, Vec<u32>) {
    let n = res + 1;
    let step = 2.0 * half / res as f32;
    let pos = |i: usize, j: usize, k: usize| [-half + i as f32 * step, -half + j as f32 * step, -half + k as f32 * step];
    let mut val = vec![0f32; n * n * n];
    let id = |i: usize, j: usize, k: usize| (i * n + j) * n + k;
    for i in 0..n { for j in 0..n { for k in 0..n {
        val[id(i, j, k)] = e.eval(&Inputs { p: pos(i, j, k), n: [0.0; 3], t, s, r: [0.0; 3], l: [0.0; 3] }).as_f();
    } } }
    let (mut verts, mut faces) = (Vec::new(), Vec::new());
    let mut on_edge: HashMap<(usize, usize), u32> = HashMap::new();
    // the point where the field crosses zero on the grid edge a–b (shared)
    let mut cut = |a: usize, b: usize, pa: [f32; 3], pb: [f32; 3], va: f32, vb: f32, verts: &mut Vec<f32>| -> u32 {
        let key = if a < b { (a, b) } else { (b, a) };
        *on_edge.entry(key).or_insert_with(|| {
            let u = va / (va - vb);
            for c in 0..3 { verts.push(pa[c] + (pb[c] - pa[c]) * u) }
            (verts.len() / 3 - 1) as u32
        })
    };
    // the six tetrahedra of a cube around its diagonal 0–6 (corners: bit 0 = x, bit 1 = y, bit 2 = z)
    const C: [[usize; 3]; 8] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    const T: [[usize; 4]; 6] = [[0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6]];
    for i in 0..res { for j in 0..res { for k in 0..res {
        let g: Vec<usize> = C.iter().map(|c| id(i + c[0], j + c[1], k + c[2])).collect();
        let p: Vec<[f32; 3]> = C.iter().map(|c| pos(i + c[0], j + c[1], k + c[2])).collect();
        for t in T {
            let ins: Vec<usize> = t.iter().copied().filter(|&q| val[g[q]] < 0.0).collect();
            let outs: Vec<usize> = t.iter().copied().filter(|&q| val[g[q]] >= 0.0).collect();
            if ins.is_empty() || outs.is_empty() { continue }
            // orientation from the tetrahedron itself (exact grid corners), not from tiny triangles' normals:
            // with (a, b, c, d) positively oriented, the triangles below face away from the inside corners
            let det = |a: usize, b: usize, c: usize, d: usize| {
                let (u, v, w) = ([p[b][0] - p[a][0], p[b][1] - p[a][1], p[b][2] - p[a][2]], [p[c][0] - p[a][0], p[c][1] - p[a][1], p[c][2] - p[a][2]], [p[d][0] - p[a][0], p[d][1] - p[a][1], p[d][2] - p[a][2]]);
                u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])
            };
            let mut e = |a: usize, b: usize| cut(g[a], g[b], p[a], p[b], val[g[a]], val[g[b]], &mut verts);
            match ins.len() {
                1 => {
                    let (a, mut b, mut c, d) = (ins[0], outs[0], outs[1], outs[2]);
                    if det(a, b, c, d) < 0.0 { std::mem::swap(&mut b, &mut c) }
                    let (x, y, z) = (e(a, b), e(a, c), e(a, d)); faces.extend([x, y, z]);
                }
                3 => {
                    let (o, mut b, mut c, d) = (outs[0], ins[0], ins[1], ins[2]);
                    if det(o, b, c, d) < 0.0 { std::mem::swap(&mut b, &mut c) }
                    let (x, y, z) = (e(o, b), e(o, c), e(o, d)); faces.extend([x, z, y]);
                }
                _ => {
                    let (a, b, mut c, mut d) = (ins[0], ins[1], outs[0], outs[1]);
                    if det(a, b, c, d) < 0.0 { std::mem::swap(&mut c, &mut d) }
                    let (ac, ad, bc, bd) = (e(a, c), e(a, d), e(b, c), e(b, d));
                    faces.extend([ac, ad, bd, ac, bd, bc]);
                }
            }
        }
    } } }
    (verts, faces)
}

#[cfg(test)]
mod refine_tests {
    #[test]
    fn refined_vertices_lie_on_the_surface() {
        let e = crate::compile("length(p) - 1", crate::Ty::F).unwrap();
        let (mut v, _) = super::polygonize(&e, 1.5, 12);
        let off = |v: &[f32]| v.chunks_exact(3).map(|p| ((p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() - 1.0).abs()).fold(0f32, f32::max);
        let before = off(&v);
        super::refine(&e, &mut v, [0.0; 4], 0.0, 3.0 / 12.0);
        assert!(before > 1e-3 && off(&v) < 1e-4, "on the ball: {before} -> {}", off(&v));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{compile, Ty};

    #[test]
    fn a_ball_is_closed_round_and_faces_out() {
        let e = compile("length(p) - 1", Ty::F).unwrap();
        let (v, f) = polygonize(&e, 1.5, 24);
        assert!(f.len() / 3 > 1000);
        // every vertex on the sphere (within a grid cell's linear error)
        for x in v.chunks(3) { let r = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt(); assert!((r - 1.0).abs() < 0.02, "radius {r}") }
        // closed: every edge is used by exactly two triangles, once each way (a consistent outward winding)
        let mut edges: HashMap<(u32, u32), i32> = HashMap::new();
        for t in f.chunks(3) { for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] { *edges.entry((a, b)).or_default() += 1 } }
        for (&(a, b), &k) in &edges { assert_eq!(k, 1, "edge {a}-{b} twice the same way"); assert_eq!(edges.get(&(b, a)), Some(&1), "edge {a}-{b} has no partner") }
        // outward: the signed volume is the ball's (4/3 π)
        let mut vol = 0f64;
        for t in f.chunks(3) { let p = |i: u32| [v[i as usize * 3] as f64, v[i as usize * 3 + 1] as f64, v[i as usize * 3 + 2] as f64]; let (a, b, c) = (p(t[0]), p(t[1]), p(t[2])); vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0 }
        assert!((vol - 4.0 / 3.0 * std::f64::consts::PI).abs() < 0.05, "volume {vol}");
    }

    #[test]
    fn pruning_gives_exactly_the_dense_mesh() {
        for src in ["length(p) - 1", "length(p) - 1.0 + 0.1 * sin(p.x * 6.0) * sin(p.y * 6.0)", "p.z - noise(p * 3.0) * 0.4", "max(abs(p.x), max(abs(p.y), abs(p.z))) - 0.8",
            "min(length(p - vec3(1, 0, 0)) - 0.6, length(p + vec3(1, 0, 0)) - 0.6)", "length(vec3(length(vec3(p.x, p.y, 0)) - 1, p.z, 0)) - 0.35", "fract(p.x * 2) - 0.5 + p.y * 0.1", "sqrt(p.x) - 0.5", "1.0", "-1.0"] {
            let e = compile(src, Ty::F).unwrap();
            for res in [7usize, 24, 48] {
                let (a, b) = (polygonize_at(&e, 1.5, res, [0.2, 0.0, 0.0, 0.0], 0.3), polygonize_dense(&e, 1.5, res, [0.2, 0.0, 0.0, 0.0], 0.3));
                assert_eq!(a.1, b.1, "{src} res {res}: faces");
                assert_eq!(a.0.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), b.0.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), "{src} res {res}: vertices");
            }
        }
    }

    #[test]
    fn topology_follows_the_field() {
        // two balls apart = two pieces; moved together = one (Euler characteristic of closed surfaces: 2 per sphere)
        let euler = |src: &str| { let (v, f) = polygonize(&compile(src, Ty::F).unwrap(), 2.0, 32); let mut es = std::collections::HashSet::new(); for t in f.chunks(3) { for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] { es.insert((a.min(b), a.max(b))); } } v.len() as i64 / 3 - es.len() as i64 + f.len() as i64 / 3 };
        assert_eq!(euler("min(length(p - vec3(1, 0, 0)) - 0.6, length(p + vec3(1, 0, 0)) - 0.6)"), 4, "two spheres");
        assert_eq!(euler("min(length(p - vec3(0.3, 0, 0)) - 0.6, length(p + vec3(0.3, 0, 0)) - 0.6)"), 2, "joined: one");
        // a torus: one hole, Euler 0
        assert_eq!(euler("length(vec3(length(vec3(p.x, p.y, 0)) - 1, p.z, 0)) - 0.35"), 0, "a torus");
    }
}

#[cfg(test)]
mod speed {
    #[test]
    #[ignore]
    fn where_the_time_goes() {
        let e = crate::compile("length(p) - 1.0 + 0.1 * sin(p.x * 6.0) * sin(p.y * 6.0)", crate::Ty::F).unwrap();
        for res in [64usize, 128] {
            let n = res + 1; let step = 3.0 / res as f32;
            let t0 = std::time::Instant::now();
            let mut acc = 0f32;
            for i in 0..n { for j in 0..n { for k in 0..n {
                acc += e.eval(&crate::Inputs { p: [-1.5 + i as f32 * step, -1.5 + j as f32 * step, -1.5 + k as f32 * step], n: [0.0; 3], t: 0.0, s: [0.0; 4], r: [0.0; 3], l: [0.0; 3] }).as_f();
            } } }
            let ev = t0.elapsed().as_secs_f64() * 1e3;
            let t1 = std::time::Instant::now();
            let (v, _) = super::polygonize_dense(&e, 1.5, res, [0.0; 4], 0.0);
            let dense = t1.elapsed().as_secs_f64() * 1e3;
            let t2 = std::time::Instant::now();
            let (w, _) = super::polygonize(&e, 1.5, res);
            let pruned = t2.elapsed().as_secs_f64() * 1e3;
            assert_eq!(v.len(), w.len());
            println!("res {res}: eval everywhere {ev:.1} ms; dense {dense:.1} ms; pruned {pruned:.1} ms; verts {} ({acc})", v.len() / 3);
        }
    }
}
