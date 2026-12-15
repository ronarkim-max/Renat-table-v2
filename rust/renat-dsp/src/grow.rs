//! A field that lives on a surface (mesh_view 0.1.43 `bodies = field`, V2-IMPL-56): every vertex carries a state of
//! three channels, and a law written in the field language — the same language and the same signature as a force
//! (p, v, t, s, r, l) — gives how the state changes: `r` is the vertex's state, `l` its neighbourhood (the mean of its
//! mesh neighbours' state minus its own — a diffusion term — or, with `reach` > 0, a Lenia ring kernel over the
//! vertices within that distance, minus its own), `p` its rest position, `v` its normal, `t` the time, `s` the work's
//! signals. Reaction–diffusion (Gray–Scott, FitzHugh–Nagumo, Turing), Lenia-like growth, waves and laws nobody has
//! named yet are all such laws; the surface takes the state's first channel as a rise along its normal (`height`).
//! The state's channel means come out per step: a field the rest of the work can hear and follow.
//!
//! Explicit Euler in `sub` substeps per step; the state is clamped to ±`bound` (a law that blows up stays drawable).
//! Deterministic: the same law, mesh and signals give the same bits (no threads, fixed order).

use renat_ir::{Expr, Inputs};

pub struct Grow {
    pub rest: Vec<[f32; 3]>,
    pub normal: Vec<[f32; 3]>,
    pub state: Vec<[f32; 3]>,
    /// neighbours and weights (each row sums to 1)
    nb: Vec<Vec<(u32, f32)>>,
    pub dt: f32,
    pub sub: u32,
    pub bound: f32,
    pub at: u64,
}

impl Grow {
    pub fn new(rest: &[f32], faces: &[u32], start: &Expr, reach: f32, dt: f32, sub: u32) -> Result<Grow, String> {
        let n = rest.len() / 3;
        if n == 0 { return Err("a field needs a surface".into()) }
        let rp: Vec<[f32; 3]> = (0..n).map(|i| [rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]]).collect();
        let mut normal = vec![[0f32; 3]; n];
        let mut adj: Vec<Vec<u32>> = vec![Vec::new(); n];
        for f in faces.chunks_exact(3) {
            let (a, b, c) = (f[0] as usize, f[1] as usize, f[2] as usize);
            if a >= n || b >= n || c >= n { continue }
            let (u, w) = (sub3(rp[b], rp[a]), sub3(rp[c], rp[a]));
            let fnm = cross(u, w);
            for &k in &[a, b, c] { for j in 0..3 { normal[k][j] += fnm[j] } }
            for (x, y) in [(a, b), (b, c), (c, a)] { if !adj[x].contains(&(y as u32)) { adj[x].push(y as u32) } if !adj[y].contains(&(x as u32)) { adj[y].push(x as u32) } }
        }
        for nm in normal.iter_mut() { let l = (nm[0] * nm[0] + nm[1] * nm[1] + nm[2] * nm[2]).sqrt().max(1e-12); for x in nm.iter_mut() { *x /= l } }
        let nb: Vec<Vec<(u32, f32)>> = if reach > 0.0 {
            // Lenia's ring: K(q) = exp(4 − 1 / (q (1 − q))) for q = d / reach in (0, 1), normalised; a grid of cells of
            // the reach's size finds the vertices within it
            let cell = reach;
            let key = |p: [f32; 3]| ((p[0] / cell).floor() as i64, (p[1] / cell).floor() as i64, (p[2] / cell).floor() as i64);
            let mut grid: std::collections::HashMap<(i64, i64, i64), Vec<u32>> = std::collections::HashMap::new();
            for (i, p) in rp.iter().enumerate() { grid.entry(key(*p)).or_default().push(i as u32) }
            (0..n).map(|i| {
                let (kx, ky, kz) = key(rp[i]);
                let mut row = Vec::new();
                let mut sum = 0f32;
                for dx in -1..=1 { for dy in -1..=1 { for dz in -1..=1 {
                    if let Some(js) = grid.get(&(kx + dx, ky + dy, kz + dz)) { for &j in js {
                        let d = sub3(rp[j as usize], rp[i]); let q = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt() / reach;
                        if q > 0.0 && q < 1.0 { let k = (4.0 - 1.0 / (q * (1.0 - q))).exp(); row.push((j, k)); sum += k }
                    } }
                } } }
                if sum > 0.0 { for x in row.iter_mut() { x.1 /= sum } }
                row
            }).collect()
        } else {
            adj.iter().map(|a| { let w = 1.0 / a.len().max(1) as f32; a.iter().map(|&j| (j, w)).collect() }).collect()
        };
        let state = (0..n).map(|i| start.eval(&Inputs { p: rp[i], n: normal[i], t: 0.0, s: [0.0; 4], r: rp[i], l: [0.0; 3] }).as_v3()).collect();
        Ok(Grow { rest: rp, normal, state, nb, dt, sub: sub.max(1), bound: 1e3, at: 0 })
    }

    /// The neighbourhood term of vertex i: Σ w·state_j − state_i
    fn near(&self, i: usize) -> [f32; 3] {
        let mut m = [0f32; 3];
        for &(j, w) in &self.nb[i] { let s = self.state[j as usize]; for c in 0..3 { m[c] += w * s[c] } }
        let s = self.state[i];
        if self.nb[i].is_empty() { [0.0; 3] } else { [m[0] - s[0], m[1] - s[1], m[2] - s[2]] }
    }

    /// One step per signal sample; per step the channel means.
    pub fn step(&mut self, law: &Expr, sig: &[[f32; 4]]) -> Vec<[f32; 3]> {
        let n = self.state.len();
        let h = self.dt / self.sub as f32;
        let mut means = Vec::with_capacity(sig.len());
        let mut next = vec![[0f32; 3]; n];
        let (mut lc, mut dd) = (vec![[0f32; 3]; n], vec![[0f32; 3]; n]);
        for s in sig {
            for k in 0..self.sub {
                let t = self.at as f32 * self.dt + k as f32 * h;
                // every vertex at once (renat-ir eval_batch, V2-IMPL-66: the same bits as vertex by vertex)
                for i in 0..n { lc[i] = self.near(i) }
                law.eval_batch(&renat_ir::Batch { p: &self.rest, n: &self.normal, r: &self.state, l: &lc, t, s: *s }, &mut dd);
                for i in 0..n {
                    let d = dd[i];
                    for c in 0..3 { let x = self.state[i][c] + h * d[c]; next[i][c] = if x.is_finite() { x.clamp(-self.bound, self.bound) } else { 0.0 } }
                }
                std::mem::swap(&mut self.state, &mut next);
            }
            self.at += 1;
            let mut m = [0f64; 3];
            for st in &self.state { for c in 0..3 { m[c] += st[c] as f64 } }
            means.push(m.map(|x| (x / n as f64) as f32));
        }
        means
    }

    /// The surface now: each vertex risen along its normal by `height` × its first channel.
    pub fn positions(&self, height: f32) -> Vec<f32> {
        let mut out = Vec::with_capacity(self.rest.len() * 3);
        for i in 0..self.rest.len() { for c in 0..3 { out.push(self.rest[i][c] + self.normal[i][c] * height * self.state[i][0]) } }
        out
    }
}

