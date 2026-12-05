"""Standalone RENAT Module Protocol host (LCE-01 draft) — one batch session per process.

Deliberately self-contained (stdlib + numpy, no `genesis` imports) so it can run inside the
namespace sandbox with `python -I`, and so Renat Table V2 can run the exact same reference host
against the shared fixtures. It is NOT a scheduler, bus or editor: Table owns those.

    python -I modhost.py <session.json> <result.json>

session = {module_dir, entrypoint, declared: {in: [...], out: [...]}, supports: [...], ops: [...]}
Each op is one lifecycle call; results are recorded per op. The host enforces the manifest:
undeclared lifecycle calls and undeclared / non-finite outputs are errors, never silently passed.
"""
from __future__ import annotations

import importlib.util
import json
import math
import sys
import time

import numpy as np


ARRAY_FILE_MIN = 4096
_ARRAY_DIR = None
_COUNTER = [0]


def _to_jsonable(v):
    if isinstance(v, np.ndarray):
        if v.dtype.kind in "fc" and not np.all(np.isfinite(v)):
            raise ValueError("non-finite values in output")
        if _ARRAY_DIR and v.size >= ARRAY_FILE_MIN:  # handle transfer for large outputs
            _COUNTER[0] += 1
            name = f"out_{_COUNTER[0]}.npy"
            np.save(f"{_ARRAY_DIR}/{name}", v, allow_pickle=False)
            return {"$npy": name}
        return v.tolist()
    if isinstance(v, (np.floating, float)):
        if not math.isfinite(float(v)):
            raise ValueError("non-finite value in output")
        return float(v)
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, dict):
        return {str(k): _to_jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_to_jsonable(x) for x in v]
    return v


def _load(module_dir: str, entrypoint: str):
    mod_name, cls_name = entrypoint.split(":")
    path = f"{module_dir}/{mod_name}.py"
    spec = importlib.util.spec_from_file_location(f"renat_module_{mod_name}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return getattr(mod, cls_name)()


def _arr(v):
    if isinstance(v, dict) and set(v) == {"$npy"}:
        name = v["$npy"]
        if "/" in name or "\\" in name or ".." in name:
            raise ValueError("bad array handle")
        return np.load(f"{_ARRAY_DIR}/{name}", allow_pickle=False)
    return np.asarray(v, dtype=float)


def run_session(session: dict) -> dict:
    global _ARRAY_DIR
    _ARRAY_DIR = session.get("array_dir")
    out = {"results": [], "load_ms": None}
    t0 = time.perf_counter()
    try:
        inst = _load(session["module_dir"], session["entrypoint"])
    except Exception as e:  # report, never crash the host
        return {"results": [], "fatal": f"load failed: {type(e).__name__}: {e}"}
    out["load_ms"] = round((time.perf_counter() - t0) * 1000, 3)
    supports = set(session["supports"])
    declared_out = set(session["declared"]["out"])
    declared_in = set(session["declared"]["in"])
    for op in session["ops"]:
        name = op["op"]
        rec = {"op": name}
        t = time.perf_counter()
        try:
            if name not in supports:
                raise PermissionError(f"lifecycle '{name}' not declared in manifest")
            fn = getattr(inst, name, None)
            if fn is None:
                raise AttributeError(f"module does not implement declared '{name}'")
            if name == "init":
                val = fn(dict(op.get("params", {})), int(op.get("seed", 0)))
            elif name == "step":
                inputs = op.get("inputs", {})
                extra = set(inputs) - declared_in
                if extra:
                    raise ValueError(f"undeclared input ports {sorted(extra)}")
                arrays = {k: _arr(v) for k, v in inputs.items()}
                val = fn(arrays, int(op.get("n", 1)), float(op.get("rate_hz", 0) or 0))
                if not isinstance(val, dict):
                    raise TypeError("step must return {port: value}")
                bad = set(val) - declared_out
                if bad:
                    raise ValueError(f"undeclared output ports {sorted(bad)}")
            elif name == "restore":
                if "from_op" in op:  # state produced by an earlier snapshot op in this session
                    prev = out["results"][int(op["from_op"])]
                    if prev["op"] != "snapshot" or not prev.get("ok"):
                        raise ValueError("from_op must reference a successful snapshot")
                    val = fn(prev["value"])
                else:
                    val = fn(op["state"])
            elif name == "event":
                val = fn(op.get("event", {}))
            else:
                val = fn()
            rec["ok"] = True
            rec["value"] = _to_jsonable(val)
        except Exception as e:
            rec["ok"] = False
            rec["error"] = f"{type(e).__name__}: {e}"
        rec["ms"] = round((time.perf_counter() - t) * 1000, 3)
        out["results"].append(rec)
    return out


def main(argv: list[str]) -> int:
    session = json.load(open(argv[1], encoding="utf-8"))
    res = run_session(session)
    with open(argv[2], "w", encoding="utf-8") as f:
        json.dump(res, f, allow_nan=False)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
