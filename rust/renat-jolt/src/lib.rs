//! Jolt Physics soft bodies (vendored Jolt 5.3.0, MIT; built cross-platform deterministic, single-threaded).
//!
//! A thin safe wrapper: a [`World`] holds still planes and triangle meshes and soft bodies made from a mesh. Renat
//! adds the work's own force field per vertex ([`World::push`]) and steps; Jolt keeps the cloth together (edge,
//! shear and dihedral bend constraints, XPBD), inflates closed surfaces (pressure) and collides them.
use std::os::raw::{c_int, c_void};

extern "C" {
    fn rj_world_new() -> *mut c_void;
    fn rj_world_free(w: *mut c_void);
    fn rj_add_plane(w: *mut c_void, nx: f32, ny: f32, nz: f32, d: f32, friction: f32, restitution: f32) -> c_int;
    fn rj_add_mesh(w: *mut c_void, v: *const f32, nv: u32, t: *const u32, nt: u32, friction: f32, restitution: f32) -> c_int;
    fn rj_add_soft(w: *mut c_void, v: *const f32, nv: u32, t: *const u32, nt: u32, inv_mass: *const f32, compliance: f32, shear: f32, bend: f32, pressure: f32, iterations: u32, damping: f32, friction: f32, restitution: f32) -> c_int;
    fn rj_push(w: *mut c_void, k: c_int, accel: *const f32, dt: f32);
    fn rj_read(w: *mut c_void, k: c_int, pos: *mut f32, vel: *mut f32);
    fn rj_step(w: *mut c_void, dt: f32, substeps: c_int, impact: *mut f32) -> u32;
    fn rj_add_soft2(w: *mut c_void, v: *const f32, nv: u32, t: *const u32, nt: u32, inv_mass: *const f32, compliance: f32, shear: f32, bend: f32, pressure: f32, iterations: u32, damping: f32, friction: f32, restitution: f32, vertex_radius: f32, max_velocity: f32) -> c_int;
    fn rj_add_hull(w: *mut c_void, pts: *const f32, n: u32, ox: f32, oy: f32, oz: f32, friction: f32, restitution: f32, damping: f32) -> c_int;
    fn rj_rigid_push(w: *mut c_void, k: c_int, ax: f32, ay: f32, az: f32, px: f32, py: f32, pz: f32);
    fn rj_rigid_read(w: *mut c_void, k: c_int, out: *mut f32);
    fn rj_rigid_strikes(w: *mut c_void, impact: *mut f32, struck: *mut c_int) -> u32;
    fn rj_rigid_events(w: *mut c_void, out: *mut f32, max: u32) -> u32;
    fn rj_soft_touching(w: *mut c_void, k: c_int, out: *mut u8);
}

/// A rigid body now (mesh_view 0.1.36 worlds): pose (position, rotation x y z w), centre of mass, velocity, turning.
#[derive(Clone, Copy, Debug, Default)]
pub struct RigidNow { pub pos: [f32; 3], pub rot: [f32; 4], pub com: [f32; 3], pub vel: [f32; 3], pub ang: [f32; 3] }

/// How a soft body holds together.
#[derive(Clone, Copy, Debug)]
pub struct Stuff {
    /// compliance of edges (0 = they keep their length; larger = they stretch), shear and bend (bend larger = limper)
    pub compliance: f32, pub shear: f32, pub bend: f32,
    /// > 0: a closed surface inflated (n·R·T); 0 = cloth
    pub pressure: f32,
    pub iterations: u32, pub damping: f32, pub friction: f32, pub restitution: f32,
}

pub struct World { w: *mut c_void, counts: Vec<usize> }

// The world is only touched from the thread that owns it (no shared access); moving it between threads is fine.
unsafe impl Send for World {}

