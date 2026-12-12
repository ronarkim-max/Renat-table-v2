//! Rigid bodies for a view's motion (mesh_view ≥ 0.1.20, `bodies: pieces`): the same force expression and the
//! same solid as the point motion (renat-ir motion.rs), but each connected piece of the form moves as one solid
//! body — it turns, rests, stacks and strikes the other pieces — computed by Rapier (rapier3d, Apache-2.0) in its
//! cross-platform deterministic build (`enhanced-determinism`), so a run gives the same bits on every machine.
//!
//! Nothing here is a second motion system: the force is the motion's own expression of p, v, t, s, r, read at
//! sample points of each piece and applied there (so a field that differs across a piece turns it); the solid is
//! the motion's own signed distance field, made into a still triangle surface; the answers are the motion's own
//! (new contacts per step, their speed into each other, the centre of the points), so the sound wiring of a
//! point motion works unchanged; and the state the view draws is the motion's (8 floats per point).

use rapier3d::prelude::*;
use renat_ir::{Expr, Inputs};
use std::collections::BTreeSet;

/// at most this many pieces (each piece a body; a form of more pieces is refused, not cut short)
pub const BODIES_MAX: usize = 512;
/// points of each piece at which the force is read (spread evenly over its vertices)
const SAMPLES: usize = 64;

/// A run of rigid pieces from rest (step 0), stepped forward with the signals per step.
pub struct Rigid {
    bodies: RigidBodySet,
    colliders: ColliderSet,
    pipeline: PhysicsPipeline,
    islands: IslandManager,
    broad: DefaultBroadPhase,
    narrow: NarrowPhase,
    ij: ImpulseJointSet,
    mj: MultibodyJointSet,
    soft: SoftBodySet,
    ccd: CCDSolver,
    params: IntegrationParameters,
    handles: Vec<RigidBodyHandle>,
    /// the piece of each vertex
    pub owner: Vec<u32>,
    /// each piece's origin at rest (the mean of its vertices): a vertex is at rotation · (rest − origin) + translation
    pub origin: Vec<[f32; 3]>,
    samples: Vec<Vec<u32>>,
    rest: Vec<f32>,
    touching: BTreeSet<(u32, u32)>,
    /// the next step
    pub at: u32,
    dt: f32,
}

/// The pieces of a form: vertices joined by faces (union-find; each piece numbered by its first vertex).
pub fn pieces(n: usize, faces: &[u32]) -> (Vec<u32>, usize) {
    let mut up: Vec<u32> = (0..n as u32).collect();
    fn find(up: &mut [u32], mut i: u32) -> u32 { while up[i as usize] != i { up[i as usize] = up[up[i as usize] as usize]; i = up[i as usize] } i }
    for f in faces.chunks_exact(3) {
        if f.iter().any(|&x| x as usize >= n) { continue }
        let a = find(&mut up, f[0]);
        for &b in &f[1..] { let b = find(&mut up, b); if a != b { let (lo, hi) = (a.min(b), a.max(b)); up[hi as usize] = lo } }
    }
    let mut id = vec![u32::MAX; n];
    let mut owner = vec![0u32; n];
    let mut count = 0usize;
    for i in 0..n {
        let r = find(&mut up, i as u32) as usize;
        if id[r] == u32::MAX { id[r] = count as u32; count += 1 }
        owner[i] = id[r];
    }
    (owner, count)
}

