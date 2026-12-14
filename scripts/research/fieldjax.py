"""
The Table's field language in JAX (V2-IMPL-53): every law written in it — a shape, a surface colour, a light, a
deformation, a force — compiled by the Rust engine's `field_jax` into a differentiable function whose parameters are
the law's own number literals; a fit writes them back as the law's text (`source_with`). One language, three
backends (CPU tape, WGSL, JAX); no second law system.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "rust/target/release/renat-engine"


class Engine:
    def __init__(self) -> None:
        self.p = subprocess.Popen([str(ENGINE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.n = 0

    def req(self, **kw) -> dict:
        self.n += 1
        self.p.stdin.write(json.dumps({"id": self.n, **kw}) + "\n"); self.p.stdin.flush()
        r = json.loads(self.p.stdout.readline())
        if not r.get("ok", True) and "error" in r:
            raise ValueError(r["error"])
        return r

    def close(self) -> None:
        self.p.stdin.close(); self.p.wait()


class Law:
    """A law of the field language as a JAX function f(p, n=0, t=0, s=0, k=literals)."""
    _prelude: dict | None = None

    def __init__(self, eng: Engine, src: str, ty: str = "f", motion: bool = False) -> None:
        self.eng, self.src, self.ty, self.motion = eng, src, ty, motion
        r = eng.req(cmd="field_jax", src=src, type=ty, motion=motion, name="law")
        if Law._prelude is None:
            Law._prelude = {}
            exec(r["prelude"], Law._prelude)
        ns = dict(Law._prelude)
        exec(r["py"], ns)
        self.fn = ns["law"]
        self.k0 = np.array(r["literals"], np.float32)

    def __call__(self, p, k=None, n=None, t=0.0, s=None):
        import jax.numpy as jnp
        p = jnp.asarray(p, jnp.float32)
        n = jnp.zeros_like(p) if n is None else n
        s = jnp.zeros(p.shape[:-1] + (4,), jnp.float32) if s is None else s
        return self.fn(p, n, t, s, p, jnp.zeros_like(p), self.k0 if k is None else k)

    def source_with(self, k) -> str:
        return self.eng.req(cmd="field_jax", src=self.src, type=self.ty, motion=self.motion, values=[float(x) for x in k])["src"]
