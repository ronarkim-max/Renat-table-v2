"""
Library learning for shapes (V2-IMPL-55): DreamCoder's wake–sleep, with Stitch (MIT) as the abstraction learner, on
programs of the Table's field language.

  wake 1   solve the training shapes (surfaces the Table polygonized from hidden laws) by beam search over programs
           from the base grammar: primitives (sphere, box, torus, cylinder) combined by union / intersect / subtract,
           each candidate's numbers fitted by gradient through the JAX backend (compiled once per structure: the
           numbers are parameters, so the same structure reuses its compiled loss across shapes)
  sleep    Stitch compresses the solved programs' structures; each abstraction (a structure with holes, e.g.
           `(subtract box ?)`) is a candidate concept, kept only if it compresses the corpus
  wake 2   solve held-out shapes that need three primitives, with the same wall-time budget, by the same beam search
           (a) over the base grammar, (b) with the kept abstractions as extra one-step moves
Every found program is a law a person reads and edits; it is polygonized by the Table and compared to the target
(chamfer). A concept is promoted (written to the library file) only if (b) beats (a) on held-out shapes at equal cost.

  python3 scripts/research/library_learning.py <out-dir>
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fieldjax import Engine, Law  # noqa: E402
from shape_discovery import chamfer, mesh  # noqa: E402

PRIMS = ("sphere", "box", "torus", "cylinder")
import os
INIT = os.environ.get("INIT", "kmeans")
OPS = ("union", "intersect", "subtract")


def prim_law(name: str, c, e) -> str:
    c = [float(x) for x in c]; e = [max(float(x), 0.02) for x in e]
    if name == "sphere": return f"(length(p - vec3({c[0]:.3f}, {c[1]:.3f}, {c[2]:.3f})) - {max(e) / 2:.3f})"
    if name == "box":
        return (f"(length(max(abs(p - vec3({c[0]:.3f}, {c[1]:.3f}, {c[2]:.3f})) - vec3({e[0] / 2:.3f}, {e[1] / 2:.3f}, {e[2] / 2:.3f}), vec3(0.0, 0.0, 0.0)))"
                f" + min(max(max(abs(p.x - {c[0]:.3f}) - {e[0] / 2:.3f}, abs(p.y - {c[1]:.3f}) - {e[1] / 2:.3f}), abs(p.z - {c[2]:.3f}) - {e[2] / 2:.3f}), 0.0))")
    if name == "torus": return f"(length(vec3(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {max(e[0], e[1]) * 0.38:.3f}, p.z - {c[2]:.3f}, 0.0)) - {max(min(e[2] / 2, max(e[0], e[1]) * 0.12), 0.02):.3f})"
    return f"max(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {max(e[0], e[1]) / 2:.3f}, abs(p.z - {c[2]:.3f}) - {e[2] / 2:.3f})"


def law_of_pts(tree, pts) -> str:
    """A program tree → law, each part started from the observed points it most likely covers: a union splits its
    points by 2-means (the parts are where the surface clusters), an intersection gives both parts all of them, a
    subtraction cuts with a part centred on the points, smaller (V2-IMPL-55: structure-aware starts, as the sound
    fits start from observed peaks)."""
    lo, hi = pts.min(0), pts.max(0); c, e = (lo + hi) / 2, hi - lo
    if isinstance(tree, str): return prim_law(tree, c, e)
    op, a, b = tree
    if op == "subtract": return f"max({law_of_pts(a, pts)}, -({law_of(b, (c, e * 0.45))}))"
    if op == "intersect": return f"max({law_of_pts(a, pts)}, {law_of_pts(b, pts)})"
    from scipy.cluster.vq import kmeans2
    if len(pts) < 8: return law_of(tree, (c, e))
    _, lab = kmeans2(pts.astype(np.float64), 2, seed=1, minit="++")
    A, B = pts[lab == 0], pts[lab == 1]
    if len(A) < 4 or len(B) < 4: return law_of(tree, (c, e))
    return f"min({law_of_pts(a, A)}, {law_of_pts(b, B)})"


def law_of(tree, region) -> str:
    """A program tree → field-language law; numbers started from the region (centre, extent) each part covers."""
    if isinstance(tree, str): return prim_law(tree, *region)
    op, a, b = tree
    c, e = region
    if op == "subtract": return f"max({law_of(a, region)}, -({law_of(b, (c, e * 0.45))}))"
    # union / intersect: the two parts over the two halves of the region along its longest axis
    ax = int(np.argmax(e)); d = np.zeros(3); d[ax] = e[ax] / 4
    ea = e.copy(); ea[ax] = e[ax] / 2
    ra, rb = (c - d, ea), (c + d, ea)
    if op == "intersect": ra, rb = (c, e), (c, e)
    return f"{'min' if op == 'union' else 'max'}({law_of(a, ra)}, {law_of(b, rb)})"


def sexpr(tree) -> str:
    return tree if isinstance(tree, str) else f"({tree[0]} {sexpr(tree[1])} {sexpr(tree[2])})"


def size(tree) -> int:
    return 1 if isinstance(tree, str) else 1 + size(tree[1]) + size(tree[2])


class Fitter:
    """Fits a law's numbers to an observed surface; one compiled loss per structure (cache by generated code)."""
    def __init__(self, eng: Engine):
        import jax, jax.numpy as jnp, optax
        self.eng, self.jax, self.jnp, self.optax = eng, jax, jnp, optax
        self.cache: dict[str, tuple] = {}
        self.compiles = 0

    def fit(self, src: str, P, Nn, steps: int = 120):
        jax, jnp, optax = self.jax, self.jnp, self.optax
        L = Law(self.eng, src, "f")
        key = L.fn.__code__.co_code.hex() + str(L.fn.__code__.co_consts) + str(len(L.k0))
        if key not in self.cache:
            def loss(k, P, Nn):
                f = lambda q: L.fn(q[None, :], jnp.zeros((1, 3)), 0.0, jnp.zeros((1, 4)), q[None, :], jnp.zeros((1, 3)), k)[0]
                val = jax.vmap(f)(P); g = jax.vmap(jax.grad(f))(P)
                return jnp.mean(val ** 2) + 0.05 * jnp.mean((1.0 - jnp.sum(g * Nn, -1)) ** 2)
            self.cache[key] = (jax.jit(loss), jax.jit(jax.value_and_grad(loss)))
            self.compiles += 1
        lf, vg = self.cache[key]
        k = jnp.asarray(L.k0); opt = optax.adam(optax.cosine_decay_schedule(0.02, steps, alpha=0.05)); st = opt.init(k)
        for _ in range(steps):
            _, g = vg(k, P, Nn); u, st = opt.update(jnp.nan_to_num(g), st); k = optax.apply_updates(k, u)
        return float(lf(k, P, Nn)), L.source_with(np.asarray(k))


