//! A world of soft and rigid things in one Jolt Physics world (mesh_view ≥ 0.1.36): when a world (0.1.35) holds a
//! soft thing — cloth, a skin, an inflated form — every thing of it moves in Jolt, which couples soft and rigid both
//! ways (a cloth drapes over a cube and the cube is pushed by it; a ball dents a cushion). Rapier keeps the worlds of
//! rigid things only (rigid.rs: its joints, moving solids and pinned digests are unchanged).
//!
//! Nothing new to say how things move: each thing's force is its own view's motion expression (per vertex for a soft
//! thing, at the centre of mass for a rigid body), the solid is the root view's (a still plane, a still surface, or
//! a shape on a floor), still things are their own triangles. The answers are those of the other motions: new contacts
//! per step, the fastest of them, the body struck, the centre, and the poses the view draws (a rigid body's pose; each
//! soft vertex a body of its own, at its position, unturned — the same pose pass and film as soft forms).
use crate::rigid::{pieces, Event, Thing, ThingKind};
use renat_ir::{Expr, Inputs};
use renat_jolt::{Stuff, World};
#[allow(unused_imports)]
use renat_jolt::RigidNow;

/// A soft thing's own matter and pin (the others take none): its view's `stretch` (0 = edges keep their length,
/// more = rubber), `limp` (0 = a stiff sheet, 1 = linen, 10 and more = silk) and `pressure` (a closed form inflated)
pub struct SoftOf { pub pin: Option<Expr>, pub stretch: f32, pub limp: f32, pub pressure: f32 }

enum Body { Still, Rigid { k: usize, rest_com: [f32; 3], force: usize }, Soft { k: usize, vertex: usize } }

pub struct JWorld {
    w: World,
    bodies: Vec<Body>,
    /// each soft thing: its Jolt index, first vertex, count, force; and its positions and velocities now
    softs: Vec<(usize, usize, usize, usize, Vec<f32>, Vec<f32>, Vec<bool>)>,
    rest: Vec<f32>,
    /// the body of each vertex (as rigid.rs: a vertex is at rotation · (rest − origin) + translation)
    pub owner: Vec<u32>,
    pub origin: Vec<[f32; 3]>,
    pub solid_mesh: Option<(Vec<f32>, Vec<u32>)>,
    pub plane: Option<[f32; 4]>,
    pub at: u64,
    dt: f32,
    /// the body of the first soft thing's first vertex (−1: none)
    first_soft_body: i32,
    /// record each contact (mesh_view 0.1.41): strikes and sliding between bodies; a soft thing's touches as
    /// one sliding contact a step (its first vertex's body, at the middle of what touched, at their mean speed)
    pub record: bool,
    pub events: Vec<Event>,
    /// each still mesh's body (its still index in Jolt)
    still_body: Vec<usize>,
}

/// at most this many soft vertices in a world (a step must fit a frame on the CPU)
pub const SOFT_MAX: usize = crate::soft::SOFT_MAX;
/// a soft thing is kept this far (m) off what it lies on, and no vertex goes faster than this (m/s): a cloth caught
/// on a box's edge was flung up and fell through (Jolt picks one surface per vertex per step)
const SOFT_RADIUS: f32 = 0.006;
const SOFT_SPEED: f32 = 12.0;
/// steps of Jolt per step of the work in a world with soft things
const SUBSTEPS: u32 = 2;

