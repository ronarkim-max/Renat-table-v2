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

use crate::{uses_neighbours, uses_noise, wgsl_fn, wgsl_fn_sig, Batch, Expr, Inputs, NOISE_WGSL};

/// A solid the points cannot enter: a signed distance field written in the same language (a number of
/// p, t, s1..s4; negative inside), e.g. `p.z + 1` (the ground at z = −1) or `length(p) - 0.5` (a ball).
/// After each step a point inside is moved out along the field's gradient (one Newton step, d / |∇f|) and its
/// velocity into the surface is reflected: v −= (1 + bounce)(v·n)n. `bounce` 0 = it stops there, 1 = elastic.
/// `moving` (mesh_view ≥ 0.1.8): the surface's own speed counts — a point meets a sinking floor at their
/// relative speed and keeps the floor's speed, instead of stopping dead (which made points resting on a moving
/// solid leave and retouch it again and again). The surface's speed along the normal comes from the field one
/// step before at the same place: u = −(f(p, t, s) − f(p, t − dt, s_prev)) / (|∇f| dt). `prev`: s1..s4 of the
/// step before the run's first step (the first step of a piece: its own values).
/// With `moving` also: a contact slower than [`STILL`] (relative to the surface) does not bounce and is not a
/// new contact: below it a point rests on the solid (it would otherwise pop off a rising floor in tiny hops).
/// `friction` (mesh_view ≥ 0.1.9; 0 = none): while touching, this share of the velocity along the surface is
/// taken away each step (a point sliding on a floor slows and stops; the surface itself is taken as not sliding).
/// `spacing` (mesh_view ≥ 0.1.11; 0 = none): the points keep this far from each other (not closer than they
/// were at rest), each pushed half the overlap away from where the others were the step before and their
/// approach removed — a crowd that piles instead of passing through itself. The CPU finds the close pairs in a
/// grid ([`Grid`]), the GPU in one built each step; both sum in the all-pairs order (bit-identical to all pairs).
/// `e` None: no solid surface, only the spacing.
/// `rev` (mesh_view ≥ 0.1.12: 1): a point pushed by more than [`CROWD_SHARE`] others takes CROWD_SHARE / count of
/// their sum (a dense crowd summed every overlap at once, overshot and blew apart), and the solid's gradient is
/// multiplied by 1 / (2h) instead of divided by 2h (GPU compilers fold that division into a multiplication by the
/// rounded reciprocal, which differed from the CPU by an ulp — enough for a pile to part).
pub struct Solid<'a> { pub e: Option<&'a Expr>, pub bounce: f32, pub moving: bool, pub prev: [f32; 4], pub friction: f32, pub spacing: f32, pub rev: u8 }
/// Above this many pushing neighbours a crowd point (rev ≥ 1) takes a share of their push.
pub const CROWD_SHARE: f32 = 3.0;

/// rev ≥ 2: the crowd's sums in fixed point (2^-32 m, 64 bits), so their order does not matter — the GPU walks the
/// 27 cells one after another instead of merging them into the all-pairs order, which cost three quarters of a
/// 32768-point step on a GTX 1660 (evidence/pc-gpu-2026-12-11). Integer adds are exact in any order, and both
/// conversions below use integer operations on the f32 bits only (no float conversion a GPU may round otherwise),
/// so the CPU and the GPU agree bit for bit. Each term is truncated toward zero to 2^-32; a sum is rounded to the
/// nearest f32 (ties to even). Terms beyond ±2^30 saturate there (not reached by a crowd's pushes and approach speeds).
pub fn to_fix(x: f32) -> i64 {
    let b = x.to_bits();
    let e = ((b >> 23) & 0xff) as i32;
    if e == 0 || e == 255 { return 0 }
    let m = ((b & 0x7f_ffff) | 0x80_0000) as u64;
    let sh = (e - 118).min(37); // value · 2^32 = m · 2^(e − 150 + 32)
    let mag = if sh >= 0 { m << sh } else if sh > -32 { m >> (-sh) } else { 0 };
    if b >> 31 == 1 { (mag as i64).wrapping_neg() } else { mag as i64 }
}
/// A fixed-point sum (see [`to_fix`]) as the nearest f32, ties to even.
pub fn from_fix(s: i64) -> f32 {
    if s == 0 { return 0.0 }
    let neg = s < 0;
    let mag = s.unsigned_abs();
    let p = 63 - mag.leading_zeros(); // the top bit
    let (mut mant, mut ex) = if p <= 23 { (mag << (23 - p), p + 95) } else {
        let k = p - 23;
        let mut m = mag >> k;
        let rem = mag & ((1u64 << k) - 1);
        let half = 1u64 << (k - 1);
        if rem > half || (rem == half && m & 1 == 1) { m += 1 }
        (m, p + 95)
    };
    if mant >> 24 != 0 { mant >>= 1; ex += 1 }
    f32::from_bits(((neg as u32) << 31) | (ex << 23) | (mant as u32 & 0x7f_ffff))
}
/// The resting speed (m/s) of mesh_view ≥ 0.1.8 solids.
pub const STILL: f32 = 0.1;
/// The most points a crowd (`spacing`) runs on: both the CPU and the GPU find the close pairs in a grid, but the
/// CPU reference (the sound of the collisions) still costs tens of ms a step at this size.
pub const CROWD_MAX: usize = 32768;

/// Central differences for the gradient (the same h, order and f32 arithmetic as the GPU kernel).
const H: f32 = 1e-3;
/// 1 / (2h) in f32 (rev ≥ 1 multiplies by it; the WGSL gets the same bits).
const INV2H: f32 = 1.0 / (2.0 * H);
/// Returns the speed into the surface when the point was inside (0 if it was moving out), else None.
fn collide(sd: &Solid, p: &mut [f32; 3], v: &mut [f32; 3], t: f32, s: [f32; 4], sp: [f32; 4], dt: f32) -> Option<f32> {
    let Some(se) = sd.e else { return None };
    let d = se.eval(&Inputs { p: *p, n: [0.0; 3], t, s, r: [0.0; 3], l: [0.0; 3] }).as_f();
    collide_at(sd, p, v, t, s, sp, dt, d)
}
/// [`collide`] when the solid's distance at `p` is already known (computed for many points at once: V2-IMPL-122).
#[allow(clippy::too_many_arguments)]
fn collide_at(sd: &Solid, p: &mut [f32; 3], v: &mut [f32; 3], t: f32, s: [f32; 4], sp: [f32; 4], dt: f32, d: f32) -> Option<f32> {
    let Some(se) = sd.e else { return None };
    let f = |q: [f32; 3]| se.eval(&Inputs { p: q, n: [0.0; 3], t, s, r: [0.0; 3], l: [0.0; 3] }).as_f();
    if !(d < 0.0) { return None }
    let mut fd = [[0f32; 2]; 3];
    for c in 0..3 { let (mut a, mut b) = (*p, *p); a[c] += H; b[c] -= H; fd[c] = [f(a), f(b)] }
    collide_with(sd, p, v, t, sp, dt, d, fd)
}
/// [`collide_at`] with the solid's values at p ± H on each axis already known (`fd[c] = [f(p + H e_c), f(p − H e_c)]`).
#[allow(clippy::too_many_arguments)]
fn collide_with(sd: &Solid, p: &mut [f32; 3], v: &mut [f32; 3], t: f32, sp: [f32; 4], dt: f32, d: f32, fd: [[f32; 2]; 3]) -> Option<f32> {
    let Some(se) = sd.e else { return None };
    if !(d < 0.0) { return None }
    let d0 = if sd.moving { se.eval(&Inputs { p: *p, n: [0.0; 3], t: t - dt, s: sp, r: [0.0; 3], l: [0.0; 3] }).as_f() } else { d };
    let mut g = [0f32; 3];
    for c in 0..3 { let (fa, fb) = (fd[c][0], fd[c][1]); g[c] = if sd.rev >= 1 { (fa - fb) * INV2H } else { (fa - fb) / (2.0 * H) } }
    let gl = (g[0] * g[0] + g[1] * g[1] + g[2] * g[2]).sqrt();
    if !(gl > 0.0) { return Some(0.0) }
    let nn = [g[0] / gl, g[1] / gl, g[2] / gl];
    let k = d / gl;
    for c in 0..3 { p[c] -= nn[c] * k }
    let u = -(d - d0) / (gl * dt); // the surface's speed along the normal (0 for a still solid)
    let vn = v[0] * nn[0] + v[1] * nn[1] + v[2] * nn[2] - u;
    let rests = sd.moving && -vn < STILL;
    if vn < 0.0 { let j = (1.0 + if rests { 0.0 } else { sd.bounce }) * vn; for c in 0..3 { v[c] -= nn[c] * j } }
    if sd.friction > 0.0 {
        let a = v[0] * nn[0] + v[1] * nn[1] + v[2] * nn[2];
        for c in 0..3 { v[c] -= (v[c] - nn[c] * a) * sd.friction }
    }
    Some(if rests { 0.0 } else { f32::max(0.0, -vn) })
}
/// The same in WGSL, for a kernel that has `p`, `v`, `t` and the step's `sg` in scope.
fn collide_wgsl(bounce: f32, moving: bool, friction: f32, rev: u8) -> String {
    let grad = |x: &str| if rev >= 1 { format!("({x}) * {}", wgsl_f32(INV2H)) } else { format!("xdiv({x}, 2.0 * h)") };
    let gx = grad("solid(p + vec3f(h, 0.0, 0.0), vec3f(0.0), t, sg) - solid(p - vec3f(h, 0.0, 0.0), vec3f(0.0), t, sg)");
    let gy = grad("solid(p + vec3f(0.0, h, 0.0), vec3f(0.0), t, sg) - solid(p - vec3f(0.0, h, 0.0), vec3f(0.0), t, sg)");
    let gz = grad("solid(p + vec3f(0.0, 0.0, h), vec3f(0.0), t, sg) - solid(p - vec3f(0.0, 0.0, h), vec3f(0.0), t, sg)");
    let b = { let s = format!("{bounce:?}"); if s.contains('.') || s.contains('e') { s } else { format!("{s}.0") } };
    let d0 = if moving { "solid(p, vec3f(0.0), t - mu.dt, sp)" } else { "d" };
    let fr = if friction > 0.0 { let f = { let s = format!("{friction:?}"); if s.contains('.') || s.contains('e') { s } else { format!("{s}.0") } }; format!("          {{ let a = v.x * nn.x + v.y * nn.y + v.z * nn.z; v = v - (v - nn * a) * {f}; }}\n") } else { String::new() };
    let bb = if moving { format!("select({b}, 0.0, -vn < {:?})", STILL) } else { b.clone() };
    format!(r#"    {{
      let d = solid(p, vec3f(0.0), t, sg);
      if (d < 0.0) {{
        let d0 = {d0};
        let h = 1e-3;
        let g = vec3f({gx},
                      {gy},
                      {gz});
        let gl = xsqrt(g.x * g.x + g.y * g.y + g.z * g.z);
        if (gl > 0.0) {{
          let nn = xdiv3(g, gl);
          p = p - nn * xdiv(d, gl);
          let u = xdiv(-(d - d0), gl * mu.dt);
          let vn = v.x * nn.x + v.y * nn.y + v.z * nn.z - u;
          if (vn < 0.0) {{ v = v - nn * ((1.0 + {bb}) * vn); }}
{fr}        }}
      }}
    }}
