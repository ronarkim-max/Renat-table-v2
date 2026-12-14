"""
Inverse design v4 (V2-IMPL-52): structure search and gradients, separated — a factorial on independent scenes.

  optimizer {Adam with frequencies held at the observed peaks, CMA-ES from the same start}
  × structure {searched over S0..S2 (the observed causes), S0 only}
Both optimizers get the same structures, the same starting point and the same total compute per structure: CMA-ES's
wall time per structure = Adam's fitting time on it + Adam's extra JIT (gradient over forward), shared over the
targets of the run (both compile once per structure). CMA-ES runs 2 seeds; its structure is chosen per seed exactly as
Adam's is (the lowest score on the target), and the reported CMA-ES result is the mean over seeds. Every program is
played and scored by the Table.

  python3 scripts/research/invdesign_v4.py <out-dir> <target.f32>...
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invdesign_strike import SR, mrstft_np, peaks, table_render  # noqa: E402
from invdesign_v3 import jax_program, table_program  # noqa: E402

M = int(os.environ.get("MODES", "12"))
BUDGET = int(os.environ.get("BUDGET", "300"))
SEEDS = (0, 1)
SECONDS = 0.6


def main() -> None:
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    T0 = time.time()
    import jax
    import jax.numpy as jnp
    import optax
    import cma
    from faustax.compile import compile_dsp
    N = int(SECONDS * SR)
    sizes = (256, 1024, 4096)
    targets = sys.argv[2:]
    mods = {}
    for S in (0, 1, 2):
        t = time.time(); cls = compile_dsp(jax_program(M, S), f"V4S{S}"); mods[S] = {"mod": cls(sample_rate=SR), "compile_s": time.time() - t}

    def make(mod):
        def loss(th, x, tgt):
            y = mod(x, normalized_params=th); y = y[0] if y.ndim > 1 else y
            tot = 0.0
            for s in sizes:
                st = np.arange(0, N - s, s // 4); w = jnp.hanning(s)
                fx = jnp.abs(jnp.fft.rfft(jnp.stack([y[i:i + s] * w for i in st]), axis=-1))
                fy = jnp.abs(jnp.fft.rfft(jnp.stack([tgt[i:i + s] * w for i in st]), axis=-1))
                tot = tot + jnp.mean(jnp.abs(jnp.log(fx + 1e-5) - jnp.log(fy + 1e-5)))
            return tot
        return jax.jit(loss), jax.jit(jax.value_and_grad(loss))

    for S in mods: mods[S]["lf"], mods[S]["vg"] = make(mods[S]["mod"])
    report = {"modes": M, "budget": BUDGET, "seeds": SEEDS, "compile_s": {S: round(mods[S]["compile_s"], 2) for S in mods}, "jit": {}, "targets": {}}
    prepared = []
    for tp in targets:
        name = Path(tp).stem
        full = np.fromfile(tp, np.float32)
        ev = json.loads(Path(tp[:-4] + ".events.json").read_text())
        st = [e for e in ev if e["kind"] == "strike"]
        t0 = st[0]["t"] - 0.005
        a0 = int(round(t0 * SR)); target = full[a0:a0 + N].astype(np.float64)
        if len(target) < N: target = np.pad(target, (0, N - len(target)))
        vmax = max(e["speed"] for e in st)
        strikes = [(int(round((e["t"] - t0) * SR)), e["speed"] / vmax) for e in st if 0 <= e["t"] - t0 < SECONDS]
        sl = sorted([e for e in ev if e["kind"] == "slide"], key=lambda e: e["t"])
        dt = min((b["t"] - a["t"] for a, b in zip(sl, sl[1:]) if b["t"] > a["t"]), default=1 / 240)
        smax = max((e["speed"] for e in sl), default=1.0)
        segs = [(int(round((e["t"] - t0) * SR)), int(round((e["t"] - t0 + dt) * SR)), e["speed"] / smax) for e in sl if 0 <= e["t"] - t0 < SECONDS]
        xs = np.zeros(N, np.float32); xd = np.zeros(N, np.float32)
        for k, a in strikes: xs[k] = a
        for a, b, v in segs: xd[a:min(b, N)] = v
        prepared.append((name, target, strikes, segs, jnp.asarray(np.stack([xs, xd])), jnp.asarray(target, jnp.float32)))
    # JIT costs, once per structure (same shapes for every target)
    for S in mods:
        name, target, strikes, segs, X, tj = prepared[0]
        meta = {m["shortname"]: m for m in mods[S]["mod"].get_parameter_metadata().values()}
        th = {k: jnp.array(0.5, jnp.float32) for k in meta}
        t = time.time(); float(mods[S]["lf"](th, X, tj)); jf = time.time() - t
        t = time.time(); mods[S]["vg"](th, X, tj)[0].block_until_ready(); jg = time.time() - t
        report["jit"][S] = {"forward_s": round(jf, 2), "gradient_s": round(jg, 2)}
    extra = {S: max(0.0, report["jit"][S]["gradient_s"] - report["jit"][S]["forward_s"]) / len(prepared) for S in mods}

    for name, target, strikes, segs, X, tj in prepared:
        pk = peaks(target, M)
        while len(pk) < M: pk.append(pk[-1] * 1.5 if pk else 500.0)
        rec, jobs, fits = {"strikes": len(strikes), "slide_segments": len(segs), "arms": {}}, [], {}
        for S in (0, 1, 2):
            mod, lf, vg = mods[S]["mod"], mods[S]["lf"], mods[S]["vg"]
            meta = {m["shortname"]: m for m in mod.get_parameter_metadata().values()}
            nm = lambda k, x: float(np.log(x / meta[k]["min"]) / np.log(meta[k]["max"] / meta[k]["min"]))
            ph = lambda k, u: float(meta[k]["min"] * (meta[k]["max"] / meta[k]["min"]) ** u)
            start = {}
            for i in range(M):
                start[f"f{i}"], start[f"t{i}"], start[f"g{i}"] = nm(f"f{i}", pk[i]), nm(f"t{i}", 0.3), nm(f"g{i}", max(1e-5, float(np.max(np.abs(target))) / M))
            if S >= 1: start["scrape"] = nm("scrape", 0.01)
            if S >= 2: start["roll"], start["rollf"] = nm("roll", 0.001), nm("rollf", 2000.0)
            J = lambda d: {k: jnp.array(v, jnp.float32) for k, v in d.items()}
            t = time.time()
            th = J(start); opt = optax.adam(optax.cosine_decay_schedule(2e-2, BUDGET, alpha=0.05)); os_ = opt.init(th)
            for _ in range(BUDGET):
                _, g = vg(th, X, tj)
                g = {k: (jnp.zeros_like(v) if k[0] == "f" and k[1:].isdigit() else v) for k, v in g.items()}
                u, os_ = opt.update(g, os_); th = {k: jnp.clip(v, 0, 1) for k, v in optax.apply_updates(th, u).items()}
            wall = time.time() - t
            fits[f"A{S}"] = (S, {k: ph(k, float(v)) for k, v in th.items()}, wall, BUDGET)
            names = list(start); x0 = np.array([start[k] for k in names])
            f_np = lambda v: float(lf(J({k: float(np.clip(a, 0, 1)) for k, a in zip(names, v)}), X, tj))
            for seed in SEEDS:
                t = time.time(); es = cma.CMAEvolutionStrategy(x0, 0.1, {"bounds": [0, 1], "seed": seed + 1, "verbose": -9}); n = 0
                while time.time() - t < wall + extra[S] and not es.stop():
                    xx = es.ask(); es.tell(xx, [f_np(v) for v in xx]); n += len(xx)
                fits[f"C{S}s{seed}"] = (S, {k: ph(k, float(np.clip(v, 0, 1))) for k, v in zip(names, es.result.xbest)}, time.time() - t, n)
        for a, (S, v, w, n) in fits.items(): jobs.append((a, table_program(M, S, v, strikes, segs)))
        (out / name).mkdir(parents=True, exist_ok=True)
        played = table_render(jobs, SECONDS, out / name)
        tps = peaks(target, 16)
        def kept(y):
            q = peaks(y.astype(np.float64), 24)
            return sum(1 for f in tps if any(abs(f - g) / f < 0.03 for g in q))
        for a, (S, v, w, n) in fits.items():
            y = played[a][:N].astype(np.float64)
            rec["arms"][a] = {"structure": S, "table": round(mrstft_np(y, target), 4), "kept": kept(y), "wall_s": round(w, 2), "evals": n}
        A = rec["arms"]
        adam_search = min((A[f"A{S}"] for S in (0, 1, 2)), key=lambda d: d["table"])
        cma_search = [min((A[f"C{S}s{s}"] for S in (0, 1, 2)), key=lambda d: d["table"]) for s in SEEDS]
        rec["factorial"] = {
            "adam_search": {"table": adam_search["table"], "kept": adam_search["kept"], "structure": adam_search["structure"]},
            "adam_S0": {"table": A["A0"]["table"], "kept": A["A0"]["kept"]},
            "cma_search": {"table": round(float(np.mean([d["table"] for d in cma_search])), 4), "kept": float(np.mean([d["kept"] for d in cma_search])), "structures": [d["structure"] for d in cma_search]},
            "cma_S0": {"table": round(float(np.mean([A[f"C0s{s}"]["table"] for s in SEEDS])), 4), "kept": float(np.mean([A[f"C0s{s}"]["kept"] for s in SEEDS]))},
        }
        report["targets"][name] = rec
        print(name, json.dumps(rec["factorial"]), flush=True)
    F = [r["factorial"] for r in report["targets"].values()]
    report["mean"] = {k: round(float(np.mean([f[k]["table"] for f in F])), 4) for k in ("adam_search", "adam_S0", "cma_search", "cma_S0")}
    report["wins"] = {"adam_search<cma_search": sum(f["adam_search"]["table"] < f["cma_search"]["table"] for f in F),
                      "adam_search<adam_S0": sum(f["adam_search"]["table"] < f["adam_S0"]["table"] for f in F),
                      "cma_search<cma_S0": sum(f["cma_search"]["table"] < f["cma_S0"]["table"] for f in F),
                      "adam_S0<cma_S0": sum(f["adam_S0"]["table"] < f["cma_S0"]["table"] for f in F), "of": len(F)}
    report["total_s"] = round(time.time() - T0, 1)
    (out / "report.json").write_text(json.dumps(report, indent=1))
    print("mean", report["mean"], "wins", report["wins"], "total_s", report["total_s"])


if __name__ == "__main__":
    main()
