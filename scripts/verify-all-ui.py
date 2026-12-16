"""Run every real-browser workspace check (scripts/verify-*-ui.py) and summarise.

    python scripts/verify-all-ui.py [--chrome PATH]      (needs python playwright and Chrome; ~3 min)

Each check starts its own host on a temporary work and leaves nothing behind. Exit code 0 only if all pass.
Builds the UI first (npm run build:ui), so it checks the current source.
"""
import json, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
extra = sys.argv[1:]
subprocess.run(["npm", "run", "-s", "build:ui"], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
results, ok = [], True
skipped = []
for f in sorted(x for x in (ROOT / "scripts").glob("verify-*-ui.py") if x.name != Path(__file__).name):
    # a check that needs a prepared work (its usage line names <work-dir>) is run on its own, with that work
    if "<work-dir>" in f.read_text(encoding="utf-8")[:1500]:
        skipped.append(f.name); print("SKIP " + f.name + "  (needs a prepared work; run it on its own)", flush=True); continue
    t = time.time()
    p = subprocess.run([sys.executable, str(f), *extra], cwd=ROOT, capture_output=True, text=True, timeout=400)
    out = p.stdout.strip()
    try:
        d = json.loads(out[out.index("{"):]) if "{" in out else {}
    except ValueError:
        d = {}
    passed = p.returncode == 0 and (d.get("passed") is True or d.get("ok") is True)   # older checks say "passed", newer "ok"
    steps = d.get("steps") if isinstance(d.get("steps"), list) else []
    failed = [s.get("step") for s in steps if isinstance(s, dict) and not s.get("passed")]
    results.append({"check": f.name, "passed": passed, "seconds": round(time.time() - t, 1), **({"failed": failed} if failed else {}), **({"stderr": p.stderr[-400:]} if not passed else {})})
    ok = ok and passed
    print(("PASS " if passed else "FAIL ") + f.name + (f"  {failed}" if failed else ""), flush=True)
# the product worklet against Node, sample by sample, on a work with a 1-sample feedback loop (trial 6)
import tempfile
wd = Path(tempfile.mkdtemp(prefix="renat-verify-worklet-")) / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/pluck-piece.ts"), str(wd)], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
t = time.time()
p = subprocess.run([sys.executable, str(ROOT / "scripts/verify_worklet.py"), str(wd), *extra], cwd=ROOT, capture_output=True, text=True, timeout=400)
out = p.stdout.strip()
try: d = json.loads(out[out.index("{"):]) if "{" in out else {}
except ValueError: d = {}
passed = p.returncode == 0 and d.get("passed") is True
results.append({"check": "verify_worklet.py (pluck work)", "passed": passed, "seconds": round(time.time() - t, 1)})
ok = ok and passed
print(("PASS " if passed else "FAIL ") + "verify_worklet.py (pluck work)", flush=True)
print(json.dumps({"passed": ok, "checks": len(results), "failed": [r["check"] for r in results if not r["passed"]], "skipped_need_a_work": skipped}, ensure_ascii=False))
sys.exit(0 if ok else 1)