"#)
}
/// The crowd in WGSL (the coupled kernel: `q` the new position, `v`, `r`; `src` the step before), as [`run_coupled`].
/// The pairs come from a grid built each step by the `crowd_*` entry points ([`crowd_bins_wgsl`]): the 27 cells
/// around the point plus the far-out points, merged in ascending index — the all-pairs order, so the sums are
/// bit-identical to comparing all pairs (as on the CPU, [`Grid`]). A point that is itself far out compares all.
fn crowd_wgsl(spacing: f32, rev: u8) -> String {
    let sp = wgsl_f32(spacing);
    let far = wgsl_f32(((spacing as f64 * 1.001).powi(2)) as f32);
    let share = if rev >= 1 { format!("    if (f32(cnt) > {0}) {{ let k = xdiv({0}, f32(cnt)); push = push * k; dv = dv * k; }}\n", wgsl_f32(CROWD_SHARE)) } else { String::new() };
    if rev >= 2 { return crowd_wgsl_fix(&sp, &far, &share) }
    format!(r#"  {{
    var push = vec3f(0.0); var dv = vec3f(0.0); var cnt = 0u;
    let cc = crowd_cell(q);
    // the non-empty runs (cells) with each run's next index held here, so the merge reads each index once
    var cur: array<u32, 28>; var end: array<u32, 28>; var head: array<u32, 28>; var nr = 0u;
    let m = arrayLength(&cbeg) - 2u;
    if (cc.w == 0) {{
      for (var dz = -1; dz <= 1; dz++) {{ for (var dy = -1; dy <= 1; dy++) {{ for (var dx = -1; dx <= 1; dx++) {{
        let h = crowd_hash(cc.xyz + vec3i(dx, dy, dz), m);
        let a = cbeg[h]; let b = cbeg[h + 1u];
        if (a < b) {{ cur[nr] = a; end[nr] = b; head[nr] = citem(a); nr++; }}
      }} }} }}
      let a = cbeg[m]; let b = cbeg[m + 1u];
      if (a < b) {{ cur[nr] = a; end[nr] = b; head[nr] = citem(a); nr++; }}
    }}
    var jall = 0u;
    loop {{
      var j = 0xffffffffu;
      var jx = 0xffffffffu; // where j's copy is in the cell-sorted data (none: read the point itself)
      if (cc.w == 1) {{
        // far out: every point, in order
        if (jall >= mu.n) {{ break; }}
        j = jall; jall++;
      }} else {{
        for (var r = 0u; r < nr; r++) {{ j = min(j, head[r]); }}
        if (j == 0xffffffffu) {{ break; }}
        // the same cell can appear twice (two neighbours on one hash slot): step past it everywhere
        for (var r = 0u; r < nr; r++) {{
          if (head[r] == j) {{ jx = cur[r]; cur[r]++; head[r] = select(0xffffffffu, citem(min(cur[r], end[r] - 1u)), cur[r] < end[r]); }}
        }}
      }}
      if (j == i) {{ continue; }}
      var pj = vec3f(0.0); var vj = vec3f(0.0); var rj = vec3f(0.0);
      if (jx != 0xffffffffu) {{ pj = csorted[3u * jx].xyz; vj = csorted[3u * jx + 1u].xyz; rj = csorted[3u * jx + 2u].xyz; }}
      else {{ pj = src[2u * j].xyz; vj = src[2u * j + 1u].xyz; rj = vec3f(rest[3u * j], rest[3u * j + 1u], rest[3u * j + 2u]); }}
      let dvec = q - pj;
      let dd = dvec.x * dvec.x + dvec.y * dvec.y + dvec.z * dvec.z;
      // far apart (the CPU's d is then above spacing ≥ goal too): skip the exact square roots
      if (!(dd < {far})) {{ continue; }}
      let d = xsqrt(dd);
      let rq = r - rj;
      let goal = min({sp}, xsqrt(rq.x * rq.x + rq.y * rq.y + rq.z * rq.z));
      if (d < goal && d > 1e-6) {{
        cnt++;
        let nn = xdiv3(dvec, d);
        push = push + nn * ((goal - d) * 0.5);
        let w = v - vj;
        let vr = w.x * nn.x + w.y * nn.y + w.z * nn.z;
        if (vr < 0.0) {{ dv = dv - nn * (vr * 0.5); }}
      }}
    }}
{share}    q = q + push; v = v + dv;
  }}
"#)
}
/// rev ≥ 2: the 27 cells one after another (a slot two neighbours share is walked once) and the far-out points,
/// the sums in fixed point ([`to_fix`]): the same result as the CPU in any order.
fn crowd_wgsl_fix(sp: &str, far: &str, share: &str) -> String {
    format!(r#"  {{
    var f0 = vec2u(0u); var f1 = vec2u(0u); var f2 = vec2u(0u); var g0 = vec2u(0u); var g1 = vec2u(0u); var g2 = vec2u(0u);
    var cnt = 0u;
    let cc = crowd_cell(q);
    let m = arrayLength(&cbeg) - 2u;
    for (var c = 0; c < 28; c++) {{
      var a = 0u; var b = 0u;
      if (cc.w == 1) {{ if (c > 0) {{ break; }} b = mu.n; }}
      else if (cc.w != 0) {{ break; }}
      else if (c == 27) {{ a = cbeg[m]; b = cbeg[m + 1u]; }}
      else {{
        let h = crowd_hash(cc.xyz + vec3i(c % 3 - 1, (c / 3) % 3 - 1, c / 9 - 1), m);
        var dup = false;
        for (var c2 = 0; c2 < c; c2++) {{ if (crowd_hash(cc.xyz + vec3i(c2 % 3 - 1, (c2 / 3) % 3 - 1, c2 / 9 - 1), m) == h) {{ dup = true; break; }} }}
        if (dup) {{ continue; }}
        a = cbeg[h]; b = cbeg[h + 1u];
      }}
      for (var x = a; x < b; x++) {{
        var j = x; var pj = vec3f(0.0); var vj = vec3f(0.0); var rj = vec3f(0.0);
        if (cc.w == 1) {{ pj = src[2u * j].xyz; vj = src[2u * j + 1u].xyz; rj = vec3f(rest[3u * j], rest[3u * j + 1u], rest[3u * j + 2u]); }}
        else {{ j = citem(x); pj = csorted[3u * x].xyz; vj = csorted[3u * x + 1u].xyz; rj = csorted[3u * x + 2u].xyz; }}
        if (j == i) {{ continue; }}
        let dvec = q - pj;
        let dd = dvec.x * dvec.x + dvec.y * dvec.y + dvec.z * dvec.z;
        if (!(dd < {far})) {{ continue; }}
        let d = xsqrt(dd);
        let rq = r - rj;
        let goal = min({sp}, xsqrt(rq.x * rq.x + rq.y * rq.y + rq.z * rq.z));
        if (d < goal && d > 1e-6) {{
          cnt++;
          let nn = xdiv3(dvec, d);
          let tp = nn * ((goal - d) * 0.5);
          f0 = fx_add(f0, fx_of(tp.x)); f1 = fx_add(f1, fx_of(tp.y)); f2 = fx_add(f2, fx_of(tp.z));
          let w = v - vj;
          let vr = w.x * nn.x + w.y * nn.y + w.z * nn.z;
          if (vr < 0.0) {{ let tv = nn * (vr * 0.5); g0 = fx_add(g0, fx_neg(fx_of(tv.x))); g1 = fx_add(g1, fx_neg(fx_of(tv.y))); g2 = fx_add(g2, fx_neg(fx_of(tv.z))); }}
        }}
      }}
    }}
    var push = vec3f(fx_f32(f0), fx_f32(f1), fx_f32(f2)); var dv = vec3f(fx_f32(g0), fx_f32(g1), fx_f32(g2));
{share}    q = q + push; v = v + dv;
  }}
"#)
}
/// [`to_fix`] / [`from_fix`] in WGSL: 64-bit two's complement as (lo, hi), integer operations only.
const FIX_WGSL: &str = r#"
fn fx_neg(a: vec2u) -> vec2u { let lo = ~a.x + 1u; return vec2u(lo, ~a.y + select(0u, 1u, lo == 0u)); }
fn fx_add(a: vec2u, b: vec2u) -> vec2u { let lo = a.x + b.x; return vec2u(lo, a.y + b.y + select(0u, 1u, lo < a.x)); }
fn fx_of(x: f32) -> vec2u {
  let b = bitcast<u32>(x);
  let e = i32((b >> 23u) & 0xffu);
  if (e == 0 || e == 255) { return vec2u(0u); }
  let m = (b & 0x7fffffu) | 0x800000u;
  let sh = min(e - 118, 37);
  var r = vec2u(0u);
  if (sh >= 32) { r = vec2u(0u, m << u32(sh - 32)); }
  else if (sh > 0) { r = vec2u(m << u32(sh), m >> u32(32 - sh)); }
  else if (sh == 0) { r = vec2u(m, 0u); }
  else if (sh > -32) { r = vec2u(m >> u32(-sh), 0u); }
  if ((b >> 31u) == 1u) { r = fx_neg(r); }
  return r;
}
fn fx_f32(s: vec2u) -> f32 {
  if (s.x == 0u && s.y == 0u) { return 0.0; }
  let neg = (s.y >> 31u) == 1u;
  var a = s; if (neg) { a = fx_neg(s); }
  var p = 0u;
  if (a.y != 0u) { p = 63u - countLeadingZeros(a.y); } else { p = 31u - countLeadingZeros(a.x); }
  var ex = p + 95u; var mant = 0u;
  if (p <= 23u) { mant = a.x << (23u - p); }
  else {
    let k = p - 23u;
    var mm = 0u;
    if (k < 32u) { mm = (a.x >> k) | (a.y << (32u - k)); } else { mm = a.y >> (k - 32u); }
    var gt = false; var eq = false;
    if (k < 32u) { let rem = a.x & ((1u << k) - 1u); let half = 1u << (k - 1u); gt = rem > half; eq = rem == half; }
    else if (k == 32u) { gt = a.x > 0x80000000u; eq = a.x == 0x80000000u; }
    else { let rh = a.y & ((1u << (k - 32u)) - 1u); let hh = 1u << (k - 33u); gt = rh > hh || (rh == hh && a.x != 0u); eq = rh == hh && a.x == 0u; }
    if (gt || (eq && (mm & 1u) == 1u)) { mm += 1u; }
    mant = mm;
  }
  if ((mant >> 24u) != 0u) { mant = mant >> 1u; ex += 1u; }
  return bitcast<f32>((select(0u, 1u, neg) << 31u) | (ex << 23u) | (mant & 0x7fffffu));
}
"#;
fn wgsl_f32(x: f32) -> String { let s = format!("{x:?}"); if s.contains('.') || s.contains('e') { s } else { format!("{s}.0") } }