impl JWorld {
    #[allow(clippy::too_many_arguments)]
    pub fn new(rest: &[f32], faces: &[u32], solid: Option<&Expr>, prev: [f32; 4], damping: f32, dt: f32, things: &[Thing], soft_of: &[Option<SoftOf>]) -> Result<JWorld, String> {
        let n = rest.len() / 3;
        if n == 0 || rest.len() % 3 != 0 { return Err("positions: 3 numbers per point".into()) }
        let mut w = World::new();
        let mut extent = 1.0f32;
        for p in rest { extent = extent.max(p.abs()) }
        let (bounce0, friction0) = things.first().map(|t| (t.bounce, t.friction)).unwrap_or((0.3, 0.5));
        let (solid_mesh, plane) = crate::soft::add_solid(&mut w, solid, prev, extent, bounce0, friction0)?;
        let (pc, _) = pieces(n, faces);
        let thing_of = |i: usize| things.iter().position(|t| i >= t.from && i < t.from + t.count).unwrap_or(0);
        // bodies in order of first vertex (as rigid.rs numbers them): a soft thing's every vertex, a whole or still
        // thing once, a piece once
        let mut ids: std::collections::BTreeMap<(usize, u32), u32> = std::collections::BTreeMap::new();
        let mut owner = vec![0u32; n];
        let mut key_of: Vec<(usize, u32)> = Vec::new();
        for i in 0..n {
            let t = thing_of(i);
            let soft = soft_of.get(t).is_some_and(|s| s.is_some());
            let key = (t, if soft { i as u32 } else if things[t].kind == ThingKind::Pieces { pc[i] } else { u32::MAX });
            let next = ids.len() as u32;
            owner[i] = *ids.entry(key).or_insert_with(|| { key_of.push(key); next });
        }
        let count = ids.len();
        let mut members: Vec<Vec<u32>> = vec![Vec::new(); count];
        for (i, &b) in owner.iter().enumerate() { members[b as usize].push(i as u32) }
        let soft_n: usize = things.iter().enumerate().filter(|(t, _)| soft_of.get(*t).is_some_and(|s| s.is_some())).map(|(_, t)| t.count).sum();
        if soft_n > SOFT_MAX { return Err(format!("the soft things of a world work on up to {SOFT_MAX} points together (these have {soft_n}): coarser meshes")) }
        let rigid_n = (0..count).filter(|b| { let t = key_of[*b].0; soft_of.get(t).is_none_or(|s| s.is_none()) }).count();
        if rigid_n > crate::rigid::BODIES_MAX { return Err(format!("a world moves up to {} bodies (this one has {rigid_n})", crate::rigid::BODIES_MAX)) }
        let mut bodies = Vec::with_capacity(count);
        let mut still_body: Vec<usize> = Vec::new();
        // (the root's solid made still meshes first: they are no body)
        let pre = 0usize;
        let _ = pre;
        let mut origin = Vec::with_capacity(count);
        let mut softs = Vec::new();
        // each soft thing's Jolt index (they are made after the still and rigid bodies, in thing order: a soft body
        // made before the still meshes it falls on passed through them)
        let soft_k: std::collections::BTreeMap<usize, usize> = things.iter().enumerate().filter(|(t, _)| soft_of.get(*t).is_some_and(|s| s.is_some())).enumerate().map(|(k, (t, _))| (t, k)).collect();
        for (b, m) in members.iter().enumerate() {
            let (t, _) = key_of[b];
            let th = things[t];
            let mut o = [0f64; 3];
            for &i in m { for c in 0..3 { o[c] += rest[3 * i as usize + c] as f64 } }
            let o = o.map(|x| (x / m.len() as f64) as f32);
            if let Some(&k) = soft_k.get(&t) {
                // a soft vertex: a body of its own, at its rest position
                let i = m[0] as usize;
                bodies.push(Body::Soft { k, vertex: i - th.from });
                origin.push([rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]]);
                continue;
            }
            if th.kind == ThingKind::Still {
                // its own triangles, still (exact)
                let local_of: std::collections::BTreeMap<u32, u32> = m.iter().enumerate().map(|(k, &i)| (i, k as u32)).collect();
                let mut tris: Vec<u32> = faces.chunks_exact(3).filter_map(|f| Some([*local_of.get(&f[0])?, *local_of.get(&f[1])?, *local_of.get(&f[2])?])).flatten().collect();
                let v: Vec<f32> = m.iter().flat_map(|&i| [rest[3 * i as usize], rest[3 * i as usize + 1], rest[3 * i as usize + 2]]).collect();
                // Jolt's triangles push out along their front: a closed form wound inward (its volume negative) is
                // turned round, or what lands on it was pushed through it
                let at = |i: u32| [v[3 * i as usize] as f64, v[3 * i as usize + 1] as f64, v[3 * i as usize + 2] as f64];
                let vol: f64 = tris.chunks_exact(3).map(|t| { let (a, b, c) = (at(t[0]), at(t[1]), at(t[2])); a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]) }).sum();
                if vol < 0.0 { for t in tris.chunks_exact_mut(3) { t.swap(1, 2) } }
                if !tris.is_empty() { let k = w.mesh_still(&v, &tris, th.friction, th.bounce)?; if still_body.len() <= k { still_body.resize(k + 1, usize::MAX) } still_body[k] = bodies.len() }
                bodies.push(Body::Still);
                origin.push(o);
                continue;
            }
            // a rigid body: its hull (at most 256 of its points, spread evenly), placed at its origin
            let step = m.len().div_ceil(256).max(1);
            let pts: Vec<f32> = m.iter().step_by(step).flat_map(|&i| [rest[3 * i as usize] - o[0], rest[3 * i as usize + 1] - o[1], rest[3 * i as usize + 2] - o[2]]).collect();
            let k = w.hull(&pts, o, th.friction, th.bounce, damping)?;
            let now = w.rigid_read(k);
            bodies.push(Body::Rigid { k, rest_com: now.com, force: th.force });
            origin.push(o);
        }
        // soft things first made whole (one Jolt soft body each), their vertices numbered as they come
        for (t, th) in things.iter().enumerate() {
            let Some(Some(so)) = soft_of.get(t) else { continue };
            let v = &rest[3 * th.from..3 * (th.from + th.count)];
            let f: Vec<u32> = faces.chunks_exact(3).filter(|c| c.iter().all(|&x| (x as usize) >= th.from && (x as usize) < th.from + th.count)).flat_map(|c| c.iter().map(|&x| x - th.from as u32)).collect();
            if f.is_empty() { return Err(format!("thing {t}: a soft thing needs faces")) }
            let held: Vec<bool> = (0..th.count).map(|i| so.pin.as_ref().is_some_and(|pe| { let p = [v[3 * i], v[3 * i + 1], v[3 * i + 2]]; pe.eval(&Inputs { p, n: [0.0; 3], t: 0.0, s: prev, r: p, l: [0.0; 3] }).as_f() > 0.0 })).collect();
            // its mass as cloth's (0.3 kg per square metre of its surface, spread over its vertices): with the rigid
            // bodies (1000 kg/m³) in the same world, a cloth of 1 kg per vertex pressed a cube's top in
            let area: f64 = f.chunks_exact(3).map(|t| { let q = |i: u32| [v[3 * i as usize] as f64, v[3 * i as usize + 1] as f64, v[3 * i as usize + 2] as f64]; let (a, b, c) = (q(t[0]), q(t[1]), q(t[2])); let (u, w2) = ([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]); 0.5 * ((u[1] * w2[2] - u[2] * w2[1]).powi(2) + (u[2] * w2[0] - u[0] * w2[2]).powi(2) + (u[0] * w2[1] - u[1] * w2[0]).powi(2)).sqrt() }).sum();
            let inv_m = 1.0 / ((0.3 * area / th.count as f64) as f32).max(1e-4);
            let inv: Vec<f32> = held.iter().map(|&h| if h { 0.0 } else { inv_m }).collect();
            // the matter, as compliances (XPBD: how far a constraint gives under a force). A compliance weighs against
            // a vertex's inverse mass, so the view's numbers are scaled by it: the same stretch and limp drape the
            // same at any mass. Limp is a bend compliance of 0.2 per unit (1 = linen; the soft forms' 0.01 per unit
            // held a cloth flat over a box: Veil's stiff silk), stretch 0.001 per unit on edges and their shear
            let (stretch, bend) = (1e-6 + so.stretch.max(0.0) * 1e-3, 1e-4 + so.limp.max(0.0) * 0.2);
            let stuff = Stuff { compliance: stretch * inv_m, shear: stretch * inv_m, bend: bend * inv_m, pressure: so.pressure.max(0.0), iterations: 12, damping, friction: th.friction, restitution: th.bounce };
            // kept off what it lies on by half its mean edge (at least SOFT_RADIUS): Jolt meets the cloth at its
            // vertices only, so a thin edge (a bowl's rim) narrower than the cloth's cells slid between two of them and
            // stood through the silk
            let edge: f64 = f.chunks_exact(3).map(|t| { let q = |i: u32| [v[3 * i as usize] as f64, v[3 * i as usize + 1] as f64, v[3 * i as usize + 2] as f64]; let (a, b) = (q(t[0]), q(t[1])); ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt() }).sum::<f64>() / (f.len() / 3).max(1) as f64;
            let radius = SOFT_RADIUS.max(0.5 * edge as f32);
            let k = w.soft_with(v, &f, &inv, stuff, radius, SOFT_SPEED)?;
            debug_assert_eq!(soft_k.get(&t), Some(&k));
            softs.push((k, th.from, th.count, th.force, v.to_vec(), vec![0.0; v.len()], held));
        }
        let first_soft_body = bodies.iter().position(|b| matches!(b, Body::Soft { .. })).map(|b| b as i32).unwrap_or(-1);
        Ok(JWorld { w, bodies, softs, rest: rest.to_vec(), owner, origin, solid_mesh, plane, at: 0, dt, first_soft_body, record: false, events: Vec::new(), still_body })
    }

    pub fn count(&self) -> usize { self.bodies.len() }

    /// Steps with s1..s4 per step, each thing moved by `forces[thing.force]`. Per step: new contacts, the fastest, the
    /// centre, the body struck (−1: none); with `poses`, every `every`-th step's pose of every body (7 floats each).
    pub fn step(&mut self, forces: &[&Expr], sig: &[[f32; 4]], every: usize, mut poses: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>, Vec<i32>) {
        let (mut hits, mut impact, mut centre, mut struck) = (Vec::with_capacity(sig.len()), Vec::with_capacity(sig.len()), Vec::with_capacity(sig.len()), Vec::with_capacity(sig.len()));
        let rigid_body: Vec<(usize, usize)> = self.bodies.iter().enumerate().filter_map(|(b, x)| if let Body::Rigid { k, .. } = x { Some((*k, b)) } else { None }).collect();
        for s in sig {
            let t = self.at as f32 * self.dt;
            for (k, from, count, force, pos, vel, held) in &self.softs {
                let f = forces.get(*force).copied().unwrap_or(forces[0]);
                let mut acc = vec![0f32; count * 3];
                // every particle at once (eval_batch, V2-IMPL-66)
                let (zl, mut fa) = (vec![[0f32; 3]; *count], vec![[0f32; 3]; *count]);
                f.eval_batch(&renat_ir::Batch { p: crate::kernels::as3(&pos[..count * 3]), n: crate::kernels::as3(&vel[..count * 3]), r: crate::kernels::as3(&self.rest[3 * from..3 * (from + count)]), l: &zl, t, s: *s }, &mut fa);
                for i in 0..*count {
                    if held[i] { continue }
                    let (q, a) = (3 * i, fa[i]);
                    if a.iter().all(|x| x.is_finite()) { acc[q..q + 3].copy_from_slice(&a) }
                }
                self.w.push(*k, &acc, self.dt);
            }
            for b in &self.bodies {
                let Body::Rigid { k, rest_com, force } = b else { continue };
                let now = self.w.rigid_read(*k);
                let f = forces.get(*force).copied().unwrap_or(forces[0]);
                let a = f.eval(&Inputs { p: now.com, n: now.vel, t, s: *s, r: *rest_com, l: [0.0; 3] }).as_v3();
                if a.iter().all(|x| x.is_finite()) { self.w.rigid_push(*k, a, now.com) }
            }
            let (sh, sim) = self.w.step(self.dt, SUBSTEPS);
            let (rh, rim, rk) = self.w.rigid_strikes();
            if self.record {
                let body_of = |x: i32| -> i32 { if x >= 0 { rigid_body.iter().find(|(k, _)| *k == x as usize).map(|(_, b)| *b as i32).unwrap_or(-1) } else if x <= -2 { self.still_body.get((-2 - x) as usize).filter(|b| **b != usize::MAX).map(|b| *b as i32).unwrap_or(-1) } else { -1 } };
                for (a, b, slide, speed, p) in self.w.rigid_events() { self.events.push(Event { step: self.at as u32, a: body_of(a), b: body_of(b), slide, speed, p, frac: 0.0 }) }
            }
            self.at += 1;
            let mut c = [0f64; 3];
            let mut wsum = 0f64;
            let (record, first_soft, step_now) = (self.record, self.first_soft_body, self.at as u32 - 1);
            let mut soft_events = Vec::new();
            for (k, _, count, _, pos, vel, _) in &mut self.softs {
                self.w.read(*k, pos, vel);
                if record {
                    // the cloth's touches this step: at the middle of what touched, at its mean speed
                    let touch = self.w.soft_touching(*k);
                    let (mut c3, mut sp, mut m) = ([0f64; 3], 0f64, 0usize);
                    for (i, t) in touch.iter().enumerate() { if *t { for j in 0..3 { c3[j] += pos[3 * i + j] as f64 } sp += ((vel[3 * i] as f64).powi(2) + (vel[3 * i + 1] as f64).powi(2) + (vel[3 * i + 2] as f64).powi(2)).sqrt(); m += 1 } }
                    if m > 0 { let mf = m as f64; let speed = (sp / mf) as f32; if speed > crate::rigid::MIN_SLIDE { soft_events.push(Event { step: step_now, a: first_soft, b: -1, slide: true, speed, p: c3.map(|x| (x / mf) as f32), frac: 0.0 }) } }
                }
                for p in pos.chunks_exact(3) { for j in 0..3 { c[j] += p[j] as f64 } }
                wsum += *count as f64;
            }
            for (k, _) in &rigid_body { let now = self.w.rigid_read(*k); for j in 0..3 { c[j] += now.com[j] as f64 } wsum += 1.0 }
            self.events.extend(soft_events);
            if self.record && sh > 0 && first_soft >= 0 { self.events.push(Event { step: step_now, a: first_soft, b: -1, slide: false, speed: sim, p: centre_soft(&self.softs), frac: 0.0 }) }
            centre.push(if wsum > 0.0 { c.map(|x| (x / wsum) as f32) } else { [0.0; 3] });
            hits.push(sh + rh); impact.push(sim.max(rim));
            // the body struck: a rigid one's strike first; else, when cloth touched something this step, the cloth (its
            // first vertex's body: struck_part then names the soft thing, so a sound can tell silk from glass)
            struck.push(if rk >= 0 { rigid_body.iter().find(|(k, _)| *k == rk as usize).map(|(_, b)| *b as i32).unwrap_or(-1) } else if sh > 0 { self.first_soft_body } else { -1 });
            if let Some(ps) = poses.as_deref_mut() {
                if every > 0 && (self.at as usize) % every == 0 {
                    for (b, x) in self.bodies.iter().enumerate() {
                        match x {
                            Body::Still => { let o = self.origin[b]; ps.extend_from_slice(&[o[0], o[1], o[2], 0.0, 0.0, 0.0, 1.0]) }
                            Body::Rigid { k, .. } => { let now = self.w.rigid_read(*k); ps.extend_from_slice(&now.pos); ps.extend_from_slice(&now.rot) }
                            Body::Soft { k, vertex } => {
                                let s = self.softs.iter().find(|s| s.0 == *k).unwrap();
                                ps.extend_from_slice(&s.4[3 * vertex..3 * vertex + 3]); ps.extend_from_slice(&[0.0, 0.0, 0.0, 1.0])
                            }
                        }
                    }
                }
            }
        }
        (hits, impact, centre, struck)
    }
}

