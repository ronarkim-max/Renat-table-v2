"""Standalone RENAT Module Protocol host (LCE-01 draft) — batch session or persistent serve mode.

Deliberately self-contained (stdlib + numpy, no `genesis` imports) so it can run inside the
namespace sandbox with `python -I`, and so Renat Table V2 can run the exact same reference host
against the shared fixtures. It is NOT a scheduler, bus or editor: Table owns those.

    python -I modhost.py <session.json> <result.json>      # batch: one session per process
    python -I modhost.py --serve                            # persistent: JSON lines on stdin/stdout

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
    """Load the entry class from the module SOURCE bytes (never a cached .pyc: the sealed hash covers
    the source only, so bytecode beside it must not be able to substitute other code)."""
    import types
    sys.dont_write_bytecode = True
    mod_name, cls_name = entrypoint.split(":")
    path = f"{module_dir}/{mod_name}.py"
    with open(path, "rb") as f:
        code = compile(f.read(), path, "exec", dont_inherit=True)
    mod = types.ModuleType(f"renat_module_{mod_name}")
    mod.__file__ = path
    sys.modules[mod.__name__] = mod
    exec(code, mod.__dict__)
    return getattr(mod, cls_name)()


def _input(v):
    """An input as the module sees it: a geometry.mesh stays {vertices, faces} (as arrays); anything else is a
    float array (or a handle to one)."""
    if isinstance(v, dict) and "vertices" in v and "faces" in v and "$npy" not in v:
        return {"vertices": np.asarray(v["vertices"], dtype=float), "faces": np.asarray(v["faces"], dtype=np.int64)}
    return _arr(v)


def _arr(v):
    if isinstance(v, dict) and set(v) == {"$npy"}:
        name = v["$npy"]
        if "/" in name or "\\" in name or ".." in name:
            raise ValueError("bad array handle")
        return np.load(f"{_ARRAY_DIR}/{name}", allow_pickle=False)
    return np.asarray(v, dtype=float)


class _Ctx:
    def __init__(self, session: dict):
        self.supports = set(session["supports"])
        self.declared_out = set(session["declared"]["out"])
        self.declared_in = set(session["declared"]["in"])
        self.results: list[dict] = []


def apply_op(inst, ctx: _Ctx, op: dict) -> dict:
    """Run one lifecycle op against a loaded instance. Never raises: errors are recorded."""
    name = op["op"]
    rec = {"op": name}
    t = time.perf_counter()
    try:
        if name not in ctx.supports:
            raise PermissionError(f"lifecycle '{name}' not declared in manifest")
        fn = getattr(inst, name, None)
        if fn is None:
            raise AttributeError(f"module does not implement declared '{name}'")
        if name == "init":
            val = fn(dict(op.get("params", {})), int(op.get("seed", 0)))
        elif name == "step":
            inputs = op.get("inputs", {})
            extra = set(inputs) - ctx.declared_in
            if extra:
                raise ValueError(f"undeclared input ports {sorted(extra)}")
            arrays = {k: _input(v) for k, v in inputs.items()}
            val = fn(arrays, int(op.get("n", 1)), float(op.get("rate_hz", 0) or 0))
            if not isinstance(val, dict):
                raise TypeError("step must return {port: value}")
            bad = set(val) - ctx.declared_out
            if bad:
                raise ValueError(f"undeclared output ports {sorted(bad)}")
        elif name == "restore":
            if "from_op" in op:  # state produced by an earlier snapshot op in this session
                prev = ctx.results[int(op["from_op"])]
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
    ctx.results.append(rec)
    return rec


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
    ctx = _Ctx(session)
    for op in session["ops"]:
        apply_op(inst, ctx, op)
    out["results"] = ctx.results
    return out


def serve(stdin, stdout) -> int:
    """Persistent session (01-draft.2): line 1 = session without "ops"; then one op per line.

    Each input line gets exactly one JSON reply line: {"loaded": ..} for the session line, then one op
    record per op. The same op semantics as run_session; a runtime (e.g. Renat Table) keeps the process
    alive across edits instead of paying interpreter + numpy start-up per batch.
    """
    global _ARRAY_DIR
    # module code may print: it gets stderr, the protocol keeps its own handle to the real stdout
    sys.stdout = sys.stderr
    line = stdin.readline()
    if not line:
        return 2
    session = json.loads(line)
    _ARRAY_DIR = session.get("array_dir")
    t0 = time.perf_counter()
    try:
        inst = _load(session["module_dir"], session["entrypoint"])
    except Exception as e:
        stdout.write(json.dumps({"fatal": f"load failed: {type(e).__name__}: {e}"}) + "\n")
        stdout.flush()
        return 1
    ctx = _Ctx(session)
    stdout.write(json.dumps({"loaded": True, "load_ms": round((time.perf_counter() - t0) * 1000, 3)}) + "\n")
    stdout.flush()
    for line in stdin:
        if not line.strip():
            continue
        try:
            op = json.loads(line)
            rec = apply_op(inst, ctx, op)
            stdout.write(json.dumps(rec, allow_nan=False) + "\n")
        except Exception as e:  # malformed line: report, keep serving
            stdout.write(json.dumps({"op": None, "ok": False, "error": f"{type(e).__name__}: {e}"}) + "\n")
        stdout.flush()
    return 0


def main(argv: list[str]) -> int:
    if len(argv) > 1 and argv[1] == "--serve":
        return serve(sys.stdin, sys.stdout)
    session = json.load(open(argv[1], encoding="utf-8"))
    res = run_session(session)
    with open(argv[2], "w", encoding="utf-8") as f:
        json.dump(res, f, allow_nan=False)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