impl Rigid {
    /// `rest`: x, y, z per vertex; `faces`: 3 indices per triangle (they decide the pieces); `solid`: the surface
    /// the pieces land on (still: read at t = 0 with s = `prev`); `bounce`, `friction` 0..1; `damping` per second.
    #[allow(clippy::too_many_arguments)]
    pub fn new(rest: &[f32], faces: &[u32], solid: Option<&Expr>, prev: [f32; 4], bounce: f32, friction: f32, damping: f32, dt: f32) -> Result<Rigid, String> {
        let n = rest.len() / 3;
        if n == 0 || rest.len() % 3 != 0 { return Err("positions: 3 numbers per point".into()) }
        if !(dt > 0.0 && dt.is_finite()) { return Err("dt must be > 0".into()) }
        let (owner, count) = pieces(n, faces);
        if count > BODIES_MAX { return Err(format!("pieces move as bodies up to {} pieces (this form has {})", BODIES_MAX, count)) }
        let mut members: Vec<Vec<u32>> = vec![Vec::new(); count];
        for (i, &b) in owner.iter().enumerate() { members[b as usize].push(i as u32) }
        let at = |i: u32| Vector::new(rest[3 * i as usize], rest[3 * i as usize + 1], rest[3 * i as usize + 2]);
        let (mut bodies, mut colliders) = (RigidBodySet::new(), ColliderSet::new());
        let (mut handles, mut origin, mut samples) = (Vec::with_capacity(count), Vec::with_capacity(count), Vec::with_capacity(count));
        let mut extent = 1.0f32;
        for (b, m) in members.iter().enumerate() {
            let mut o = [0f64; 3];
            for &i in m { for c in 0..3 { o[c] += rest[3 * i as usize + c] as f64 } }
            let o = o.map(|x| (x / m.len() as f64) as f32);
            let ov = Vector::new(o[0], o[1], o[2]);
            let local: Vec<Vector> = m.iter().map(|&i| at(i) - ov).collect();
            for p in &local { extent = extent.max((p + ov).abs().max_element()) }
            let h = bodies.insert(RigidBodyBuilder::dynamic().translation(ov).linear_damping(damping).angular_damping(damping).ccd_enabled(true).build());
            // the piece's convex hull; a flat or single-point piece: its box (at least 1 cm thick)
            let shape = ColliderBuilder::convex_hull(&local).filter(|_| local.len() >= 4).unwrap_or_else(|| {
                let (mut lo, mut hi) = (Vector::splat(f32::MAX), Vector::splat(f32::MIN));
                for p in &local { lo = lo.min(*p); hi = hi.max(*p) }
                let half = ((hi - lo) * 0.5).max(Vector::splat(0.005));
                ColliderBuilder::cuboid(half.x, half.y, half.z).translation((hi + lo) * 0.5)
            });
            colliders.insert_with_parent(shape.restitution(bounce).friction(friction).density(1.0).user_data(b as u128 + 1).build(), h, &mut bodies);
            let step = m.len().div_ceil(SAMPLES).max(1);
            samples.push(m.iter().step_by(step).copied().collect::<Vec<_>>());
            handles.push(h);
            origin.push(o);
        }
        if let Some(se) = solid {
            if se.uses_time { return Err("a solid that bodies land on stays still: it must not read t".into()) }
            // the solid's surface inside a cube around the form (2.5 times its reach, 2..20 m half), 48 cells a side
            let half = (extent * 2.5).clamp(2.0, 20.0);
            let (v, f) = renat_ir::polygon::polygonize_with(se, half, 48, prev);
            if !f.is_empty() {
                let verts: Vec<Vector> = v.chunks_exact(3).map(|c| Vector::new(c[0], c[1], c[2])).collect();
                let tris: Vec<[u32; 3]> = f.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
                let floor = ColliderBuilder::trimesh(verts, tris).map_err(|e| format!("solid: {e:?}"))?;
                colliders.insert(floor.restitution(bounce).friction(friction).user_data(0).build());
            }
        }
        let params = IntegrationParameters { dt, ..Default::default() };
        Ok(Rigid { bodies, colliders, pipeline: PhysicsPipeline::new(), islands: IslandManager::new(), broad: DefaultBroadPhase::new(), narrow: NarrowPhase::new(),
            ij: ImpulseJointSet::new(), mj: MultibodyJointSet::new(), soft: SoftBodySet::new(), ccd: CCDSolver::new(), params, handles, owner, origin, samples,
            rest: rest.to_vec(), touching: BTreeSet::new(), at: 0, dt })
    }

    /// The number of pieces.
    pub fn count(&self) -> usize { self.handles.len() }

