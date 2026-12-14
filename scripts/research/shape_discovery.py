"""
Shape discovery (V2-IMPL-53): from a surface the Table made (only its mesh: points and normals, as field_mesh
polygonizes it), find a program in the field language that makes it — the structure by enumerating programs from the
language's own grammar (primitives combined by union, intersection and subtraction), the numbers by gradient through
the JAX backend (fieldjax), the choice by fit plus description length. The answer is a law a person reads and edits
(field_mesh's `field`), checked by the Table: the found law is polygonized by the same engine and compared to the
target surface (symmetric chamfer distance).

Arms on the same targets and the same program space: G = gradient (Adam) per structure; C = CMA-ES per structure with
the same wall time per structure (JIT included in G's time). The structure is chosen the same way for both.

  python3 scripts/research/shape_discovery.py <out.json>
"""
from __future__ import annotations

import itertools
import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fieldjax import Engine, Law  # noqa: E402

# primitives: field-language text with their numbers (centre, sizes) written as literals the fit will move
PRIM = {
    "sphere": lambda c, e: f"length(p - vec3({c[0]:.3f}, {c[1]:.3f}, {c[2]:.3f})) - {max(e) / 2:.3f}",
    "box": lambda c, e: f"length(max(abs(p - vec3({c[0]:.3f}, {c[1]:.3f}, {c[2]:.3f})) - vec3({e[0] / 2:.3f}, {e[1] / 2:.3f}, {e[2] / 2:.3f}), vec3(0.0, 0.0, 0.0))) + min(max(max(abs(p.x - {c[0]:.3f}) - {e[0] / 2:.3f}, abs(p.y - {c[1]:.3f}) - {e[1] / 2:.3f}), abs(p.z - {c[2]:.3f}) - {e[2] / 2:.3f}), 0.0)",
    "torus": lambda c, e: f"length(vec3(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {max(e[0], e[1]) * 0.35:.3f}, p.z - {c[2]:.3f}, 0.0)) - {max(e[2] / 2, 0.02):.3f}",
    "cylinder": lambda c, e: f"max(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {max(e[0], e[1]) / 2:.3f}, abs(p.z - {c[2]:.3f}) - {e[2] / 2:.3f})",
}
OPS = {"union": "min({a}, {b})", "intersect": "max({a}, {b})", "subtract": "max({a}, -({b}))"}

TARGETS = {
    "capsule": "length(vec3(p.x, p.y, max(abs(p.z) - 0.25, 0.0))) - 0.15",
    "snowman": "min(length(p - vec3(0.0, 0.0, -0.15)) - 0.25, length(p - vec3(0.0, 0.0, 0.25)) - 0.16)",
    "lens": "max(length(p - vec3(0.0, 0.0, -0.3)) - 0.4, length(p - vec3(0.0, 0.0, 0.3)) - 0.4)",
    "holed_block": "max(max(max(abs(p.x) - 0.3, abs(p.y) - 0.2), abs(p.z) - 0.15), -(length(vec3(p.x, p.y, 0.0)) - 0.1))",
    "ring_on_post": "min(length(vec3(length(vec3(p.x, p.y, 0.0)) - 0.25, p.z - 0.2, 0.0)) - 0.05, max(length(vec3(p.x, p.y, 0.0)) - 0.06, abs(p.z) - 0.25))",
    "rounded_slab": "length(max(abs(p) - vec3(0.3, 0.2, 0.05), vec3(0.0, 0.0, 0.0))) - 0.04",
}


def mesh(eng: Engine, src: str, half=0.6, res=48):
    r = eng.req(cmd="field_mesh", src=src, half=half, res=res)
    v = np.array(r["vertices"], np.float32).reshape(-1, 3); f = np.array(r["faces"], np.int64).reshape(-1, 3)
    n = np.zeros_like(v)
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    for j in range(3): np.add.at(n, f[:, j], fn)
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    return v, n


def chamfer(a: np.ndarray, b: np.ndarray) -> float:
    from scipy.spatial import cKDTree
    return float(cKDTree(b).query(a)[0].mean() + cKDTree(a).query(b)[0].mean()) / 2


