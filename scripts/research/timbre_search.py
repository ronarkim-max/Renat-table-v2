"""
Timbre inverse design (V2-IMPL-59): from a sound to an editable synthesis structure.

For each target (a complex electronic one-shot from an algorithm outside the grammar), every structure of the grammar
(timbre_grammar: PM depth 0–2 × feedback × waveshaper × resonant low-pass = 24) is fitted by Adam on a multi-resolution
log-spectral loss from starts set by observed causes (the target's pitch and its strongest partials' ratios) and from
random starts; the structure with the lowest fit loss is the answer. Arms, at equal wall time per target:
  search   — all structures, observed + random starts (the method)
  random   — random structures and values, forward evaluations only, for the same wall time
  fixed    — one fixed structure (pm1: the classic two-operator FM voice) with the same starts, Adam
  full     — the largest structure (pm2+fb+ws+lp) alone, Adam
Every answer is written into its program, played by the Table (faust-render.ts) and scored there by the fit's metric
and by an independent one the fit never saw (MFCC distance and spectral-centroid track error).
The search: every structure fitted briefly (SHORT steps, the observed start and a random one), the BEAM best fitted fully
(STEPS, from the brief fit's best, the observed start and STARTS random ones).
  python3 scripts/research/timbre_search.py <out-dir> <targets-dir>     STEPS (200), STARTS (2), SHORT (40), BEAM (4)
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import timbre_grammar as G  # noqa: E402
from invdesign_strike import mrstft_np, table_render  # noqa: E402

SR = 48000
STEPS = int(os.environ.get("STEPS", "200"))
RSTARTS = int(os.environ.get("STARTS", "2"))
SHORT = int(os.environ.get("SHORT", "40"))
BEAM = int(os.environ.get("BEAM", "4"))
MEL = float(os.environ.get("MEL", "0"))   # weight of the perceptual mel term (0: v1's loss)


def mel_fb(n_fft: int, n_mels=40, fmin=40.0, fmax=16000.0) -> np.ndarray:
    m = lambda f: 2595 * np.log10(1 + f / 700)
    im = lambda x: 700 * (10 ** (x / 2595) - 1)
    pts = im(np.linspace(m(fmin), m(fmax), n_mels + 2))
    bins = np.fft.rfftfreq(n_fft, 1 / SR)
    fb = np.zeros((n_mels, len(bins)))
    for i in range(n_mels):
        a, b, c = pts[i], pts[i + 1], pts[i + 2]
        fb[i] = np.clip(np.minimum((bins - a) / (b - a), (c - bins) / (c - b)), 0, None)
    return fb


FB = mel_fb(1024)


def frames(x: np.ndarray, n=1024, hop=256) -> np.ndarray:
    st = np.arange(0, len(x) - n, hop)
    return np.abs(np.fft.rfft(np.stack([x[i:i + n] * np.hanning(n) for i in st]), axis=-1))


def mfcc(x: np.ndarray, k=20) -> np.ndarray:
    S = np.log(frames(x) ** 2 @ FB.T + 1e-8)
    n = S.shape[1]
    D = np.cos(np.pi / n * (np.arange(n)[None, :] + 0.5) * np.arange(k)[:, None])
    return S @ D.T


def independent(x: np.ndarray, y: np.ndarray) -> dict:
    """What the fit never optimised: MFCC distance (dB-like) and the centroid track's mean log error, loudness-free."""
    n = min(len(x), len(y)); x, y = x[:n], y[:n]
    a, b = mfcc(x), mfcc(y)
    fx, fy = frames(x), frames(y)
    f = np.fft.rfftfreq(1024, 1 / SR)
    cen = lambda F: (F * f).sum(1) / (F.sum(1) + 1e-9)
    live = fy.sum(1) > fy.sum(1).max() * 1e-3
    return {"mfcc": float(np.mean(np.sqrt(((a[:, 1:] - b[:, 1:]) ** 2).sum(1)))),
            "centroid_oct": float(np.mean(np.abs(np.log2((cen(fx)[live] + 1) / (cen(fy)[live] + 1)))))}