def beam(fitter: Fitter, v, n, moves, budget_s: float, width: int = 3, depth: int = 3):
    """Beam search over programs: start from each move (a primitive or a concept with its holes filled by primitives),
    extend the best `width` by one op with one move, up to `depth` parts; stop when the wall budget is spent."""
    import jax.numpy as jnp
    idx = np.random.default_rng(0).choice(len(v), min(600, len(v)), replace=False)
    P, Nn = jnp.asarray(v[idx]), jnp.asarray(n[idx])
    lo, hi = v.min(0), v.max(0); region = ((lo + hi) / 2, hi - lo)
    t0 = time.time(); tried = []
    def score(tree):
        loss, law = fitter.fit(law_of_pts(tree, v) if INIT == 'kmeans' else law_of(tree, region), P, Nn)
        tried.append((tree, loss, law)); return loss
    frontier = []
    for m in moves:
        if time.time() - t0 > budget_s: break
        frontier.append((score(m), m))
    frontier.sort(key=lambda x: x[0])
    for _ in range(depth - 1):
        nxt = []
        for loss, tree in frontier[:width]:
            for op in OPS:
                for m in moves:
                    if time.time() - t0 > budget_s: break
                    if size(tree) + size(m) > 2 * depth: continue
                    cand = (op, tree, m)
                    nxt.append((score(cand), cand))
        if not nxt: break
        frontier = sorted(frontier + nxt, key=lambda x: x[0])
    best = min(tried, key=lambda x: x[1] + 2e-6 * size(x[0]))
    return {"tree": sexpr(best[0]), "loss": best[1], "law": best[2], "programs_tried": len(tried), "wall_s": round(time.time() - t0, 1)}