/// The GPU grid's cell size relative to `spacing`: a larger margin than the CPU's ([`Grid`]) for WGSL's
/// division (2.5 ulp); cells only decide which pairs are compared, never the result.
const GPU_CELL: f32 = 1.01;
/// Beyond this many cells from the origin a point is "far out" on the GPU (f32 cell numbers): it is compared
/// with every point, and every point with it.
const GPU_REACH: f32 = 2048.0;
/// The grid of the GPU crowd, in the coupled kernel's module: the cell and hash functions (also used by the
/// crowd block) and, in group 1, five passes run before each step over the step before (`bsrc`):
/// `crowd_clear` (cnt = 0), `crowd_count` (each point's slot: its cell's hash, `m` = far out, none = not finite),
/// `crowd_scan` (one workgroup: `cbeg` = the slots' starts, `m + 2` entries), `crowd_fill` (indices into
/// `citems`), `crowd_sort` (also copies the points' data in that order to `bsorted`) (each slot ascending: the atomics' order does not matter). `bu` = { n, m }, m a power of two.
pub fn crowd_bins_wgsl(spacing: f32) -> String {
    let cs = wgsl_f32(spacing * GPU_CELL);
    let reach = wgsl_f32(GPU_REACH);
    FIX_WGSL.to_string() + &format!(r#"
// w: 0 in the grid, 1 far out, 2 not finite
fn crowd_cell(p: vec3f) -> vec4i {{
  let b = bitcast<vec3u>(p) & vec3u(0x7f800000u);
  if (any(b == vec3u(0x7f800000u))) {{ return vec4i(0, 0, 0, 2); }}
  let c = floor(p / {cs});
  if (any(abs(c) >= vec3f({reach}))) {{ return vec4i(0, 0, 0, 1); }}
  return vec4i(vec3i(c), 0);
}}
fn crowd_hash(c: vec3i, m: u32) -> u32 {{
  let u = bitcast<vec3u>(c);
  return ((u.x * 73856093u) ^ (u.y * 19349663u) ^ (u.z * 83492791u)) & (m - 1u);
}}
@group(0) @binding(7) var<storage, read> cbeg: array<u32>;
// the points in each slot's order (by index): their step-before position, velocity, and rest position with the
// index in w (as bits) — neighbours read together (WebGPU's default allows 8 storage buffers per stage)
@group(0) @binding(8) var<storage, read> csorted: array<vec4f>;
// (index | 2^30: a normal float, so no GPU flushes it as a denormal)
fn citem(x: u32) -> u32 {{ return bitcast<u32>(csorted[3u * x + 2u].w) & 0x3fffffffu; }}
struct BU {{ n: u32, m: u32 }}
@group(1) @binding(0) var<uniform> bu: BU;
@group(1) @binding(1) var<storage, read> bsrc: array<vec4f>;
@group(1) @binding(2) var<storage, read_write> cnt: array<atomic<u32>>;
@group(1) @binding(3) var<storage, read_write> bbeg: array<u32>;
@group(1) @binding(4) var<storage, read_write> bitems: array<u32>;
@group(1) @binding(5) var<storage, read_write> bslot: array<u32>;
@group(1) @binding(6) var<storage, read_write> bsorted: array<vec4f>;
@group(1) @binding(7) var<storage, read> brest: array<f32>;
@compute @workgroup_size(64) fn crowd_clear(@builtin(global_invocation_id) id: vec3u) {{
  if (id.x <= bu.m) {{ atomicStore(&cnt[id.x], 0u); }}
}}
@compute @workgroup_size(64) fn crowd_count(@builtin(global_invocation_id) id: vec3u) {{
  let j = id.x;
  if (j >= bu.n) {{ return; }}
  let c = crowd_cell(bsrc[2u * j].xyz);
  var s = 0xffffffffu;
  if (c.w == 0) {{ s = crowd_hash(c.xyz, bu.m); }} else if (c.w == 1) {{ s = bu.m; }}
  bslot[j] = s;
  if (s != 0xffffffffu) {{ atomicAdd(&cnt[s], 1u); }}
}}
var<workgroup> part: array<u32, 256>;
@compute @workgroup_size(256) fn crowd_scan(@builtin(local_invocation_id) lid: vec3u) {{
  let total = bu.m + 1u;
  let per = (total + 255u) / 256u;
  let a = min(lid.x * per, total); let b = min(a + per, total);
  var sum = 0u;
  for (var h = a; h < b; h++) {{ sum += atomicLoad(&cnt[h]); }}
  part[lid.x] = sum;
  workgroupBarrier();
  if (lid.x == 0u) {{ var acc = 0u; for (var w = 0u; w < 256u; w++) {{ let x = part[w]; part[w] = acc; acc += x; }} }}
  workgroupBarrier();
  var at = part[lid.x];
  for (var h = a; h < b; h++) {{ bbeg[h] = at; at += atomicLoad(&cnt[h]); atomicStore(&cnt[h], 0u); }}
  if (lid.x == 255u) {{ bbeg[total] = at; }}
}}
@compute @workgroup_size(64) fn crowd_fill(@builtin(global_invocation_id) id: vec3u) {{
  let j = id.x;
  if (j >= bu.n) {{ return; }}
  let s = bslot[j];
  if (s == 0xffffffffu) {{ return; }}
  bitems[bbeg[s] + atomicAdd(&cnt[s], 1u)] = j;
}}
@compute @workgroup_size(64) fn crowd_sort(@builtin(global_invocation_id) id: vec3u) {{
  let h = id.x;
  if (h > bu.m) {{ return; }}
  let a = bbeg[h]; let b = bbeg[h + 1u];
  for (var x = a + 1u; x < b; x++) {{
    let k = bitems[x]; var y = x;
    while (y > a && bitems[y - 1u] > k) {{ bitems[y] = bitems[y - 1u]; y--; }}
    bitems[y] = k;
  }}
  for (var x = a; x < b; x++) {{
    let j = bitems[x];
    bsorted[3u * x] = bsrc[2u * j]; bsorted[3u * x + 1u] = bsrc[2u * j + 1u];
    bsorted[3u * x + 2u] = vec4f(brest[3u * j], brest[3u * j + 1u], brest[3u * j + 2u], bitcast<f32>(j | 0x40000000u));
  }}
}}
"#)
}
/// Division and square root rounded as IEEE f32 (as the CPU), for GPU kernels. WGSL lets `/` and `sqrt` be off by
/// up to 2.5 ulp (the GTX 1660 was, and a crowd turned that into a different pile); `+`, `-` and `*` must be
/// correctly rounded. Each takes the GPU's answer and corrects it: the remainder `a − q·b` (or `x − y²`) is exact
/// with Dekker's product (Veltkamp split), and the answer steps one ulp at a time until it is the nearest float
/// (a tie goes to the even one). Operands within 1e-30..1e30 in size; anything else keeps the GPU's answer
/// (a port in plain f32 is tested here: `exact_wgsl_algorithm_is_exact_and_keeps_out_of_range`).
pub const EXACT_WGSL: &str = r#"
fn xsplit(a: f32) -> vec2f { let c = 4097.0 * a; let hi = c - (c - a); return vec2f(hi, a - hi); }
// a·b = p + e exactly
fn xprod(a: f32, b: f32) -> vec2f {
  let p = a * b; let sa = xsplit(a); let sb = xsplit(b);
  return vec2f(p, ((sa.x * sb.x - p) + sa.x * sb.y + sa.y * sb.x) + sa.y * sb.y);
}
// the next float from q in the direction of the sign of `dir`
fn xstep(q: f32, dir: f32) -> f32 {
  let u = bitcast<u32>(q);
  if (q == 0.0) { return select(-1e-45, 1e-45, dir > 0.0); }
  if ((q > 0.0) == (dir > 0.0)) { return bitcast<f32>(u + 1u); }
  return bitcast<f32>(u - 1u);
}
fn xfinite(x: f32) -> bool { return (bitcast<u32>(x) & 0x7f800000u) != 0x7f800000u; }
fn xnormal(x: f32) -> bool { let e = bitcast<u32>(x) & 0x7f800000u; return e != 0x7f800000u && e != 0u; }
fn xdiv(a: f32, b: f32) -> f32 { return xdiv_from(a, b, a / b); }
// from a first guess q (within a few ulp)
fn xdiv_from(a: f32, b: f32, q0: f32) -> f32 {
  var q = q0;
  // the remainder is exact only in range: 4097·b must not overflow, the error terms must not be subnormal
  if (!(xnormal(a) && xnormal(b) && xnormal(q)) || abs(q) > 1e30 || abs(q) < 1e-30 || abs(b) > 1e30 || abs(a) < 1e-30 || abs(b) < 1e-30 || abs(a) > 1e30) { return q; }
  for (var k = 0; k < 6; k++) {
    let pe = xprod(q, b);
    let r = (a - pe.x) - pe.y;           // a − q·b
    if (r == 0.0 || !xfinite(r)) { return q; }
    let dir = r * b;                      // the sign of (a/b − q)
    let q2 = xstep(q, dir);
    let h = abs(q2 - q) * 0.5;           // half the gap towards q2 (exact)
    let hb = h * abs(b);
    if (abs(r) < hb) { return q; }
    if (abs(r) == hb) { return select(q2, q, (bitcast<u32>(q) & 1u) == 0u); }
    q = q2;
  }
  return q;
}
fn xsqrt(x: f32) -> f32 { return xsqrt_from(x, sqrt(x)); }
fn xsqrt_from(x: f32, y0: f32) -> f32 {
  var y = y0;
  if (!(xnormal(x) && x > 0.0 && xnormal(y)) || x < 1e-30 || x > 1e30) { return y; }
  for (var k = 0; k < 6; k++) {
    let pe = xprod(y, y);
    let r = (x - pe.x) - pe.y;           // x − y²
    if (r == 0.0 || !xfinite(r)) { return y; }
    let y2 = xstep(y, r);
    let h = abs(y2 - y) * 0.5;
    // nearest: x below the midpoint's square (y ± h)² = y² ± 2yh + h²
    let t = abs(r) - 2.0 * y * h;
    if (select(t < h * h, t < -h * h, r < 0.0)) { return y; }
    y = y2;
  }
  return y;
}
fn xdiv3(v: vec3f, b: f32) -> vec3f { return vec3f(xdiv(v.x, b), xdiv(v.y, b), xdiv(v.z, b)); }
"#;
/// The noise helper once, whether the force, the solid or both use it.
fn noise_for(e: &Expr, solid: Option<&Solid>) -> String {
    let noise = if uses_noise(e) || solid.is_some_and(|s| s.e.is_some_and(uses_noise)) { NOISE_WGSL } else { "" };
    // the solid and the crowd divide and take square roots: exactly rounded, as on the CPU
    let exact = if solid.is_some_and(|s| s.e.is_some() || s.spacing > 0.0) { EXACT_WGSL } else { "" };
    format!("{noise}{exact}")
}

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
    run_in(e, None, state, rest, nb, dt, damp, from, sig)
}

/// [`run`] with a solid the points collide with (after each step).
#[allow(clippy::too_many_arguments)]
pub fn run_in(e: &Expr, solid: Option<&Solid>, state: &mut [f32], rest: &[f32], nb: Option<(&[u32], &[u32])>, dt: f32, damp: f32, from: u32, sig: &[[f32; 4]]) {
    if uses_neighbours(e) || solid.is_some_and(|s| s.spacing > 0.0) {
        if let Some((off, nbr)) = nb { return run_coupled(e, solid, state, rest, off, nbr, dt, damp, from, sig) }
        if solid.is_some_and(|s| s.spacing > 0.0) { let off = vec![0u32; state.len() / STRIDE + 1]; return run_coupled(e, solid, state, rest, &off, &[], dt, damp, from, sig) }
    }
    // the same steps as Observer::step's (V2-IMPL-122: the law and the solid for all points at once, the same bits)
    let mut o = Observer { state: state.to_vec(), touching: vec![false; state.len() / STRIDE], at: from, prev: solid.map_or([0.0; 4], |s| s.prev) };
    o.step(e, solid, rest, None, dt, damp, sig);
    state.copy_from_slice(&o.state);
}

