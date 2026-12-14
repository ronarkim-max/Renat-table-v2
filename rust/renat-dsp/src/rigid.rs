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
/// cells a side of a curved solid's drawn surface (its colliding surface has 64: a grid's saw shows on sharp edges)
const DRAW_CELLS: usize = 160;
/// the most vertices a piece's hull is made of
const HULL_POINTS: usize = 96;
/// a piece's smallest moment of inertia is at least this share of its largest
const INERTIA_RATIO: f32 = 0.1;
/// the slowest meeting (m/s) that counts as a strike
const MIN_STRIKE: f32 = 0.05;

/// How touching pieces are joined (mesh_view ≥ 0.1.21 `joints`): not at all, by balls (they turn about the
/// point), or welded (one solid of several pieces; it can still strike others).
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum JointKind { #[default] None, Ball, Weld, /** turns only about `Joints::axis` (a door, a wheel, a seesaw) */ Hinge }
/// Joints and how close (m, at rest) two pieces, or a piece and the solid, must come to be joined.
#[derive(Clone, Copy, Default, Debug)]
pub struct Joints { pub kind: JointKind, pub reach: f32, /** a hinge's axis at rest (unit) */ pub axis: [f32; 3] }

/// How a thing of a world moves (mesh_view ≥ 0.1.35, one world of things): each connected piece a body (as
/// before), the whole thing one body (its convex hull), or not at all — a still thing the others land on, strike
/// and rest against (its own triangles, exactly).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ThingKind { Pieces, Whole, Still }
/// A thing of a world: its vertices (`from`, `count` of the world's), how it moves, its own bounce and friction,
/// and which force moves it (an index into the forces given to [`Rigid::step_world`]).
#[derive(Clone, Copy, Debug)]
pub struct Thing { pub from: usize, pub count: usize, pub kind: ThingKind, pub bounce: f32, pub friction: f32, pub force: usize }

/// A world whose ringing moves it (mesh_view 0.1.42 `ring_field`): every strike leaves its speed² as ringing in both
/// bodies, which dies away as each one's material rings (`t60`, per body); the law — a force of p, v, t, s, r — is felt
/// by every moving body with r the sound field where it is: Σ over the other ringing bodies of energy × the direction
/// away from them / (distance² + RING_SOFT²). Sound and motion are one loop in one step: a strike rings, the ringing pushes, the push
/// strikes again.
pub struct Ring { pub law: Expr, pub t60: Vec<f32>, pub energy: Vec<f32> }
/// the ring field's softening (m): r = Σ e·d / (|d|² + RING_SOFT²)^(3/2)
pub const RING_SOFT: f32 = 0.05;

/// A contact as it happened (mesh_view 0.1.41): at a step, between bodies a and b (−1: the solid or the ground), a
/// strike (its speed into each other) or a step of sliding (its speed along each other), where
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event { pub step: u32, pub a: i32, pub b: i32, pub slide: bool, pub speed: f32, pub p: [f32; 3], pub frac: f32 }
// `frac` (0..1): when in its step the contact happened — for a strike, the end of the step less the time its approach
// speed takes to make the depth it is found at (V2-IMPL-50: the step alone is 4–8 ms, audible as a smeared onset); 0
// where it is not known (sliding steps, Jolt worlds)
/// sliding slower than this (m/s) is resting, not scraping
pub const MIN_SLIDE: f32 = 0.01;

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
    mover: Option<Mover>,
    /// with poses asked for and a moving solid: its plane after each step (nx, ny, nz, offset), for drawing it
    pub planes: Vec<f32>,
    /// with poses asked for and a moving shape: its pose after each step (x, y, z, qx, qy, qz, qw)
    pub solid_poses: Vec<f32>,
    /// a solid that is a surface (curved, still or moving): its triangles at the start (x, y, z; 3 indices), for drawing
    pub solid_mesh: Option<(Vec<f32>, Vec<u32>)>,
    /// a still floor under a still shape (solid = min(shape, plane)): n, d — drawn as the studio's floor
    pub floor: Option<[f32; 4]>,
    /// the next step
    pub at: u32,
    dt: f32,
    /// each body's force (an index into step_world's forces; 0 = the view's own)
    force_of: Vec<usize>,
    /// record each contact (strikes and sliding) in `events`
    pub record: bool,
    /// mesh_view 0.1.42: the world's ringing as a force (None: sound does not move it)
    pub ring: Option<Ring>,
    pub events: Vec<Event>,
}

/// A solid that moves: a plane (its normal at the start), or a shape carried by a pose fitted each step.
enum Mover {
    Plane { kb: RigidBodyHandle, n0: Vector, se: Expr },
    Shape { kb: RigidBodyHandle, se: Expr, pts: Vec<Vector>, pose: Pose },
}
/// points of a moving shape's surface its pose is fitted on
const FIT_POINTS: usize = 32;
/// how far (m, root mean square) a moving shape may be from its start shape and still be followed
const FIT_TOLERANCE: f32 = 0.01;

/// The pose that carries the start surface (`pts`) onto the solid's surface at time t with signals s: Gauss–Newton
/// from `from` (each point's distance to zero; its change by moving and turning about the pose's origin), `iters`
/// passes, damped (a motion the shape does not show — a ball turning on itself — is left as it was). Deterministic:
/// f64 sums in a fixed order, turns built with libm. Returns the pose and how far the last pass's starting pose was (rms).
fn fit_pose(se: &Expr, t: f32, s: [f32; 4], pts: &[Vector], from: Pose, iters: usize) -> (Pose, f32) {
    let sd = |p: Vector| se.eval(&Inputs { p: [p.x, p.y, p.z], n: [0.0; 3], t, s, r: [p.x, p.y, p.z], l: [0.0; 3] }).as_f();
    let mut pose = from;
    let mut rms = 0f32;
    // each pass measures how far the pose it starts from is (rms) and improves it; the last pass's measure is returned
    // (of the pose before its own improvement: a step's fit costs one pass)
    for it in 0..iters.max(1) {
        let (mut a, mut b, mut ss) = ([[0f64; 6]; 6], [0f64; 6], 0f64);
        for p in pts {
            let q = pose.transform_point(*p);
            let r = sd(q);
            ss += (r as f64) * (r as f64);
            const H: f32 = 1e-3;
            let g = Vector::new(sd(q + Vector::X * H) - r, sd(q + Vector::Y * H) - r, sd(q + Vector::Z * H) - r) / H;
            let m = (q - pose.translation).cross(g);
            let j = [g.x, g.y, g.z, m.x, m.y, m.z].map(|x| x as f64);
            for u in 0..6 { b[u] += j[u] * r as f64; for v in 0..6 { a[u][v] += j[u] * j[v] } }
        }
        rms = ((ss / pts.len().max(1) as f64).sqrt()) as f32;
        let _ = it;
        if rms < 1e-6 { break }
        // damped: (A + λ·(diag A + ε)) δ = −b
        let scale = (0..6).map(|u| a[u][u]).fold(0f64, f64::max).max(1e-12);
        for u in 0..6 { a[u][u] += 1e-3 * a[u][u] + 1e-2 * scale; b[u] = -b[u] }
        let Some(d) = solve6(a, b) else { break };
        let dx = Vector::new(d[0] as f32, d[1] as f32, d[2] as f32);
        let dt = Vector::new(d[3] as f32, d[4] as f32, d[5] as f32);
        let ang = dt.length();
        let turn = if ang > 1e-12 { let (sn, cs) = (libm::sinf(ang * 0.5), libm::cosf(ang * 0.5)); let ax = dt / ang * sn; Rotation::from_xyzw(ax.x, ax.y, ax.z, cs) } else { Rotation::IDENTITY };
        pose = Pose::from_parts(pose.translation + dx, (turn * pose.rotation).normalize());
    }
    (pose, rms)
}
/// Gaussian elimination with partial pivoting (6×6).
fn solve6(mut a: [[f64; 6]; 6], mut b: [f64; 6]) -> Option<[f64; 6]> {
    for c in 0..6 {
        let p = (c..6).max_by(|&i, &j| a[i][c].abs().partial_cmp(&a[j][c].abs()).unwrap_or(std::cmp::Ordering::Equal))?;
        if a[p][c].abs() < 1e-18 { return None }
        a.swap(c, p); b.swap(c, p);
        for r in c + 1..6 { let f = a[r][c] / a[c][c]; for k in c..6 { a[r][k] -= f * a[c][k] } b[r] -= f * b[c] }
    }
    let mut x = [0f64; 6];
    for c in (0..6).rev() { let mut v = b[c]; for k in c + 1..6 { v -= a[c][k] * x[k] } x[c] = v / a[c][c] }
    Some(x)
}