    /// The next `sig.len()` steps: per step the new contacts (pairs of pieces, or a piece and the solid, that
    /// were apart the step before), the sum of their speeds into each other, and the centre of the points.
    /// With `poses`, each step's pose of every piece is added (x, y, z, then the rotation as qx, qy, qz, qw).
    pub fn step(&mut self, force: &Expr, sig: &[[f32; 4]], mut poses: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>) {
        let (mut hits, mut impact, mut centre) = (vec![0u32; sig.len()], vec![0f32; sig.len()], vec![[0f32; 3]; sig.len()]);
        let gravity = Vector::ZERO; // the force is the expression's (as for the points)
        let n = self.rest.len() / 3;
        for (k, s) in sig.iter().enumerate() {
            let t = self.at as f32 * self.dt;
            // the force at each piece's sample points, applied there
            for (b, h) in self.handles.iter().enumerate() {
                let body = &mut self.bodies[*h];
                body.reset_forces(false);
                let (q, tr, mass) = (*body.rotation(), body.translation(), body.mass());
                let o = self.origin[b];
                let ov = Vector::new(o[0], o[1], o[2]);
                // the whole force at the centre of mass, and the turn it gives about the sample points' own centre
                // (a field the same everywhere turns nothing, whatever points were sampled)
                let w = mass / self.samples[b].len() as f32;
                let (mut total, mut turn, mut mid) = (Vector::ZERO, Vector::ZERO, Vector::ZERO);
                let mut got: Vec<(Vector, Vector)> = Vec::with_capacity(self.samples[b].len());
                for &i in &self.samples[b] {
                    let r = [self.rest[3 * i as usize], self.rest[3 * i as usize + 1], self.rest[3 * i as usize + 2]];
                    let p = q * (Vector::new(r[0], r[1], r[2]) - ov) + tr;
                    let v = body.velocity_at_point(p);
                    let a = force.eval(&Inputs { p: [p.x, p.y, p.z], n: [v.x, v.y, v.z], t, s: *s, r, l: [0.0; 3] }).as_v3();
                    let f = if a.iter().all(|x| x.is_finite()) { Vector::new(a[0], a[1], a[2]) * w } else { Vector::ZERO };
                    total += f; mid += p; got.push((p, f));
                }
                mid /= got.len().max(1) as f32;
                for (p, f) in &got { turn += (*p - mid).cross(*f) }
                body.add_force(total, true);
                body.add_torque(turn, true);
            }
            // each piece's motion before the step: the speed of a new contact is the one it came in with
            let before: Vec<(Vector, Vector, Vector)> = self.handles.iter().map(|h| { let b = &self.bodies[*h]; (b.linvel(), b.angvel(), b.center_of_mass()) }).collect();
            self.pipeline.step(gravity, &self.params, &mut self.islands, &mut self.broad, &mut self.narrow, &mut self.bodies, &mut self.colliders,
                &mut self.ij, &mut self.mj, &mut self.soft, &mut self.ccd, &(), &());
            let mut now = BTreeSet::new();
            for pair in self.narrow.contact_pairs() {
                if !pair.has_any_active_contact() { continue }
                let (c1, c2) = (&self.colliders[pair.collider1], &self.colliders[pair.collider2]);
                let (a, b) = (c1.user_data as u32, c2.user_data as u32);
                let key = (a.min(b), a.max(b));
                if !now.insert(key) || self.touching.contains(&key) { continue }
                hits[k] += 1;
                // the speed into each other at the deepest contact, from their motion before the step
                let vel = |u: u32, p: Vector| if u == 0 { Vector::ZERO } else { let (l, w, c) = before[u as usize - 1]; l + w.cross(p - c) };
                let mut sp = 0f32;
                for m in pair.manifolds() {
                    let nrm = m.data.normal;
                    for c in &m.points { let w = c1.position().transform_point(c.local_p1); sp = sp.max((vel(a, w) - vel(b, w)).dot(nrm)) }
                }
                impact[k] += sp.max(0.0);
            }
            self.touching = now;
            // the centre of the points; the poses
            let mut sum = [0f64; 3];
            if let Some(ps) = poses.as_deref_mut() {
                for h in &self.handles { let body = &self.bodies[*h]; let (q, tr) = (*body.rotation(), body.translation()); ps.extend_from_slice(&[tr.x, tr.y, tr.z, q.x, q.y, q.z, q.w]) }
            }
            for i in 0..n {
                let p = self.point(i);
                for c in 0..3 { sum[c] += p[c] as f64 }
            }
            centre[k] = sum.map(|x| (x / n.max(1) as f64) as f32);
            self.at += 1;
        }
        (hits, impact, centre)
    }

    /// Where vertex i is now.
    pub fn point(&self, i: usize) -> [f32; 3] {
        let b = self.owner[i] as usize;
        let body = &self.bodies[self.handles[b]];
        let o = self.origin[b];
        let p = *body.rotation() * (Vector::new(self.rest[3 * i], self.rest[3 * i + 1], self.rest[3 * i + 2]) - Vector::new(o[0], o[1], o[2])) + body.translation();
        [p.x, p.y, p.z]
    }

