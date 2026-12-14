"""
Differentiable inverse design on a narrow Table subgraph (V2-IMPL-47; docs/CREATIVE_INTELLIGENCE_EXECUTION.md §4, main).

The question: can a sound the Table's physics made (a glass marble striking a brass plate, rung by the world's own
contact sound, mesh_view 0.1.41) be turned into an editable Faust instrument — a bank of modes a person can then retune,
retime and reuse — by fitting the Faust program's continuous parameters through gradients, and is that better than
what one gets without gradients for the same budget?

Mixed discrete–continuous, on purpose:
  - the excitation is observed, not guessed: the strikes' times and speeds come from Session.worldEvents
    (V2-IMPL-46) and are written into the program as impulses;
  - the number of modes and their starting frequencies are discrete choices (spectral peaks of the target);
  - the modes' frequency, decay and gain are continuous, fitted by Adam through the Faust program compiled to JAX
    (Faust master-dev NNX backend via faustax.compile; Faust's own `pm.modeFilter`, the same code the Table runs).

Arms (same target, same loss, same forward-evaluation budget where it applies):
  G  peaks + gradient (Adam)               R  random search over the same box
  H  peaks held, decay and gain by gradient, then a short joint fine-tune (structure from observation, rest by gradient)
  P  peaks only (no fitting)               N  Nelder–Mead from the peaks (gradient-free, same evaluation budget)
  Z  gradient from a uniform start (no peaks: what gradients alone do)
Checks: the JAX forward against the Table's own render of the same program (libfaust WebAssembly), a gradient against
finite differences, and every arm's fitted program rendered by the Table and scored there (the score that counts).
Costs: compile, first jit, a forward, a forward+backward, wall time per arm.

  python3 scripts/research/invdesign_strike.py <target.f32> <events.json> <out-dir>
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

SR = 48000
ROOT = Path(__file__).resolve().parents[2]


def mrstft_np(x: np.ndarray, y: np.ndarray, sizes=(256, 1024, 4096)) -> float:
    """Multi-resolution log-magnitude STFT L1 (the score in the Table; numpy)."""
    n = min(len(x), len(y))
    x, y = x[:n], y[:n]
    tot = 0.0
    for s in sizes:
        starts = np.arange(0, n - s, s // 4)
        w = np.hanning(s)
        fx = np.abs(np.fft.rfft(np.stack([x[i:i + s] * w for i in starts]), axis=-1))
        fy = np.abs(np.fft.rfft(np.stack([y[i:i + s] * w for i in starts]), axis=-1))
        tot += float(np.mean(np.abs(np.log(fx + 1e-5) - np.log(fy + 1e-5))))
    return tot


def peaks(y: np.ndarray, k: int, lo=60.0, hi=20000.0) -> list[float]:
    """The k strongest spectral peaks of the first 0.1 s after the first strike (discrete structure)."""
    from scipy.signal import find_peaks
    nz = np.nonzero(np.abs(y) > 1e-6)[0]
    a = int(nz[0]) if len(nz) else 0
    seg = y[a:a + int(0.1 * SR)]
    S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), 1 << 16))
    f = np.fft.rfftfreq(1 << 16, 1 / SR)
    db = 20 * np.log10(S + 1e-12)
    p, _ = find_peaks(db, prominence=8, distance=20)
    p = [i for i in p if lo < f[i] < hi]
    p = sorted(p, key=lambda i: -S[i])[:k]
    return sorted(float(f[i]) for i in p)


def program(n_modes: int, strikes: list[tuple[int, float]], values: dict[str, float] | None = None) -> str:
    """The Faust instrument: observed strikes (impulses at their samples, scaled by speed) into n modes. Each mode's
    frequency, decay (t60) and gain is a slider — what a person edits, what the fit moves. With `values`, the sliders'
    defaults are those values (the program the Table plays)."""
    v = values or {}
    lines = ['import("stdfaust.lib");', 'pm = library("physmodels.lib");']
    hits = " + ".join(f"(ba.time == {s}) * {a:.6f}" for s, a in strikes) or "0"
    lines.append(f"strike = {hits};")
    for i in range(n_modes):
        f, t, g = v.get(f"f{i}", 1000.0), v.get(f"t{i}", 0.3), v.get(f"g{i}", 0.1)
        lines.append(f'f{i} = hslider("f{i}[scale:log]", {f:.6f}, 40.0, 20000.0, 0.000001);')
        lines.append(f't{i} = hslider("t{i}[scale:log]", {t:.6f}, 0.002, 6.0, 0.000001);')
        lines.append(f'g{i} = hslider("g{i}[scale:log]", {max(g, 1e-5):.8f}, 0.00001, 1.0, 0.00000001);')
    lines.append("process = strike <: par(i, %d, pm.modeFilter(ba.take(i + 1, (%s)), ba.take(i + 1, (%s)), ba.take(i + 1, (%s)))) :> _;" % (
        n_modes, ", ".join(f"f{i}" for i in range(n_modes)), ", ".join(f"t{i}" for i in range(n_modes)), ", ".join(f"g{i}" for i in range(n_modes))))
    return "\n".join(lines)


def table_render(jobs: list[tuple[str, str]], seconds: float, out: Path) -> dict[str, np.ndarray]:
    """Render programs as the Table plays them (scripts/research/faust-render.ts)."""
    spec = out / "jobs.json"
    spec.write_text(json.dumps({"rate": SR, "seconds": seconds, "jobs": [{"id": i, "code": c} for i, c in jobs]}))
    subprocess.run(["node", str(ROOT / "scripts/research/faust-render.ts"), str(spec), str(out / "table")], check=True, cwd=ROOT, capture_output=True)
    return {i: np.fromfile(out / "table" / f"{i}.f32", np.float32) for i, _ in jobs}


def main() -> None:
    target_path, events_path, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    budget = int(os.environ.get("BUDGET", "300"))
    n_modes = int(os.environ.get("MODES", "8"))
    seconds = float(os.environ.get("SECONDS", "0.6"))
    full = np.fromfile(target_path, np.float32)
    ev = json.loads(Path(events_path).read_text())
    strikes_all = [e for e in ev if e["kind"] == "strike"]
    t0 = strikes_all[0]["t"] - 0.005  # the clip starts just before the first strike
    a0 = int(round(t0 * SR))
    target = full[a0:a0 + int(seconds * SR)].astype(np.float64)
    vmax = max(e["speed"] for e in strikes_all)
    strikes = [(int(round((e["t"] - t0) * SR)), e["speed"] / vmax) for e in strikes_all if 0 <= e["t"] - t0 < seconds]
    pk = peaks(target, n_modes)
    while len(pk) < n_modes:
        pk.append(pk[-1] * 1.5 if pk else 500.0)
    report: dict = {"budget": budget, "modes": n_modes, "seconds": seconds, "strikes": strikes, "peaks": pk}

    import jax
    import jax.numpy as jnp
    import optax
    from faustax.compile import compile_dsp

    t = time.time()
    cls = compile_dsp(program(n_modes, strikes), "Strike")
    report["compile_s"] = round(time.time() - t, 2)
    mod = cls(sample_rate=SR)
    meta = {m["shortname"]: m for m in mod.get_parameter_metadata().values()}
    names = [f"{k}{i}" for i in range(n_modes) for k in "ftg"]
    N = len(target)

    def to_norm(name: str, x: float) -> float:
        m = meta[name]
        lo, hi = m["min"], m["max"]
        if m["scale_mode"] == "log":
            return float(np.log(x / lo) / np.log(hi / lo))
        return float((x - lo) / (hi - lo))

    def to_phys(name: str, u: float) -> float:
        m = meta[name]
        lo, hi = m["min"], m["max"]
        return float(lo * (hi / lo) ** u) if m["scale_mode"] == "log" else float(lo + u * (hi - lo))

    def render(theta: dict) -> jax.Array:
        y = mod(num_samples=N, normalized_params=theta)
        return y[0] if y.ndim > 1 else y

    tgt = jnp.asarray(target, jnp.float32)
    sizes = (256, 1024, 4096)

    def loss(theta: dict) -> jax.Array:
        y = render(theta)
        tot = 0.0
        for s in sizes:
            starts = np.arange(0, N - s, s // 4)
            w = jnp.hanning(s)
            fx = jnp.abs(jnp.fft.rfft(jnp.stack([y[i:i + s] * w for i in starts]), axis=-1))
            fy = jnp.abs(jnp.fft.rfft(jnp.stack([tgt[i:i + s] * w for i in starts]), axis=-1))
            tot = tot + jnp.mean(jnp.abs(jnp.log(fx + 1e-5) - jnp.log(fy + 1e-5)))
        return tot

    # the peaks' start: each mode at a peak, decays 0.3 s, gains set so the first strike's level is about right
    g0 = float(np.max(np.abs(target))) / n_modes
    start_peaks = {}
    for i in range(n_modes):
        start_peaks[f"f{i}"] = to_norm(f"f{i}", pk[i])
        start_peaks[f"t{i}"] = to_norm(f"t{i}", 0.3)
        start_peaks[f"g{i}"] = to_norm(f"g{i}", min(1.0, g0))
    rng = np.random.default_rng(int(os.environ.get("SEED", "0")))

    lf = jax.jit(loss)
    vg = jax.jit(jax.value_and_grad(loss))
    th = {k: jnp.array(v, jnp.float32) for k, v in start_peaks.items()}
    t = time.time(); float(lf(th)); report["first_jit_forward_s"] = round(time.time() - t, 2)
    t = time.time(); vg(th)[0].block_until_ready(); report["first_jit_grad_s"] = round(time.time() - t, 2)
    t = time.time(); [float(lf(th)) for _ in range(3)]; report["forward_s"] = round((time.time() - t) / 3, 4)
    t = time.time(); [vg(th)[0].block_until_ready() for _ in range(3)]; report["forward_backward_s"] = round((time.time() - t) / 3, 4)

    # 1. the JAX forward is the Table's: the same program at the peaks' start, rendered by both
    phys0 = {k: to_phys(k, v) for k, v in start_peaks.items()}
    tab = table_render([("check", program(n_modes, strikes, phys0))], seconds, out)["check"][:N]
    jx = np.asarray(render(th))
    report["forward_vs_table"] = {"max_abs": float(np.max(np.abs(jx - tab))), "peak": float(np.max(np.abs(tab))), "rel_rms": float(np.sqrt(np.mean((jx - tab) ** 2)) / (np.sqrt(np.mean(tab ** 2)) + 1e-12))}

    # 2. the gradient against central finite differences on three parameters
    _, gr = vg(th)
    fd = {}
    for k in ("f0", "t1", "g2"):
        h = 1e-3
        up = dict(th); up[k] = th[k] + h
        dn = dict(th); dn[k] = th[k] - h
        fd[k] = {"grad": float(gr[k]), "fd": float((lf(up) - lf(dn)) / (2 * h))}
    report["grad_vs_fd"] = fd

    arms: dict[str, dict] = {}

    def adam(start: dict, steps: int, lr=2e-2, frozen: tuple[str, ...] = ()) -> tuple[dict, list[float]]:
        theta = {k: jnp.array(v, jnp.float32) for k, v in start.items()}
        opt = optax.adam(optax.cosine_decay_schedule(lr, steps, alpha=0.05))
        st = opt.init(theta)
        hist = []
        for i in range(steps):
            l, g = vg(theta)
            g = {k: (jnp.zeros_like(v) if k[0] in frozen else v) for k, v in g.items()}
            u, st = opt.update(g, st)
            theta = {k: jnp.clip(v, 0.0, 1.0) for k, v in optax.apply_updates(theta, u).items()}
            hist.append(float(l))
        return {k: float(v) for k, v in theta.items()}, hist

    t = time.time(); arms["P"] = {"theta": start_peaks, "s": 0.0, "evals": 1}
    t = time.time(); th_g, h_g = adam(start_peaks, budget); arms["G"] = {"theta": th_g, "s": round(time.time() - t, 1), "evals": budget, "curve": h_g[:: max(1, budget // 20)]}
    # H: the structure the observation gives held (each mode at its peak), the continuous rest fitted first — decay and
    # gain — then a short joint fine-tune at a small rate (same number of gradient steps as G)
    t = time.time()
    th_h1, h_h1 = adam(start_peaks, budget * 2 // 3, frozen=("f",))
    th_h, h_h2 = adam(th_h1, budget - budget * 2 // 3, lr=2e-3)
    h_h = h_h1 + h_h2
    arms["H"] = {"theta": th_h, "s": round(time.time() - t, 1), "evals": budget, "curve": h_h[:: max(1, budget // 20)]}
    uni = {k: float(rng.uniform()) for k in names}
    t = time.time(); th_z, h_z = adam(uni, budget); arms["Z"] = {"theta": th_z, "s": round(time.time() - t, 1), "evals": budget, "curve": h_z[:: max(1, budget // 20)]}
    # random search: as many forwards as the gradient arm's forward+backward time buys (at least `budget`)
    n_rand = max(budget, int(budget * report["forward_backward_s"] / max(report["forward_s"], 1e-6)))
    t = time.time()
    best, bl = None, 1e9
    for _ in range(n_rand):
        c = {k: float(rng.uniform()) for k in names}
        l = float(lf({k: jnp.array(v, jnp.float32) for k, v in c.items()}))
        if l < bl:
            best, bl = c, l
    arms["R"] = {"theta": best, "s": round(time.time() - t, 1), "evals": n_rand}
    # Nelder–Mead from the peaks, the same number of forwards as random search
    from scipy.optimize import minimize
    x0 = np.array([start_peaks[k] for k in names])
    f_nm = lambda x: float(lf({k: jnp.array(np.clip(v, 0, 1), jnp.float32) for k, v in zip(names, x)}))
    t = time.time()
    r = minimize(f_nm, x0, method="Nelder-Mead", options={"maxfev": n_rand, "xatol": 1e-5, "fatol": 1e-6})
    arms["N"] = {"theta": {k: float(np.clip(v, 0, 1)) for k, v in zip(names, r.x)}, "s": round(time.time() - t, 1), "evals": int(r.nfev)}

    # 3. every arm's program played by the Table and scored there
    jobs = []
    for a, d in arms.items():
        d["jax_loss"] = float(lf({k: jnp.array(v, jnp.float32) for k, v in d["theta"].items()}))
        d["phys"] = {k: round(to_phys(k, v), 6) for k, v in d["theta"].items()}
        code = program(n_modes, strikes, d["phys"])
        (out / f"{a}.dsp").write_text(code)
        jobs.append((a, code))
    played = table_render(jobs, seconds, out)
    for a, y in played.items():
        arms[a]["table_score"] = round(mrstft_np(y[:N].astype(np.float64), target), 4)
        y.astype(np.float32).tofile(out / f"{a}.f32")
    tp = peaks(target, 16)
    def kept(y: np.ndarray) -> int:
        q = peaks(y.astype(np.float64), 24)
        return sum(1 for f in tp if any(abs(f - g) / f < 0.03 for g in q))
    for a, y in played.items():
        arms[a]["peaks_kept"] = f"{kept(y[:N])}/{len(tp)}"
    target.astype(np.float32).tofile(out / "target.f32")
    report["arms"] = {a: {k: v for k, v in d.items() if k != "theta"} for a, d in arms.items()}
    (out / "report.json").write_text(json.dumps(report, indent=1))
    print(json.dumps({"forward_vs_table": report["forward_vs_table"], "grad_vs_fd": fd, "compile_s": report["compile_s"], "jit": [report["first_jit_forward_s"], report["first_jit_grad_s"]], "fwd": report["forward_s"], "fwd_bwd": report["forward_backward_s"],
                      "arms": {a: {"table": d["table_score"], "peaks_kept": d["peaks_kept"], "s": d["s"], "evals": d["evals"]} for a, d in arms.items()}}, indent=1))


if __name__ == "__main__":
    main()