def _tok(s: str):
    toks = s.replace("(", " ( ").replace(")", " ) ").split()
    def go(i):
        if toks[i] == "(":
            out, i = [], i + 1
            while toks[i] != ")":
                x, i = go(i); out.append(x)
            return out, i + 1
        return toks[i], i + 1
    return go(0)[0]


def expand(x, lib: dict):
    """A Stitch body in the language's own terms: references to other abstractions expanded, curried applications
    flattened ((union torus) torus) → (union torus torus), missing arguments left as holes `?`."""
    if isinstance(x, str):
        return expand(lib[x], lib) if x in lib else x
    x = [expand(y, lib) for y in x]
    while isinstance(x[0], list):
        x = x[0] + x[1:]
    return x


def pad(x):
    if isinstance(x, str): return x
    x = [x[0]] + [pad(y) for y in x[1:]]
    while x[0] in OPS and len(x) < 3: x.append("?")
    return x


def fill(abstraction_body: str, lib_bodies: dict | None = None):
    """An abstraction (curried, holes as #k or missing arguments) → program trees with each hole filled by a
    primitive."""
    import itertools, re
    lib = {k: _tok(v) for k, v in (lib_bodies or {}).items()}
    tree = pad(expand(_tok(re.sub(r"#\d+", "?", abstraction_body)), lib))
    holes = json.dumps(tree).count('"?"')
    out = []
    for combo in itertools.product(PRIMS, repeat=holes):
        it = iter(combo)
        def put(t):
            if isinstance(t, str): return next(it) if t == "?" else t
            return (t[0], put(t[1]), put(t[2]))
        out.append(put(tree))
    return out