def candidates(v: np.ndarray):
    """Programs from the grammar, their numbers started from the observed surface: one primitive over the whole
    bounds; two primitives over the two halves of a 2-means split (along the longest axis), every op."""
    lo, hi = v.min(0), v.max(0); c, e = (lo + hi) / 2, hi - lo
    for a in PRIM: yield f"{a}", PRIM[a](c, e)
    ax = int(np.argmax(e)); m = v[:, ax] < np.median(v[:, ax])
    parts = [(v[m].min(0) + v[m].max(0)) / 2, v[m].max(0) - v[m].min(0)], [(v[~m].min(0) + v[~m].max(0)) / 2, v[~m].max(0) - v[~m].min(0)]
    for a, b in itertools.product(PRIM, PRIM):
        for op, form in OPS.items():
            if op == "subtract":
                # what is cut away: inside the whole, around the centre, smaller
                yield f"{a}-{b}", form.format(a=PRIM[a](c, e), b=PRIM[b](c, e * 0.4))
            else:
                yield f"{a}{'+' if op == 'union' else '&'}{b}", form.format(a=PRIM[a](*parts[0]), b=PRIM[b](*parts[1]))


def main() -> None:
    import jax
    import jax.numpy as jnp
    import optax
    import cma
    eng = Engine()
    out = {"targets": {}}
    T0 = time.time()
    for tname, tsrc in TARGETS.items():
        v, n = mesh(eng, tsrc)
        idx = np.random.default_rng(0).choice(len(v), min(800, len(v)), replace=False)
        P, Nn = jnp.asarray(v[idx]), jnp.asarray(n[idx])
        rows = []
        for cname, csrc in candidates(v):
            L = Law(eng, csrc, "f")
            def loss(k):
                f = lambda q: L(q[None, :], k)[0]
                val = jax.vmap(f)(P)
                g = jax.vmap(jax.grad(f))(P)
                return jnp.mean(val ** 2) + 0.05 * jnp.mean((1.0 - jnp.sum(g * Nn, -1)) ** 2)
            lf, vg = jax.jit(loss), jax.jit(jax.value_and_grad(loss))
            k0 = jnp.asarray(L.k0)
            t = time.time(); vg(k0)[0].block_until_ready(); jit = time.time() - t
            t = time.time()
            k = k0; opt = optax.adam(optax.cosine_decay_schedule(0.02, 150, alpha=0.05)); st = opt.init(k)
            for _ in range(150):
                l, g = vg(k); g = jnp.nan_to_num(g); u, st = opt.update(g, st); k = optax.apply_updates(k, u)
            gl = float(lf(k)); gw = time.time() - t
            # CMA-ES, the same structure and start, the same wall time (its own forward JIT inside it)
            t = time.time(); es = cma.CMAEvolutionStrategy(np.asarray(k0, np.float64), 0.05, {"seed": 1, "verbose": -9}); ne = 0
            while time.time() - t < gw + jit and not es.stop():
                xs = es.ask(); es.tell(xs, [float(lf(jnp.asarray(x, jnp.float32))) for x in xs]); ne += len(xs)
            kc = np.asarray(es.result.xbest, np.float32)
            rows.append({"structure": cname, "n_literals": len(L.k0), "jit_s": round(jit, 2), "G": {"loss": gl, "k": np.asarray(k).tolist(), "s": round(gw, 2)},
                         "C": {"loss": float(lf(jnp.asarray(kc))), "k": kc.tolist(), "evals": ne}, "law": L})
        res = {}
        for arm in ("G", "C"):
            # fit + description length (per literal): a simpler program wins a near tie
            best = min(rows, key=lambda r: r[arm]["loss"] + 2e-6 * r["n_literals"] if np.isfinite(r[arm]["loss"]) else 1e9)
            src = best["law"].source_with(best[arm]["k"])
            try:
                fv, _ = mesh(eng, src)
                cd = chamfer(fv, v) if len(fv) else float("inf")
            except Exception as ex:  # a law the polygonizer cannot close
                cd = float("inf")
            res[arm] = {"structure": best["structure"], "loss": best[arm]["loss"], "chamfer_m": cd, "law": src}
        out["targets"][tname] = {"target_law": tsrc, "surface_points": int(len(v)), "programs_tried": len(rows), **res,
                                 "table": sorted([(r["structure"], round(r["G"]["loss"], 6), round(r["C"]["loss"], 6)) for r in rows], key=lambda x: x[1])[:5]}
        print(tname, json.dumps({a: (res[a]["structure"], round(res[a]["chamfer_m"], 4)) for a in ("G", "C")}), flush=True)
        for r in rows: r.pop("law")
    out["total_s"] = round(time.time() - T0, 1)
    Path(sys.argv[1]).write_text(json.dumps(out, indent=1))
    eng.close()


if __name__ == "__main__":
    main()
