"""LCE-01 shared conformance tooling (draft 01-draft.1) — ONE implementation for both projects.

Used unchanged by RENAT AI (genesis.modules imports this file) and intended for Renat Table V2.
Dependencies: Python 3.10+, numpy, jsonschema. No RENAT AI internals.

Covers: canonical JSON + module hash rule, manifest validation, sealed-file verification, parameter
contract, batch session protocol with .npy handle transfer, fixture property checks and output digests.
Isolation is NOT provided here: callers pass an `execute` function. The default runs the reference host
as a plain subprocess and reports isolation="none"; fixtures with requires_isolation then fail by design.

CLI:  python lce_conformance.py [module_or_fixtures_dir ...] [--out report.json]
"""
from __future__ import annotations

import copy
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

LCE_VERSION = "01-draft.1"
HERE = Path(__file__).resolve().parent
SCHEMA_PATH = HERE.parent / "module.schema.json"
HOST = HERE / "modhost.py"
ARRAY_FILE_MIN = 4096  # arrays with >= this many elements travel as .npy handles


class LCEError(ValueError):
    """Contract violation (manifest, hash, parameter, handle)."""


# ---------------------------------------------------------------- canonical encoding and hashes
def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def sha256_obj(obj) -> str:
    return hashlib.sha256(canonical(obj).encode("utf-8")).hexdigest()


def sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest_hash(man: dict) -> str:
    """module.hash = sha256(canonical(manifest without module.hash and evidence))."""
    m = copy.deepcopy(man)
    m["module"].pop("hash", None)
    m.pop("evidence", None)
    return sha256_obj(m)


# ---------------------------------------------------------------- manifest
_VALIDATOR = None


def _validator():
    global _VALIDATOR
    if _VALIDATOR is None:  # compiled once per process (measured ~17 ms per call otherwise)
        import jsonschema
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        cls = jsonschema.validators.validator_for(schema)
        cls.check_schema(schema)
        _VALIDATOR = cls(schema)
    return _VALIDATOR


def validate_manifest(man: dict) -> None:
    import jsonschema
    try:
        _validator().validate(man)
    except jsonschema.ValidationError as e:
        raise LCEError(f"module manifest: {e.message} at {list(e.absolute_path)}") from e
    ids = [p["id"] + ":" + p["direction"] for p in man["ports"]]
    if len(ids) != len(set(ids)):
        raise LCEError("duplicate port id/direction")
    pids = [p["id"] for p in man["parameters"]]
    if len(pids) != len(set(pids)):
        raise LCEError("duplicate parameter id")
    for p in man["parameters"]:
        rng = p.get("range")
        if rng and p["type"] in ("number", "integer"):
            lo, hi = rng
            if (lo is not None and p["default"] < lo) or (hi is not None and p["default"] > hi):
                raise LCEError(f"parameter {p['id']} default outside range")
    if man["permissions"]["network"] and man["rights"]["trust"] != "first-party":
        raise LCEError("network permission for non-first-party modules needs a separate human approval record")