def yin(x: np.ndarray, fmin=30.0, fmax=2000.0, thresh=0.12) -> float:
    """YIN (de Cheveigné & Kawahara 2002): the cumulative-mean-normalised difference's first dip under the threshold,
    refined parabolically; the median over frames of the first 0.3 s."""
    W = 2048; taus = np.arange(1, int(SR / fmin) + 1)
    est = []
    for a in range(int(0.02 * SR), int(0.3 * SR) - W - taus[-1], 1024):
        f = x[a:a + W + taus[-1]]
        d = np.array([np.sum((f[:W] - f[t:t + W]) ** 2) for t in taus])
        cm = d * taus / np.maximum(np.cumsum(d), 1e-12)
        lo = int(SR / fmax)
        under = np.where(cm[lo:] < thresh)[0]
        i = lo + (under[0] if len(under) else int(np.argmin(cm[lo:])))
        while i + 1 < len(cm) and cm[i + 1] < cm[i]: i += 1
        if 0 < i < len(cm) - 1:
            a_, b_, c_ = cm[i - 1], cm[i], cm[i + 1]; den = a_ - 2 * b_ + c_
            i = i + (0.5 * (a_ - c_) / den if den != 0 else 0)
        est.append(SR / (i + 1))
    return float(np.median(est)) if est else 220.0


def observed(y: np.ndarray) -> dict:
    """The target's pitch (YIN; v1 used a harmonic product spectrum, wrong on 4 of 5 targets by octaves or partials)
    and its strongest partials' ratios to it."""
    seg = y[: int(0.25 * SR)]
    F = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), n=1 << 16)); f = np.fft.rfftfreq(1 << 16, 1 / SR)
    f0 = yin(y) if os.environ.get("PITCH", "yin") == "yin" else 0.0
    if not f0:
        hps = np.log(F + 1e-9).copy()
        for h in (2, 3, 4):
            d = F[::h]; hps[: len(d)] += np.log(d + 1e-9)
        lo, hi = np.searchsorted(f, 30), np.searchsorted(f, 2000)
        f0 = float(f[lo + int(np.argmax(hps[lo:hi]))])
    # strongest partials not on the harmonic grid: candidate ratios for the modulators
    idx = np.argsort(F)[::-1]
    ratios = []
    for i in idx[:400]:
        r = f[i] / f0
        if r < 0.3 or r > 16: continue
        if all(abs(r - q) > 0.08 for q in ratios): ratios.append(float(r))
        if len(ratios) >= 4: break
    return {"f0": f0, "ratios": ratios}


