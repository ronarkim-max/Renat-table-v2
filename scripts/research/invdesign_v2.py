"""
Inverse design v2 (V2-IMPL-48): the limits of V2-IMPL-47, checked.

  - ablation: frequencies held at the observed peaks with only decay and gain fitted (H1) vs held then a joint
    fine-tune (H) vs everything fitted from the peaks (G)
  - unknown targets: one compiled program (the excitation is an input, so compile and JIT are paid once) fitted to
    several Table-made targets it has never seen (material pairs), every result played and scored by the Table
  - strong baselines: CMA-ES from the peaks (pycma), Nelder–Mead, random search — each given the wall time the
    gradient arm used (after its JIT), and the gradient-free arms reported with their own evaluation counts
  - costs: Faust compile, first JIT (forward, gradient), per-step, per-arm wall, and the whole run
  - "peaks kept": of the target's 16 strongest spectral peaks, how many the fit has within 3 %

  python3 scripts/research/invdesign_v2.py <out-dir> <target.f32>...    (each with <target>.events.json beside it)
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invdesign_strike import SR, mrstft_np, peaks, program, table_render  # noqa: E402

M = int(os.environ.get("MODES", "12"))
BUDGET = int(os.environ.get("BUDGET", "300"))
SECONDS = 0.6
SEEDS = [int(s) for s in os.environ.get("SEEDS", "0,1,2").split(",")]


def input_program(n: int) -> str:
    """The same instrument with the strikes as its input (one compile for every target)."""
    lines = ['import("stdfaust.lib");', 'pm = library("physmodels.lib");']
    for i in range(n):
        lines.append(f'f{i} = hslider("f{i}[scale:log]", 1000, 40.0, 20000.0, 0.000001);')
        lines.append(f't{i} = hslider("t{i}[scale:log]", 0.3, 0.002, 6.0, 0.000001);')
        lines.append(f'g{i} = hslider("g{i}[scale:log]", 0.01, 0.00001, 1.0, 0.00000001);')
    lines.append("process = _ <: par(i, %d, pm.modeFilter(ba.take(i + 1, (%s)), ba.take(i + 1, (%s)), ba.take(i + 1, (%s)))) :> _;" % (
        n, ", ".join(f"f{i}" for i in range(n)), ", ".join(f"t{i}" for i in range(n)), ", ".join(f"g{i}" for i in range(n))))
    return "\n".join(lines)


def main() -> None:
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    T0 = time.time()
    import jax
    import jax.numpy as jnp
    import optax
    import cma
    from scipy.optimize import minimize
    from faustax.compile import compile_dsp

    t = time.time()
    cls = compile_dsp(input_program(M), "StrikeIn")
    compile_s = time.time() - t
    mod = cls(sample_rate=SR)
    meta = {m["shortname"]: m for m in mod.get_parameter_metadata().values()}
    names = [f"{k}{i}" for i in range(M) for k in "ftg"]
    N = int(SECONDS * SR)
    sizes = (256, 1024, 4096)

    def norm(name, x):
        m = meta[name]; lo, hi = m["min"], m["max"]
        return float(np.log(x / lo) / np.log(hi / lo)) if m["scale_mode"] == "log" else float((x - lo) / (hi - lo))

    def phys(name, u):
        m = meta[name]; lo, hi = m["min"], m["max"]
        return float(lo * (hi / lo) ** u) if m["scale_mode"] == "log" else float(lo + u * (hi - lo))

    def loss(theta, x, tgt):
        y = mod(x[None, :], normalized_params=theta)
        y = y[0] if y.ndim > 1 else y
        tot = 0.0
        for s in sizes:
            st = np.arange(0, N - s, s // 4)
            w = jnp.hanning(s)
            fx = jnp.abs(jnp.fft.rfft(jnp.stack([y[i:i + s] * w for i in st]), axis=-1))
            fy = jnp.abs(jnp.fft.rfft(jnp.stack([tgt[i:i + s] * w for i in st]), axis=-1))
            tot = tot + jnp.mean(jnp.abs(jnp.log(fx + 1e-5) - jnp.log(fy + 1e-5)))
        return tot

    lf = jax.jit(loss)
    vg = jax.jit(jax.value_and_grad(loss))
    report = {"modes": M, "budget": BUDGET, "seeds": SEEDS, "compile_s": round(compile_s, 2), "targets": {}}
    first = True
    for tp in sys.argv[2:]:
        name = Path(tp).stem
        full = np.fromfile(tp, np.float32)
        ev = json.loads(Path(tp[:-4] + ".events.json").read_text())
        st = [e for e in ev if e["kind"] == "strike"]
        t0 = st[0]["t"] - 0.005
        a0 = int(round(t0 * SR))
        target = full[a0:a0 + N].astype(np.float64)
        vmax = max(e["speed"] for e in st)
        strikes = [(int(round((e["t"] - t0) * SR)), e["speed"] / vmax) for e in st if 0 <= e["t"] - t0 < SECONDS]
        x = np.zeros(N, np.float32)
        for s, a in strikes:
            x[s] = a
        xj, tj = jnp.asarray(x), jnp.asarray(target, jnp.float32)
        pk = peaks(target, M)
        while len(pk) < M:
            pk.append(pk[-1] * 1.5 if pk else 500.0)
        g0 = float(np.max(np.abs(target))) / M
        start = {}
        for i in range(M):
            start[f"f{i}"], start[f"t{i}"], start[f"g{i}"] = norm(f"f{i}", pk[i]), norm(f"t{i}", 0.3), norm(f"g{i}", min(1.0, g0))
        J = lambda th: {k: jnp.array(v, jnp.float32) for k, v in th.items()}
        rec = {"strikes": strikes, "peaks": [round(p, 1) for p in pk]}
        if first:
            t = time.time(); float(lf(J(start), xj, tj)); rec["first_jit_forward_s"] = round(time.time() - t, 2)
            t = time.time(); vg(J(start), xj, tj)[0].block_until_ready(); rec["first_jit_grad_s"] = round(time.time() - t, 2)
            first = False
        t = time.time(); [float(lf(J(start), xj, tj)) for _ in range(5)]; fwd = (time.time() - t) / 5
        t = time.time(); [vg(J(start), xj, tj)[0].block_until_ready() for _ in range(5)]; fb = (time.time() - t) / 5
        rec["forward_s"], rec["forward_backward_s"] = round(fwd, 4), round(fb, 4)

        def adam(s0, steps, lr=2e-2, frozen=()):
            th = J(s0)
            opt = optax.adam(optax.cosine_decay_schedule(lr, steps, alpha=0.05)); os_ = opt.init(th)
            for _ in range(steps):
                _, g = vg(th, xj, tj)
                g = {k: (jnp.zeros_like(v) if k[0] in frozen else v) for k, v in g.items()}
                u, os_ = opt.update(g, os_)
                th = {k: jnp.clip(v, 0.0, 1.0) for k, v in optax.apply_updates(th, u).items()}
            return {k: float(v) for k, v in th.items()}

        arms = {}
        arms["P"] = {"theta": start, "s": 0.0, "evals": 1}
        t = time.time(); arms["G"] = {"theta": adam(start, BUDGET), "s": round(time.time() - t, 2), "evals": BUDGET}
        t = time.time(); arms["H1"] = {"theta": adam(start, BUDGET, frozen=("f",)), "s": round(time.time() - t, 2), "evals": BUDGET}
        t = time.time(); h1 = adam(start, BUDGET * 2 // 3, frozen=("f",)); arms["H"] = {"theta": adam(h1, BUDGET - BUDGET * 2 // 3, lr=2e-3), "s": round(time.time() - t, 2), "evals": BUDGET}
        wall = arms["G"]["s"]
        f_np = lambda v: float(lf(J({k: float(np.clip(a, 0, 1)) for k, a in zip(names, v)}), xj, tj))
        x0 = np.array([start[k] for k in names])
        for seed in SEEDS:
            rng = np.random.default_rng(seed)
            t = time.time(); arms[f"Z{seed}"] = {"theta": adam({k: float(rng.uniform()) for k in names}, BUDGET), "s": round(time.time() - t, 2), "evals": BUDGET}
            # random search, CMA-ES and Nelder–Mead: until the gradient arm's wall time is spent
            t = time.time(); best, bl, n = None, 1e9, 0
            while time.time() - t < wall:
                c = rng.uniform(size=len(names)); l = f_np(c); n += 1
                if l < bl: best, bl = c, l
            arms[f"R{seed}"] = {"theta": dict(zip(names, map(float, best))), "s": round(time.time() - t, 2), "evals": n}
            t = time.time(); es = cma.CMAEvolutionStrategy(x0, 0.1, {"bounds": [0, 1], "seed": seed + 1, "verbose": -9}); n = 0
            while time.time() - t < wall and not es.stop():
                xs = es.ask(); es.tell(xs, [f_np(v) for v in xs]); n += len(xs)
            arms[f"C{seed}"] = {"theta": dict(zip(names, map(float, es.result.xbest))), "s": round(time.time() - t, 2), "evals": n}
        t = time.time(); nfev = [0]
        def fcount(v):
            nfev[0] += 1
            if time.time() - t > wall: raise StopIteration
            return f_np(v)
        try:
            r = minimize(fcount, x0, method="Nelder-Mead", options={"maxfev": 10 ** 7, "xatol": 1e-7, "fatol": 1e-9}); xn = r.x
        except StopIteration:
            xn = None
        if xn is None:  # the best simplex point so far is not returned on interrupt: re-run with the counted budget
            r = minimize(f_np, x0, method="Nelder-Mead", options={"maxfev": nfev[0], "xatol": 1e-9, "fatol": 1e-12}); xn = r.x
        arms["N"] = {"theta": dict(zip(names, map(float, np.clip(xn, 0, 1)))), "s": round(wall, 2), "evals": nfev[0]}

        # played and scored by the Table
        jobs = []
        for a, d in arms.items():
            d["phys"] = {k: phys(k, v) for k, v in d["theta"].items()}
            jobs.append((a, program(M, strikes, d["phys"])))
        (out / name).mkdir(parents=True, exist_ok=True)
        played = table_render(jobs, SECONDS, out / name)
        tps = peaks(target, 16)
        def kept(y):
            q = peaks(y.astype(np.float64), 24)
            return sum(1 for f in tps if any(abs(f - g) / f < 0.03 for g in q))
        rec["arms"] = {a: {"table": round(mrstft_np(played[a][:N].astype(np.float64), target), 4), "kept": f"{kept(played[a][:N])}/{len(tps)}", "s": d["s"], "evals": d["evals"]} for a, d in arms.items()}
        (out / name / "H.dsp").write_text(jobs[[j[0] for j in jobs].index("H")][1])
        report["targets"][name] = rec
        print(name, json.dumps({a: (v["table"], v["kept"], v["evals"]) for a, v in rec["arms"].items()}), flush=True)
    report["total_s"] = round(time.time() - T0, 1)
    (out / "report.json").write_text(json.dumps(report, indent=1))
    print("total_s", report["total_s"], "compile_s", report["compile_s"])


if __name__ == "__main__":
    main()
