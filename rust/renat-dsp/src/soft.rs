//! Soft forms (mesh_view `bodies = soft`): the whole form as one Jolt Physics soft body (renat-jolt) — its vertices
//! joined by edge, shear and bend constraints, closed forms optionally inflated — moved by the work's own force
//! field per vertex (the motion expression, as for points and rigid pieces) and meeting the same solid (a still
//! plane as a half-space, a still curved solid as its surface). The answers are those of the other motions: new
//! contacts and their speed per step, the centre, and the state (8 floats per point) the view draws.
use renat_ir::{Expr, Inputs};
use renat_jolt::{Stuff, World};

/// More points than this and a step would not fit a frame on the CPU
pub const SOFT_MAX: usize = 6000;

pub struct Soft {
    w: World,
    k: usize,
    rest: Vec<f32>,
    pos: Vec<f32>,
    vel: Vec<f32>,
    held: Vec<bool>,
    dt: f32,
    substeps: u32,
    /// steps taken
    pub at: u64,
    /// the solid's surface as drawn (vertices, faces), when it is curved
    pub solid_mesh: Option<(Vec<f32>, Vec<u32>)>,
    /// a still plane the form lands on (n, d: n·p + d < 0 inside)
    pub plane: Option<[f32; 4]>,
}

impl Soft {
    /// `pin`: a number expression of p (the rest position); a vertex where it is > 0 is held where it is.
    #[allow(clippy::too_many_arguments)]
    pub fn new(rest: &[f32], faces: &[u32], solid: Option<&Expr>, pin: Option<&Expr>, prev: [f32; 4], bounce: f32, friction: f32, damping: f32, dt: f32, stuff: Stuff) -> Result<Soft, String> {
        let n = rest.len() / 3;
        if n == 0 || faces.is_empty() { return Err("a soft form needs a mesh with faces".into()) }
        if n > SOFT_MAX { return Err(format!("a soft form works on up to {SOFT_MAX} points (this one has {n}): a coarser mesh")) }
        let mut w = World::new();
        let mut extent = 1.0f32;
        for p in rest { extent = extent.max(p.abs()) }
        let (solid_mesh, plane) = add_solid(&mut w, solid, prev, extent, bounce, friction)?;
        let held: Vec<bool> = (0..n).map(|i| pin.is_some_and(|pe| {
            let p = [rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]];
            pe.eval(&Inputs { p, n: [0.0; 3], t: 0.0, s: prev, r: p, l: [0.0; 3] }).as_f() > 0.0
        })).collect();
        let inv: Vec<f32> = held.iter().map(|&h| if h { 0.0 } else { 1.0 }).collect();
        let k = w.soft(rest, faces, &inv, Stuff { damping, friction, restitution: bounce, ..stuff })?;
        Ok(Soft { w, k, rest: rest.to_vec(), pos: rest.to_vec(), vel: vec![0.0; rest.len()], held, dt, substeps: 1, at: 0, solid_mesh, plane })
    }

    /// Steps with s1..s4 per step. Per step: new contacts, the fastest coming in, the centre. With `frames`, every
    /// `every`-th step's positions (3 floats per point) are appended.
    pub fn step(&mut self, force: &Expr, sig: &[[f32; 4]], every: usize, mut frames: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>) {
        let n = self.rest.len() / 3;
        let (mut hits, mut impact, mut centre) = (Vec::with_capacity(sig.len()), Vec::with_capacity(sig.len()), Vec::with_capacity(sig.len()));
        let mut acc = vec![0f32; self.rest.len()];
        let (zl, mut fa) = (vec![[0f32; 3]; n], vec![[0f32; 3]; n]);
        for s in sig {
            let t = self.at as f32 * self.dt;
            // every particle at once (renat-ir eval_batch, V2-IMPL-66: the same bits as one by one)
            force.eval_batch(&renat_ir::Batch { p: crate::kernels::as3(&self.pos), n: crate::kernels::as3(&self.vel), r: crate::kernels::as3(&self.rest), l: &zl, t, s: *s }, &mut fa);
            for i in 0..n {
                if self.held[i] { continue }
                let (q, a) = (3 * i, fa[i]);
                if a.iter().all(|x| x.is_finite()) { acc[q..q + 3].copy_from_slice(&a) } else { acc[q..q + 3].fill(0.0) }
            }
            self.w.push(self.k, &acc, self.dt);
            let (h, im) = self.w.step(self.dt, self.substeps);
            self.w.read(self.k, &mut self.pos, &mut self.vel);
            self.at += 1;
            let mut c = [0f64; 3];
            for p in self.pos.chunks_exact(3) { c[0] += p[0] as f64; c[1] += p[1] as f64; c[2] += p[2] as f64 }
            centre.push([(c[0] / n as f64) as f32, (c[1] / n as f64) as f32, (c[2] / n as f64) as f32]);
            hits.push(h); impact.push(im);
            if let Some(fr) = frames.as_deref_mut() { if every > 0 && (self.at as usize) % every == 0 { fr.extend_from_slice(&self.pos) } }
        }
        (hits, impact, centre)
    }

    /// The state as the point motions keep it (8 floats per point: position, 1, velocity, 0)
    pub fn state(&self) -> Vec<f32> {
        let n = self.rest.len() / 3;
        let mut s = vec![0f32; n * renat_ir::motion::STRIDE];
        for i in 0..n { let o = i * renat_ir::motion::STRIDE; s[o..o + 3].copy_from_slice(&self.pos[3 * i..3 * i + 3]); s[o + 3] = 1.0; s[o + 4..o + 7].copy_from_slice(&self.vel[3 * i..3 * i + 3]) }
        s
    }
}