/// the middle of the first soft thing now
fn centre_soft(softs: &[(usize, usize, usize, usize, Vec<f32>, Vec<f32>, Vec<bool>)]) -> [f32; 3] {
    let Some(s) = softs.first() else { return [0.0; 3] };
    let mut c = [0f64; 3];
    for p in s.4.chunks_exact(3) { for j in 0..3 { c[j] += p[j] as f64 } }
    let n = (s.4.len() / 3).max(1) as f64;
    c.map(|x| (x / n) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cube(c: [f32; 3], h: f32, v: &mut Vec<f32>, f: &mut Vec<u32>) {
        let b = (v.len() / 3) as u32;
        for k in 0..8 { v.extend_from_slice(&[c[0] + if k & 1 == 1 { h } else { -h }, c[1] + if k & 2 == 2 { h } else { -h }, c[2] + if k & 4 == 4 { h } else { -h }]) }
        for t in [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]] { f.extend(t.iter().map(|x| x + b)) }
    }
    fn cloth(n: usize, z: f32, v: &mut Vec<f32>, f: &mut Vec<u32>) {
        let b = (v.len() / 3) as u32;
        for j in 0..n { for i in 0..n { v.extend([(i as f32 / (n - 1) as f32 - 0.5) * 1.2, (j as f32 / (n - 1) as f32 - 0.5) * 1.2, z]) } }
        for j in 0..n - 1 { for i in 0..n - 1 { let a = b + (j * n + i) as u32; let (bb, c, d) = (a + 1, a + n as u32, a + n as u32 + 1); f.extend([a, bb, d, a, d, c]) } }
    }
    const SOFT_WORLD_DIGEST: u64 = 0x7bd2_fee4_a3ec_f051;
    /// A cloth falls over a cube that falls onto a still slab: the cloth drapes over the cube, the cube rests on the
    /// slab, each moved by its own force; the same bits every run (pinned on Linux, checked on Windows)
    #[test]
    fn a_cloth_drapes_over_a_falling_cube_on_a_still_slab() {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, -0.1], 0.1, &mut v, &mut f);
        for c in v.chunks_exact_mut(3) { c[0] *= 10.0; c[1] *= 10.0 }
        cube([0.0, 0.0, 0.4], 0.2, &mut v, &mut f);
        cloth(16, 0.9, &mut v, &mut f);
        let things = [Thing { from: 0, count: 8, kind: ThingKind::Still, bounce: 0.1, friction: 0.8, force: 0 },
            Thing { from: 8, count: 8, kind: ThingKind::Whole, bounce: 0.1, friction: 0.6, force: 1 },
            Thing { from: 16, count: 256, kind: ThingKind::Pieces, bounce: 0.0, friction: 0.5, force: 1 }];
        let soft = [None, None, Some(SoftOf { pin: None, stretch: 0.0, limp: 20.0, pressure: 0.0 })];
        let none = renat_ir::compile_motion("vec3(0, 0, 0)").unwrap();
        let fall = renat_ir::compile_motion("vec3(0, 0, -9.8)").unwrap();
        let mut w = JWorld::new(&v, &f, None, [0.0; 4], 0.1, 1.0 / 120.0, &things, &soft).unwrap();
        assert_eq!(w.count(), 1 + 1 + 256);
        let mut p = Vec::new();
        let (h, i, _, _) = w.step(&[&none, &fall], &vec![[0.0; 4]; 360], 4, Some(&mut p));
        assert_eq!(p.len(), 90 * w.count() * 7);
        let last = &p[p.len() - w.count() * 7..];
        // the cloth's middle lies on the cube's top, its corners hang lower
        let z = |i: usize| last[(2 + i) * 7 + 2];
        assert!((last[7 + 2] - 0.2).abs() < 0.02, "the cube rests on the slab (top at z = 0): {}", last[9]);
        let mid = z(8 * 16 + 8);
        assert!(mid > 0.39 && mid < 0.45, "the cloth's middle on the cube's top (0.4): {mid}");
        assert!(z(0) < mid - 0.1 && z(0) > -0.01, "a corner hangs below, above the slab: {}", z(0));
        assert!(h.iter().sum::<u32>() > 0);
        let mut d: u64 = 0xcbf29ce484222325;
        for x in p.iter().chain(i.iter()) { for b in x.to_bits().to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("soft world digest {d:016x}");
        assert_eq!(d, SOFT_WORLD_DIGEST, "a soft world differs from the Linux run");
    }
}