/// Every point reads its neighbours' positions of the step before (Jacobi), as the GPU's one dispatch per step.
#[allow(clippy::too_many_arguments)]
fn run_coupled(e: &Expr, solid: Option<&Solid>, state: &mut [f32], rest: &[f32], off: &[u32], nbr: &[u32], dt: f32, damp: f32, from: u32, sig: &[[f32; 4]]) {
    run_coupled_rec(e, solid, state, rest, off, nbr, dt, damp, from, sig, &mut |_, _, _, _| {})
}
/// [`run_coupled`] telling `rec` (step, point, the solid collision's answer, the point's final position) each step.
#[allow(clippy::too_many_arguments)]
fn run_coupled_rec(e: &Expr, solid: Option<&Solid>, state: &mut [f32], rest: &[f32], off: &[u32], nbr: &[u32], dt: f32, damp: f32, from: u32, sig: &[[f32; 4]], rec: &mut dyn FnMut(usize, usize, Option<f32>, [f32; 3])) {
    run_coupled_with(e, solid, state, rest, off, nbr, dt, damp, from, sig, rec, true)
}
#[allow(clippy::too_many_arguments)]
fn run_coupled_with(e: &Expr, solid: Option<&Solid>, state: &mut [f32], rest: &[f32], off: &[u32], nbr: &[u32], dt: f32, damp: f32, from: u32, sig: &[[f32; 4]], rec: &mut dyn FnMut(usize, usize, Option<f32>, [f32; 3]), use_grid: bool) {
    let n = state.len() / STRIDE;
    let spacing = solid.map_or(0.0, |s| s.spacing);
    let rev = solid.map_or(0, |s| s.rev);
    let far2 = ((spacing as f64 * 1.001).powi(2)) as f32;
    let mut prev = state.to_vec();
    let mut grid = None::<Grid>;
    let mut packed = Packed::default();
    // the points of a step are independent (each reads the step before): split over threads, each point's sums
    // in the same order as one thread, so the result does not depend on the number of threads
    // RENAT_MOTION_THREADS caps the cores one run uses (a host running several engines side by side, V2-IMPL-134);
    // the result never depends on it (each point's sums in the same order)
    let cap = std::env::var("RENAT_MOTION_THREADS").ok().and_then(|v| v.parse::<usize>().ok()).filter(|&v| v >= 1).unwrap_or(16);
    let threads = match THREADS.with(|t| t.get()) { 0 => if n * sig.len().min(64) >= 1 << 16 { std::thread::available_parallelism().map_or(1, |x| x.get()).min(16).min(cap) } else { 1 }, f => f };
    let per = n.div_ceil(threads.max(1)).max(1);
    let mut hits: Vec<(Option<f32>, [f32; 3])> = vec![(None, [0.0; 3]); n];
    let (mut bp, mut bv, mut bl, mut bacc) = (vec![[0f32; 3]; n], vec![[0f32; 3]; n], vec![[0f32; 3]; n], vec![[0f32; 3]; n]);
    let br: Vec<[f32; 3]> = (0..n).map(|i| [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]]).collect();
    let (bz, mut bdist, mut bfd) = (vec![[0f32; 3]; n], vec![[0f32; 3]; n], vec![[[0f32; 2]; 3]; n]);
    let (mut binside, mut bsh, mut bzm, mut bfo): (Vec<usize>, Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<[f32; 3]>) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (k, s) in sig.iter().enumerate() {
        let t = (from + k as u32) as f32 * dt;
        // rev ≥ 2 sums in fixed point (order-free): the candidates are read cell by cell from a packed copy, and
        // the candidate lists' grid is only needed when that copy cannot be made (a point too far out)
        if spacing > 0.0 && use_grid && rev >= 2 { packed.build(&prev, rest, n, spacing) } else { packed.ok = false }
        if spacing > 0.0 { grid = if use_grid && !packed.ok { Grid::build(&prev, n, spacing, grid.take()) } else { None } }
        let sp_prev = if k == 0 { solid.map_or([0.0; 4], |sd| sd.prev) } else { sig[k - 1] };
        // the law for every point at once (V2-IMPL-122), from the step before: the same inputs, in the same
        // arithmetic, as each point computed them itself (the neighbour term too), so the same bits
        for i in 0..n {
            bp[i] = [prev[i * STRIDE], prev[i * STRIDE + 1], prev[i * STRIDE + 2]];
            bv[i] = [prev[i * STRIDE + 4], prev[i * STRIDE + 5], prev[i * STRIDE + 6]];
            let (a0, a1) = (off[i] as usize, off[i + 1] as usize);
            let mut l = [0f32; 3];
            if a1 > a0 {
                let (mut sp, mut sr) = ([0f32; 3], [0f32; 3]);
                for &q in &nbr[a0..a1] { let q = q as usize; for c in 0..3 { sp[c] += prev[q * STRIDE + c]; sr[c] += rest[q * 3 + c] } }
                let cnt = (a1 - a0) as f32;
                for c in 0..3 { l[c] = (sp[c] / cnt - bp[i][c]) - (sr[c] / cnt - br[i][c]) }
            }
            bl[i] = l;
        }
        e.eval_batch(&Batch { p: &bp, n: &bv, r: &br, l: &bl, t, s: *s }, &mut bacc);
        // each point's move before the solid (independent of the others), then the solid's distance and, for the
        // points inside, its values at ±H on each axis, all at once (V2-IMPL-122; the same bits as point by point)
        for i in 0..n { let a = bacc[i]; for c in 0..3 { bv[i][c] = (bv[i][c] + a[c] * dt) * damp; bp[i][c] += bv[i][c] * dt } }
        let se = solid.and_then(|sd| sd.e);
        if let Some(se) = se {
            se.eval_batch(&Batch { p: &bp, n: &bz, r: &bz, l: &bz, t, s: *s }, &mut bdist);
            binside.clear(); for i in 0..n { if bdist[i][0] < 0.0 { binside.push(i) } }
            if !binside.is_empty() {
                let m = binside.len();
                for c in 0..3 { for (j, sgn) in [H, -H].into_iter().enumerate() {
                    bsh.clear(); bsh.extend(binside.iter().map(|&i| { let mut q = bp[i]; q[c] += sgn; q }));
                    bzm.resize(m, [0f32; 3]); bfo.resize(m, [0f32; 3]);
                    se.eval_batch(&Batch { p: &bsh, n: &bzm, r: &bzm, l: &bzm, t, s: *s }, &mut bfo);
                    for (jj, &i) in binside.iter().enumerate() { bfd[i][c][j] = bfo[jj][0] }
                } }
            }
        }
        let (moved_p, moved_v, dist_r, fd_r) = (&bp, &bv, &bdist, &bfd);
        let (prev_r, grid_r, packed_r) = (&prev, &grid, &packed);
        let step = |i: usize, cand: &mut NearCache, out: &mut [f32]| -> (Option<f32>, [f32; 3]) {
            let prev = prev_r;
            let p = [prev[i * STRIDE], prev[i * STRIDE + 1], prev[i * STRIDE + 2]];
            let mut v = [prev[i * STRIDE + 4], prev[i * STRIDE + 5], prev[i * STRIDE + 6]];
            let r = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
            let _ = (p, &mut v);
            let (mut p2, mut v) = (moved_p[i], moved_v[i]);
            let hit = if let Some(sd) = solid { if se.is_some() { collide_with(sd, &mut p2, &mut v, t, sp_prev, dt, dist_r[i][0], fd_r[i]) } else { None } } else { None };
            if spacing > 0.0 {
                // the crowd: away from where the others were a step ago, not closer than at rest
                let (mut push, mut dv) = ([0f32; 3], [0f32; 3]);
                let (mut fpush, mut fdv) = ([0i64; 3], [0i64; 3]);
                let mut cnt = 0u32;
                let fast = if rev >= 2 { packed_r.cell_in(&p2) } else { None };
                if let Some(c) = fast {
                    // fixed-point sums do not depend on the order: read the runs of the packed copy around p's
                    // half-spacing cell directly (no candidate list, no sort; the runs once per cell), the same
                    // pairs that can push as the all-pairs loop, so the same bits (V2-IMPL-123)
                    let pk = packed_r;
                    let runs = cand.runs_of(c, pk);
                    for &(from, to) in runs {
                        let (from, to) = (from as usize, to as usize);
                        for (k, qp) in pk.pts[from..to].iter().enumerate() {
                            let dvec = [p2[0] - qp[0], p2[1] - qp[1], p2[2] - qp[2]];
                            let d2 = dvec[0] * dvec[0] + dvec[1] * dvec[1] + dvec[2] * dvec[2];
                            if d2 > far2 || pk.idx[from + k] as usize == i { continue }
                            let d = d2.sqrt();
                            if !(d < spacing) { continue }
                            let rq = [r[0] - qp[6], r[1] - qp[7], r[2] - qp[8]];
                            let goal = f32::min(spacing, (rq[0] * rq[0] + rq[1] * rq[1] + rq[2] * rq[2]).sqrt());
                            if d < goal && d > 1e-6 {
                                cnt += 1;
                                let nn = [dvec[0] / d, dvec[1] / d, dvec[2] / d];
                                let vr = (v[0] - qp[3]) * nn[0] + (v[1] - qp[4]) * nn[1] + (v[2] - qp[5]) * nn[2];
                                for c in 0..3 { fpush[c] = fpush[c].wrapping_add(to_fix(nn[c] * ((goal - d) * 0.5))) }
                                if vr < 0.0 { for c in 0..3 { fdv[c] = fdv[c].wrapping_sub(to_fix(nn[c] * (vr * 0.5))) } }
                            }
                        }
                    }
                } else {
                let all: Vec<usize>;
                let near: &[usize] = match grid_r { Some(g) => g.near_cached(&p2, cand), None => { all = (0..n).collect(); &all } };
                for &q in near {
                    if q == i { continue }
                    let dvec = [p2[0] - prev[q * STRIDE], p2[1] - prev[q * STRIDE + 1], p2[2] - prev[q * STRIDE + 2]];
                    let d2 = dvec[0] * dvec[0] + dvec[1] * dvec[1] + dvec[2] * dvec[2];
                    // far apart: d is then above spacing ≥ goal, so the pair adds nothing; skip both square roots
                    // (only pairs that add nothing are skipped: the same bits, V2-IMPL-123)
                    if d2 > far2 { continue }
                    let d = d2.sqrt();
                    if !(d < spacing) { continue }
                    let rq = [r[0] - rest[q * 3], r[1] - rest[q * 3 + 1], r[2] - rest[q * 3 + 2]];
                    let goal = f32::min(spacing, (rq[0] * rq[0] + rq[1] * rq[1] + rq[2] * rq[2]).sqrt());
                    if d < goal && d > 1e-6 {
                        cnt += 1;
                        let nn = [dvec[0] / d, dvec[1] / d, dvec[2] / d];
                        let vr = (v[0] - prev[q * STRIDE + 4]) * nn[0] + (v[1] - prev[q * STRIDE + 5]) * nn[1] + (v[2] - prev[q * STRIDE + 6]) * nn[2];
                        if rev >= 2 {
                            for c in 0..3 { fpush[c] = fpush[c].wrapping_add(to_fix(nn[c] * ((goal - d) * 0.5))) }
                            if vr < 0.0 { for c in 0..3 { fdv[c] = fdv[c].wrapping_sub(to_fix(nn[c] * (vr * 0.5))) } }
                        } else {
                            for c in 0..3 { push[c] += nn[c] * (goal - d) * 0.5 }
                            if vr < 0.0 { for c in 0..3 { dv[c] -= nn[c] * vr * 0.5 } }
                        }
                    }
                }
                }
                if rev >= 2 { for c in 0..3 { push[c] = from_fix(fpush[c]); dv[c] = from_fix(fdv[c]) } }
                if rev >= 1 && cnt as f32 > CROWD_SHARE { let k = CROWD_SHARE / cnt as f32; for c in 0..3 { push[c] *= k; dv[c] *= k } }
                for c in 0..3 { p2[c] += push[c]; v[c] += dv[c] }
            }
            out[0..3].copy_from_slice(&p2); out[3] = 1.0;
            out[4..7].copy_from_slice(&v); out[7] = 0.0;
            (hit, p2)
        };
        if threads <= 1 {
            let mut cand = NearCache::default();
            for (i, out) in state.chunks_exact_mut(STRIDE).enumerate() { hits[i] = step(i, &mut cand, out) }
        } else {
            std::thread::scope(|sc| {
                for (ci, (outs, hs)) in state.chunks_mut(per * STRIDE).zip(hits.chunks_mut(per)).enumerate() {
                    let step = &step;
                    sc.spawn(move || { let mut cand = NearCache::default(); for (j, (out, h)) in outs.chunks_exact_mut(STRIDE).zip(hs.iter_mut()).enumerate() { *h = step(ci * per + j, &mut cand, out) } });
                }
            });
        }
        // the record in point order, as one thread would give it
        for (i, h) in hits.iter().enumerate() { rec(k, i, h.0, h.1) }
        prev.copy_from_slice(state);
    }
}