/// The root view's solid in a Jolt world (soft forms, worlds of soft things): a still plane as a half-space, a still
/// curved solid as its surface, a shape on a floor (min(shape, plane)) as both. Its drawn surface and floor plane.
#[allow(clippy::type_complexity)]
pub fn add_solid(w: &mut World, solid: Option<&Expr>, prev: [f32; 4], extent: f32, bounce: f32, friction: f32) -> Result<(Option<(Vec<f32>, Vec<u32>)>, Option<[f32; 4]>), String> {
        let (mut solid_mesh, mut plane) = (None, None);
        if let Some(se) = solid {
            if se.uses_time || !se.signals.is_empty() { return Err("a soft form lands on a still solid (a moving one is for points and rigid pieces)".into()) }
            // a shape on a floor (min(shape, plane)): the floor a half-space, drawn as the studio's floor, and only the
            // shape as a surface (drawn as a patch of the whole box, the floor read as a mat under the form)
            let split = renat_ir::min_parts(se).and_then(|(a, b)| {
                if let Some(p) = crate::rigid::plane_of_pub(&b, 0.0, prev) { Some((a, p)) } else { crate::rigid::plane_of_pub(&a, 0.0, prev).map(|p| (b, p)) }
            });
            let (shape, floor) = match &split { Some((a, p)) => (Some(a), Some(*p)), None => (if crate::rigid::plane_of_pub(se, 0.0, prev).is_some() { None } else { Some(se) }, crate::rigid::plane_of_pub(se, 0.0, prev)) };
            if let Some((nv, d)) = floor {
                w.plane(nv, d, friction.max(0.05) * 2.0, bounce)?;
                plane = Some([nv[0], nv[1], nv[2], d]);
            }
            if let Some(se) = shape {
                let half = (extent * 3.0).clamp(1.5, 30.0);
                let (v, f) = renat_ir::polygon::polygonize_with(se, half, 96, prev);
                if f.is_empty() { return Err("the solid has no surface near the form".into()) }
                w.mesh(&v, &f, friction.max(0.05) * 2.0, bounce)?;
                solid_mesh = Some(crate::rigid::drawn_solid(se, half, &v, prev));
            }
        }
        Ok((solid_mesh, plane))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cloth(n: usize, z: f32) -> (Vec<f32>, Vec<u32>) {
        let mut v = Vec::new(); let mut t = Vec::new();
        for j in 0..n { for i in 0..n { v.extend([i as f32 / (n - 1) as f32 - 0.5, j as f32 / (n - 1) as f32 - 0.5, z]) } }
        for j in 0..n - 1 { for i in 0..n - 1 { let a = (j * n + i) as u32; let (b, c, d) = (a + 1, a + n as u32, a + n as u32 + 1); t.extend([a, b, d, a, d, c]) } }
        (v, t)
    }
    const STUFF: Stuff = Stuff { compliance: 0.0, shear: 0.0, bend: 1e-3, pressure: 0.0, iterations: 8, damping: 0.1, friction: 0.4, restitution: 0.0 };

    #[test] fn a_cloth_held_along_one_edge_blows_in_the_works_wind_and_drapes_over_a_ball() {
        let (v, t) = cloth(14, 1.2);
        // held along y = 0.5 (the far edge); the wind a field of time; a still ball below
        let pin = renat_ir::compile("p.y - 0.49", renat_ir::Ty::F).unwrap();
        let force = renat_ir::compile_motion("vec3(0.0, 2.0 * sin(3.0 * t), -9.8)").unwrap();
        let ball = renat_ir::compile("length(p - vec3(0.0, 0.0, 0.3)) - 0.35", renat_ir::Ty::F).unwrap();
        let mut s = Soft::new(&v, &t, Some(&ball), Some(&pin), [0.0; 4], 0.0, 0.3, 0.1, 1.0 / 120.0, STUFF).unwrap();
        assert!(s.solid_mesh.is_some() && s.plane.is_none(), "a curved solid: its surface");
        let sig = vec![[0.0f32; 4]; 360];
        let mut frames = Vec::new();
        let (hits, _, centre) = s.step(&force, &sig, 4, Some(&mut frames));
        assert_eq!(frames.len(), 90 * v.len(), "every 4th step kept");
        let held_still = (0..14).all(|i| { let k = 13 * 14 + i; (s.pos[3 * k + 2] - 1.2).abs() < 1e-5 });
        assert!(held_still, "the held edge stays");
        assert!(hits.iter().sum::<u32>() > 0, "it meets the ball");
        assert!(centre.last().unwrap()[2] < 1.0, "it hangs down");
        let st = s.state();
        assert_eq!(st.len(), 14 * 14 * 8);
    }
}
