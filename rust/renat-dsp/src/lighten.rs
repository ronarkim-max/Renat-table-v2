//! Meshes made lighter without a visible change (meshoptimizer, Arseny Kapoulkine, MIT; through meshopt-rs):
//! vertices at the same place made one (marching cubes repeats them per cell), then the surface simplified to within
//! `error` metres of itself, borders kept, and the vertices compacted in the order the faces first use them.
//! field_mesh ≥ 0.1.4 `simplify`: the form is made light where it is made, so the physics, the view and the film all
//! take the same lighter form.
use meshopt::{generate_position_remap_decoder, optimize_vertex_fetch, simplify_decoder, SimplifyOptions};

pub fn simplify_mesh(v: &[f32], f: &[u32], error: f32) -> (Vec<f32>, Vec<u32>) {
    if f.is_empty() || !(error > 0.0) { return (v.to_vec(), f.to_vec()) }
    let pts: Vec<[f32; 3]> = v.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
    let weld = generate_position_remap_decoder(&pts);
    let idx: Vec<u32> = f.iter().map(|&i| weld[i as usize]).collect();
    let mut out = simplify_decoder(&idx, &pts, 0, error, SimplifyOptions::LockBorder | SimplifyOptions::ErrorAbsolute, None);
    let compact = optimize_vertex_fetch(&mut out, &pts);
    let used = out.iter().map(|&i| i as usize + 1).max().unwrap_or(0);
    (compact[..used].iter().flatten().copied().collect(), out)
}

#[cfg(test)]
mod tests {
    #[test] fn a_marching_cubes_sphere_gets_lighter_and_stays_a_sphere() {
        let e = renat_ir::compile("length(p) - 0.5", renat_ir::Ty::F).unwrap();
        let (v, f) = renat_ir::polygon::polygonize_at(&e, 0.7, 96, [0.0; 4], 0.0);
        let (lv, lf) = super::simplify_mesh(&v, &f, 0.001);
        assert!(lf.len() * 8 < f.len(), "much lighter: {} → {} triangles", f.len() / 3, lf.len() / 3);
        for p in lv.chunks_exact(3) { let r = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt(); assert!((r - 0.5).abs() < 0.006, "on the sphere: {r}") }
        assert!(lf.iter().all(|&i| (i as usize) < lv.len() / 3));
        // the same bits each time (and across platforms: pinned by the PC run)
        let (lv2, lf2) = super::simplify_mesh(&v, &f, 0.001);
        assert_eq!((lv.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), lf.clone()), (lv2.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), lf2));
        let h = lv.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, x| (h ^ x.to_bits() as u64).wrapping_mul(0x100_0000_01b3));
        assert_eq!((h, lv.len() / 3, lf.len() / 3), (0x125c_b60c_7e9f_de54, 2102, 4200), "LIGHT_DIGEST {h:#018x} (Linux GCC; Windows MSVC must match)");
    }
}