thread_local! {
    /// Tests: the number of threads a coupled run on this thread uses (0 = by size and cores).
    static THREADS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The crowd's candidates without comparing all pairs: the points of the step before binned in cells a bit
/// larger than `spacing` (f64 cell arithmetic). A pair closer than `spacing` (the only pairs that push) is always
/// in the same or adjacent cells, and [`Grid::near`] gives the candidates in ascending index — the order of the
/// all-pairs loop — so the sums, and the motion, are bit-identical to comparing all pairs; only far pairs, which
/// add nothing, are skipped. Points that are not finite are in no cell (they push no one, as in the all-pairs
/// loop where their distance is NaN). When a coordinate is too far out for exact cells the step compares all pairs.
struct Grid { cs: f64, keys: Vec<([i64; 3], u32)> }
/// The points of the step before in cell order, with their velocity and rest position, and where each cell's
/// run starts: read straight through by the rev ≥ 2 crowd (V2-IMPL-123).
/// Its cells are a bit larger than `spacing`, as [`Grid`]'s: the 3 × 3 × 3 cells around a point hold every
/// point closer than `spacing`.
#[derive(Default)]
struct Packed { ok: bool, cs: f64, keys: Vec<([i64; 3], u32)>, cells: Vec<([i64; 3], u32)>, pts: Vec<[f32; 9]>, idx: Vec<u32> }
impl Packed {
    fn build(&mut self, prev: &[f32], rest: &[f32], n: usize, spacing: f32) {
        self.cs = spacing as f64 * (1.0 + 1e-6);
        self.keys.clear(); self.cells.clear(); self.pts.clear(); self.idx.clear(); self.ok = true;
        for i in 0..n {
            let p = &prev[i * STRIDE..i * STRIDE + 3];
            // a point that is not finite pushes no one (as in the all-pairs loop); too far out: use the other path
            if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) { continue }
            if p.iter().any(|x| (*x as f64 / self.cs).abs() > GRID_REACH) { self.ok = false; return }
            self.keys.push(([2, 1, 0].map(|c| (p[c] as f64 / self.cs).floor() as i64), i as u32))
        }
        self.keys.sort_unstable();
        for (j, &(k, q)) in self.keys.iter().enumerate() {
            if self.cells.last().is_none_or(|c| c.0 != k) { self.cells.push((k, j as u32)) }
            let q = q as usize;
            self.pts.push([prev[q * STRIDE], prev[q * STRIDE + 1], prev[q * STRIDE + 2], prev[q * STRIDE + 4], prev[q * STRIDE + 5], prev[q * STRIDE + 6], rest[q * 3], rest[q * 3 + 1], rest[q * 3 + 2]]);
            self.idx.push(q as u32);
        }
    }
    /// The cell of `p` (None: use the candidate lists instead).
    fn cell_in(&self, p: &[f32; 3]) -> Option<[i64; 3]> {
        if !self.ok || !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) || p.iter().any(|x| (*x as f64 / self.cs).abs() > GRID_REACH) { return None }
        Some([2, 1, 0].map(|c| (p[c] as f64 / self.cs).floor() as i64))
    }
    /// The runs of `pts` in the 9 rows of 3 cells along x around cell `c` (and how many there are).
    fn runs(&self, c: [i64; 3]) -> ([(u32, u32); 9], u8) {
        let (mut out, mut m) = ([(0u32, 0u32); 9], 0u8);
        for dz in -1..=1i64 { for dy in -1..=1i64 {
            let (lo, hi) = ([c[0] + dz, c[1] + dy, c[2] - 1], [c[0] + dz, c[1] + dy, c[2] + 1]);
            let a = self.cells.partition_point(|k| k.0 < lo);
            let b = a + self.cells[a..].partition_point(|k| k.0 <= hi);
            if a < b { out[m as usize] = (self.cells[a].1, if b < self.cells.len() { self.cells[b].1 } else { self.pts.len() as u32 }); m += 1 }
        } }
        (out, m)
    }
}
/// One thread's candidate lists for one step, by cell ([`Grid::near_cached`]). Made new for every step (the grid
/// changes every step): never kept across steps.
#[derive(Default)]
struct NearCache { cells: std::collections::HashMap<[i64; 3], Vec<usize>>, odd: Vec<usize>, recent: Vec<([i64; 3], [(u32, u32); 9], u8)>, next: usize }
impl NearCache {
    /// [`Packed::runs`] for cell `c`, kept for the last 16 cells asked (neighbouring points share cells: a
    /// point's neighbours by index are mostly in its cell or the one before).
    fn runs_of(&mut self, c: [i64; 3], pk: &Packed) -> &[(u32, u32)] {
        let hit = self.recent.iter().position(|e| e.0 == c);
        let j = match hit { Some(j) => j, None => {
            let (runs, len) = pk.runs(c);
            if self.recent.len() < 16 { self.recent.push((c, runs, len)); self.recent.len() - 1 } else { let j = self.next; self.next = (self.next + 1) % 16; self.recent[j] = (c, runs, len); j }
        } };
        let e = &self.recent[j];
        &e.1[..e.2 as usize]
    }
}
/// Beyond this many cells from the origin f64 cell numbers could round across a cell edge.
const GRID_REACH: f64 = (1u64 << 30) as f64;
impl Grid {
    fn cell(cs: f64, p: &[f32]) -> Option<[i64; 3]> {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) { return None }
        // z, y, x: the sorted keys then hold cells next to each other along x together
        Some([2, 1, 0].map(|c| (p[c] as f64 / cs).floor() as i64))
    }
    fn build(prev: &[f32], n: usize, spacing: f32, reuse: Option<Grid>) -> Option<Grid> {
        let cs = spacing as f64 * (1.0 + 1e-6);
        let mut keys = reuse.map(|g| g.keys).unwrap_or_default();
        keys.clear();
        for i in 0..n {
            let p = &prev[i * STRIDE..i * STRIDE + 3];
            if let Some(k) = Self::cell(cs, p) {
                if p.iter().any(|x| (*x as f64 / cs).abs() > GRID_REACH) { return None }
                keys.push((k, i as u32))
            }
        }
        keys.sort_unstable();
        Some(Grid { cs, keys })
    }
    /// [`Grid::near`] once per cell: points that land in the same cell get the same candidates (a dense crowd has
    /// many points per cell; the candidates were gathered and sorted again for each). Same lists, same order.
    fn near_cached<'a>(&self, p: &[f32; 3], c: &'a mut NearCache) -> &'a [usize] {
        let key = Self::cell(self.cs, p).filter(|_| p.iter().all(|x| (*x as f64 / self.cs).abs() <= GRID_REACH));
        let Some(key) = key else { self.near(p, &mut c.odd); return &c.odd };
        c.cells.entry(key).or_insert_with(|| { let mut v = Vec::new(); self.near(p, &mut v); v })
    }
    /// The points in the 27 cells around `p`, ascending (none for a point that is not finite or too far out).
    fn near(&self, p: &[f32; 3], out: &mut Vec<usize>) {
        out.clear();
        let Some(c) = Self::cell(self.cs, p) else { return };
        if p.iter().any(|x| (*x as f64 / self.cs).abs() > GRID_REACH) {
            // far out: every point is a candidate (the all-pairs order)
            out.extend(self.keys.iter().map(|k| k.1 as usize)); out.sort_unstable(); return
        }
        for dz in -1..=1i64 { for dy in -1..=1i64 {
            // the three cells along x are one run of the sorted keys
            let lo = [c[0] + dz, c[1] + dy, c[2] - 1];
            let hi = [c[0] + dz, c[1] + dy, c[2] + 1];
            let a = self.keys.partition_point(|k| k.0 < lo);
            let b = self.keys.partition_point(|k| k.0 <= hi);
            out.extend(self.keys[a..b].iter().map(|k| k.1 as usize));
        } }
        out.sort_unstable();
    }
}

/// What the points' collisions with the solid sound like, step by step, from rest at the mesh: per step the
/// number of points that touched the solid after being clear of it the step before (a new contact: a point
/// resting on a floor counts once, not every step) and the sum of their speeds into the surface. The same
/// steps as [`run_in`] (a sound made from them follows what the view shows).
#[allow(clippy::too_many_arguments)]
pub fn probe(e: &Expr, solid: &Solid, rest: &[f32], nb: Option<(&[u32], &[u32])>, dt: f32, damp: f32, sig: &[[f32; 4]]) -> (Vec<u32>, Vec<f32>) {
    let (h, i, _) = observe(e, Some(solid), rest, nb, dt, damp, sig);
    (h, i)
}

/// [`probe`] for any motion (a solid or none), with also the points' centre after each step (mean position,
/// where the motion has the form: a sound placed there follows what is drawn).
#[allow(clippy::too_many_arguments)]
pub fn observe(e: &Expr, solid: Option<&Solid>, rest: &[f32], nb: Option<(&[u32], &[u32])>, dt: f32, damp: f32, sig: &[[f32; 4]]) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>) {
    let mut o = Observer::new(rest, solid.map_or([0.0; 4], |s| s.prev));
    o.step(e, solid, rest, nb, dt, damp, sig)
}

/// Where a run is between [`Observer::step`] calls: the points (position, speed), which were touching the
/// solid, the next step's index and the signals of the step before it. Stepping a run in pieces gives the same
/// answers as [`observe`] of the whole run (a live run: the steps come as the audience plays).
pub struct Observer { pub state: Vec<f32>, touching: Vec<bool>, pub at: u32, prev: [f32; 4] }
impl Observer {
    /// At rest at `rest`, before step 0 (`prev`: the signals before step 0, the solid's).
    pub fn new(rest: &[f32], prev: [f32; 4]) -> Observer { Observer { state: start(rest), touching: vec![false; rest.len() / 3], at: 0, prev } }
    /// The next `sig.len()` steps: per step the new contacts, their speed into the surface, the points' centre.
    #[allow(clippy::too_many_arguments)]
    pub fn step(&mut self, e: &Expr, solid: Option<&Solid>, rest: &[f32], nb: Option<(&[u32], &[u32])>, dt: f32, damp: f32, sig: &[[f32; 4]]) -> (Vec<u32>, Vec<f32>, Vec<[f32; 3]>) {
        let n = rest.len() / 3;
        let (mut hits, mut impact) = (vec![0u32; sig.len()], vec![0f32; sig.len()]);
        let mut sum = vec![[0f64; 3]; sig.len()];
        // the solid as it was the step before this piece
        let sd_here = solid.map(|s| Solid { prev: self.prev, ..*s });
        let solid = sd_here.as_ref();
        let crowd = solid.is_some_and(|s| s.spacing > 0.0);
        let coupled = (uses_neighbours(e) && nb.is_some()) || crowd;
        let moving = solid.is_some_and(|s| s.moving);
        let (state, touching, from) = (&mut self.state, &mut self.touching, self.at);
        if !coupled {
            // step by step over all points (V2-IMPL-122): the law once per step for every point (eval_batch: uniform
            // parts once, the rest as columns; the same bits as eval point by point), then each point moves and
            // meets the solid as before. Points are independent here, so the order of steps and points changes
            // nothing in any point; the sums per step still add points in ascending order.
            let (mut ps, mut vs): (Vec<[f32; 3]>, Vec<[f32; 3]>) = (0..n).map(|i| ([state[i * STRIDE], state[i * STRIDE + 1], state[i * STRIDE + 2]], [state[i * STRIDE + 4], state[i * STRIDE + 5], state[i * STRIDE + 6]])).unzip();
            let rs: Vec<[f32; 3]> = (0..n).map(|i| [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]]).collect();
            let (zl, mut acc, mut dist) = (vec![[0f32; 3]; n], vec![[0f32; 3]; n], vec![[0f32; 3]; n]);
            let (mut inside, mut sh, mut zm, mut fo, mut fdi): (Vec<usize>, Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<[[f32; 2]; 3]>) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), vec![[[0f32; 2]; 3]; n]);
            for (k, s) in sig.iter().enumerate() {
                let t = (from + k as u32) as f32 * dt;
                e.eval_batch(&Batch { p: &ps, n: &vs, r: &rs, l: &zl, t, s: *s }, &mut acc);
                for i in 0..n {
                    let (p, v, a) = (&mut ps[i], &mut vs[i], acc[i]);
                    for c in 0..3 { v[c] = (v[c] + a[c] * dt) * damp; p[c] += v[c] * dt }
                }
                // the solid's distance at every moved point at once; only the points inside it look further
                let se = solid.and_then(|sd| sd.e);
                if let Some(se) = se { se.eval_batch(&Batch { p: &ps, n: &zl, r: &zl, l: &zl, t, s: *s }, &mut dist) }
                // the points inside: the solid at ±H on each axis, for all of them at once (six batches)
                inside.clear();
                if let Some(se) = se {
                    for i in 0..n { if dist[i][0] < 0.0 { inside.push(i) } }
                    if !inside.is_empty() {
                        let m = inside.len();
                        for c in 0..3 { for (j, sgn) in [H, -H].into_iter().enumerate() {
                            sh.clear(); sh.extend(inside.iter().map(|&i| { let mut q = ps[i]; q[c] += sgn; q }));
                            zm.resize(m, [0f32; 3]); fo.resize(m, [0f32; 3]);
                            se.eval_batch(&Batch { p: &sh, n: &zm, r: &zm, l: &zm, t, s: *s }, &mut fo);
                            for (jj, &i) in inside.iter().enumerate() { fdi[i][c][j] = fo[jj][0] }
                        } }
                    }
                }
                for i in 0..n {
                    let (p, v) = (&mut ps[i], &mut vs[i]);
                    if let Some(sd) = solid { let c = if se.is_some() { collide_with(sd, p, v, t, if k == 0 { sd.prev } else { sig[k - 1] }, dt, dist[i][0], fdi[i]) } else { None }; if let Some(sp) = c { if !touching[i] && (sp > 0.0 || !moving) { hits[k] += 1; impact[k] += sp } } touching[i] = c.is_some() }
                    for c in 0..3 { sum[k][c] += p[c] as f64 }
                }
            }
            for i in 0..n { state[i * STRIDE..i * STRIDE + 3].copy_from_slice(&ps[i]); state[i * STRIDE + 4..i * STRIDE + 7].copy_from_slice(&vs[i]) }
        } else {
            // coupled (neighbours or the crowd): step by step over all points, the same path as run_in
            let empty = vec![0u32; n + 1];
            let (off, nbr): (&[u32], &[u32]) = if uses_neighbours(e) { nb.unwrap_or((&empty, &[])) } else { (&empty, &[]) };
            run_coupled_rec(e, solid, state, rest, off, nbr, dt, damp, from, sig, &mut |k, i, c, p| {
                if let Some(sp) = c { if !touching[i] && (sp > 0.0 || !moving) { hits[k] += 1; impact[k] += sp } }
                touching[i] = c.is_some();
                for x in 0..3 { sum[k][x] += p[x] as f64 }
            });
        }
        self.at += sig.len() as u32;
        if let Some(last) = sig.last() { self.prev = *last }
        let centre = sum.iter().map(|m| [(m[0] / n.max(1) as f64) as f32, (m[1] / n.max(1) as f64) as f32, (m[2] / n.max(1) as f64) as f32]).collect();
        (hits, impact, centre)
    }
}