/// Mass properties of a convex hull at density 1, deterministically: volume, centre and inertia from tetrahedra (a fan
/// over each face from the first corner), principal axes by Jacobi rotations in f64 (square roots only, a fixed
/// number of sweeps), the frame as a quaternion by Shepperd's method. None for a flat hull.
fn hull_mass(cp: &ConvexPolyhedron) -> Option<MassProperties> {
    let pts = cp.points();
    let o = *pts.first()?;
    let (adj, faces) = (cp.vertices_adj_to_face(), cp.faces());
    let (mut m6, mut c24, mut cov) = (0f64, [0f64; 3], [[0f64; 3]; 3]);
    for f in faces {
        let (s0, n) = (f.first_vertex_or_edge as usize, f.num_vertices_or_edges as usize);
        if n < 3 { continue }
        let a = pts[adj[s0] as usize] - o;
        for k in 1..n - 1 {
            let (b, c) = (pts[adj[s0 + k] as usize] - o, pts[adj[s0 + k + 1] as usize] - o);
            let col = [[a.x as f64, a.y as f64, a.z as f64], [b.x as f64, b.y as f64, b.z as f64], [c.x as f64, c.y as f64, c.z as f64]];
            let det = col[0][0] * (col[1][1] * col[2][2] - col[1][2] * col[2][1]) - col[0][1] * (col[1][0] * col[2][2] - col[1][2] * col[2][0]) + col[0][2] * (col[1][0] * col[2][1] - col[1][1] * col[2][0]);
            m6 += det;
            for i in 0..3 { c24[i] += det * (col[0][i] + col[1][i] + col[2][i]) }
            // the tetrahedron's second moments about o: det/120 · (Σ vᵢvⱼ over its corners + (Σ v)(Σ v))
            for i in 0..3 { for j in 0..3 {
                let sv = (col[0][i] + col[1][i] + col[2][i]) * (col[0][j] + col[1][j] + col[2][j]);
                let vv = col[0][i] * col[0][j] + col[1][i] * col[1][j] + col[2][i] * col[2][j];
                cov[i][j] += det / 120.0 * (vv + sv);
            } }
        }
    }
    let mass = m6 / 6.0;
    if !(mass > 1e-15) { return None }
    let g = [c24[0] / (4.0 * m6), c24[1] / (4.0 * m6), c24[2] / (4.0 * m6)];
    // about the centre of mass, then the inertia tensor
    let mut c = [[0f64; 3]; 3];
    for i in 0..3 { for j in 0..3 { c[i][j] = cov[i][j] - mass * g[i] * g[j] } }
    let tr = c[0][0] + c[1][1] + c[2][2];
    let mut a = [[0f64; 3]; 3];
    for i in 0..3 { for j in 0..3 { a[i][j] = if i == j { tr - c[i][j] } else { -c[i][j] } } }
    // Jacobi: rotate away each off-diagonal entry in turn
    let mut v = [[1.0f64, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..12 {
        for (p, q) in [(0usize, 1usize), (0, 2), (1, 2)] {
            if a[p][q].abs() < 1e-30 { continue }
            let th = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
            let t = if th >= 0.0 { 1.0 } else { -1.0 } / (th.abs() + (th * th + 1.0).sqrt());
            let cs = 1.0 / (t * t + 1.0).sqrt();
            let sn = t * cs;
            for k in 0..3 { let (akp, akq) = (a[k][p], a[k][q]); a[k][p] = cs * akp - sn * akq; a[k][q] = sn * akp + cs * akq }
            for k in 0..3 { let (apk, aqk) = (a[p][k], a[q][k]); a[p][k] = cs * apk - sn * aqk; a[q][k] = sn * apk + cs * aqk }
            for k in 0..3 { let (vkp, vkq) = (v[k][p], v[k][q]); v[k][p] = cs * vkp - sn * vkq; v[k][q] = sn * vkp + cs * vkq }
        }
    }
    // a right-handed frame (columns of v are the axes)
    let det = v[0][0] * (v[1][1] * v[2][2] - v[1][2] * v[2][1]) - v[0][1] * (v[1][0] * v[2][2] - v[1][2] * v[2][0]) + v[0][2] * (v[1][0] * v[2][1] - v[1][1] * v[2][0]);
    if det < 0.0 { for row in v.iter_mut() { row[2] = -row[2] } }
    // Shepperd: the quaternion of the rotation whose columns are the axes
    let (m00, m11, m22) = (v[0][0], v[1][1], v[2][2]);
    let trace = m00 + m11 + m22;
    let (x, y, z, w) = if trace > 0.0 {
        let s = (trace + 1.0).sqrt() * 2.0;
        ((v[2][1] - v[1][2]) / s, (v[0][2] - v[2][0]) / s, (v[1][0] - v[0][1]) / s, 0.25 * s)
    } else if m00 > m11 && m00 > m22 {
        let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
        (0.25 * s, (v[0][1] + v[1][0]) / s, (v[0][2] + v[2][0]) / s, (v[2][1] - v[1][2]) / s)
    } else if m11 > m22 {
        let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
        ((v[0][1] + v[1][0]) / s, 0.25 * s, (v[1][2] + v[2][1]) / s, (v[0][2] - v[2][0]) / s)
    } else {
        let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
        ((v[0][2] + v[2][0]) / s, (v[1][2] + v[2][1]) / s, 0.25 * s, (v[1][0] - v[0][1]) / s)
    };
    let frame = Rotation::from_xyzw(x as f32, y as f32, z as f32, w as f32).normalize();
    let com = o + Vector::new(g[0] as f32, g[1] as f32, g[2] as f32);
    let principal = Vector::new(a[0][0].max(0.0) as f32, a[1][1].max(0.0) as f32, a[2][2].max(0.0) as f32);
    Some(MassProperties::with_principal_inertia_frame(com, mass as f32, principal, frame))
}

/// The plane a distance describes at time t with signals s, if it is one: (outward unit normal, offset), the plane
/// being n·p + offset = 0 (the distance changes evenly in p: read at the origin, one step along each axis and four
/// probes up to 4 m away).
fn plane_of(se: &Expr, t: f32, s: [f32; 4]) -> Option<(Vector, f32)> {
    let sd = |p: Vector| se.eval(&Inputs { p: [p.x, p.y, p.z], n: [0.0; 3], t, s, r: [p.x, p.y, p.z], l: [0.0; 3] }).as_f();
    let c0 = sd(Vector::ZERO);
    let g = Vector::new(sd(Vector::X) - c0, sd(Vector::Y) - c0, sd(Vector::Z) - c0);
    let probes = [Vector::new(2.3, -1.7, 0.9), Vector::new(-3.1, 2.2, -2.6), Vector::new(0.4, 3.3, 2.8), Vector::new(-1.2, -2.9, 3.4)];
    // and a grid through the space a work stands in (half-metre steps to 2 m): a shape standing on a floor,
    // min(shape, plane), read as the plane alone from the four far probes (Shards' basin vanished; only its floor)
    let grid = (0..9 * 9 * 9).map(|i| Vector::new((i % 9) as f32 * 0.5 - 2.0, ((i / 9) % 9) as f32 * 0.5 - 2.0, (i / 81) as f32 * 0.5 - 2.0));
    let even = g.length() > 1e-6 && c0.is_finite() && probes.iter().copied().chain(grid).all(|p| (sd(p) - (c0 + g.dot(p))).abs() <= 1e-4 * (1.0 + p.length()));
    even.then(|| (g / g.length(), c0 / g.length()))
}

/// The solid as drawn: over the box its surface actually fills (from the collision surface `coarse`, a little
/// wider), not the whole reach the collisions need, so the same cells are much finer where the eye is (a bowl in a
/// 3.6 m box drew 5.6 cm cells and a stepped wall; over its own 1.3 m, 1 cm); then put on the surface itself.
pub(crate) fn drawn_solid(se: &Expr, reach: f32, coarse: &[f32], prev: [f32; 4]) -> (Vec<f32>, Vec<u32>) {
    let fill = coarse.iter().fold(0f32, |m, x| m.max(x.abs()));
    let half = if fill > 0.0 { (fill * 1.04 + 0.02).min(reach) } else { reach };
    let (mut dv, df) = renat_ir::polygon::polygonize_with(se, half, DRAW_CELLS, prev);
    renat_ir::polygon::refine(se, &mut dv, prev, 0.0, 2.0 * half / DRAW_CELLS as f32);
    // then lighter within 1.2 mm (meshoptimizer: Quicksilver's bowl 469k → 13.5k triangles, the same picture)
    #[cfg(not(target_arch = "wasm32"))]
    { crate::lighten::simplify_mesh(&dv, &df, 0.0012) }
    #[cfg(target_arch = "wasm32")]
    { (dv, df) }
}

/// [`plane_of`] as plain numbers (n, d), for the soft forms
pub(crate) fn plane_of_pub(se: &Expr, t: f32, s: [f32; 4]) -> Option<([f32; 3], f32)> { plane_of(se, t, s).map(|(n, d)| ([n.x, n.y, n.z], d)) }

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
        Rigid::world(rest, faces, solid, prev, bounce, friction, damping, dt, joints, &[])
    }
    /// [`Rigid::with_joints`] for one world of things (mesh_view ≥ 0.1.35): the vertices of several views, each a
    /// [`Thing`] with its own way of moving, bounce, friction and force, all in one Rapier world (they land on,
    /// strike and rest against each other and the solid). `things` empty: the whole form is one thing of pieces.
    #[allow(clippy::too_many_arguments)]
    pub fn world(rest: &[f32], faces: &[u32], solid: Option<&Expr>, prev: [f32; 4], bounce: f32, friction: f32, damping: f32, dt: f32, joints: Joints, things: &[Thing]) -> Result<Rigid, String> {
        let n = rest.len() / 3;
        if n == 0 || rest.len() % 3 != 0 { return Err("positions: 3 numbers per point".into()) }
        if !(dt > 0.0 && dt.is_finite()) { return Err("dt must be > 0".into()) }
        let (mut owner, mut count) = pieces(n, faces);
        // each body's thing: its way of moving, bounce, friction and force (one thing of pieces without a world)
        let mut kind_of = vec![ThingKind::Pieces; count];
        let mut feel = vec![(bounce, friction); count];
        let mut force_of = vec![0usize; count];
        if !things.is_empty() {
            // a whole or still thing is one body; a thing of pieces keeps its pieces. Numbered by first vertex, as
            // pieces are (a world of one thing of pieces numbers them as before)
            let thing_of = |i: usize| things.iter().position(|t| i >= t.from && i < t.from + t.count).unwrap_or(0);
            let mut ids: std::collections::BTreeMap<(usize, u32), u32> = std::collections::BTreeMap::new();
            let (mut k2, mut f2, mut fo2) = (Vec::new(), Vec::new(), Vec::new());
            for i in 0..n {
                let t = thing_of(i);
                let th = things[t];
                let key = (t, if th.kind == ThingKind::Pieces { owner[i] } else { u32::MAX });
                let next = ids.len() as u32;
                let id = *ids.entry(key).or_insert_with(|| { k2.push(th.kind); f2.push((th.bounce.clamp(0.0, 1.0), th.friction.clamp(0.0, 1.0))); fo2.push(th.force); next });
                owner[i] = id;
            }
            count = ids.len(); kind_of = k2; feel = f2; force_of = fo2;
        }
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
            let (bounce, friction) = feel[b];
            if kind_of[b] == ThingKind::Still {
                // a still thing: its own triangles, held where they are (exact: a bowl is a bowl, not its hull)
                let local_of: std::collections::BTreeMap<u32, u32> = m.iter().enumerate().map(|(k, &i)| (i, k as u32)).collect();
                let tris: Vec<[u32; 3]> = faces.chunks_exact(3).filter_map(|f| Some([*local_of.get(&f[0])?, *local_of.get(&f[1])?, *local_of.get(&f[2])?])).collect();
                let h = bodies.insert(RigidBodyBuilder::fixed().translation(ov).build());
                if !tris.is_empty() {
                    let col = ColliderBuilder::trimesh(local.clone(), tris).map_err(|e| format!("still thing: {e:?}"))?;
                    colliders.insert_with_parent(col.restitution(bounce).friction(friction).user_data(b as u128 + 1).build(), h, &mut bodies);
                }
                handles.push(h);
                origin.push(o);
                continue;
            }
            let h = bodies.insert(RigidBodyBuilder::dynamic().translation(ov).linear_damping(damping).angular_damping(damping).ccd_enabled(true).build());
            // the piece's convex hull; a flat or single-point piece: its box (at least 1 cm thick)
            // the hull of at most HULL_POINTS of its vertices (spread evenly over them): a round piece's hull of every
            // vertex has hundreds of faces, and its contacts with a moving surface cost most of a step
            // (the full hull's own corners, spread evenly when there are more: a box keeps its eight)
            let corners: Vec<Vector> = ColliderBuilder::convex_hull(&local).and_then(|c| c.shape.as_convex_polyhedron().map(|h| h.points().to_vec())).unwrap_or_else(|| local.clone());
            let hull_pts: Vec<Vector> = corners.iter().step_by(corners.len().div_ceil(HULL_POINTS).max(1)).copied().collect();
            let shape = ColliderBuilder::convex_hull(&hull_pts).filter(|_| local.len() >= 4).unwrap_or_else(|| {
                let (mut lo, mut hi) = (Vector::splat(f32::MAX), Vector::splat(f32::MIN));
                for p in &local { lo = lo.min(*p); hi = hi.max(*p) }
                let half = ((hi - lo) * 0.5).max(Vector::splat(0.005));
                ColliderBuilder::cuboid(half.x, half.y, half.z).translation((hi + lo) * 0.5)
            });
            let mut col = shape.restitution(bounce).friction(friction).density(1.0).user_data(b as u128 + 1).build();
            // a slender piece turns about its length as if it were no more than ten times as slender: its smallest
            // moment of inertia is raised to a tenth of its largest (the usual guard for thin bodies; a tube a hundred
            // times thinner about its axis than across was spun up without end by the solver)
            // (a hull's mass, centre and principal axes computed here: parry's 3×3 eigen solver calls the platform's
            // acos and cos, which differ in the last place between Linux and Windows, and a piece whose inertia is not
            // already diagonal then moved differently on each)
            let mp = col.shape().as_convex_polyhedron().and_then(hull_mass).unwrap_or_else(|| col.mass_properties());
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
        // without edges, so a piece thrown far still lands; a moving solid (one that reads t or s1..s4) is carried by a
        // kinematic body (it pushes, lifts and tips what rests on it, with its own speed): a plane as a half-space, any
        // other shape as its start surface, fitted each step; a curved solid's surface is taken inside a cube around
        // the form (1.6 times its reach, 1..20 m half), 64 cells a side
        let mut mover: Option<Mover> = None;
        let mut solid_mesh: Option<(Vec<f32>, Vec<u32>)> = None;
        let mut floor: Option<[f32; 4]> = None;
        let mut ground_body: Option<RigidBodyHandle> = None;
        let groups = InteractionGroups::new(Group::GROUP_1, Group::ALL, InteractionTestMode::And);
        if let Some(se) = solid {
            let moving = se.uses_time || !se.signals.is_empty();
            let here = plane_of(se, 0.0, prev);
            if moving && here.is_some() && [(1.7, [0.3, -0.8, 1.1, 0.5]), (4.2, [1.0; 4]), (9.1, [-1.0, 0.5, 0.0, 2.0])].iter().all(|(t, s)| plane_of(se, *t, *s).is_some()) {
                let (n0, d0) = here.unwrap();
                let kb = bodies.insert(RigidBodyBuilder::kinematic_position_based().translation(-n0 * d0).build());
                colliders.insert_with_parent(ColliderBuilder::new(SharedShape::halfspace(n0)).restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build(), kb, &mut bodies);
                mover = Some(Mover::Plane { kb, n0, se: se.clone() });
                ground_body = Some(kb);
            } else if moving {
                // a shape that moves as one (a bowl that tips, a paddle that turns): its surface at the start, carried by
                // a kinematic body whose pose is found each step by fitting that surface to the solid's distance then
                // (Gauss–Newton over its sample points); a solid that changes shape is refused with the reason
                let half = (extent * 1.6).clamp(1.0, 20.0);
                let (v, f) = renat_ir::polygon::polygonize_with(se, half, 64, prev);
                if f.is_empty() { return Err("the moving solid has no surface near the form".into()) }
                let verts: Vec<Vector> = v.chunks_exact(3).map(|c| Vector::new(c[0], c[1], c[2])).collect();
                let step = verts.len().div_ceil(FIT_POINTS).max(1);
                let pts: Vec<Vector> = verts.iter().step_by(step).copied().collect();
                // can it be followed? from the start over five seconds (signals as at the start)
                let mut pose = Pose::IDENTITY;
                for k in 1..=50 {
                    let (next, rms) = fit_pose(se, k as f32 * 0.1, prev, &pts, pose, 8);
                    if rms > FIT_TOLERANCE { return Err(format!("a moving solid that pieces land on must keep its shape as it moves (a plane, or a shape that turns and travels): at {:.1} s it is {:.3} m off", k as f32 * 0.1, rms)) }
                    pose = next;
                }
                let tris: Vec<[u32; 3]> = f.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
                solid_mesh = Some(drawn_solid(se, half, &v, prev)); // drawn finer than it collides, on the surface itself
                let kb = bodies.insert(RigidBodyBuilder::kinematic_position_based().build());
                colliders.insert_with_parent(ColliderBuilder::trimesh(verts, tris).map_err(|e| format!("solid: {e:?}"))?.restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build(), kb, &mut bodies);
                mover = Some(Mover::Shape { kb, se: se.clone(), pts, pose: Pose::IDENTITY });
                ground_body = Some(kb);
            } else if let Some((n, d)) = here {
                colliders.insert(ColliderBuilder::new(SharedShape::halfspace(n)).translation(-n * d).restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build());
            } else {
                // a shape on a floor, min(shape, plane): the floor a half-space (edgeless: what rolls off the shape still
                // lands) and drawn as the studio's floor, the shape alone a surface (as soft forms do)
                let split = renat_ir::min_parts(se).and_then(|(a, b)| {
                    if let Some(p) = plane_of(&b, 0.0, prev) { Some((a, p)) } else { plane_of(&a, 0.0, prev).map(|p| (b, p)) }
                });
                let shape_e;
                let se = if let Some((a, (n, d))) = split {
                    colliders.insert(ColliderBuilder::new(SharedShape::halfspace(n)).translation(-n * d).restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build());
                    floor = Some([n.x, n.y, n.z, d]);
                    shape_e = a; &shape_e
                } else { se };
                // a still curved solid reaches farther (3 times the form's reach): what rolls away still finds ground
                let half = (extent * 3.0).clamp(1.5, 30.0);
                let (v, f) = renat_ir::polygon::polygonize_with(se, half, 96, prev);
                if !f.is_empty() {
                    let verts: Vec<Vector> = v.chunks_exact(3).map(|c| Vector::new(c[0], c[1], c[2])).collect();
                    let tris: Vec<[u32; 3]> = f.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
                    solid_mesh = Some(drawn_solid(se, half, &v, prev)); // drawn finer than it collides, on the surface itself
                    let floor = ColliderBuilder::trimesh(verts, tris).map_err(|e| format!("solid: {e:?}"))?;
                    colliders.insert(floor.restitution(bounce).friction(friction).user_data(0).collision_groups(groups).build());
                }
            }
        }
        let mut ij = ImpulseJointSet::new();
        if joints.kind != JointKind::None && joints.reach > 0.0 {
            let make = |a: Vector, b: Vector| -> GenericJoint {
                match joints.kind { JointKind::Weld => FixedJointBuilder::new().local_anchor1(a).local_anchor2(b).contacts_enabled(false).build().into(),
                    JointKind::Hinge => RevoluteJointBuilder::new(Vector::new(joints.axis[0], joints.axis[1], joints.axis[2])).local_anchor1(a).local_anchor2(b).contacts_enabled(false).build().into(),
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
                    // a piece hung from the solid by a ball no longer touches it (a chime does not rub its ceiling); a hinged
                    // or welded one still does (a seesaw's plank stops on the ground)
                    if joints.kind == JointKind::Ball {
                        let cs: Vec<ColliderHandle> = bodies[handles[b]].colliders().to_vec();
                        for c in cs { colliders[c].set_collision_groups(InteractionGroups::new(Group::GROUP_2, Group::ALL ^ Group::GROUP_1, InteractionTestMode::And)) }
                    }
                }
            }
        }
        let params = IntegrationParameters { dt, ..Default::default() };
        Ok(Rigid { bodies, colliders, pipeline: PhysicsPipeline::new(), islands: IslandManager::new(), broad: DefaultBroadPhase::new(), narrow: NarrowPhase::new(),
            ij, mj: MultibodyJointSet::new(), soft: SoftBodySet::new(), ccd: CCDSolver::new(), params, handles, owner, origin,
            rest: rest.to_vec(), touching: BTreeSet::new(), mover, planes: Vec::new(), solid_poses: Vec::new(), solid_mesh, floor, at: 0, dt, force_of, record: false, ring: None, events: Vec::new() })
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
    pub fn step_struck(&mut self, force: &Expr, sig: &[[f32; 4]], poses: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>, Vec<i32>) {
        self.step_world(&[force], sig, poses)
    }
    /// [`Rigid::step_struck`] for a world: each body moved by its own thing's force (`forces[thing.force]`).
    pub fn step_world(&mut self, forces: &[&Expr], sig: &[[f32; 4]], mut poses: Option<&mut Vec<f32>>) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>, Vec<i32>) {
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
                if body.is_fixed() { continue }
                let force = forces.get(self.force_of[b]).copied().unwrap_or(forces[0]);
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
            // the world's ringing as a force (0.1.42): r = Σ others' energy × direction away from them / distance²
            if let Some(ring) = &self.ring {
                let cs: Vec<Vector> = self.handles.iter().map(|h| self.bodies[*h].center_of_mass()).collect();
                for (b, h) in self.handles.iter().enumerate() {
                    if self.bodies[*h].is_fixed() { continue }
                    let mut r = Vector::ZERO;
                    for (i, c) in cs.iter().enumerate() {
                        let e = ring.energy.get(i).copied().unwrap_or(0.0);
                        if i == b || e <= 0.0 { continue }
                        let d = cs[b] - *c;
                        // softened over 5 cm (a thing's own size): at touching distance 1/d² would throw a neighbour
                        // across the room (measured: the law went from no effect to spheres 4.5 m away between k = 0.03 and 0.1)
                        let l2 = d.length_squared() + RING_SOFT * RING_SOFT;
                        r += d * (e / (l2 * l2.sqrt()));
                    }
                    let body = &mut self.bodies[*h];
                    let (c, v, mass) = (cs[b], body.linvel(), body.mass());
                    let a = ring.law.eval(&Inputs { p: [c.x, c.y, c.z], n: [v.x, v.y, v.z], t, s: *s, r: [r.x, r.y, r.z], l: [0.0; 3] }).as_v3();
                    if a.iter().all(|x| x.is_finite()) { body.add_force(Vector::new(a[0], a[1], a[2]) * mass, true) }
                }
            }
            // a moving solid where it is at the end of this step (its speed is the change)
            match &mut self.mover {
                Some(Mover::Plane { kb, n0, se }) => {
                    if let Some((n, d)) = plane_of(se, (self.at + 1) as f32 * self.dt, *s) {
                        self.bodies[*kb].set_next_kinematic_position(Pose::from_parts(-n * d, Rotation::from_rotation_arc(*n0, n)));
                        if poses.is_some() { self.planes.extend_from_slice(&[n.x, n.y, n.z, d]) }
                    }
                }
                Some(Mover::Shape { kb, se, pts, pose }) => {
                    // from where it was: a few steps of the fit (a shape that stops being followed stays where it was)
                    let (next, rms) = fit_pose(se, (self.at + 1) as f32 * self.dt, *s, pts, *pose, 1);
                    if rms <= FIT_TOLERANCE * 4.0 { *pose = next }
                    self.bodies[*kb].set_next_kinematic_position(*pose);
                    if poses.is_some() { let (t, q) = (pose.translation, pose.rotation); self.solid_poses.extend_from_slice(&[t.x, t.y, t.z, q.x, q.y, q.z, q.w]) }
                }
                None => {}
            }
            // each piece's motion before the step: the speed of a new contact is the one it came in with
            let before: Vec<(Vector, Vector, Vector)> = self.handles.iter().map(|h| { let b = &self.bodies[*h]; (b.linvel(), b.angvel(), b.center_of_mass()) }).collect();
            // where each collider was before the step (recording only): a strike's moment inside the step is the time of
            // impact of the two shapes cast from there with their speeds (parry's cast_shapes)
            let pre: std::collections::HashMap<ColliderHandle, Pose> = if self.record { self.colliders.iter().map(|(h, c)| (h, *c.position())).collect() } else { Default::default() };
            self.pipeline.step(gravity, &self.params, &mut self.islands, &mut self.broad, &mut self.narrow, &mut self.bodies, &mut self.colliders,
                &mut self.ij, &mut self.mj, &mut self.soft, &mut self.ccd, &(), &());
            let mut now = BTreeSet::new();
            for pair in self.narrow.contact_pairs() {
                if !pair.has_any_active_contact() { continue }
                let (c1, c2) = (&self.colliders[pair.collider1], &self.colliders[pair.collider2]);
                let (a, b) = (c1.user_data as u32, c2.user_data as u32);
                let key = (a.min(b), a.max(b));
                let vel = |u: u32, p: Vector| if u == 0 { Vector::ZERO } else { let (l, w, c) = before[u as usize - 1]; l + w.cross(p - c) };
                if !now.insert(key) { continue }
                if self.touching.contains(&key) {
                    // still touching: sliding along each other (mesh_view 0.1.41 contact events: a scrape step)
                    if self.record {
                        let (mut slide, mut at) = (0f32, Vector::ZERO);
                        for m in pair.manifolds() {
                            let nrm = m.data.normal;
                            for c in &m.points { let w = c1.position().transform_point(c.local_p1); let rv = vel(a, w) - vel(b, w); let t = rv - nrm * rv.dot(nrm); if t.length() > slide { slide = t.length(); at = w } }
                        }
                        if slide > MIN_SLIDE { self.events.push(Event { step: self.at as u32, a: a as i32 - 1, b: b as i32 - 1, slide: true, speed: slide, p: [at.x, at.y, at.z], frac: 0.0 }) }
                    }
                    continue
                }
                // the speed into each other at the deepest contact, from their motion before the step
                let mut sp = 0f32;
                let mut at = Vector::ZERO;
                let mut depth = 0f32;
                for m in pair.manifolds() {
                    let nrm = m.data.normal;
                    for c in &m.points { let w = c1.position().transform_point(c.local_p1); let v = (vel(a, w) - vel(b, w)).dot(nrm); if v > sp { sp = v; at = w; depth = (-c.dist).max(0.0) } }
                }
                let _ = depth;
                let frac = if self.record && sp >= MIN_STRIKE {
                    let lin = |u: u32| if u == 0 { Vector::ZERO } else { before[u as usize - 1].0 };
                    match (pre.get(&pair.collider1), pre.get(&pair.collider2)) {
                        (Some(p1), Some(p2)) => {
                            let opts = rapier3d::parry::query::ShapeCastOptions { max_time_of_impact: self.dt, target_distance: 0.0, stop_at_penetration: true, compute_impact_geometry_on_penetration: false };
                            match rapier3d::parry::query::cast_shapes(p1, lin(a), c1.shape(), p2, lin(b), c2.shape(), opts) {
                                Ok(Some(hit)) => (hit.time_of_impact / self.dt).clamp(0.0, 1.0),
                                _ => 0.0,
                            }
                        }
                        _ => 0.0,
                    }
                } else { 0.0 };
                if self.record && sp >= MIN_STRIKE { self.events.push(Event { step: self.at as u32, a: a as i32 - 1, b: b as i32 - 1, slide: false, speed: sp, p: [at.x, at.y, at.z], frac }) }
                // pieces lying against each other touch and part from step to step: only a contact that comes with
                // some speed (5 cm/s) is a strike; a slower one stays touching without sounding
                if sp < MIN_STRIKE { now.remove(&key); continue }
                if let Some(ring) = &mut self.ring { for u in [a, b] { if u > 0 { if let Some(e) = ring.energy.get_mut(u as usize - 1) { *e += sp * sp } } } }
                hits[k] += 1;
                impact[k] += sp.max(0.0);
                if struck[k] < 0 || sp > hardest[k] {
                    let speed = |u: u32| if u == 0 { f32::MAX } else { before[u as usize - 1].0.length() };
                    let hit = if a == 0 { b } else if b == 0 { a } else if speed(a) <= speed(b) { a } else { b };
                    struck[k] = hit as i32 - 1; hardest[k] = sp;
                }
            }
            self.touching = now;
            if let Some(ring) = &mut self.ring { for (e, t60) in ring.energy.iter_mut().zip(&ring.t60) { *e *= (-6.9078 * self.dt / t60.max(1e-3)).exp() } }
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
    const MOBILE_DIGESTS: (u64, u64, u64) = (0x4875_8410_8d1d_c0d5, 0xb5be_034d_000f_0906, 0xb891_2ce2_dcc8_7cbe);
    const MOBILE_TRIAL_DIGESTS: (u64, u64) = (0x14e3_23e4_11ac_5fe6, 0xeb3b_9e12_534a_2162);
    const CHAIN_DIGEST: u64 = 0xe100_20b8_e958_a893;
    const DISH_DIGEST: u64 = 0x7c0a_4fac_d907_6925;
    const DIGEST: u64 = 0x2df6_de64_b0e7_b09e;
    const WORLD_DIGEST: u64 = 0x7b45_1cb5_102b_df61;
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
        let mut r = Rigid::with_joints(&v, &f, Some(&solid), [0.0; 4], 0.2, 0.5, 0.0, 1.0 / 120.0, Joints { kind: JointKind::Ball, reach: 0.06, axis: [0.0; 3] }).unwrap();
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
        // the same bits on every machine (joints too)
        let mut dg: u64 = 0xcbf29ce484222325;
        for x in &poses { for b in x.to_bits().to_le_bytes() { dg = (dg ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("chain digest {dg:016x}");
        assert_eq!(dg, CHAIN_DIGEST, "a hung chain differs from the Linux run");
        // welded: the pushed chain moves as one stiff piece (the bottom stays under the top)
        let mut w = Rigid::with_joints(&v, &f, None, [0.0; 4], 0.2, 0.5, 0.0, 1.0 / 120.0, Joints { kind: JointKind::Weld, reach: 0.06, axis: [0.0; 3] }).unwrap();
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
        // a moving solid that changes its shape (a standing wave; a travelling one is a shape that moves) is refused
        let wave = renat_ir::compile("p.z + 0.5 - 0.2 * sin(p.x * 3) * sin(t * 2)", renat_ir::Ty::F).unwrap();
        assert!(Rigid::new(&v, &f, Some(&wave), [0.0; 4], 0.0, 0.1, 0.0, 1.0 / 120.0).err().unwrap().contains("keep its shape"));
        // a bowl that slides along x as one shape (it keeps its shape): followed, and the cube in it goes along
        let (mut v2, mut f2) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, -0.85], 0.08, &mut v2, &mut f2);
        let bowl = renat_ir::compile("p.z + 1 - 0.8 * ((p.x - 0.4 * t) * (p.x - 0.4 * t) + p.y * p.y)", renat_ir::Ty::F).unwrap();
        let mut r = Rigid::new(&v2, &f2, Some(&bowl), [0.0; 4], 0.0, 0.6, 0.5, 1.0 / 120.0).unwrap();
        let mut p = Vec::new();
        r.step(&g, &vec![[0.0; 4]; 360], Some(&mut p));
        let e = &p[p.len() - 7..];
        assert!((e[0] - 1.2).abs() < 0.15, "carried with the bowl to x ≈ 1.2: {e:?}");
        assert_eq!(r.solid_poses.len(), 360 * 7, "the bowl's pose per step");
        assert!((r.solid_poses[r.solid_poses.len() - 7] - 1.2).abs() < 0.02, "the bowl followed: {}", r.solid_poses[r.solid_poses.len() - 7]);
    }
    /// A dish turned by sin and cos of s1 (a moving shape followed by fitting), with a cube in it: the same bits on
    /// every machine (the field language's sin, cos, exp, log, pow are libm's, not the platform's: a PC film of
    /// Pebble tray struck other pebbles than Linux until they were)
    /// One world of things (mesh_view 0.1.35): a still slab (its own triangles), a cube that moves as one body under
    /// its own force, and two cubes of pieces under another — they land on the slab and on each other, each moved by
    /// its own thing's force; the run pinned to the Linux digest
    #[test]
    fn a_world_of_things_lands_on_its_still_thing_the_same_everywhere() {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.0, 0.0, -0.1], 0.1, &mut v, &mut f); // the slab: 0.2 m thick (scaled flat below)
        for c in v.chunks_exact_mut(3) { c[0] *= 8.0; c[1] *= 8.0 }
        cube([0.0, 0.0, 0.6], 0.1, &mut v, &mut f); // a whole cube
        cube([0.3, 0.0, 0.4], 0.05, &mut v, &mut f); cube([0.3, 0.0, 0.8], 0.05, &mut v, &mut f); // pieces
        let things = [Thing { from: 0, count: 8, kind: ThingKind::Still, bounce: 0.2, friction: 0.8, force: 0 },
            Thing { from: 8, count: 8, kind: ThingKind::Whole, bounce: 0.1, friction: 0.6, force: 1 },
            Thing { from: 16, count: 16, kind: ThingKind::Pieces, bounce: 0.4, friction: 0.5, force: 2 }];
        let none = renat_ir::compile_motion("vec3(0, 0, 0)").unwrap();
        let fall = renat_ir::compile_motion("vec3(0, 0, -9.8)").unwrap();
        let drift = renat_ir::compile_motion("vec3(-1.5, 0, -9.8)").unwrap();
        let mut r = Rigid::world(&v, &f, None, [0.0; 4], 0.5, 0.5, 0.1, 1.0 / 120.0, Joints::default(), &things).unwrap();
        assert_eq!(r.count(), 4, "a still slab, a whole cube, two pieces");
        let mut p = Vec::new();
        let (h, i, _, _) = r.step_world(&[&none, &fall, &drift], &vec![[0.0; 4]; 360], Some(&mut p));
        let last = &p[p.len() - 28..];
        assert!((last[0] - 0.0).abs() < 1e-6 && (last[2] - (-0.1)).abs() < 1e-6, "the slab stays: {:?}", &last[..3]);
        assert!((last[7 + 2] - 0.1).abs() < 0.01, "the whole cube rests on the slab's top (z = 0): {}", last[9]);
        assert!(last[14] < 0.25 && last[21] < 0.25, "the pieces drift (−x) as their force says: {} {}", last[14], last[21]);
        assert!(h.iter().sum::<u32>() >= 3, "they land");
        let mut d: u64 = 0xcbf29ce484222325;
        for x in p.iter().chain(i.iter()) { for b in x.to_bits().to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } }
        for x in &h { for b in x.to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("world digest {d:016x}");
        assert_eq!(d, WORLD_DIGEST, "a world of things differs from the Linux run");
    }
    #[test]
    fn a_turning_dish_gives_the_same_bits_everywhere() {
        let (mut v, mut f) = (Vec::new(), Vec::new());
        cube([0.2, 0.0, -0.3], 0.08, &mut v, &mut f);
        let dish = renat_ir::compile("(sin(s1) * p.x + cos(s1) * p.z) + 0.4 - 0.4 * ((cos(s1) * p.x - sin(s1) * p.z) * (cos(s1) * p.x - sin(s1) * p.z) + p.y * p.y)", renat_ir::Ty::F).unwrap();
        let g = renat_ir::compile_motion("vec3(0.3 * sin(t * 3.0), 0, -9.8 + exp(-t))").unwrap();
        let mut r = Rigid::new(&v, &f, Some(&dish), [0.0; 4], 0.2, 0.2, 0.1, 1.0 / 120.0).unwrap();
        let sig: Vec<[f32; 4]> = (0..480).map(|k| [0.3 * libm::sinf(k as f32 / 50.0), 0.0, 0.0, 0.0]).collect();
        let mut p = Vec::new();
        let (h, i, _) = r.step(&g, &sig, Some(&mut p));
        let mut d: u64 = 0xcbf29ce484222325;
        for x in p.iter().chain(i.iter()).chain(r.solid_poses.iter()) { for b in x.to_bits().to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } }
        for x in &h { for b in x.to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("dish digest {d:016x}");
        assert_eq!(d, DISH_DIGEST, "a turning dish differs from the Linux run");
    }
    /// A small mobile (an arm hung by a stem, a plate hung from the arm's end) made from a field like the trial's: its
    /// surface (polygonised and snapped) and its run each pinned to the Linux digest, to tell which differs elsewhere
    #[test]
    fn a_small_mobile_gives_the_same_bits_everywhere() {
        let src = "min(min(max(length(vec3(0, p.y, p.z - 0.78)) - 0.016, abs(p.x) - 0.62), max(length(vec3(p.x - 0.08, p.y, 0)) - 0.016, abs(p.z - 0.8775) - 0.0975)), min(max(length(vec3(p.x + 0.62, 0, p.z - 0.5)) - 0.17, abs(p.y) - 0.01), max(length(vec3(p.x + 0.62, p.y, 0)) - 0.016, abs(p.z - 0.6145) - 0.1145)))";
        let field = renat_ir::compile(src, renat_ir::Ty::F).unwrap();
        let (mut v, f) = renat_ir::polygon::polygonize_with(&field, 1.05, 128, [0.0; 4]);
        let mut dm: u64 = 0xcbf29ce484222325;
        for x in &v { for b in x.to_bits().to_le_bytes() { dm = (dm ^ b as u64).wrapping_mul(0x100000001b3) } }
        renat_ir::polygon::refine(&field, &mut v, [0.0; 4], 0.0, 2.1 / 128.0);
        let mut ds: u64 = 0xcbf29ce484222325;
        for x in &v { for b in x.to_bits().to_le_bytes() { ds = (ds ^ b as u64).wrapping_mul(0x100000001b3) } }
        let solid = renat_ir::compile("1.0 - p.z", renat_ir::Ty::F).unwrap();
        let force = renat_ir::compile_motion("(0.6 + 5.0 * (1.0 - r.z)) * (vec3(s1, s2, 0.0) - v) + vec3(0.0, 0.0, -9.8)").unwrap();
        let mut r = Rigid::with_joints(&v, &f, Some(&solid), [0.0; 4], 0.4, 0.2, 0.08, 1.0 / 240.0, Joints { kind: JointKind::Ball, reach: 0.05, axis: [0.0; 3] }).unwrap();
        assert_eq!(r.count(), 2);
        let sig: Vec<[f32; 4]> = (0..960).map(|k| { let t = k as f32 / 240.0; [libm::sinf(t * 1.3) * 1.2, libm::cosf(t * 0.7) * 0.9, 0.0, 0.0] }).collect();
        let mut p = Vec::new();
        r.step(&force, &sig, Some(&mut p));
        let mut dp: u64 = 0xcbf29ce484222325;
        for x in &p { for b in x.to_bits().to_le_bytes() { dp = (dp ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("mobile digests mesh {dm:016x} snapped {ds:016x} run {dp:016x}");
        assert_eq!((dm, ds, dp), MOBILE_DIGESTS, "mesh, snapped mesh, run");
    }
    /// The Mobile trial's own form (five pieces, plates with many hull corners): its hulls' corners and its run pinned
    /// to the Linux digests
    #[test]
    fn the_mobile_trial_gives_the_same_bits_everywhere() {
        let field = renat_ir::compile("min(min(min(max(length(vec3(0, p.y, p.z - (0.78))) - 0.016, abs(p.x - (0)) - 0.62), max(length(vec3(p.x - (0.08), p.y, 0)) - 0.016, abs(p.z - (0.8775)) - 0.09749999999999998)), min(max(length(vec3(p.x - (-0.62), 0, p.z - (0.5))) - 0.17, abs(p.y) - 0.01), max(length(vec3(p.x - (-0.62), p.y, 0)) - 0.016, abs(p.z - (0.6145)) - 0.11449999999999999))), min(min(max(length(vec3(0, p.y, p.z - (0.42))) - 0.016, abs(p.x - (0.625)) - 0.32499999999999996), max(length(vec3(p.x - (0.62), p.y, 0)) - 0.016, abs(p.z - (0.5745)) - 0.1545)), min(min(max(length(vec3(p.x - (0.3), 0, p.z - (0.2))) - 0.12, abs(p.y) - 0.01), max(length(vec3(p.x - (0.3), p.y, 0)) - 0.016, abs(p.z - (0.2845)) - 0.08449999999999999)), min(max(length(vec3(p.x - (0.95), 0, p.z - (0.16))) - 0.14, abs(p.y) - 0.01), max(length(vec3(p.x - (0.95), p.y, 0)) - 0.016, abs(p.z - (0.2645)) - 0.1045)))))", renat_ir::Ty::F).unwrap();
        let (mut v, f) = renat_ir::polygon::polygonize_with(&field, 1.05, 128, [0.0; 4]);
        renat_ir::polygon::refine(&field, &mut v, [0.0; 4], 0.0, 2.1 / 128.0);
        let solid = renat_ir::compile("1.0 - p.z", renat_ir::Ty::F).unwrap();
        let force = renat_ir::compile_motion("(0.6 + 5.0 * (1.0 - r.z)) * (vec3(s1, s2, 0.0) - v) + vec3(0.0, 0.0, -9.8)").unwrap();
        let mut r = Rigid::with_joints(&v, &f, Some(&solid), [0.0; 4], 0.4, 0.2, 0.08, 1.0 / 240.0, Joints { kind: JointKind::Ball, reach: 0.05, axis: [0.0; 3] }).unwrap();
        assert_eq!(r.count(), 5);
        let mut dh: u64 = 0xcbf29ce484222325;
        for h in &r.handles { for c in r.bodies[*h].colliders() { if let Some(cp) = r.colliders[*c].shape().as_convex_polyhedron() { for q in cp.points() { for x in [q.x, q.y, q.z] { for b in x.to_bits().to_le_bytes() { dh = (dh ^ b as u64).wrapping_mul(0x100000001b3) } } } } } }
        let sig: Vec<[f32; 4]> = (0..2400).map(|k| { let t = k as f32 / 240.0; [libm::sinf(t * 0.9) * 1.2, libm::cosf(t * 0.6) * 0.9, 0.0, 0.0] }).collect();
        let mut p = Vec::new();
        r.step(&force, &sig, Some(&mut p));
        let mut dp: u64 = 0xcbf29ce484222325;
        for x in &p { for b in x.to_bits().to_le_bytes() { dp = (dp ^ b as u64).wrapping_mul(0x100000001b3) } }
        // where a difference starts: the poses' digest every 100 steps; and the same run without continuous collision.
        // (6468f65: Windows parted from Linux; the cause was parry's eigen solver using the platform's acos and cos, now
        // replaced by hull_mass) Linux x86-64: marks 461d 95ea c07c b53b c2b3 92d5 c7cc 13e0 154d 49db 4971 a883 415f
        // 1957 4362 b92d e56f 9fc7 5d07 ecd4 1864 68a1 6804 dbfc, no-ccd = run
        let mut marks = Vec::new();
        for c in p.chunks(100 * 5 * 7) { let mut d: u64 = 0xcbf29ce484222325; for x in c { for b in x.to_bits().to_le_bytes() { d = (d ^ b as u64).wrapping_mul(0x100000001b3) } } marks.push(format!("{:04x}", d & 0xffff)) }
        let mut r2 = Rigid::with_joints(&v, &f, Some(&solid), [0.0; 4], 0.4, 0.2, 0.08, 1.0 / 240.0, Joints { kind: JointKind::Ball, reach: 0.05, axis: [0.0; 3] }).unwrap();
        for h in r2.handles.clone() { r2.bodies[h].enable_ccd(false) }
        let mut p2 = Vec::new();
        r2.step(&force, &sig, Some(&mut p2));
        let mut d2: u64 = 0xcbf29ce484222325;
        for x in &p2 { for b in x.to_bits().to_le_bytes() { d2 = (d2 ^ b as u64).wrapping_mul(0x100000001b3) } }
        eprintln!("mobile trial digests hulls {dh:016x} run {dp:016x} no-ccd {d2:016x} marks {}", marks.join(" "));
        assert_eq!((dh, dp), MOBILE_TRIAL_DIGESTS, "hulls, run");
    }
    #[test]
    fn hull_mass_agrees_with_parry() {
        // an irregular hull (a tilted, uneven set of points) and a box: mass, centre and principal moments as parry has them
        let pts: Vec<Vector> = [[0.0, 0.0, 0.0], [1.0, 0.1, 0.0], [0.2, 0.7, 0.1], [0.1, 0.2, 0.9], [0.8, 0.8, 0.5], [0.4, -0.3, 0.6], [-0.2, 0.4, 0.4]].iter().map(|p| Vector::new(p[0], p[1], p[2])).collect();
        for set in [pts, (0..8).map(|k| Vector::new(if k & 1 == 1 { 0.3 } else { -0.3 }, if k & 2 == 2 { 0.1 } else { -0.1 }, if k & 4 == 4 { 0.5 } else { -0.5 })).collect()] {
            let col = ColliderBuilder::convex_hull(&set).unwrap().density(1.0).build();
            let (a, b) = (hull_mass(col.shape().as_convex_polyhedron().unwrap()).unwrap(), col.mass_properties());
            assert!((a.mass() - b.mass()).abs() < 1e-5 * b.mass(), "mass {} {}", a.mass(), b.mass());
            assert!((a.local_com - b.local_com).length() < 1e-5, "centre {:?} {:?}", a.local_com, b.local_com);
            let (mut x, mut y) = ([a.principal_inertia().x, a.principal_inertia().y, a.principal_inertia().z], [b.principal_inertia().x, b.principal_inertia().y, b.principal_inertia().z]);
            x.sort_by(f32::total_cmp); y.sort_by(f32::total_cmp);
            for k in 0..3 { assert!((x[k] - y[k]).abs() < 1e-4 * y[2], "moments {x:?} {y:?}") }
            // the frame turns the principal moments into the same tensor: compare the inertia about a fixed axis
            let ax = Vector::new(0.3, -0.5, 0.81).normalize();
            let about = |m: &MassProperties| { let l = m.principal_inertia_local_frame.inverse() * ax; l.x * l.x * m.principal_inertia().x + l.y * l.y * m.principal_inertia().y + l.z * l.z * m.principal_inertia().z };
            assert!((about(&a) - about(&b)).abs() < 1e-4 * y[2], "about an axis {} {}", about(&a), about(&b));
        }
    }
    #[test]
    fn a_hinge_turns_only_about_its_axis() {
        // a plank lying on the floor near z = −1, hinged to it about y at its middle: a weight-like push down on its +x end
        // tips it about y only (no turn about x or z)
        let (mut v, mut f) = (Vec::new(), Vec::new());
        let b = 0u32;
        for k in 0..8 { v.extend_from_slice(&[if k & 1 == 1 { 0.8 } else { -0.8 }, if k & 2 == 2 { 0.1 } else { -0.1 }, if k & 4 == 4 { -0.86 } else { -0.94 }]) }
        for t in [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]] { f.extend(t.iter().map(|x| x + b)) }
        let floor = renat_ir::compile("p.z + 1", renat_ir::Ty::F).unwrap();
        let force = renat_ir::compile_motion("vec3(0, 0, -9.8 - 30.0 * step(0.0, p.x) * step(t, 0.3))").unwrap();
        let mut r = Rigid::with_joints(&v, &f, Some(&floor), [0.0; 4], 0.0, 0.5, 0.0, 1.0 / 240.0, Joints { kind: JointKind::Hinge, reach: 0.08, axis: [0.0, 1.0, 0.0] }).unwrap();
        let mut p = Vec::new();
        r.step(&force, &vec![[0.0; 4]; 120], Some(&mut p));
        let q = &p[p.len() - 4..];
        assert!(q[1].abs() > 0.01, "tipped about y: {q:?}");
        assert!(q[0].abs() < 1e-3 && q[2].abs() < 1e-3, "not about x or z: {q:?}");
        // the hinge point (the bottom face's middle, 4 cm under the plank's centre) stays where it was
        let (t, qq) = (Vector::new(p[p.len() - 7], p[p.len() - 6], p[p.len() - 5]), Rotation::from_xyzw(q[0], q[1], q[2], q[3]));
        let hinge = qq * Vector::new(0.0, 0.0, -0.04) + t;
        assert!((hinge - Vector::new(0.0, 0.0, -0.94)).length() < 0.01, "stays on its hinge: {hinge:?}");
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
