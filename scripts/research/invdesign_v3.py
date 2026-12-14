"""
Inverse design v3 (V2-IMPL-48): discrete structure search over observed causes, then continuous fitting.

v2 found the limit of one structure: targets whose sound has rolling noise (the world's slides) cannot be matched by
strikes into modes, whatever the fit. Here the structure itself is searched among programs built from what the world
observation says happened (Session.worldEvents: strikes and slides, with speeds):
  S0  strikes → modes
  S1  strikes + slides × noise → the same modes (scraping excites what striking excites)
  S2  S1 + slides × noise → a band of its own (a direct rolling sound, centre and level fitted)
Each structure is fitted the same way (frequencies held at the observed peaks, everything else by Adam), and CMA-ES
gets the same wall time on the richest structure. The structure kept is the one the Table scores best. Every program
is played by the Table: the excitation is written into the program as the observed strikes and slide segments.

  python3 scripts/research/invdesign_v3.py <out-dir> <target.f32>...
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

M = int(os.environ.get("MODES", "12"))
BUDGET = int(os.environ.get("BUDGET", "300"))
SECONDS = 0.6


def sliders(n: int, v: dict[str, float] | None, structure: int) -> list[str]:
    v = v or {}
    L = []
    for i in range(n):
        L.append(f'f{i} = hslider("f{i}[scale:log]", {v.get(f"f{i}", 1000.0):.6f}, 40.0, 20000.0, 0.000001);')
        L.append(f't{i} = hslider("t{i}[scale:log]", {v.get(f"t{i}", 0.3):.6f}, 0.002, 6.0, 0.000001);')
        L.append(f'g{i} = hslider("g{i}[scale:log]", {max(v.get(f"g{i}", 0.01), 1e-5):.8f}, 0.00001, 1.0, 0.00000001);')
    if structure >= 1:
        L.append(f'scrape = hslider("scrape[scale:log]", {max(v.get("scrape", 0.01), 1e-5):.8f}, 0.00001, 1.0, 0.00000001);')
    if structure >= 2:
        L.append(f'roll = hslider("roll[scale:log]", {max(v.get("roll", 0.001), 1e-6):.8f}, 0.000001, 1.0, 0.000000001);')
        L.append(f'rollf = hslider("rollf[scale:log]", {v.get("rollf", 2000.0):.4f}, 50.0, 16000.0, 0.0001);')
    return L


def core(n: int, structure: int) -> str:
    """The instrument as a function of (strike, slide): what the fit moves and a person edits."""
    F, T, G = (", ".join(f"{k}{i}" for i in range(n)) for k in "ftg")
    modes = f"par(i, {n}, pm.modeFilter(ba.take(i + 1, ({F})), ba.take(i + 1, ({T})), ba.take(i + 1, ({G})))) :> _"
    if structure == 0:
        return f"inst(s, d) = s <: {modes};"
    if structure == 1:
        return f"inst(s, d) = (s + scrape * d * no.noise) <: {modes};"
    return f"inst(s, d) = ((s + scrape * d * no.noise) <: {modes}) + roll * (d * no.noise : fi.resonbp(rollf, 1.0, 1.0));"


def jax_program(n: int, structure: int) -> str:
    return "\n".join(['import("stdfaust.lib");', 'pm = library("physmodels.lib");', *sliders(n, None, structure), core(n, structure), "process = inst;"])


def table_program(n: int, structure: int, v: dict, strikes: list, segs: list) -> str:
    """The same instrument with the observed strikes and slide segments written in (what the Table plays)."""
    s = " + ".join(f"(ba.time == {k}) * {a:.6f}" for k, a in strikes) or "0"
    d = " + ".join(f"((ba.time >= {a}) & (ba.time < {b})) * {x:.6f}" for a, b, x in segs) or "0"
    return "\n".join(['import("stdfaust.lib");', 'pm = library("physmodels.lib");', *sliders(n, v, structure), core(n, structure),
                      f"strike = {s};", f"slide = {d};", "process = inst(strike, slide);"])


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
    mods, jits = {}, {}
    for S in (0, 1, 2):
        t = time.time(); cls = compile_dsp(jax_program(M, S), f"Struct{S}"); comp = time.time() - t
        mods[S] = (cls(sample_rate=SR), comp)
    report = {"modes": M, "budget": BUDGET, "compile_s": {S: round(mods[S][1], 2) for S in mods}, "targets": {}}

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

    fns = {S: make(mods[S][0]) for S in mods}
    for tp in sys.argv[2:]:
        name = Path(tp).stem
        full = np.fromfile(tp, np.float32)
        ev = json.loads(Path(tp[:-4] + ".events.json").read_text())
        st = [e for e in ev if e["kind"] == "strike"]
        t0 = st[0]["t"] - 0.005
        a0 = int(round(t0 * SR)); target = full[a0:a0 + N].astype(np.float64)
        vmax = max(e["speed"] for e in st)
        strikes = [(int(round((e["t"] - t0) * SR)), e["speed"] / vmax) for e in st if 0 <= e["t"] - t0 < SECONDS]
        sl = sorted([e for e in ev if e["kind"] == "slide"], key=lambda e: e["t"])
        dt = min((b["t"] - a["t"] for a, b in zip(sl, sl[1:]) if b["t"] > a["t"]), default=1 / 240)
        smax = max((e["speed"] for e in sl), default=1.0)
        segs = [(int(round((e["t"] - t0) * SR)), int(round((e["t"] - t0 + dt) * SR)), e["speed"] / smax) for e in sl if 0 <= e["t"] - t0 < SECONDS]
        xs = np.zeros(N, np.float32); xd = np.zeros(N, np.float32)
        for k, a in strikes: xs[k] = a
        for a, b, v in segs: xd[a:min(b, N)] = v
        X = jnp.asarray(np.stack([xs, xd]))
        tj = jnp.asarray(target, jnp.float32)
        pk = peaks(target, M)
        while len(pk) < M: pk.append(pk[-1] * 1.5 if pk else 500.0)
        rec = {"strikes": len(strikes), "slide_segments": len(segs), "arms": {}}
        jobs, thetas = [], {}
        for S in (0, 1, 2):
            mod = mods[S][0]
            meta = {m["shortname"]: m for m in mod.get_parameter_metadata().values()}
            nm = lambda k, x: float(np.log(x / meta[k]["min"]) / np.log(meta[k]["max"] / meta[k]["min"]))
            ph = lambda k, u: float(meta[k]["min"] * (meta[k]["max"] / meta[k]["min"]) ** u)
            start = {}
            for i in range(M):
                start[f"f{i}"], start[f"t{i}"], start[f"g{i}"] = nm(f"f{i}", pk[i]), nm(f"t{i}", 0.3), nm(f"g{i}", max(1e-5, float(np.max(np.abs(target))) / M))
            if S >= 1: start["scrape"] = nm("scrape", 0.01)
            if S >= 2: start["roll"], start["rollf"] = nm("roll", 0.001), nm("rollf", 2000.0)
            lf, vg = fns[S]
            J = lambda d: {k: jnp.array(v, jnp.float32) for k, v in d.items()}
            t = time.time(); vg(J(start), X, tj)[0].block_until_ready(); jit_s = time.time() - t
            t = time.time()
            th = J(start); opt = optax.adam(optax.cosine_decay_schedule(2e-2, BUDGET, alpha=0.05)); os_ = opt.init(th)
            for _ in range(BUDGET):
                _, g = vg(th, X, tj)
                g = {k: (jnp.zeros_like(v) if k[0] == "f" and k[1:].isdigit() else v) for k, v in g.items()}
                u, os_ = opt.update(g, os_); th = {k: jnp.clip(v, 0, 1) for k, v in optax.apply_updates(th, u).items()}
            wall = time.time() - t
            fit = {k: float(v) for k, v in th.items()}
            thetas[f"S{S}"] = (S, {k: ph(k, v) for k, v in fit.items()})
            rec["arms"][f"S{S}"] = {"jit_s": round(jit_s, 1), "s": round(wall, 1), "evals": BUDGET, "jax": round(float(lf(J(fit), X, tj)), 4)}
            if S == 2:
                names = list(start); x0 = np.array([start[k] for k in names])
                f_np = lambda v: float(lf(J({k: float(np.clip(a, 0, 1)) for k, a in zip(names, v)}), X, tj))
                t = time.time(); es = cma.CMAEvolutionStrategy(x0, 0.1, {"bounds": [0, 1], "seed": 1, "verbose": -9}); n = 0
                while time.time() - t < wall and not es.stop():
                    xx = es.ask(); es.tell(xx, [f_np(v) for v in xx]); n += len(xx)
                thetas["C2"] = (2, {k: ph(k, float(np.clip(v, 0, 1))) for k, v in zip(names, es.result.xbest)})
                rec["arms"]["C2"] = {"s": round(time.time() - t, 1), "evals": n, "jax": round(float(es.result.fbest), 4)}
        for a, (S, v) in thetas.items():
            jobs.append((a, table_program(M, S, v, strikes, segs)))
        (out / name).mkdir(parents=True, exist_ok=True)
        played = table_render(jobs, SECONDS, out / name)
        tps = peaks(target, 16)
        def kept(y):
            q = peaks(y.astype(np.float64), 24)
            return sum(1 for f in tps if any(abs(f - g) / f < 0.03 for g in q))
        for a, y in played.items():
            rec["arms"][a]["table"] = round(mrstft_np(y[:N].astype(np.float64), target), 4)
            rec["arms"][a]["kept"] = f"{kept(y[:N])}/{len(tps)}"
        for a, code in jobs: (out / name / f"{a}.dsp").write_text(code)
        target.astype(np.float32).tofile(out / name / "target.f32")
        best = min((a for a in rec["arms"] if a.startswith("S")), key=lambda a: rec["arms"][a]["table"])
        rec["structure_kept"] = best
        report["targets"][name] = rec
        print(name, json.dumps({a: (d["table"], d["kept"]) for a, d in rec["arms"].items()}), "kept:", best, flush=True)
    report["total_s"] = round(time.time() - T0, 1)
    (out / "report.json").write_text(json.dumps(report, indent=1))
    print("total_s", report["total_s"])


if __name__ == "__main__":
    main()