/// The compute shader: `@compute fn motion` over `st` (2 vec4f per point) with the signal values per step
/// in `sig` and `mu = { dt, damp, n, start, steps }`.
pub fn wgsl(e: &Expr) -> String { wgsl_in(e, None) }
/// [`wgsl`] with a solid (its function `solid` and the collision after each step; bounce is a constant).
pub fn wgsl_in(e: &Expr, solid: Option<&Solid>) -> String {
    format!(r#"{}{}{}struct M {{ dt: f32, damp: f32, n: u32, start: u32, steps: u32 }}
@group(0) @binding(0) var<uniform> mu: M;
@group(0) @binding(1) var<storage, read_write> st: array<vec4f>;
@group(0) @binding(2) var<storage, read> sig: array<vec4f>; // [the step before, then one per step]
@group(0) @binding(3) var<storage, read> rest: array<f32>;
@compute @workgroup_size(64) fn motion(@builtin(global_invocation_id) id: vec3u) {{
  let i = id.x;
  if (i >= mu.n) {{ return; }}
  var p = st[2u * i].xyz;
  var v = st[2u * i + 1u].xyz;
  let r = vec3f(rest[3u * i], rest[3u * i + 1u], rest[3u * i + 2u]);
  for (var k = 0u; k < mu.steps; k++) {{
    let t = f32(mu.start + k) * mu.dt;
    let sg = sig[k + 1u];
    let sp = sig[k];
    let a = force(p, v, t, sg, r, vec3f(0.0));
    v = (v + a * mu.dt) * mu.damp;
    p = p + v * mu.dt;
{}  }}
  st[2u * i] = vec4f(p, 1.0);
  st[2u * i + 1u] = vec4f(v, 0.0);
}}
"#, noise_for(e, solid), wgsl_fn_sig(e, "force", true), solid.and_then(|s| s.e).map(|x| wgsl_fn(x, "solid")).unwrap_or_default(), solid.filter(|s| s.e.is_some()).map(|s| collide_wgsl(s.bounce, s.moving, s.friction, s.rev)).unwrap_or_default())
}

/// The kernel for a force that uses `l`: one step per dispatch, reading the state of the step before
/// (`src`) and writing the next (`dst`), the two buffers swapped between steps. `mu` (a dynamic offset per
/// step) = { dt, damp, n, step (absolute), k (index into `sig`) }; `off`/`nbr` the lists of [`neighbours`].
pub fn wgsl_coupled(e: &Expr) -> String { wgsl_coupled_in(e, None) }
/// [`wgsl_coupled`] with a solid.
pub fn wgsl_coupled_in(e: &Expr, solid: Option<&Solid>) -> String {
    format!(r#"{}{}{}struct M {{ dt: f32, damp: f32, n: u32, step: u32, k: u32 }}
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
  let sg = sig[mu.k + 1u];
  let sp = sig[mu.k];
  let a = force(p, v, t, sg, r, l);
  v = (v + a * mu.dt) * mu.damp;
  var q = p + v * mu.dt;
  {{
    var p = q;
{}    q = p;
  }}
{}  dst[2u * i] = vec4f(q, 1.0);
  dst[2u * i + 1u] = vec4f(v, 0.0);
}}
"#, noise_for(e, solid), wgsl_fn_sig(e, "force", true), solid.and_then(|s| s.e).map(|x| wgsl_fn(x, "solid")).unwrap_or_default(), solid.filter(|s| s.e.is_some()).map(|s| collide_wgsl(s.bounce, s.moving, s.friction, s.rev)).unwrap_or_default(),
    solid.filter(|s| s.spacing > 0.0).map(|s| crowd_wgsl(s.spacing, s.rev)).unwrap_or_default()) + &solid.filter(|s| s.spacing > 0.0).map(|s| crowd_bins_wgsl(s.spacing)).unwrap_or_default()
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
        // r is one name with one meaning (V2-IMPL-70): a surface law reads the state of the field living there too;
        // l (the neighbour term) stays a motion's
        assert!(crate::compile("p + r", crate::Ty::V3).is_ok());
        assert!(crate::compile("p + l", crate::Ty::V3).is_err(), "l is a motion's name only");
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

    #[test]
    fn a_dropped_ball_bounces_on_the_ground_and_comes_to_rest() {
        // gravity, the ground at z = 0: a point dropped from 1 m never goes below the ground (beyond the
        // last step's overshoot that the collision removes), loses height each bounce, and settles
        let e = compile_motion("vec3(0, 0, -9.8)").unwrap();
        let g = crate::compile("p.z", crate::Ty::F).unwrap();
        let sd = Solid { e: Some(&g), bounce: 0.5, moving: false, prev: [0.0; 4], friction: 0.0, spacing: 0.0, rev: 0 };
        let x0 = [0.0, 0.0, 1.0];
        let mut a = start(&x0);
        let dt = 1.0f32 / 240.0;
        let (mut lowest, mut peaks, mut last_v, mut rising) = (f32::MAX, vec![], 0f32, false);
        for k in 0..2400u32 {
            run_in(&e, Some(&sd), &mut a, &x0, None, dt, 1.0, k, &[[0.0; 4]]);
            lowest = lowest.min(a[2]);
            let vz = a[6];
            if rising && vz <= 0.0 && last_v > 0.0 { peaks.push(a[2]) }
            rising = vz > 0.0; last_v = vz;
        }
        assert!(lowest >= -1e-6, "never below the ground: {lowest}");
        assert!(peaks.len() >= 3, "bounces: {peaks:?}");
        // each bounce: v·0.5 → height·0.25
        for w in peaks.windows(2).take(2) { assert!((w[1] / w[0] - 0.25).abs() < 0.05, "height ratio {} ({peaks:?})", w[1] / w[0]) }
        assert!(a[2].abs() < 1e-3 && a[6].abs() < 0.05, "at rest on the ground: z {} vz {}", a[2], a[6]);
    }

    #[test]
    fn a_ball_keeps_points_out_and_elastic_keeps_speed() {
        let e = compile_motion("vec3(0, 0, 0)").unwrap();
        let ball = crate::compile("length(p) - 0.5", crate::Ty::F).unwrap();
        let sd = Solid { e: Some(&ball), bounce: 1.0, moving: false, prev: [0.0; 4], friction: 0.0, spacing: 0.0, rev: 0 };
        let x0 = [-1.0, 0.0, 0.0];
        let mut a = start(&x0);
        a[4] = 2.0; // moving +x toward the ball
        run_in(&e, Some(&sd), &mut a, &x0, None, 1.0 / 600.0, 1.0, 0, &vec![[0f32; 4]; 600]);
        assert!(a[4] < -1.99 && a[4] > -2.01, "reflected at the same speed: {}", a[4]);
        assert!(a[0] < -0.5, "outside the ball: {}", a[0]);
    }

    #[test]
    fn probe_counts_each_bounce_once_and_not_the_resting_contact() {
        let e = compile_motion("vec3(0, 0, -9.8)").unwrap();
        let g = crate::compile("p.z", crate::Ty::F).unwrap();
        let sd = Solid { e: Some(&g), bounce: 0.5, moving: false, prev: [0.0; 4], friction: 0.0, spacing: 0.0, rev: 0 };
        // two points: one dropped from 1 m, one from 0.25 m
        let x0 = [0.0, 0.0, 1.0, 1.0, 0.0, 0.25];
        let (hits, impact) = probe(&e, &sd, &x0, None, 1.0 / 240.0, 1.0, &vec![[0f32; 4]; 2400]);
        let first: Vec<usize> = hits.iter().enumerate().filter(|(_, h)| **h > 0).map(|(k, _)| k).collect();
        // the higher one lands at sqrt(2/9.8) = 0.452 s, the lower at 0.226 s, at about √(2gh)
        assert!((first[0] as f32 / 240.0 - 0.226).abs() < 0.01, "first contact {}", first[0] as f32 / 240.0);
        let k1 = first.iter().copied().find(|k| (*k as f32 / 240.0 - 0.452).abs() < 0.01).expect("the 1 m drop lands");
        assert!((impact[k1] - (2.0f32 * 9.8).sqrt()).abs() < 0.1, "impact {} vs {}", impact[k1], (2.0f32 * 9.8).sqrt());
        // bounces get closer and weaker; the last second (at rest) has no new contacts
        let late: u32 = hits[2160..].iter().sum();
        assert_eq!(late, 0, "resting on the floor is not a hit");
        assert!(first.len() >= 6, "several bounces each: {first:?}");
    }

    #[test]
    fn a_point_rides_a_sinking_floor_without_chattering() {
        // the floor sinks at 0.2 m/s (s1 = t); counting the surface's speed, the resting point stays on it
        let e = compile_motion("vec3(0, 0, -9.8)").unwrap();
        let g = crate::compile("p.z + 1 + s1 * 0.2", crate::Ty::F).unwrap();
        let x0 = [0.0, 0.0, 0.0];
        let sig: Vec<[f32; 4]> = (0..2400).map(|k| [k as f32 / 240.0, 0.0, 0.0, 0.0]).collect();
        let count = |moving: bool| { let sd = Solid { e: Some(&g), bounce: 0.5, moving, prev: sig[0], friction: 0.0, spacing: 0.0, rev: 0 }; probe(&e, &sd, &x0, None, 1.0 / 240.0, 1.0, &sig).0.iter().sum::<u32>() };
        let (still, moving) = (count(false), count(true));
        assert!(still > 50, "a still-surface rule chatters: {still}");
        assert!(moving < 12, "with the surface's speed: the landing and its bounces only: {moving}");
        // and it ends up riding down with the floor (at its speed)
        let sd = Solid { e: Some(&g), bounce: 0.5, moving: true, prev: sig[0], friction: 0.0, spacing: 0.0, rev: 0 };
        let mut a = start(&x0);
        run_in(&e, Some(&sd), &mut a, &x0, None, 1.0 / 240.0, 1.0, 0, &sig);
        let floor = -1.0 - 0.2 * (2399.0 / 240.0);
        assert!((a[2] - floor).abs() < 0.01 && (a[6] + 0.2).abs() < 0.02, "on the floor at {floor}: z {} vz {}", a[2], a[6]);
    }

    #[test]
    fn friction_stops_a_sliding_point() {
        let e = compile_motion("vec3(0, 0, -9.8)").unwrap();
        let g = crate::compile("p.z", crate::Ty::F).unwrap();
        let x0 = [0.0, 0.0, 0.0];
        let slide = |friction: f32| { let sd = Solid { e: Some(&g), bounce: 0.0, moving: true, prev: [0.0; 4], friction, spacing: 0.0, rev: 0 }; let mut a = start(&x0); a[4] = 2.0; run_in(&e, Some(&sd), &mut a, &x0, None, 1.0 / 240.0, 1.0, 0, &vec![[0f32; 4]; 480]); (a[0], a[4]) };
        let (x_free, v_free) = slide(0.0);
        let (x_fr, v_fr) = slide(0.05);
        assert!((v_free - 2.0).abs() < 1e-3 && (x_free - 4.0).abs() < 0.02, "no friction: slides on at 2 m/s ({x_free}, {v_free})");
        assert!(v_fr.abs() < 1e-3 && x_fr < 0.2, "with friction it stops soon: x {x_fr} v {v_fr}");
    }

    /// A Struck Pile-sized crowd (a helical tube of 121 × 24 points onto a floor, spacing 0.25, 960 steps at
    /// 240 Hz, rev 2): `cargo test --release crowd_bench -- --ignored --nocapture` prints the time and a hash.
    #[test]
    #[ignore]
    fn crowd_bench() {
        let e = compile_motion("vec3(s1 * 2.0, 0.0, -9.8)").unwrap();
        let g = crate::compile("p.z + 0.4", crate::Ty::F).unwrap();
        let mut x0 = Vec::new();
        for i in 0..=120 { for j in 0..24 {
            let u = i as f32 / 120.0 * 2.0 * std::f32::consts::TAU * 1.0; let a = j as f32 / 24.0 * std::f32::consts::TAU;
            let c = [u.cos(), u.sin(), i as f32 / 120.0 * 1.5];
            x0.extend([c[0] * (1.0 + 0.25 * a.cos()), c[1] * (1.0 + 0.25 * a.cos()), c[2] + 0.25 * a.sin()]);
        } }
        let sig: Vec<[f32; 4]> = (0..960).map(|k| [(k as f32 / 240.0 * 0.5 * std::f32::consts::TAU).sin(), 0.0, 0.0, 0.0]).collect();
        let sd = Solid { e: Some(&g), bounce: 0.0, moving: true, prev: [0.0; 4], friction: 0.08, spacing: 0.25, rev: 2 };
        let threads: usize = std::env::var("CROWD_THREADS").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
        THREADS.with(|t| t.set(threads));
        let mut a = start(&x0);
        let t0 = std::time::Instant::now();
        run_in(&e, Some(&sd), &mut a, &x0, None, 1.0 / 240.0, 0.5f32.powf(1.0 / 240.0), 0, &sig);
        let ms = t0.elapsed().as_secs_f64() * 1e3;
        let mut h = 0xcbf29ce484222325u64; for v in &a { h = (h ^ v.to_bits() as u64).wrapping_mul(0x100000001b3) }
        println!("crowd_bench points {} steps 960 threads {threads}: {ms:.0} ms hash {h:016x}", x0.len() / 3);
    }

    #[test]
    fn a_crowd_piles_instead_of_passing_through_itself() {
        // a column of 10 points 0.2 m apart falls onto the floor: without spacing they all end on one spot
        let e = compile_motion("vec3(0, 0, -9.8)").unwrap();
        let g = crate::compile("p.z + 1", crate::Ty::F).unwrap();
        let x0: Vec<f32> = (0..10).flat_map(|k| [0.0, 0.0, k as f32 * 0.2]).collect();
        let settle = |spacing: f32| { let sd = Solid { e: Some(&g), bounce: 0.0, moving: true, prev: [0.0; 4], friction: 0.5, spacing, rev: 0 }; let mut a = start(&x0); run_in(&e, Some(&sd), &mut a, &x0, None, 1.0 / 240.0, 1.0, 0, &vec![[0f32; 4]; 960]); a };
        let closest = |a: &[f32]| { let mut m = f32::MAX; for i in 0..10 { for j in i + 1..10 { let d = ((a[i * 8] - a[j * 8]).powi(2) + (a[i * 8 + 1] - a[j * 8 + 1]).powi(2) + (a[i * 8 + 2] - a[j * 8 + 2]).powi(2)).sqrt(); m = m.min(d) } } m };
        assert!(closest(&settle(0.0)) < 1e-3, "no spacing: they pass through each other");
        let piled = settle(0.1);
        assert!(closest(&piled) > 0.08, "spacing 0.1: they keep apart ({})", closest(&piled));
        let top = (0..10).map(|k| piled[k * 8 + 2]).fold(f32::MIN, f32::max);
        assert!(top > -1.0 + 0.5, "they pile up (top at {top})");
        // the probe follows the same steps: the centre equals the run's mean
        let sd = Solid { e: Some(&g), bounce: 0.0, moving: true, prev: [0.0; 4], friction: 0.5, spacing: 0.1, rev: 0 };
        let (_, _, c) = observe(&e, Some(&sd), &x0, None, 1.0 / 240.0, 1.0, &vec![[0f32; 4]; 960]);
        let mz = (0..10).map(|k| piled[k * 8 + 2]).sum::<f32>() / 10.0;
        assert!((c[959][2] - mz).abs() < 1e-5, "observe = run_in: {} vs {mz}", c[959][2]);
    }

    /// Points for the grid tests: a dense heap, a scatter, coincident pairs, cell-edge spacings, and points
    /// that are not finite or far out (a small LCG: the same points every run).
    fn heap(n: usize, sp: f32, seed: u64) -> Vec<f32> {
        let mut x = seed;
        let mut r = || { x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); ((x >> 33) as f32) / (1u64 << 31) as f32 };
        let mut v = Vec::with_capacity(n * 3);
        for i in 0..n {
            match i % 7 {
                0 => { let k = i as f32 * sp; v.extend([k, 0.0, 0.0]) } // exactly on cell edges
                1 if i > 0 => { let j = (i - 1) * 3; let q = [v[j], v[j + 1], v[j + 2]]; v.extend(q) } // coincident
                _ => v.extend([r() * 2.0 - 1.0, r() * 2.0 - 1.0, r() * 0.5]),
            }
        }
        v
    }
    fn crowd_bits(rest: &[f32], spacing: f32, steps: usize, grid: bool, poke: &dyn Fn(&mut [f32])) -> Vec<u32> { crowd_bits_rev(rest, spacing, steps, grid, poke, 0) }
    fn crowd_bits_rev(rest: &[f32], spacing: f32, steps: usize, grid: bool, poke: &dyn Fn(&mut [f32]), rev: u8) -> Vec<u32> {
        let e = compile_motion("vec3(sin(p.y * 3.0), cos(p.x * 2.0), -9.8)").unwrap();
        let g = crate::compile("p.z + 0.2", crate::Ty::F).unwrap();
        let sd = Solid { e: Some(&g), bounce: 0.3, moving: false, prev: [0.0; 4], friction: 0.2, spacing, rev };
        let n = rest.len() / 3;
        let mut st = start(rest);
        poke(&mut st);
        let off = vec![0u32; n + 1];
        run_coupled_with(&e, Some(&sd), &mut st, rest, &off, &[], 1.0 / 240.0, 0.999, 0, &vec![[0f32; 4]; steps], &mut |_, _, _, _| {}, grid);
        st.iter().map(|x| x.to_bits()).collect()
    }

    #[test]
    fn fixed_point_terms_and_sums() {
        // a term: truncated toward zero to 2^-32, exact when it already is a multiple of it
        for x in [0.0f32, 1.0, -1.0, 0.5, 1e-3, -2.5e-7, 123.456, -7.0e5, 1.0e-12, f32::MIN_POSITIVE] {
            let want = (x as f64 * 4294967296.0).trunc() as i64;
            assert_eq!(to_fix(x), want, "{x}");
        }
        assert_eq!(to_fix(f32::NAN), 0); assert_eq!(to_fix(f32::INFINITY), 0);
        // a sum back: the nearest f32, ties to even (checked against f64, exact for |s| < 2^53)
        let mut seed = 7u64;
        let mut rnd = || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); seed };
        for _ in 0..200_000 {
            let bits = rnd() % 52 + 1;
            let s = ((rnd() >> 12) & ((1u64 << bits) - 1)) as i64 * if rnd() & 1 == 0 { 1 } else { -1 };
            assert_eq!(from_fix(s).to_bits(), (((s as f64) / 4294967296.0f64) as f32).to_bits(), "{s}");
        }
        // ties to even exactly at the halfway point (2^24 + 1 at scale 1 → 2^24; 2^24 + 3 → 2^24 + 4)
        assert_eq!(from_fix(((1i64 << 24) + 1) << 32), 16777216.0);
        assert_eq!(from_fix(((1i64 << 24) + 3) << 32), 16777220.0);
        // order does not matter
        let terms: Vec<f32> = (0..1000).map(|k| ((k as f32) * 0.37).sin() * 1e-3).collect();
        let a = terms.iter().fold(0i64, |s, t| s.wrapping_add(to_fix(*t)));
        let b = terms.iter().rev().fold(0i64, |s, t| s.wrapping_add(to_fix(*t)));
        assert_eq!(from_fix(a).to_bits(), from_fix(b).to_bits());
    }

    #[test]
    fn rev2_crowd_grid_equals_all_pairs_and_piles() {
        for (n, sp, seed) in [(300usize, 0.1f32, 1u64), (500, 0.05, 2)] {
            let rest = heap(n, sp, seed);
            let none = |_: &mut [f32]| {};
            assert_eq!(crowd_bits_rev(&rest, sp, 120, true, &none, 2), crowd_bits_rev(&rest, sp, 120, false, &none, 2), "n {n} spacing {sp}");
        }
        let rest = heap(200, 0.1, 5);
        let odd = |st: &mut [f32]| { st[3 * STRIDE] = f32::NAN; st[5 * STRIDE + 1] = f32::INFINITY; st[11 * STRIDE] = 3.0e8 };
        assert_eq!(crowd_bits_rev(&rest, 0.1, 60, true, &odd, 2), crowd_bits_rev(&rest, 0.1, 60, false, &odd, 2), "not finite, far out");
        // close to rev 1 (the same physics, the sums rounded once instead of term by term)
        let rest = heap(300, 0.1, 9);
        let (a, b) = (crowd_bits_rev(&rest, 0.1, 30, true, &none_fn, 1), crowd_bits_rev(&rest, 0.1, 30, true, &none_fn, 2));
        let worst = a.iter().zip(&b).map(|(x, y)| (f32::from_bits(*x) - f32::from_bits(*y)).abs()).fold(0f32, f32::max);
        assert!(worst < 1e-3, "rev 1 vs rev 2 after 30 steps: {worst}");
    }
    fn none_fn(_: &mut [f32]) {}

    #[test]
    fn the_crowd_grid_is_bit_identical_to_all_pairs() {
        for (n, sp, seed) in [(300usize, 0.1f32, 1u64), (500, 0.05, 2), (200, 0.5, 3), (64, 0.01, 4)] {
            let rest = heap(n, sp, seed);
            let none = |_: &mut [f32]| {};
            assert_eq!(crowd_bits(&rest, sp, 120, true, &none), crowd_bits(&rest, sp, 120, false, &none), "n {n} spacing {sp}");
        }
        // rev 1 (the shared push) too
        let rest = heap(300, 0.1, 8);
        let none = |_: &mut [f32]| {};
        assert_eq!(crowd_bits_rev(&rest, 0.1, 120, true, &none, 1), crowd_bits_rev(&rest, 0.1, 120, false, &none, 1), "rev 1");
        // points that are not finite, and one far out (that step compares all pairs)
        let rest = heap(200, 0.1, 5);
        let odd = |st: &mut [f32]| { st[3 * STRIDE] = f32::NAN; st[5 * STRIDE + 1] = f32::INFINITY; st[9 * STRIDE + 2] = -f32::INFINITY };
        assert_eq!(crowd_bits(&rest, 0.1, 60, true, &odd), crowd_bits(&rest, 0.1, 60, false, &odd), "not finite");
        let far = |st: &mut [f32]| { st[11 * STRIDE] = 3.0e8 };
        assert_eq!(crowd_bits(&rest, 0.1, 60, true, &far), crowd_bits(&rest, 0.1, 60, false, &far), "far out");
        // the grid did skip work: a dense heap's candidates are far fewer than all points
        let st = start(&heap(2000, 0.02, 6));
        let g = Grid::build(&st, 2000, 0.02, None).unwrap();
        let mut c = Vec::new(); g.near(&[0.0, 0.0, 0.25], &mut c);
        assert!(c.len() < 200, "candidates {}", c.len());
    }

    #[test]
    #[ignore]
    fn crowd_grid_speed() {
        for n in [1000usize, 4096, 20000, 32768] {
            let rest = heap(n, 0.02, 7);
            let none = |_: &mut [f32]| {};
            let time = |grid: bool, steps: usize| { let t0 = std::time::Instant::now(); crowd_bits(&rest, 0.02, steps, grid, &none); t0.elapsed().as_secs_f64() * 1e3 / steps as f64 };
            let g = time(true, 20);
            let a = if n <= 4096 { time(false, 5) } else { f64::NAN };
            println!("n {n}: grid {g:.3} ms/step, all pairs {a:.3} ms/step");
        }
    }

    #[test]
    fn a_run_stepped_in_pieces_observes_what_the_whole_run_does() {
        // a live run (the steps come as the audience plays) = the batch probe of the same steps, bit for bit
        let rest = tube(30, 8);
        let sig: Vec<[f32; 4]> = (0..300).map(|k| [((k as f32) * 0.05).sin(), 0.0, 0.0, 0.0]).collect();
        let g = crate::compile("p.z + 0.4 + 0.1 * s1 + 0.05 * sin(t * 3.0)", crate::Ty::F).unwrap();
        let free = compile_motion("vec3(s1, 0.0, -9.8)").unwrap();
        let coupled = compile_motion("vec3(s1, 0.0, -9.8) + l * 4.0").unwrap();
        let faces: Vec<u32> = (0..rest.len() as u32 / 3 - 9).flat_map(|i| [i, i + 1, i + 8]).collect();
        let nbs = neighbours(rest.len() / 3, &faces);
        for (name, e, spacing, nb) in [("free", &free, 0.0f32, false), ("neighbours", &coupled, 0.0, true), ("crowd", &free, 0.15, false)] {
            let sd = Solid { e: Some(&g), bounce: 0.3, moving: true, prev: [0.0; 4], friction: 0.1, spacing, rev: 1 };
            let nbr = if nb { Some((nbs.0.as_slice(), nbs.1.as_slice())) } else { None };
            let whole = observe(e, Some(&sd), &rest, nbr, 1.0 / 240.0, 0.999, &sig);
            let mut o = Observer::new(&rest, sd.prev);
            let (mut h, mut im, mut c) = (vec![], vec![], vec![]);
            for piece in sig.chunks(37) { let (a, b, d) = o.step(e, Some(&sd), &rest, nbr, 1.0 / 240.0, 0.999, piece); h.extend(a); im.extend(b); c.extend(d) }
            assert_eq!(whole.0, h, "{name} hits");
            assert_eq!(whole.1.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), im.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), "{name} impact");
            assert_eq!(whole.2.iter().flatten().map(|x| x.to_bits()).collect::<Vec<_>>(), c.iter().flatten().map(|x| x.to_bits()).collect::<Vec<_>>(), "{name} centre");
            assert!(whole.0.iter().sum::<u32>() > 0, "{name}: the run has contacts");
        }
    }

    #[test]
    #[ignore]
    fn crowd_slot_occupancy() {
        // the GPU crowd's hash slots (crowd_bins_wgsl: cells of spacing × 1.01, m ≥ 2n a power of two): how many
        // points share a slot at rest and after the pile falls (the per-slot insertion sort is O(k²) in it)
        let rest = tube(120, 24);
        let e = compile_motion("vec3(sin(p.y * 3.0), cos(p.x * 2.0), -9.8)").unwrap();
        let g = crate::compile("p.z + 0.2", crate::Ty::F).unwrap();
        for spacing in [0.06f32, 0.25] {
            let sd = Solid { e: Some(&g), bounce: 0.3, moving: false, prev: [0.0; 4], friction: 0.2, spacing, rev: 1 };
            let n = rest.len() / 3; let m = (2 * n).next_power_of_two();
            let occ = |st: &[f32]| {
                let mut c = vec![0u32; m]; let cs = spacing * 1.01;
                for i in 0..n {
                    let q = [0, 1, 2].map(|k| (st[i * STRIDE + k] / cs).floor() as i32 as u32);
                    let h = ((q[0].wrapping_mul(73856093)) ^ (q[1].wrapping_mul(19349663)) ^ (q[2].wrapping_mul(83492791))) as usize & (m - 1);
                    c[h] += 1;
                }
                let sq: u64 = c.iter().map(|k| (*k as u64) * (*k as u64)).sum();
                (c.iter().copied().max().unwrap(), sq as f64 / n as f64)
            };
            let mut st = start(&rest);
            let a = occ(&st);
            let off = vec![0u32; n + 1];
            run_coupled_with(&e, Some(&sd), &mut st, &rest, &off, &[], 1.0 / 240.0, 0.999, 0, &vec![[0f32; 4]; 480], &mut |_, _, _, _| {}, true);
            let b = occ(&st);
            println!("spacing {spacing}: max points in a slot {} -> {}, sort work per point (sum k²/n) {:.1} -> {:.1}", a.0, b.0, a.1, b.1);
        }
    }

    #[test]
    #[ignore]
    fn pile_speed() {
        // trial 17's pile: 2880 points of a tube, spacing 0.25, rev 1, falling onto a floor
        let rest = tube(120, 24);
        let none = |_: &mut [f32]| {};
        let t0 = std::time::Instant::now();
        let steps: usize = std::env::var("PILE_STEPS").ok().and_then(|x| x.parse().ok()).unwrap_or(240);
        let _ = crowd_bits_rev(&rest, 0.25, steps, true, &none, 1);
        println!("pile: {:.3} ms/step", t0.elapsed().as_secs_f64() * 1e3 / steps as f64);
    }

    /// A twisted tube (the GPU bench's form, smaller) falling onto a floor as a crowd.
    fn tube(seg: usize, sides: usize) -> Vec<f32> {
        let mut v = Vec::new();
        for i in 0..seg { for j in 0..sides {
            let u = i as f64 / (seg - 1) as f64; let th = 4.0 * std::f64::consts::PI * u; let a = 2.0 * std::f64::consts::PI * j as f64 / sides as f64;
            let rr = 0.25 * (1.0 + 0.4 * (10.0 * u).sin());
            v.extend([(th.cos() * (1.0 + rr * a.cos())) as f32, (th.sin() * (1.0 + rr * a.cos())) as f32, (1.5 * u + rr * a.sin()) as f32]);
        } }
        v
    }

    #[test]
    fn a_dense_crowd_shares_its_push_and_settles() {
        // rev 0 summed every overlap at once: a dense pile overshot and blew apart (points flung metres up);
        // rev 1 shares the push out above CROWD_SHARE neighbours: the pile settles near the floor
        let rest = tube(120, 24);
        let e = compile_motion("vec3(0.0, 0.0, -9.8)").unwrap();
        let g = crate::compile("p.z + 0.4", crate::Ty::F).unwrap();
        let (dt, damp) = ((1.0f64 / 60.0) as f32, ((-0.5f64 / 60.0).exp()) as f32);
        let top = |rev: u8| {
            let sd = Solid { e: Some(&g), bounce: 0.0, moving: true, prev: [0.0; 4], friction: 0.08, spacing: 0.25, rev };
            let mut a = start(&rest);
            run_in(&e, Some(&sd), &mut a, &rest, None, dt, damp, 0, &vec![[0f32; 4]; 240]);
            (0..rest.len() / 3).map(|i| a[i * STRIDE + 2]).fold(f32::MIN, f32::max)
        };
        let (t0, t1) = (top(0), top(1));
        assert!(t0 > 3.0, "rev 0 blows apart (top {t0})");
        assert!(t1 < 0.6 && t1 > -0.4, "rev 1 settles on the floor (top {t1})");
    }

    #[test]
    fn a_coupled_run_is_the_same_on_any_number_of_threads() {
        // a crowd on a solid with the neighbour term, recorded (hits, centre) — 1, 3 and 8 threads
        let rest = tube(40, 12);
        let e = compile_motion("vec3(s1, 0.0, -9.8) + l * 20.0").unwrap();
        let g = crate::compile("p.z + 0.4", crate::Ty::F).unwrap();
        let (off, nbr) = { let n = rest.len() / 3; let mut tris = vec![]; for i in 0..39u32 { for j in 0..12u32 { let a = i * 12 + j; let b = i * 12 + (j + 1) % 12; tris.extend([a, a + 12, b, b, a + 12, b + 12]) } } neighbours(n, &tris) };
        let sig: Vec<[f32; 4]> = (0..120).map(|i| [(i as f32 / 20.0).sin(), 0.0, 0.0, 0.0]).collect();
        let run = |threads: usize| {
            THREADS.with(|t| t.set(threads));
            let sd = Solid { e: Some(&g), bounce: 0.2, moving: true, prev: [0.0; 4], friction: 0.1, spacing: 0.1, rev: 1 };
            let mut st = start(&rest);
            let mut log = vec![];
            run_coupled_with(&e, Some(&sd), &mut st, &rest, &off, &nbr, 1.0 / 240.0, 0.999, 0, &sig, &mut |k, i, h, p| log.push((k, i, h.map(f32::to_bits), p.map(f32::to_bits))), true);
            THREADS.with(|t| t.set(0));
            (st.iter().map(|x| x.to_bits()).collect::<Vec<_>>(), log)
        };
        let one = run(1);
        assert_eq!(run(3), one, "3 threads");
        assert_eq!(run(8), one, "8 threads");
    }

    /// EXACT_WGSL's algorithm in plain f32 (the same steps, line for line), from guesses up to 4 ulp off: the
    /// nearest float in range, the guess untouched out of range (independent review 2026-12-10, F10).
    fn xsplit(a: f32) -> (f32, f32) { let c = 4097.0 * a; let hi = c - (c - a); (hi, a - hi) }
    fn xprod(a: f32, b: f32) -> (f32, f32) { let p = a * b; let (ah, al) = xsplit(a); let (bh, bl) = xsplit(b); (p, ((ah * bh - p) + ah * bl + al * bh) + al * bl) }
    fn xstep(q: f32, dir: f32) -> f32 { let u = q.to_bits(); if q == 0.0 { return if dir > 0.0 { 1e-45 } else { -1e-45 } } if (q > 0.0) == (dir > 0.0) { f32::from_bits(u + 1) } else { f32::from_bits(u - 1) } }
    fn normal(x: f32) -> bool { x.is_normal() }
    fn xdiv_from(a: f32, b: f32, q0: f32) -> f32 {
        let mut q = q0;
        if !(normal(a) && normal(b) && normal(q)) || q.abs() > 1e30 || q.abs() < 1e-30 || b.abs() > 1e30 || a.abs() < 1e-30 || b.abs() < 1e-30 || a.abs() > 1e30 { return q }
        for _ in 0..6 {
            let (p, e) = xprod(q, b); let r = (a - p) - e;
            if r == 0.0 || !r.is_finite() { return q }
            let q2 = xstep(q, r * b); let h = (q2 - q).abs() * 0.5; let hb = h * b.abs();
            if r.abs() < hb { return q }
            if r.abs() == hb { return if q.to_bits() & 1 == 0 { q } else { q2 } }
            q = q2;
        }
        q
    }
    fn xsqrt_from(x: f32, y0: f32) -> f32 {
        let mut y = y0;
        if !(normal(x) && x > 0.0 && normal(y)) || !(1e-30..=1e30).contains(&x) { return y }
        for _ in 0..6 {
            let (p, e) = xprod(y, y); let r = (x - p) - e;
            if r == 0.0 || !r.is_finite() { return y }
            let y2 = xstep(y, r); let h = (y2 - y).abs() * 0.5; let t = r.abs() - 2.0 * y * h;
            if if r < 0.0 { t < -h * h } else { t < h * h } { return y }
            y = y2;
        }
        y
    }
    #[test]
    fn exact_wgsl_algorithm_is_exact_and_keeps_out_of_range() {
        let mut s = 7u64;
        let mut rnd = || { s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (s >> 40) as f64 / (1u64 << 24) as f64 };
        let off = |x: f32, k: i32| f32::from_bits((x.to_bits() as i64 + k as i64) as u32);
        let (mut n, mut wrong) = (0, 0);
        for _ in 0..200_000 {
            let a = (((rnd() * 2.0 - 1.0) * 10f64.powf(rnd() * 16.0 - 8.0)) as f32, ((rnd() * 2.0 - 1.0) * 10f64.powf(rnd() * 16.0 - 8.0)) as f32);
            let k = (rnd() * 9.0) as i32 - 4;
            if a.1 != 0.0 { n += 1; if xdiv_from(a.0, a.1, off(a.0 / a.1, k)) != a.0 / a.1 { wrong += 1 } }
            let x = a.0.abs();
            if x > 0.0 { n += 1; if xsqrt_from(x, off(x.sqrt(), k)) != x.sqrt() { wrong += 1 } }
        }
        assert_eq!(wrong, 0, "{wrong} of {n} not the nearest float");
        // out of range: the guess (here the exact answer) is kept, not stepped away from
        for (a, b) in [(3e38f32, 1e35f32), (5e36, 5e35), (1e-35, 3.0), (2.0, 1e-35)] { assert_eq!(xdiv_from(a, b, a / b), a / b, "{a} / {b}") }
    }

}