def seal(module_dir) -> dict:
    """Author-side: recompute source file hashes and module.hash in place."""
    d = Path(module_dir)
    man = json.loads((d / "module.json").read_text(encoding="utf-8"))
    for f in man["source"]["files"]:
        f["sha256"] = sha256_file(d / f["path"])
    man["module"]["hash"] = "0" * 64
    man["module"]["hash"] = manifest_hash(man)
    validate_manifest(man)
    (d / "module.json").write_text(json.dumps(man, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    return man


def load(module_dir) -> dict:
    """Load and verify: schema, every source file hash, module.hash. Raises LCEError on mismatch."""
    d = Path(module_dir)
    man = json.loads((d / "module.json").read_text(encoding="utf-8"))
    validate_manifest(man)
    for f in man["source"]["files"]:
        p = (d / f["path"]).resolve()
        if d.resolve() not in p.parents:
            raise LCEError(f"source path escapes module dir: {f['path']}")
        if sha256_file(p) != f["sha256"]:
            raise LCEError(f"source file hash mismatch: {f['path']}")
    if manifest_hash(man) != man["module"]["hash"]:
        raise LCEError("module.hash mismatch (manifest changed after sealing)")
    return man


def ports(man: dict, direction: str) -> list[dict]:
    return [p for p in man["ports"] if p["direction"] == direction]


def resolve_params(man: dict, given: dict) -> dict:
    out = {}
    known = {p["id"]: p for p in man["parameters"]}
    extra = set(given) - set(known)
    if extra:
        raise LCEError(f"unknown parameters {sorted(extra)}")
    for pid, p in known.items():
        v = given.get(pid, p["default"])
        if p["type"] == "integer" and (not isinstance(v, int) or isinstance(v, bool)):
            raise LCEError(f"parameter {pid} must be integer")
        if p["type"] == "number" and (not isinstance(v, (int, float)) or isinstance(v, bool)):
            raise LCEError(f"parameter {pid} must be number")
        if p["type"] in ("number", "integer") and p.get("range"):
            lo, hi = p["range"]
            if (lo is not None and v < lo) or (hi is not None and v > hi):
                raise LCEError(f"parameter {pid}={v} outside {p['range']}")
        if p["type"] == "enum" and v not in p.get("choices", []):
            raise LCEError(f"parameter {pid} not in choices")
        out[pid] = v
    return out


def step_ops(man: dict, params: dict, seed: int, inputs: dict, n: int, rate_hz: float) -> list[dict]:
    return [{"op": "init", "params": resolve_params(man, params), "seed": seed},
            {"op": "step", "inputs": inputs, "n": n, "rate_hz": rate_hz}]


# ---------------------------------------------------------------- batch session
def _externalize(op: dict, wd: Path, i: int) -> dict:
    if op.get("op") != "step" or not op.get("inputs"):
        return op
    op = dict(op, inputs=dict(op["inputs"]))
    for k, v in op["inputs"].items():
        arr = np.asarray(v, dtype=float)
        if arr.size >= ARRAY_FILE_MIN:
            name = f"in_{i}_{k}.npy"
            np.save(wd / name, arr, allow_pickle=False)
            op["inputs"][k] = {"$npy": name}
    return op


def _internalize(obj, wd: Path):
    if isinstance(obj, dict):
        if set(obj) == {"$npy"}:
            name = obj["$npy"]
            if "/" in name or "\\" in name or ".." in name:
                raise LCEError("bad array handle")
            return np.load(wd / name, allow_pickle=False)
        return {k: _internalize(v, wd) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_internalize(v, wd) for v in obj]
    return obj


def execute_unisolated(argv: list[str], wd: Path, module_dir: Path, man: dict) -> dict:
    """Reference executor without OS isolation. Callers with a sandbox pass their own executor."""
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=man["resources"]["wall_s"])
        return {"status": "ok" if p.returncode == 0 else "error", "stderr": p.stderr[-4000:], "isolation": "none"}
    except subprocess.TimeoutExpired:
        return {"status": "timeout", "stderr": "", "isolation": "none"}


def run_session(module_dir, ops: list[dict], execute=None) -> dict:
    """Run lifecycle ops in a fresh reference-host process; returns per-op results and timings."""
    d = Path(module_dir).resolve()
    man = load(d)
    wd = Path(tempfile.mkdtemp(prefix="lce-mod-"))
    session = {"module_dir": str(d), "entrypoint": man["source"]["entrypoint"],
               "declared": {"in": [p["id"] for p in ports(man, "in")], "out": [p["id"] for p in ports(man, "out")]},
               "supports": man["lifecycle"]["supports"], "array_dir": str(wd),
               "ops": [_externalize(op, wd, i) for i, op in enumerate(ops)]}
    (wd / "session.json").write_text(json.dumps(session, allow_nan=False), encoding="utf-8")
    argv = [sys.executable, "-I", str(HOST), str(wd / "session.json"), str(wd / "result.json")]
    t0 = time.perf_counter()
    try:
        r = (execute or execute_unisolated)(argv, wd, d, man)
        out = {"module": man["module"], "isolation": r.get("isolation", "none"), "host_status": r["status"],
               "wall_ms": round((time.perf_counter() - t0) * 1000, 1)}
        rp = wd / "result.json"
        if rp.exists():
            out.update(_internalize(json.loads(rp.read_text(encoding="utf-8")), wd))
        else:
            out["fatal"] = f"host produced no result ({r['status']}): {r.get('stderr', '')[-800:]}"
        return out
    finally:
        shutil.rmtree(wd, ignore_errors=True)


# ---------------------------------------------------------------- checks, digests, conformance
def _close(a, b, atol: float) -> bool:
    if isinstance(b, dict):
        return isinstance(a, dict) and set(a) == set(b) and all(_close(a[k], b[k], atol) for k in b)
    try:
        return bool(np.allclose(np.asarray(a, dtype=float), np.asarray(b, dtype=float), atol=atol, rtol=0))
    except (ValueError, TypeError):
        return a == b


def _summary(value) -> str:
    """Short observed-value summary for failure messages (so an author can tell a wrong test from wrong code)."""
    if isinstance(value, dict):
        return "{" + ", ".join(f"{k}: {_summary(v)}" for k, v in list(value.items())[:4]) + "}"
    try:
        arr = np.asarray(value, dtype=float).ravel()
    except (TypeError, ValueError):
        return repr(value)[:80]
    head = ", ".join(f"{x:.6g}" for x in arr[:4])
    return f"[{head}{', ...' if arr.size > 4 else ''}] (n={arr.size}, last={arr[-1]:.6g})" if arr.size else "[]"


def check(name: str, value, spec: list) -> list[str]:
    fails = []
    for chk in spec:
        kind = chk["check"]
        if kind == "mesh_counts":
            v, f = len(value["vertices"]), len(value["faces"])
            if (v, f) != (chk["vertices"], chk["faces"]):
                fails.append(f"{name}: mesh counts {v},{f} != {chk['vertices']},{chk['faces']}")
        elif kind == "mesh_indices_valid":
            fa = np.asarray(value["faces"])
            if fa.size and (fa.min() < 0 or fa.max() >= len(value["vertices"])):
                fails.append(f"{name}: face index out of range")
        elif kind == "approx":
            if not _close(value, chk["value"], chk["atol"]):
                fails.append(f"{name}: observed {_summary(value)} but expected {chk['value']} (atol {chk['atol']})")
        elif kind == "final_approx":
            last = float(np.asarray(value, dtype=float).ravel()[-1])
            if abs(last - chk["value"]) > chk["atol"]:
                fails.append(f"{name}: final {last} !~ {chk['value']} (atol {chk['atol']})")
        elif kind == "bounds":
            arr = np.asarray(value, dtype=float)
            if arr.min() < chk["min"] or arr.max() > chk["max"]:
                fails.append(f"{name}: observed {_summary(value)} outside [{chk['min']}, {chk['max']}]")
        elif kind == "finite":
            if not np.all(np.isfinite(np.asarray(value, dtype=float))):
                fails.append(f"{name}: non-finite")
        elif kind == "shape":
            if list(np.asarray(value).shape) != chk["shape"]:
                fails.append(f"{name}: shape {list(np.asarray(value).shape)} != {chk['shape']}")
        else:
            fails.append(f"unknown check {kind}")
    return fails


def output_digest(value) -> str:
    """Digest after 1e-9 quantization (draft rule; final rule pending joint numeric comparison)."""
    def q(v):
        if isinstance(v, dict):
            return {k: q(v[k]) for k in sorted(v)}
        return np.round(np.asarray(v, dtype=float), 9).tolist()
    return sha256_obj(q(value))


def conformance(module_dir, execute=None, host_label: str = "lce.modhost/reference") -> dict:
    d = Path(module_dir)
    fx = json.loads((d / "fixture.json").read_text(encoding="utf-8"))
    report = {"lce": LCE_VERSION, "fixture": fx["id"], "cases": [], "host": host_label, "passed": True}
    try:
        man = load(d)
    except LCEError as e:
        ok = fx.get("expect_load_error") is not None and fx["expect_load_error"] in str(e)
        report.update(passed=ok, load_error=str(e))
        return report
    report["module"] = man["module"]
    for case in fx["cases"]:
        try:
            ops = case["ops"] if "ops" in case else step_ops(man, case.get("params", {}), case.get("seed", 0),
                                                              case.get("inputs", {}), case.get("n", 1), case.get("rate_hz", 0))
            res = run_session(d, ops, execute)
        except LCEError as e:
            res = {"fatal": str(e), "results": []}
        fails = []
        if fx.get("requires_isolation") and res.get("isolation") in (None, "none"):
            fails.append("fixture requires OS isolation; host ran with isolation=none")
        if res.get("fatal"):
            fails.append(res["fatal"])
        results = res.get("results", [])
        expect_err = case.get("expect_error")
        digest = None
        if expect_err:
            if not any((not r["ok"]) and expect_err in r.get("error", "") for r in results):
                fails.append(f"expected error containing {expect_err!r}")
        else:
            fails += [f"{r['op']}: {r['error']}" for r in results if not r["ok"]]
            if not fails:
                steps = [r["value"] for r in results if r["op"] == "step"]
                last = steps[-1] if steps else {}
                for port, spec in case.get("expect", {}).items():
                    if port == "@resume_equals_uninterrupted":
                        a = np.asarray(steps[spec["a"]][spec["port"]])
                        b = np.concatenate([np.asarray(steps[i][spec["port"]]) for i in spec["b"]])
                        if not np.allclose(a, b, atol=spec["atol"], rtol=0):
                            fails.append("snapshot/restore resume differs from uninterrupted run")
                    elif port not in last:
                        fails.append(f"missing output {port}")
                    else:
                        fails += check(port, last[port], spec)
                digest = {p: output_digest(v) for p, v in last.items()}
        report["cases"].append({"id": case["id"], "ok": not fails, "fails": fails, "isolation": res.get("isolation"),
                                "wall_ms": res.get("wall_ms"), "op_ms": [r.get("ms") for r in results], "digest": digest})
        report["passed"] &= not fails
    return report


def _main(argv: list[str]) -> int:
    out = None
    if "--out" in argv:
        i = argv.index("--out")
        out = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    targets = [Path(a) for a in argv] or [HERE.parent / "fixtures"]
    dirs = []
    for t in targets:
        dirs += [t] if (t / "fixture.json").exists() else sorted(x for x in t.iterdir() if (x / "fixture.json").exists())
    reps = [conformance(d) for d in dirs]
    if out:
        Path(out).write_text(json.dumps(reps, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"lce": LCE_VERSION, "passed": all(r["passed"] for r in reps),
                      "fixtures": {r["fixture"]: r["passed"] for r in reps},
                      "isolation": sorted({c["isolation"] or "none" for r in reps for c in r["cases"]})}))
    return 0


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