impl World {
    pub fn new() -> World { World { w: unsafe { rj_world_new() }, counts: Vec::new() } }
    /// a still half-space: dot(n, p) + d < 0 is inside
    pub fn plane(&mut self, n: [f32; 3], d: f32, friction: f32, restitution: f32) -> Result<(), String> {
        if unsafe { rj_add_plane(self.w, n[0], n[1], n[2], d, friction, restitution) } < 0 { Err("plane: bad normal".into()) } else { Ok(()) }
    }
    /// a still triangle mesh (3 floats per vertex, 3 indices per triangle)
    pub fn mesh(&mut self, v: &[f32], t: &[u32], friction: f32, restitution: f32) -> Result<(), String> { self.mesh_still(v, t, friction, restitution).map(|_| ()) }
    /// a still mesh; its still index (contact events name it −2 − index)
    pub fn mesh_still(&mut self, v: &[f32], t: &[u32], friction: f32, restitution: f32) -> Result<usize, String> {
        let k = unsafe { rj_add_mesh(self.w, v.as_ptr(), (v.len() / 3) as u32, t.as_ptr(), (t.len() / 3) as u32, friction, restitution) };
        if k < 0 { Err("solid mesh refused".into()) } else { Ok(k as usize) }
    }
    /// a soft body; `inv_mass` per vertex (0 = held in place). Returns its index.
    pub fn soft(&mut self, v: &[f32], t: &[u32], inv_mass: &[f32], s: Stuff) -> Result<usize, String> {
        if inv_mass.len() != v.len() / 3 { return Err("inv_mass: one per vertex".into()) }
        if t.iter().any(|&i| i as usize >= v.len() / 3) { return Err("faces index past the vertices".into()) }
        let k = unsafe { rj_add_soft(self.w, v.as_ptr(), (v.len() / 3) as u32, t.as_ptr(), (t.len() / 3) as u32, inv_mass.as_ptr(), s.compliance, s.shear, s.bend, s.pressure, s.iterations.max(1), s.damping, s.friction, s.restitution) };
        if k < 0 { return Err("soft body refused".into()) }
        self.counts.push(v.len() / 3);
        Ok(k as usize)
    }
    /// add accel·dt to every free vertex's velocity (3 floats per vertex)
    pub fn push(&mut self, k: usize, accel: &[f32], dt: f32) { assert_eq!(accel.len(), self.counts[k] * 3); unsafe { rj_push(self.w, k as c_int, accel.as_ptr(), dt) } }
    /// positions and velocities, world space
    pub fn read(&self, k: usize, pos: &mut [f32], vel: &mut [f32]) { assert!(pos.len() == self.counts[k] * 3 && vel.len() == pos.len()); unsafe { rj_read(self.w, k as c_int, pos.as_mut_ptr(), vel.as_mut_ptr()) } }
    /// [`World::soft`] kept `radius` off what it lies on, no vertex faster than `max_speed` (m/s)
    pub fn soft_with(&mut self, v: &[f32], t: &[u32], inv_mass: &[f32], s: Stuff, radius: f32, max_speed: f32) -> Result<usize, String> {
        if inv_mass.len() != v.len() / 3 { return Err("inv_mass: one per vertex".into()) }
        if t.iter().any(|&i| i as usize >= v.len() / 3) { return Err("faces index past the vertices".into()) }
        let k = unsafe { rj_add_soft2(self.w, v.as_ptr(), (v.len() / 3) as u32, t.as_ptr(), (t.len() / 3) as u32, inv_mass.as_ptr(), s.compliance, s.shear, s.bend, s.pressure, s.iterations.max(1), s.damping, s.friction, s.restitution, radius, max_speed) };
        if k < 0 { return Err("soft body refused".into()) }
        self.counts.push(v.len() / 3);
        Ok(k as usize)
    }
    /// a rigid body moving as one: the convex hull of `pts` (relative to `origin`), placed at `origin`. Its index.
    pub fn hull(&mut self, pts: &[f32], origin: [f32; 3], friction: f32, restitution: f32, damping: f32) -> Result<usize, String> {
        let k = unsafe { rj_add_hull(self.w, pts.as_ptr(), (pts.len() / 3) as u32, origin[0], origin[1], origin[2], friction, restitution, damping) };
        if k < 0 { Err("a rigid body's hull refused (too few or flat points)".into()) } else { Ok(k as usize) }
    }
    /// a force per unit mass on rigid body k, at a world point
    pub fn rigid_push(&mut self, k: usize, a: [f32; 3], at: [f32; 3]) { unsafe { rj_rigid_push(self.w, k as c_int, a[0], a[1], a[2], at[0], at[1], at[2]) } }
    pub fn rigid_read(&self, k: usize) -> RigidNow {
        let mut o = [0f32; 16];
        unsafe { rj_rigid_read(self.w, k as c_int, o.as_mut_ptr()) }
        RigidNow { pos: [o[0], o[1], o[2]], rot: [o[3], o[4], o[5], o[6]], com: [o[7], o[8], o[9]], vel: [o[10], o[11], o[12]], ang: [o[13], o[14], o[15]] }
    }
    /// the rigid strikes of the last step: (count, fastest speed, the body struck by it)
    pub fn rigid_strikes(&self) -> (u32, f32, i32) { let (mut im, mut st) = (0f32, -1 as c_int); let h = unsafe { rj_rigid_strikes(self.w, &mut im, &mut st) }; (h, im, st as i32) }
    /// the last step's rigid contacts: (a, b, sliding, speed, point); a, b: rigid index or −1 (still)
    pub fn rigid_events(&self) -> Vec<(i32, i32, bool, f32, [f32; 3])> {
        let mut buf = vec![0f32; 7 * 256];
        let n = unsafe { rj_rigid_events(self.w, buf.as_mut_ptr(), 256) } as usize;
        if n > 256 { buf.resize(7 * n, 0.0); unsafe { rj_rigid_events(self.w, buf.as_mut_ptr(), n as u32) }; }
        buf.chunks_exact(7).take(n).map(|e| (e[0] as i32, e[1] as i32, e[2] > 0.5, e[3], [e[4], e[5], e[6]])).collect()
    }
    /// which of soft body k's vertices touched something in the last step
    pub fn soft_touching(&self, k: usize) -> Vec<bool> {
        let mut out = vec![0u8; self.counts[k]];
        unsafe { rj_soft_touching(self.w, k as c_int, out.as_mut_ptr()) }
        out.into_iter().map(|x| x != 0).collect()
    }
    /// one step: (new contacts, the fastest of them coming in)
    pub fn step(&mut self, dt: f32, substeps: u32) -> (u32, f32) { let mut im = 0f32; let h = unsafe { rj_step(self.w, dt, substeps.max(1) as c_int, &mut im) }; (h, im) }
}