def main() -> None:
    from stitch_core import compress
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(55)
    eng = Engine(); fitter = Fitter(eng)
    rec = {"train": {}, "holdout": {}}
    # the family: objects that recur in a maker's world — a block with a hole, a pin (post with a head), a ring on a
    # post, a capsule-ish rod, a lens; training shapes use one or two parts, held-out ones three (two motifs joined)
    def rnd(a, b): return float(rng.uniform(a, b))
    def holed(c): return ("subtract", "box", "cylinder"), f"max(max(max(abs(p.x - {c[0]:.3f}) - {rnd(.18,.3):.3f}, abs(p.y - {c[1]:.3f}) - {rnd(.12,.2):.3f}), abs(p.z - {c[2]:.3f}) - {rnd(.06,.12):.3f}), -(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {rnd(.04,.08):.3f}))"
    def pin(c): return ("union", "cylinder", "sphere"), f"min(max(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {rnd(.03,.06):.3f}, abs(p.z - {c[2]:.3f}) - {rnd(.12,.2):.3f}), length(p - vec3({c[0]:.3f}, {c[1]:.3f}, {c[2] + .2:.3f})) - {rnd(.07,.11):.3f})"
    def ringpost(c): return ("union", "torus", "cylinder"), f"min(length(vec3(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {rnd(.15,.22):.3f}, p.z - {c[2] + .1:.3f}, 0.0)) - {rnd(.03,.05):.3f}, max(length(vec3(p.x - {c[0]:.3f}, p.y - {c[1]:.3f}, 0.0)) - {rnd(.04,.06):.3f}, abs(p.z - {c[2]:.3f}) - {rnd(.12,.18):.3f}))"
    motifs = {"holed": holed, "pin": pin, "ringpost": ringpost}
    train = {}
    for i in range(12):
        name = list(motifs)[i % 3]; c = [rnd(-.1, .1), rnd(-.1, .1), rnd(-.05, .05)]
        train[f"{name}{i}"] = motifs[name](c)[1]
    holdout = {}
    pairs = [("holed", "pin"), ("pin", "ringpost"), ("holed", "ringpost"), ("pin", "pin"), ("holed", "holed"), ("ringpost", "pin")]
    for i, (a, b) in enumerate(pairs):
        ca, cb = [-.25, 0, 0], [.25, 0, 0]
        holdout[f"{a}+{b}"] = f"min({motifs[a](ca)[1]}, {motifs[b](cb)[1]})"
    BUDGET = float(__import__("os").environ.get("BUDGET", "90"))
    # wake 1: base grammar, depth 2
    solved = []
    for name, law in train.items():
        v, n = mesh(eng, law, half=0.6, res=40)
        r = beam(fitter, v, n, list(PRIMS), BUDGET, width=2, depth=2)
        fv, _ = mesh(eng, r["law"], half=0.6, res=40); r["chamfer_m"] = chamfer(fv, v) if len(fv) else float("inf")
        rec["train"][name] = r; solved.append(r["tree"])
        print("train", name, r["tree"], round(r["chamfer_m"] * 1000, 1), "mm", r["programs_tried"], "programs", flush=True)
    # sleep: Stitch on the solved structures
    cr = compress(solved, iterations=3, max_arity=2)
    abstractions = [{"name": a.name, "body": a.body, "arity": a.arity} for a in cr.abstractions]
    rec["sleep"] = {"corpus": solved, "abstractions": abstractions, "rewritten": cr.rewritten}
    print("abstractions", abstractions, flush=True)
    bodies = {a["name"]: a["body"] for a in abstractions}
    concept_moves = [t for a in abstractions for t in fill(a["body"], bodies)]
    rec["sleep"]["concept_programs"] = [sexpr(t) for t in concept_moves]
    # wake 2: held-out, same budget, base grammar depth 3 vs base + concepts depth 2
    for name, law in holdout.items():
        v, n = mesh(eng, law, half=0.7, res=48)
        res = {}
        for arm, moves, depth in (("base", list(PRIMS), 3), ("library", list(PRIMS) + concept_moves, 2)):
            r = beam(fitter, v, n, moves, BUDGET * 2, width=2, depth=depth)
            fv, _ = mesh(eng, r["law"], half=0.7, res=48); r["chamfer_m"] = chamfer(fv, v) if len(fv) else float("inf")
            res[arm] = r
        rec["holdout"][name] = res
        print("holdout", name, {a: (r["tree"], round(r["chamfer_m"] * 1000, 1), r["programs_tried"]) for a, r in res.items()}, flush=True)
    H = rec["holdout"].values()
    rec["summary"] = {"mean_chamfer_mm": {a: round(float(np.mean([h[a]["chamfer_m"] for h in H])) * 1000, 2) for a in ("base", "library")},
                      "library_better": sum(h["library"]["chamfer_m"] < h["base"]["chamfer_m"] for h in H), "of": len(H),
                      "compiles": fitter.compiles, "programs_fitted": sum(r["programs_tried"] for r in rec["train"].values()) + sum(h[a]["programs_tried"] for h in H for a in h)}
    keep = rec["summary"]["library_better"] > len(H) / 2
    rec["promoted"] = abstractions if keep else []
    (out / "library.json").write_text(json.dumps({"concepts": rec["promoted"], "why": rec["summary"]}, indent=1))
    (out / "report.json").write_text(json.dumps(rec, indent=1, default=str))
    print("summary", rec["summary"], "promoted", len(rec["promoted"]))
    eng.close()


if __name__ == "__main__":
    main()