    /// The motion's state now (8 floats per point: position, 0, velocity, 0), as renat-ir motion gives it.
    pub fn state(&self) -> Vec<f32> {
        let n = self.rest.len() / 3;
        let mut out = vec![0f32; n * renat_ir::motion::STRIDE];
        for i in 0..n {
            let p = self.point(i);
            let v = self.bodies[self.handles[self.owner[i] as usize]].velocity_at_point(Vector::new(p[0], p[1], p[2]));
            out[i * 8..i * 8 + 3].copy_from_slice(&p);
            out[i * 8 + 4..i * 8 + 7].copy_from_slice(&[v.x, v.y, v.z]);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cube(c: [f32; 3], h: f32, v: &mut Vec<f32>, f: &mut Vec<u32>) {
        let b = (v.len() / 3) as u32;
        for k in 0..8 { v.extend_from_slice(&[c[0] + if k & 1 == 1 { h } else { -h }, c[1] + if k & 2 == 2 { h } else { -h }, c[2] + if k & 4 == 4 { h } else { -h }]) }
        for t in [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]] { f.extend(t.iter().map(|x| x + b)) }
    }
    const DIGEST: u64 = 0xcf37_7c97_561a_ccfb;
    fn run() -> (Vec<u32>, Vec<f32>, Vec<f32>) {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, 1.0], 0.2, &mut v, &mut f);
        cube([0.05, 0.0, 2.0], 0.2, &mut v, &mut f);
        let force = renat_ir::compile_motion("vec3(0, 0, -9.8)").unwrap();
        let solid = renat_ir::compile("p.z + 1", renat_ir::Ty::F).unwrap();
        let mut r = Rigid::new(&v, &f, Some(&solid), [0.0; 4], 0.3, 0.5, 0.1, 1.0 / 120.0).unwrap();
        assert_eq!(r.count(), 2);
        let mut poses = Vec::new();
        let (h, i, _) = r.step(&force, &vec![[0.0; 4]; 480], Some(&mut poses));
        (h, i, poses)
    }
    #[test]
    fn pieces_fall_land_and_stack_the_same_every_time() {
        let (h, i, p) = run();
        assert!(h.iter().sum::<u32>() >= 2, "the lower cube lands and the upper lands on it");
        assert!(i.iter().cloned().fold(0.0, f32::max) > 2.0, "they land with speed");
        // after 4 s both rest: the lower on the floor at z = -1 + 0.2, the upper on it
        let last = &p[p.len() - 14..];
        assert!((last[2] + 0.8).abs() < 0.02, "lower at rest on the floor: {}", last[2]);
        assert!((last[9] + 0.4).abs() < 0.05, "upper at rest on the lower: {}", last[9]);
        let (h2, i2, p2) = run();
        assert_eq!(h, h2);
        assert_eq!(i.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), i2.iter().map(|x| x.to_bits()).collect::<Vec<_>>());
        assert_eq!(p.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), p2.iter().map(|x| x.to_bits()).collect::<Vec<_>>());
        // the same bits on every machine (Rapier's enhanced determinism): the poses' digest as on Linux x86-64
        let mut d: u64 = 0xcbf29ce484222325;
        for x in p.iter().chain(i.iter()) { for b in x.to_bits().to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("rigid digest {d:016x}");
        assert_eq!(d, DIGEST, "poses differ from the Linux run");
    }
    #[test]
    fn a_force_that_differs_across_a_piece_turns_it() {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, 0.0], 0.3, &mut v, &mut f);
        // pushed +x above its middle and −x below: a turn about y, no travel
        let force = renat_ir::compile_motion("vec3(p.z * 4, 0, 0)").unwrap();
        let mut r = Rigid::new(&v, &f, None, [0.0; 4], 0.0, 0.5, 0.0, 1.0 / 60.0).unwrap();
        let mut poses = Vec::new();
        r.step(&force, &vec![[0.0; 4]; 30], Some(&mut poses));
        let q = &poses[poses.len() - 4..];
        assert!(q[1].abs() > 0.05, "turned about y: {q:?}");
        assert!(poses[poses.len() - 7].abs() < 0.05, "stayed in place");
    }
    #[test]
    fn pieces_are_the_connected_parts() {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0; 3], 0.1, &mut v, &mut f); cube([1.0, 0.0, 0.0], 0.1, &mut v, &mut f); cube([2.0, 0.0, 0.0], 0.1, &mut v, &mut f);
        let (o, n) = pieces(v.len() / 3, &f);
        assert_eq!(n, 3);
        assert_eq!(o[0], 0); assert_eq!(o[8], 1); assert_eq!(o[23], 2);
    }
}