def main() -> None:
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    tdir = Path(sys.argv[2])
    meta = json.loads((tdir / "targets.json").read_text())
    import jax
    import jax.numpy as jnp
    import optax
    from faustax.compile import compile_dsp
    N = int(meta["seconds"] * SR)
    X = jnp.zeros((1, N), jnp.float32)
    sizes = (256, 1024, 4096)

    MELJ = jnp.asarray(mel_fb(1024, 64), jnp.float32)
    IDX = {s: jnp.asarray(np.arange(0, N - s, s // 4)[:, None] + np.arange(s)[None, :]) for s in sizes}
    WIN = {s: jnp.hanning(s) for s in sizes}

    def spec_loss(y, tgt):
        # frames by one gather (a small program: the list-of-slices form ran the compiler out of memory)
        tot = 0.0
        for s in sizes:
            fx = jnp.abs(jnp.fft.rfft(y[IDX[s]] * WIN[s], axis=-1))
            fy = jnp.abs(jnp.fft.rfft(tgt[IDX[s]] * WIN[s], axis=-1))
            tot = tot + jnp.mean(jnp.abs(jnp.log(fx + 1e-5) - jnp.log(fy + 1e-5)))
            if MEL and s == 1024:
                # a perceptual term: log mel-band energies with a floor 80 dB under the target's loudest band
                ex, ey = (fx ** 2) @ MELJ.T, (fy ** 2) @ MELJ.T
                fl = jnp.max(ey) * 1e-8
                tot = tot + MEL * jnp.mean(jnp.abs(jnp.log(ex + fl) - jnp.log(ey + fl)))
        return tot

    mods = {}
    t0 = time.time()

    def get(s_):
        """a structure's compiled module and jitted loss / gradient (compiled the first time it is asked for)"""
        nm_ = G.name(s_)
        if nm_ not in mods:
            mod = compile_dsp(G.jax_program(s_), "T" + nm_.replace("+", "_"))(sample_rate=SR)
            pm = {m["shortname"]: m for m in mod.get_parameter_metadata().values()}
            lf = jax.jit(lambda th, tgt, mod=mod: spec_loss(mod(X, normalized_params=th)[0], tgt))
            vg = jax.jit(jax.value_and_grad(lambda th, tgt, mod=mod: spec_loss(mod(X, normalized_params=th)[0], tgt)))
            mods[nm_] = dict(s=s_, mod=mod, meta=pm, lf=lf, vg=vg)
        return nm_
    for s_ in G.STRUCTURES: get(s_)
    V3 = os.environ.get("GRAMMAR", "v1") == "v3"
    EDIT_ROUNDS = int(os.environ.get("ROUNDS", "3"))
    FULL = dict(d=2, f=1, w=1, r=1, pd=1, rm=1, nz=1) if V3 else G.STRUCTURES[-1]
    get(FULL)
    report = {"grammar": os.environ.get("GRAMMAR", "v1"), "rounds": EDIT_ROUNDS, "steps": STEPS, "random_starts": RSTARTS, "mel": MEL, "pitch": os.environ.get("PITCH", "yin"), "compile_s": round(time.time() - t0, 1), "targets": {}}

    def norm(m, k, x):
        q = m["meta"][k]; lo, hi = q["min"], q["max"]
        return float(np.clip(np.log(x / lo) / np.log(hi / lo), 0, 1))

    def phys(m, th):
        out = {}
        for k, u in th.items():
            q = m["meta"][k]; lo, hi = q["min"], q["max"]
            out[k] = float(lo * (hi / lo) ** float(np.clip(u, 0, 1)))
        return out

    def fit(m, start, tgt, steps=None):
        steps = steps or STEPS
        th = {k: jnp.array(v, jnp.float32) for k, v in start.items()}
        opt = optax.adam(0.03); st = opt.init(th)
        best = (np.inf, th)
        for _ in range(steps):
            v, g = m["vg"](th, tgt)
            v = float(v)
            if v < best[0]: best = (v, th)
            up, st = opt.update(g, st, th)
            th = {k: jnp.clip(x, 0.0, 1.0) for k, x in optax.apply_updates(th, up).items()}
        return best

    rng = np.random.default_rng(0)
    base = {G.name(x) for x in G.STRUCTURES} | {G.name(FULL)}
    if os.environ.get("RESUME") and (out / "report.json").exists():
        report["targets"] = json.loads((out / "report.json").read_text()).get("targets", {})
    for t in meta["targets"]:
        name = t["name"]
        if name in report["targets"]: continue
        # a target's invented structures are freed after it (v3's edits ran the machine out of memory)
        for k in [k for k in mods if k not in base]: del mods[k]
        jax.clear_caches()
        y = np.fromfile(tdir / f"{name}.f32", np.float32)[:N].astype(np.float64)
        tgt = jnp.asarray(y, jnp.float32)
        ob = observed(y)
        rec = {"observed": ob, "arms": {}}

        def starts(m):
            base = {k: 0.5 for k in m["meta"]}
            o = dict(base)
            o["f0"] = norm(m, "f0", ob["f0"])
            rs = [r for r in ob["ratios"] if abs(r - 1) > 0.05] or [2.0]
            if "r1" in o: o["r1"] = norm(m, "r1", rs[0])
            if "r2" in o: o["r2"] = norm(m, "r2", rs[1] if len(rs) > 1 else rs[0] * 2)
            o["amp"] = norm(m, "amp", max(0.01, float(np.abs(y).max())))
            out = [o]
            for _ in range(RSTARTS):
                r = {k: float(rng.uniform(0.05, 0.95)) for k in base}; r["f0"] = o["f0"]; out.append(r)
            return out

        def run_arm(names, budget=0.0):
            # the listed structures from their starts; then, until `budget` seconds, more random starts (equal time)
            t1 = time.time(); best = (np.inf, None, None)
            per = {}
            def one(nm, st):
                nonlocal best
                v, th = fit(mods[nm], st, tgt)
                per[nm] = min(per.get(nm, np.inf), v)
                if v < best[0]: best = (v, nm, th)
            for nm in names:
                for st in starts(mods[nm]): one(nm, st)
            k = 0
            while time.time() - t1 < budget:
                nm = names[k % len(names)]; k += 1
                r = {q: float(rng.uniform(0.05, 0.95)) for q in mods[nm]["meta"]}; r["f0"] = norm(mods[nm], "f0", ob["f0"])
                one(nm, r)
            return best, time.time() - t1, per

        # the method: a short fit of every structure (observed start + one random), then the best BEAM structures fitted
        # fully from their short fit's best and from more starts
        t1 = time.time(); short = {}
        def brief(nm):
            for st in starts(mods[nm])[:2]:
                v, th = fit(mods[nm], st, tgt, SHORT)
                if v < short.get(nm, (np.inf,))[0]: short[nm] = (v, th)
        for s_ in G.STRUCTURES: brief(G.name(s_))
        # v3: discrete invention by edits — the two best structures' every one-edit neighbour, briefly fitted, rounds
        # EDIT_S: the edit phase gets a time budget instead of rounds (equal cost with and without a library)
        EDIT_S = float(os.environ.get("EDIT_S", "0")); te = time.time(); rounds = 0
        while V3 and (rounds < EDIT_ROUNDS if not EDIT_S else time.time() - te < EDIT_S):
            rounds += 1; grew = False
            for nm in sorted(short, key=lambda k: short[k][0])[:2]:
                for e_ in G.edits(mods[nm]["s"]):
                    if EDIT_S and time.time() - te >= EDIT_S: break
                    n2 = get(e_)
                    if n2 not in short: brief(n2); grew = True
            if not grew: break
        beam = sorted(short, key=lambda k: short[k][0])[:BEAM]
        best = (np.inf, None, None); per = {k: round(v[0], 4) for k, v in short.items()}
        for nm in beam:
            for st in [{k: float(x) for k, x in short[nm][1].items()}] + starts(mods[nm]):
                v, th = fit(mods[nm], st, tgt)
                if v < best[0]: best = (v, nm, th)
        (v, nm, th), secs = best, time.time() - t1
        rec["arms"]["search"] = {"fit": v, "structure": nm, "values": phys(mods[nm], th), "s": round(secs, 1), "short_fit": dict(sorted(per.items(), key=lambda kv: kv[1])), "beam": beam}
        ONLY = os.environ.get("ARMS") == "search"
        for arm, names in (() if ONLY else (("fixed", ["pm1"]), ("full", [G.name(FULL)]))):
            (v2, nm2, th2), s2, _ = run_arm(names, secs)
            rec["arms"][arm] = {"fit": v2, "structure": nm2, "values": phys(mods[nm2], th2), "s": round(s2, 1)}
        # random: structures and values at random, forward only, for the search's wall time
        t1 = time.time(); bestr = (np.inf, None, None); evals = 0
        if ONLY: secs = 0
        while time.time() - t1 < secs:
            if V3:
                nm3 = get(dict(d=int(rng.integers(3)), f=int(rng.integers(2)), w=int(rng.integers(3)), r=int(rng.integers(2)), pd=int(rng.integers(2)), rm=int(rng.integers(2)), nz=int(rng.integers(2))))
            else:
                keys = [G.name(x) for x in G.STRUCTURES]; nm3 = keys[int(rng.integers(len(keys)))]
            m = mods[nm3]
            th3 = {k: float(rng.uniform(0, 1)) for k in m["meta"]}
            if rng.uniform() < 0.5: th3["f0"] = norm(m, "f0", ob["f0"])
            v3 = float(m["lf"]({k: jnp.array(x, jnp.float32) for k, x in th3.items()}, tgt)); evals += 1
            if v3 < bestr[0]: bestr = (v3, nm3, th3)
        if not ONLY: rec["arms"]["random"] = {"fit": bestr[0], "structure": bestr[1], "values": phys(mods[bestr[1]], bestr[2]), "s": round(time.time() - t1, 1), "evaluations": evals}
        # every answer played and scored by the Table
        jobs = [(f"{name}__{arm}", G.program(mods[a["structure"]]["s"], a["values"])) for arm, a in rec["arms"].items()]
        (out / name).mkdir(parents=True, exist_ok=True)
        played = table_render(jobs, meta["seconds"], out / name)
        for arm, a in rec["arms"].items():
            z = played[f"{name}__{arm}"].astype(np.float64)
            a["table"] = {"mrstft": round(mrstft_np(z, y), 4), **{k: round(x, 4) for k, x in independent(z, y).items()}}
            a["program"] = G.program(mods[a["structure"]]["s"], a["values"])
        report["targets"][name] = rec
        (out / "report.json").write_text(json.dumps(report, indent=1))
        print(name, {arm: (a["structure"], round(a["fit"], 3), a["table"]) for arm, a in rec["arms"].items()}, flush=True)
    # summary: mean over targets per arm, and wins of search over each baseline on the independent metric
    arms = ["search"] if os.environ.get("ARMS") == "search" else ["search", "fixed", "full", "random"]
    summ = {a: {k: float(np.mean([report["targets"][t]["arms"][a]["table"][k] for t in report["targets"]])) for k in ("mrstft", "mfcc", "centroid_oct")} for a in arms}
    wins = {a: sum(report["targets"][t]["arms"]["search"]["table"]["mfcc"] < report["targets"][t]["arms"][a]["table"]["mfcc"] for t in report["targets"]) for a in arms[1:]}
    report["library"] = os.environ.get("LIB", "")
    report["summary"] = {"means": summ, "search_wins_on_mfcc": wins, "n": len(report["targets"])}
    (out / "report.json").write_text(json.dumps(report, indent=1))
    print(json.dumps(report["summary"], indent=1))


if __name__ == "__main__":
    main()