impl Drop for World { fn drop(&mut self) { unsafe { rj_world_free(self.w) } } }

#[cfg(test)]
mod tests {
    use super::*;
    /// a square cloth, n×n vertices, 1 m across, at height z
    fn cloth(n: usize, z: f32) -> (Vec<f32>, Vec<u32>) {
        let mut v = Vec::new(); let mut t = Vec::new();
        for j in 0..n { for i in 0..n { v.extend([i as f32 / (n - 1) as f32 - 0.5, j as f32 / (n - 1) as f32 - 0.5, z]) } }
        for j in 0..n - 1 { for i in 0..n - 1 { let a = (j * n + i) as u32; let (b, c, d) = (a + 1, a + n as u32, a + n as u32 + 1); t.extend([a, b, d, a, d, c]) } }
        (v, t)
    }
    fn digest(xs: &[f32]) -> u64 { xs.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, x| (h ^ x.to_bits() as u64).wrapping_mul(0x100_0000_01b3)) }
    const HANG_DIGEST: u64 = 0x9d7e_9015_8a9c_8c43;
    const STUFF: Stuff = Stuff { compliance: 0.0, shear: 0.0, bend: 1e-3, pressure: 0.0, iterations: 8, damping: 0.1, friction: 0.4, restitution: 0.0 };

    #[test] fn a_cloth_falls_onto_the_floor_and_lies_there() {
        let (v, t) = cloth(16, 0.5);
        let mut w = World::new();
        w.plane([0.0, 0.0, 1.0], 0.0, 0.5, 0.0).unwrap();
        let k = w.soft(&v, &t, &vec![1.0; v.len() / 3], STUFF).unwrap();
        let g: Vec<f32> = (0..v.len() / 3).flat_map(|_| [0.0, 0.0, -9.8]).collect();
        let (mut hits, dt) = (0u32, 1.0 / 120.0);
        for _ in 0..240 { w.push(k, &g, dt); hits += w.step(dt, 1).0 }
        let (mut p, mut u) = (vec![0.0; v.len()], vec![0.0; v.len()]);
        w.read(k, &mut p, &mut u);
        let zmax = p.chunks(3).map(|q| q[2]).fold(f32::MIN, f32::max);
        let zmin = p.chunks(3).map(|q| q[2]).fold(f32::MAX, f32::min);
        assert!(zmin > -0.05 && zmax < 0.1, "on the floor: z {zmin}..{zmax}");
        assert!(hits > 0, "it struck the floor");
    }

    #[test] fn a_cloth_held_at_two_corners_hangs_and_is_the_same_each_run() {
        let run = || {
            let (v, t) = cloth(12, 1.0);
            let mut im = vec![1.0f32; v.len() / 3]; im[132] = 0.0; im[143] = 0.0; // the two top corners (j = 11)
            let mut w = World::new();
            let k = w.soft(&v, &t, &im, STUFF).unwrap();
            let g: Vec<f32> = (0..v.len() / 3).flat_map(|_| [0.0, 0.0, -9.8]).collect();
            for _ in 0..180 { w.push(k, &g, 1.0 / 120.0); w.step(1.0 / 120.0, 1); }
            let (mut p, mut u) = (vec![0.0; v.len()], vec![0.0; v.len()]);
            w.read(k, &mut p, &mut u);
            p
        };
        let (a, b) = (run(), run());
        assert_eq!(digest(&a), digest(&b), "the same bits each run");
        // the held corners stayed, the free edge fell below them
        assert!((a[132 * 3 + 2] - 1.0).abs() < 1e-5 && (a[143 * 3 + 2] - 1.0).abs() < 1e-5, "held");
        assert!(a[2] < 0.3, "the free corner hangs below: {}", a[2]);
        // pinned on Linux (GCC): the same on Windows (MSVC) is the cross-platform check
        assert_eq!(digest(&a), HANG_DIGEST, "HANG_DIGEST {:#018x}", digest(&a));
    }

    #[test] fn a_closed_surface_with_pressure_keeps_its_volume_on_the_floor() {
        // an icosphere-like ball: a UV sphere is enough here
        let (n, m) = (12usize, 16usize);
        let mut v = vec![0.0, 0.0, 0.6];
        for i in 1..n { let th = std::f32::consts::PI * i as f32 / n as f32; for j in 0..m { let ph = 2.0 * std::f32::consts::PI * j as f32 / m as f32; v.extend([0.3 * th.sin() * ph.cos(), 0.3 * th.sin() * ph.sin(), 0.3 + 0.3 * th.cos()]) } }
        v.extend([0.0, 0.0, 0.0]);
        let last = (v.len() / 3 - 1) as u32;
        let mut t = Vec::new();
        for j in 0..m as u32 { let jn = (j + 1) % m as u32; t.extend([0, 1 + j, 1 + jn]) }
        for i in 0..(n - 2) as u32 { for j in 0..m as u32 { let jn = (j + 1) % m as u32; let (a, b, c, d) = (1 + i * m as u32 + j, 1 + i * m as u32 + jn, 1 + (i + 1) * m as u32 + j, 1 + (i + 1) * m as u32 + jn); t.extend([a, c, b, b, c, d]) } }
        let base = 1 + (n as u32 - 2) * m as u32;
        for j in 0..m as u32 { let jn = (j + 1) % m as u32; t.extend([base + j, last, base + jn]) }
        let mut w = World::new();
        w.plane([0.0, 0.0, 1.0], 0.0, 0.5, 0.0).unwrap();
        let k = w.soft(&v, &t, &vec![1.0; v.len() / 3], Stuff { pressure: 400.0, ..STUFF }).unwrap();
        let g: Vec<f32> = (0..v.len() / 3).flat_map(|_| [0.0, 0.0, -9.8]).collect();
        for _ in 0..240 { w.push(k, &g, 1.0 / 120.0); w.step(1.0 / 120.0, 1); }
        let (mut p, mut u) = (vec![0.0; v.len()], vec![0.0; v.len()]);
        w.read(k, &mut p, &mut u);
        let zmax = p.chunks(3).map(|q| q[2]).fold(f32::MIN, f32::max);
        assert!(zmax > 0.35, "the ball stays round enough, not flat: top at {zmax}");
    }
}