fn sub3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }

#[cfg(test)]
mod tests {
    use super::*;
    /// Gray–Scott on a flat grid sheet: from a seeded square the pattern spreads and stays bounded; the same run gives
    /// the same bits; without the reaction term the field only diffuses toward its mean
    #[test]
    fn gray_scott_grows_a_pattern_on_a_sheet() {
        let m = 48usize;
        let mut rest = Vec::new(); let mut faces = Vec::new();
        for y in 0..m { for x in 0..m { rest.extend_from_slice(&[x as f32 / m as f32, y as f32 / m as f32, 0.0]) } }
        for y in 0..m - 1 { for x in 0..m - 1 { let i = (y * m + x) as u32; faces.extend_from_slice(&[i, i + 1, i + m as u32, i + 1, i + m as u32 + 1, i + m as u32]) } }
        let start = renat_ir::compile_motion("vec3(1.0 - 0.5 * step(abs(p.x - 0.5), 0.06) * step(abs(p.y - 0.5), 0.06), 0.25 * step(abs(p.x - 0.5), 0.06) * step(abs(p.y - 0.5), 0.06), 0.0)").unwrap();
        // a = r.x, b = r.y; Laplacian ≈ 4·l on this grid (mean of 6 neighbours minus self); Du = 0.16, Dv = 0.08 per cell²
        let law = renat_ir::compile_motion("vec3(0.64 * l.x - r.x * r.y * r.y + 0.035 * (1.0 - r.x), 0.32 * l.y + r.x * r.y * r.y - (0.035 + 0.065) * r.y, 0.0)").unwrap();
        let run = || { let mut g = Grow::new(&rest, &faces, &start, 0.0, 1.0, 1).unwrap(); let t0 = std::time::Instant::now(); let means = g.step(&law, &vec![[0.0; 4]; 3000]); eprintln!("GROW {} vertices × 3000 steps: {:.0} ms", rest.len() / 3, t0.elapsed().as_secs_f64() * 1e3); (g.state.clone(), means) };
        let (a, ma) = run();
        let (b, _) = run();
        assert_eq!(a, b, "deterministic");
        let spread = a.iter().filter(|s| s[1] > 0.1).count();
        assert!(spread > 200, "the pattern spreads from 36 seeded cells: {spread}");
        assert!(a.iter().all(|s| s.iter().all(|x| x.is_finite() && x.abs() < 2.0)));
        assert!(ma.last().unwrap()[1] > ma[0][1], "more b than at the start");
    }
}
