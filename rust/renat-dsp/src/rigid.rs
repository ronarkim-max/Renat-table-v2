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
/// a piece's smallest moment of inertia is at least this share of its largest
const INERTIA_RATIO: f32 = 0.1;
/// the slowest meeting (m/s) that counts as a strike
const MIN_STRIKE: f32 = 0.05;

/// How touching pieces are joined (mesh_view ≥ 0.1.21 `joints`): not at all, by balls (they turn about the
/// point), or welded (one solid of several pieces; it can still strike others).
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum JointKind { #[default] None, Ball, Weld }
/// Joints and how close (m, at rest) two pieces, or a piece and the solid, must come to be joined.
#[derive(Clone, Copy, Default, Debug)]
pub struct Joints { pub kind: JointKind, pub reach: f32 }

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
    rest: Vec<f32>,
    touching: BTreeSet<(u32, u32)>,
    /// a moving solid: its kinematic body, its normal at the start, its expression
    mover: Option<(RigidBodyHandle, Vector, Expr)>,
    /// the next step
    pub at: u32,
    dt: f32,
}

/// The plane a distance describes at time t with signals s, if it is one: (outward unit normal, offset), the plane
/// being n·p + offset = 0 (the distance changes evenly in p: read at the origin, one step along each axis and four
/// probes up to 4 m away).
fn plane_of(se: &Expr, t: f32, s: [f32; 4]) -> Option<(Vector, f32)> {
    let sd = |p: Vector| se.eval(&Inputs { p: [p.x, p.y, p.z], n: [0.0; 3], t, s, r: [p.x, p.y, p.z], l: [0.0; 3] }).as_f();
    let c0 = sd(Vector::ZERO);
    let g = Vector::new(sd(Vector::X) - c0, sd(Vector::Y) - c0, sd(Vector::Z) - c0);
    let probes = [Vector::new(2.3, -1.7, 0.9), Vector::new(-3.1, 2.2, -2.6), Vector::new(0.4, 3.3, 2.8), Vector::new(-1.2, -2.9, 3.4)];
    let even = g.length() > 1e-6 && c0.is_finite() && probes.iter().all(|p| (sd(*p) - (c0 + g.dot(*p))).abs() <= 1e-4 * (1.0 + p.length()));
    even.then(|| (g / g.length(), c0 / g.length()))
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
        Rigid::with_joints(rest, faces, solid, prev, bounce, friction, damping, dt, Joints::default())
    }
    /// [`Rigid::new`] with joints: pieces that come within `reach` of each other at rest are joined where they come
    /// closest, and a piece within `reach` of the solid is held there (a ball turns freely about the point; a weld holds).
    #[allow(clippy::too_many_arguments)]
    pub fn with_joints(rest: &[f32], faces: &[u32], solid: Option<&Expr>, prev: [f32; 4], bounce: f32, friction: f32, damping: f32, dt: f32, joints: Joints) -> Result<Rigid, String> {
        let n = rest.len() / 3;
        if n == 0 || rest.len() % 3 != 0 { return Err("positions: 3 numbers per point".into()) }
        if !(dt > 0.0 && dt.is_finite()) { return Err("dt must be > 0".into()) }
        let (owner, count) = pieces(n, faces);
        if count > BODIES_MAX { return Err(format!("pieces move as bodies up to {} pieces (this form has {})", BODIES_MAX, count)) }
        let mut members: Vec<Vec<u32>> = vec![Vec::new(); count];
        for (i, &b) in owner.iter().enumerate() { members[b as usize].push(i as u32) }
        let at = |i: u32| Vector::new(rest[3 * i as usize], rest[3 * i as usize + 1], rest[3 * i as usize + 2]);
        let (mut bodies, mut colliders) = (RigidBodySet::new(), ColliderSet::new());
        let (mut handles, mut origin) = (Vec::with_capacity(count), Vec::with_capacity(count));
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
            let mut col = shape.restitution(bounce).friction(friction).density(1.0).user_data(b as u128 + 1).build();
            // a slender piece turns about its length as if it were no more than ten times as slender: its smallest
            // moment of inertia is raised to a tenth of its largest (the usual guard for thin bodies; a tube a hundred
            // times thinner about its axis than across was spun up without end by the solver)
            let mp = col.mass_properties();
            let ip = mp.principal_inertia();
            let floor = ip.max_element() * INERTIA_RATIO;
            let raised = MassProperties::with_principal_inertia_frame(mp.local_com, mp.mass(), ip.max(Vector::splat(floor)), mp.principal_inertia_local_frame);
            col.set_density(0.0);
            bodies[h].set_additional_mass_properties(raised, false);
            colliders.insert_with_parent(col, h, &mut bodies);
            handles.push(h);
            origin.push(o);
        }
        // the solid. A still plane (a distance that changes evenly: "p.z + 1", "1 - p.z", any tilt) is a half-space
        // without edges, so a piece thrown far still lands; a moving solid (one that reads t or s1..s4) must be a plane
        // at every moment and is a half-space carried by a kinematic body (it pushes, lifts and tips what rests on it,
        // with its own speed); any other still solid is its surface inside a cube around the form (2.5 times its
        // reach, 2..20 m half), 48 cells a side
        let mut mover: Option<(RigidBodyHandle, Vector, Expr)> = None;
        let mut ground_body: Option<RigidBodyHandle> = None;
        let groups = InteractionGroups::new(Group::GROUP_1, Group::ALL, InteractionTestMode::And);
        if let Some(se) = solid {
            let moving = se.uses_time || !se.signals.is_empty();
            let here = plane_of(se, 0.0, prev);
            if moving {
                let checks = [(1.7, [0.3, -0.8, 1.1, 0.5]), (4.2, [1.0; 4]), (9.1, [-1.0, 0.5, 0.0, 2.0])];
                let Some((n0, d0)) = here.filter(|_| checks.iter().all(|(t, s)| plane_of(se, *t, *s).is_some())) else {
                    return Err("a moving solid that pieces land on must be a plane (its distance must change evenly in p)".into())
                };
                let kb = bodies.insert(RigidBodyBuilder::kinematic_position_based().translation(-n0 * d0).build());
                colliders.insert_with_parent(ColliderBuilder::new(SharedShape::halfspace(n0)).restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build(), kb, &mut bodies);
                mover = Some((kb, n0, se.clone()));
                ground_body = Some(kb);
            } else if let Some((n, d)) = here {
                colliders.insert(ColliderBuilder::new(SharedShape::halfspace(n)).translation(-n * d).restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build());
            } else {
                let half = (extent * 2.5).clamp(2.0, 20.0);
                let (v, f) = renat_ir::polygon::polygonize_with(se, half, 48, prev);
                if !f.is_empty() {
                    let verts: Vec<Vector> = v.chunks_exact(3).map(|c| Vector::new(c[0], c[1], c[2])).collect();
                    let tris: Vec<[u32; 3]> = f.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
                    let floor = ColliderBuilder::trimesh(verts, tris).map_err(|e| format!("solid: {e:?}"))?;
                    colliders.insert(floor.restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build());
                }
            }
        }
        let mut ij = ImpulseJointSet::new();
        if joints.kind != JointKind::None && joints.reach > 0.0 {
            let make = |a: Vector, b: Vector| -> GenericJoint {
                match joints.kind { JointKind::Weld => FixedJointBuilder::new().local_anchor1(a).local_anchor2(b).contacts_enabled(false).build().into(),
                    _ => SphericalJointBuilder::new().local_anchor1(a).local_anchor2(b).contacts_enabled(false).build().into() }
            };
            let ov = |b: usize| Vector::new(origin[b][0], origin[b][1], origin[b][2]);
            // the closest pair of vertices of each two pieces within reach (a grid of reach-sized cells; ties: lower indices)
            let cell = |i: usize| [0, 1, 2].map(|c| (rest[3 * i + c] / joints.reach).floor() as i64);
            let mut grid: std::collections::BTreeMap<[i64; 3], Vec<u32>> = std::collections::BTreeMap::new();
            for i in 0..n { grid.entry(cell(i)).or_default().push(i as u32) }
            let mut best: std::collections::BTreeMap<(u32, u32), (f32, u32, u32)> = std::collections::BTreeMap::new();
            for i in 0..n {
                let c = cell(i);
                for d in 0..27i64 {
                    let k = [c[0] + d % 3 - 1, c[1] + (d / 3) % 3 - 1, c[2] + d / 9 - 1];
                    let Some(js) = grid.get(&k) else { continue };
                    for &j in js {
                        let (bi, bj) = (owner[i], owner[j as usize]);
                        if bi >= bj { continue }
                        let dd = (at(i as u32) - at(j)).length();
                        if dd > joints.reach { continue }
                        let e = best.entry((bi, bj)).or_insert((f32::MAX, 0, 0));
                        if dd < e.0 { *e = (dd, i as u32, j) }
                    }
                }
            }
            for ((bi, bj), (_, i, j)) in &best {
                let mid = (at(*i) + at(*j)) * 0.5;
                ij.insert(handles[*bi as usize], handles[*bj as usize], make(mid - ov(*bi as usize), mid - ov(*bj as usize)), true);
            }
            // held by the solid: each piece that comes within reach of its surface, at the middle of the part of it
            // that comes nearest (vertices within a quarter of the reach of the nearest: a flat top is held at its
            // centre, not at a corner, so a tube hangs on its axis as on a string)
            if let Some(se) = solid {
                // held by a moving solid: carried by it; a still one: by the world
                let ground = ground_body.unwrap_or_else(|| bodies.insert(RigidBodyBuilder::fixed().build()));
                let g0 = bodies[ground].translation();
                let dist: Vec<f32> = (0..n).map(|i| { let p = at(i as u32); se.eval(&Inputs { p: [p.x, p.y, p.z], n: [0.0; 3], t: 0.0, s: prev, r: [p.x, p.y, p.z], l: [0.0; 3] }).as_f().abs() }).collect();
                let mut nearest = vec![f32::MAX; count];
                for i in 0..n { let b = owner[i] as usize; nearest[b] = nearest[b].min(dist[i]) }
                let mut sum = vec![(Vector::ZERO, 0u32); count];
                for i in 0..n { let b = owner[i] as usize; if nearest[b] <= joints.reach && dist[i] <= nearest[b] + 0.25 * joints.reach { sum[b].0 += at(i as u32); sum[b].1 += 1 } }
                for (b, (acc, k)) in sum.iter().enumerate() {
                    if *k == 0 { continue }
                    let p = *acc / *k as f32;
                    ij.insert(ground, handles[b], make(p - g0, p - ov(b)), true);
                    // a piece hung from the solid no longer touches it (a chime does not rub its ceiling)
                    let cs: Vec<ColliderHandle> = bodies[handles[b]].colliders().to_vec();
                    for c in cs { colliders[c].set_collision_groups(InteractionGroups::new(Group::GROUP_2, Group::ALL ^ Group::GROUP_1, InteractionTestMode::And)) }
                }
            }
        }
        let params = IntegrationParameters { dt, ..Default::default() };
        Ok(Rigid { bodies, colliders, pipeline: PhysicsPipeline::new(), islands: IslandManager::new(), broad: DefaultBroadPhase::new(), narrow: NarrowPhase::new(),
            ij, mj: MultibodyJointSet::new(), soft: SoftBodySet::new(), ccd: CCDSolver::new(), params, handles, owner, origin,
            rest: rest.to_vec(), touching: BTreeSet::new(), mover, at: 0, dt })
    }

    /// The number of pieces.
    pub fn count(&self) -> usize { self.handles.len() }

    /// The next `sig.len()` steps: per step the new contacts (pairs of pieces, or a piece and the solid, that
    /// were apart the step before), the sum of their speeds into each other, and the centre of the points.
    /// With `poses`, each step's pose of every piece is added (x, y, z, then the rotation as qx, qy, qz, qw).
    pub fn step(&mut self, force: &Expr, sig: &[[f32; 4]], poses: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>) {
        let (h, i, c, _) = self.step_struck(force, sig, poses);
        (h, i, c)
    }
    /// [`Rigid::step`] and, per step, the piece struck hardest by a new contact (−1: none): of two pieces that meet,
    /// the one that was moving slower before (the one hit); a piece landing on the solid is itself the one struck.
    pub fn step_struck(&mut self, force: &Expr, sig: &[[f32; 4]], mut poses: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>, Vec<i32>) {
        let (mut hits, mut impact, mut centre) = (vec![0u32; sig.len()], vec![0f32; sig.len()], vec![[0f32; 3]; sig.len()]);
        let mut struck = vec![-1i32; sig.len()];
        let mut hardest = vec![0f32; sig.len()];
        let gravity = Vector::ZERO; // the force is the expression's (as for the points)
        let n = self.rest.len() / 3;
        for (k, s) in sig.iter().enumerate() {
            let t = self.at as f32 * self.dt;
            // the force at each piece's sample points, applied there
            for (b, h) in self.handles.iter().enumerate() {
                let body = &mut self.bodies[*h];
                body.reset_forces(false);
                let (q, mass) = (*body.rotation(), body.mass());
                let o = self.origin[b];
                // the force over the piece, read at six points that carry its mass as the piece does: a pair on each of
                // its principal axes, ±√(3·m₂/m) from the centre of mass (m₂ the piece's second moment along that axis,
                // from its shape), a sixth of the mass each. They have the piece's mass, centre and spread, so a field
                // that changes evenly across the piece pushes and turns it exactly; a slender piece's points lie close
                // to its line, so it is not spun about its own length (a sampled surface spun thin tubes ever faster)
                let mp = body.mass_properties().local_mprops;
                let c = body.center_of_mass();
                let rc = Vector::new(o[0], o[1], o[2]) + mp.local_com;
                let ip = mp.principal_inertia();
                let half = (ip.x + ip.y + ip.z) * 0.5;
                let frame = q * mp.principal_inertia_local_frame;
                let mut pts = [Vector::ZERO; 6];
                for (k, (m2, axis)) in [(half - ip.x, Vector::X), (half - ip.y, Vector::Y), (half - ip.z, Vector::Z)].into_iter().enumerate() {
                    let d = frame * axis * (3.0 * m2.max(0.0) / mass.max(1e-12)).sqrt();
                    pts[2 * k] = d; pts[2 * k + 1] = -d;
                }
                for d in pts {
                    let p = c + d;
                    let (v, r) = (body.velocity_at_point(p), rc + q.inverse() * d);
                    let a = force.eval(&Inputs { p: [p.x, p.y, p.z], n: [v.x, v.y, v.z], t, s: *s, r: [r.x, r.y, r.z], l: [0.0; 3] }).as_v3();
                    if a.iter().all(|x| x.is_finite()) { body.add_force_at_point(Vector::new(a[0], a[1], a[2]) * (mass / 6.0), p, true) }
                }
            }
            // a moving solid where it is at the end of this step (its speed is the change)
            if let Some((kb, n0, se)) = &self.mover {
                if let Some((n, d)) = plane_of(se, (self.at + 1) as f32 * self.dt, *s) {
                    self.bodies[*kb].set_next_kinematic_position(Pose::from_parts(-n * d, Rotation::from_rotation_arc(*n0, n)));
                }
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
                // the speed into each other at the deepest contact, from their motion before the step
                let vel = |u: u32, p: Vector| if u == 0 { Vector::ZERO } else { let (l, w, c) = before[u as usize - 1]; l + w.cross(p - c) };
                let mut sp = 0f32;
                for m in pair.manifolds() {
                    let nrm = m.data.normal;
                    for c in &m.points { let w = c1.position().transform_point(c.local_p1); sp = sp.max((vel(a, w) - vel(b, w)).dot(nrm)) }
                }
                // pieces lying against each other touch and part from step to step: only a contact that comes with
                // some speed (5 cm/s) is a strike; a slower one stays touching without sounding
                if sp < MIN_STRIKE { now.remove(&key); continue }
                hits[k] += 1;
                impact[k] += sp.max(0.0);
                if struck[k] < 0 || sp > hardest[k] {
                    let speed = |u: u32| if u == 0 { f32::MAX } else { before[u as usize - 1].0.length() };
                    let hit = if a == 0 { b } else if b == 0 { a } else if speed(a) <= speed(b) { a } else { b };
                    struck[k] = hit as i32 - 1; hardest[k] = sp;
                }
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
        (hits, impact, centre, struck)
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
    const DIGEST: u64 = 0x77f6_486d_e43b_2e91;
    fn run() -> (Vec<u32>, Vec<f32>, Vec<f32>) {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, 1.0], 0.2, &mut v, &mut f);
        cube([0.05, 0.0, 2.0], 0.2, &mut v, &mut f);
        let force = renat_ir::compile_motion("vec3(0, 0, -9.8)").unwrap();
        let solid = renat_ir::compile("p.z + 1", renat_ir::Ty::F).unwrap();
        let mut r = Rigid::new(&v, &f, Some(&solid), [0.0; 4], 0.3, 0.5, 0.1, 1.0 / 120.0).unwrap();
        assert_eq!(r.count(), 2);
        let mut poses = Vec::new();
        let (h, i, _, st) = r.step_struck(&force, &vec![[0.0; 4]; 480], Some(&mut poses));
        // the lower cube lands first (itself struck), then the upper lands on it
        let firsts: Vec<i32> = st.iter().copied().filter(|x| *x >= 0).take(2).collect();
        assert_eq!(firsts[0], 0, "the lower cube lands first: {firsts:?}");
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
    fn joined_pieces_hang_from_the_solid_and_swing() {
        // three cubes in a row under a ceiling (solid above z = 1): the top one held by the ceiling, each by the next
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, 0.85], 0.1, &mut v, &mut f); cube([0.0, 0.0, 0.62], 0.1, &mut v, &mut f); cube([0.0, 0.0, 0.39], 0.1, &mut v, &mut f);
        let solid = renat_ir::compile("1 - p.z", renat_ir::Ty::F).unwrap();
        // gravity and a push along x for the first quarter second
        let force = renat_ir::compile_motion("vec3(s1 * 6, 0, -9.8)").unwrap();
        let mut sig = vec![[1.0, 0.0, 0.0, 0.0]; 30]; sig.extend(vec![[0.0; 4]; 450]);
        let mut r = Rigid::with_joints(&v, &f, Some(&solid), [0.0; 4], 0.2, 0.5, 0.0, 1.0 / 120.0, Joints { kind: JointKind::Ball, reach: 0.06 }).unwrap();
        let mut poses = Vec::new();
        r.step(&force, &sig, Some(&mut poses));
        // the chain stays together: the holds are at corners (each centre 0.18 from its hold), so each centre stays
        // within 0.37 of the next and the top one within 0.31 of where it was; unjoined they would fall a metre
        let pos = |k: usize, b: usize| { let o = (k * 3 + b) * 7; Vector::new(poses[o], poses[o + 1], poses[o + 2]) };
        let mut swung = 0f32;
        for k in 0..480 {
            assert!((pos(k, 0) - Vector::new(0.0, 0.0, 0.85)).length() < 0.31, "top held at step {k}: {:?}", pos(k, 0));
            assert!(pos(k, 2).z > -0.2, "the bottom hangs, it does not fall: {:?}", pos(k, 2));
            assert!((pos(k, 0) - pos(k, 1)).length() < 0.37 && (pos(k, 1) - pos(k, 2)).length() < 0.37, "joined at step {k}");
            swung = swung.max(pos(k, 2).x.abs());
        }
        assert!(swung > 0.1, "the bottom swings: {swung}");
        // welded: the pushed chain moves as one stiff piece (the bottom stays under the top)
        let mut w = Rigid::with_joints(&v, &f, None, [0.0; 4], 0.2, 0.5, 0.0, 1.0 / 120.0, Joints { kind: JointKind::Weld, reach: 0.06 }).unwrap();
        let mut wp = Vec::new();
        w.step(&renat_ir::compile_motion("vec3(2, 0, 0)").unwrap(), &vec![[0.0; 4]; 60], Some(&mut wp));
        let o = 59 * 21;
        assert!((wp[o] - wp[o + 14]).abs() < 0.01 && (wp[o] - 0.25).abs() < 0.05, "welded: moved together {} {}", wp[o], wp[o + 14]);
    }
    #[test]
    fn a_curved_solid_is_a_surface_and_a_plane_has_no_edge() {
        // a bowl (the solid below z = 0.6 (x² + y²) − 1): a cube dropped off the middle slides to the bottom
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.6, 0.0, 0.2], 0.1, &mut v, &mut f);
        let bowl = renat_ir::compile("p.z + 1 - 0.6 * (p.x * p.x + p.y * p.y)", renat_ir::Ty::F).unwrap();
        let g = renat_ir::compile_motion("vec3(0, 0, -9.8)").unwrap();
        let mut r = Rigid::new(&v, &f, Some(&bowl), [0.0; 4], 0.0, 0.0, 0.8, 1.0 / 120.0).unwrap();
        let mut p = Vec::new();
        r.step(&g, &vec![[0.0; 4]; 1200], Some(&mut p));
        let e = &p[p.len() - 7..];
        assert!(e[0].abs() < 0.12 && (e[2] + 0.9).abs() < 0.08, "at the bottom of the bowl: {e:?}");
        // a plane: a cube thrown 30 m sideways still lands on it
        let floor = renat_ir::compile("p.z + 1", renat_ir::Ty::F).unwrap();
        let mut r = Rigid::new(&v, &f, Some(&floor), [0.0; 4], 0.0, 0.3, 0.0, 1.0 / 120.0).unwrap();
        let mut p = Vec::new();
        r.step(&renat_ir::compile_motion("vec3(step(t, 0.5) * 120.0, 0, -9.8)").unwrap(), &vec![[0.0; 4]; 600], Some(&mut p));
        let e = &p[p.len() - 7..];
        assert!(e[0] > 20.0 && (e[2] + 0.9).abs() < 0.05, "far away, on the floor: {e:?}");
    }
    #[test]
    fn a_moving_plane_lifts_and_tips_what_rests_on_it() {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, -0.4], 0.1, &mut v, &mut f);
        let g = renat_ir::compile_motion("vec3(0, 0, -9.8)").unwrap();
        // a floor rising 0.5 m/s from z = −0.5: the cube rides it up
        let lift = renat_ir::compile("p.z + 0.5 - 0.5 * t", renat_ir::Ty::F).unwrap();
        let mut r = Rigid::new(&v, &f, Some(&lift), [0.0; 4], 0.0, 0.5, 0.0, 1.0 / 120.0).unwrap();
        let mut p = Vec::new();
        r.step(&g, &vec![[0.0; 4]; 240], Some(&mut p));
        assert!((p[p.len() - 5] - 0.6).abs() < 0.03, "lifted to 0.5 + 0.1: {}", p[p.len() - 5]);
        // a tray tipped by s1 (0 → 0.8): the cube slides down its slope (toward −x)
        let tray = renat_ir::compile("p.z + 0.5 - s1 * p.x", renat_ir::Ty::F).unwrap();
        let mut r = Rigid::new(&v, &f, Some(&tray), [0.0; 4], 0.0, 0.1, 0.0, 1.0 / 120.0).unwrap();
        let sig: Vec<[f32; 4]> = (0..360).map(|k| [(k as f32 / 120.0).min(0.8), 0.0, 0.0, 0.0]).collect();
        let mut p = Vec::new();
        r.step(&g, &sig, Some(&mut p));
        assert!(p[p.len() - 7] < -0.3, "slid down the tipped tray: x {}", p[p.len() - 7]);
        // a moving solid that is not a plane is refused with a reason
        let wave = renat_ir::compile("p.z + 0.5 - 0.2 * sin(p.x * 3 + t)", renat_ir::Ty::F).unwrap();
        assert!(Rigid::new(&v, &f, Some(&wave), [0.0; 4], 0.0, 0.1, 0.0, 1.0 / 120.0).err().unwrap().contains("plane"));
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
