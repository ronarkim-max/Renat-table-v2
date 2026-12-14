"""
Why the frequency gradient disagrees with finite differences (V2-IMPL-48). On one target, along one mode's frequency:
the loss sampled finely (is it rugged at the scale of the finite-difference step?), the analytic gradient against
central differences over step sizes, in float32 and float64, and the same with a smooth loss (linear-magnitude STFT,
no log) for contrast.
  JAX_ENABLE_X64=1 python3 scripts/research/gradcheck.py <target.f32> <out.json>
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invdesign_strike import SR, peaks  # noqa: E402
from invdesign_v2 import input_program  # noqa: E402


def main() -> None:
    import jax
    import jax.numpy as jnp
    from faustax.compile import compile_dsp
    x64 = os.environ.get("JAX_ENABLE_X64") == "1"
    dt = jnp.float64 if x64 else jnp.float32
    M, N = 12, int(0.6 * SR)
    cls = compile_dsp(input_program(M), "GradCheck")
    kw = {"dtype": dt} if x64 else {}
    try:
        mod = cls(sample_rate=SR, **kw)
    except TypeError:
        mod = cls(sample_rate=SR)
    meta = {m["shortname"]: m for m in mod.get_parameter_metadata().values()}
    tp = sys.argv[1]
    full = np.fromfile(tp, np.float32)
    ev = json.loads(Path(tp[:-4] + ".events.json").read_text())
    st = [e for e in ev if e["kind"] == "strike"]
    t0 = st[0]["t"] - 0.005
    target = full[int(round(t0 * SR)):int(round(t0 * SR)) + N].astype(np.float64)
    vmax = max(e["speed"] for e in st)
    x = np.zeros(N)
    for e in st:
        k = int(round((e["t"] - t0) * SR))
        if 0 <= k < N: x[k] = e["speed"] / vmax
    pk = peaks(target, M)
    nm = lambda n, v: float(np.log(v / meta[n]["min"]) / np.log(meta[n]["max"] / meta[n]["min"]))
    th0 = {}
    for i in range(M):
        th0[f"f{i}"], th0[f"t{i}"], th0[f"g{i}"] = nm(f"f{i}", pk[i]), nm(f"t{i}", 0.3), nm(f"g{i}", float(np.max(np.abs(target))) / M)
    xj, tj = jnp.asarray(x, dt), jnp.asarray(target, dt)

    def make(logmag: bool):
        def loss(th):
            y = mod(xj[None, :], normalized_params=th); y = y[0] if y.ndim > 1 else y
            tot = 0.0
            for s in (256, 1024, 4096):
                idx = np.arange(0, N - s, s // 4); w = jnp.hanning(s)
                fx = jnp.abs(jnp.fft.rfft(jnp.stack([y[i:i + s] * w for i in idx]), axis=-1))
                fy = jnp.abs(jnp.fft.rfft(jnp.stack([tj[i:i + s] * w for i in idx]), axis=-1))
                tot = tot + (jnp.mean(jnp.abs(jnp.log(fx + 1e-5) - jnp.log(fy + 1e-5))) if logmag else jnp.mean((fx - fy) ** 2))
            return tot
        return jax.jit(loss), jax.jit(jax.grad(loss))

    out = {"x64": x64, "peak0_hz": pk[0]}
    for lname, logmag in (("log_l1", True), ("lin_l2", False)):
        lf, gf = make(logmag)
        J = lambda d: {k: jnp.asarray(v, dt) for k, v in d.items()}
        res = {"grad_f0": float(gf(J(th0))["f0"]), "grad_t1": float(gf(J(th0))["t1"]), "fd_f0": {}, "fd_t1": {}}
        for h in (1e-2, 3e-3, 1e-3, 3e-4, 1e-4, 3e-5, 1e-5, 1e-6):
            for k in ("f0", "t1"):
                up, dn = dict(th0), dict(th0); up[k] += h; dn[k] -= h
                res[f"fd_{k}"][str(h)] = float((lf(J(up)) - lf(J(dn))) / (2 * h))
        # the loss along f0, ±0.3 % of the normalized range around the peak (≈ ±2.7 % in Hz), 241 points
        us = np.linspace(th0["f0"] - 0.003, th0["f0"] + 0.003, 241)
        ls = []
        for u in us:
            d = dict(th0); d["f0"] = float(u); ls.append(float(lf(J(d))))
        ls = np.array(ls)
        sign_changes = int(np.sum(np.diff(np.sign(np.diff(ls))) != 0))
        res["slice"] = {"u": [round(float(u), 6) for u in us[::10]], "loss": [round(float(v), 6) for v in ls[::10]], "local_extrema": sign_changes,
                        "hz_per_u": float(pk[0] * np.log(meta["f0"]["max"] / meta["f0"]["min"]))}
        out[lname] = res
    Path(sys.argv[2]).write_text(json.dumps(out, indent=1))
    print(json.dumps({k: (v if not isinstance(v, dict) else {kk: vv for kk, vv in v.items() if kk != "slice"} | {"extrema": v["slice"]["local_extrema"]}) for k, v in out.items()}, indent=1))


if __name__ == "__main__":
    main()
