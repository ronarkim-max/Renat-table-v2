"""
The Table's inverse-design runs as experience records for RENAT AI (V2-IMPL-48): the same record shape as RENAT AI's
experience registry (genesis/experience.py: id, kind, origin, task, family, split, rights, verification), without
`hash`/`prev` — the registry chains them when it appends. Self-generated data only (Table-made targets, the Table's
own scores); nothing of RENAT AI's private material.

Each record is one decision with its outcome: what was observed (strikes, slides), which structure was tried, how it
was fitted (method, budget, wall time), what the Table scored when it played the result, how many of the target's
peaks it kept — so a learner can learn which structure and which method to try next, not only the parameters.
  python3 scripts/research/export-experience.py <evidence-dir> > experience.jsonl
"""
import json
import sys
from pathlib import Path

ev = Path(sys.argv[1])
HOLDOUT = {"glass-glass", "cardboard-wood"}  # kept apart: a learner must not see these during training
METHOD = {"P": "peaks only", "G": "adam, all parameters, from peaks", "H1": "adam, frequencies held at peaks",
          "H": "adam, frequencies held, then joint fine-tune", "N": "nelder-mead from peaks", "S0": "adam, frequencies held",
          "S1": "adam, frequencies held", "S2": "adam, frequencies held", "C2": "cma-es from peaks"}
STRUCT = {"S0": "strikes -> modes", "S1": "strikes + slides*noise -> modes", "S2": "strikes + slides*noise -> modes + slides*noise -> band"}
out = []
for ver in ("v2", "v3"):
    rep = json.loads((ev / f"report-{ver}.json").read_text())
    for tname, rec in rep["targets"].items():
        for arm, d in rec["arms"].items():
            base = arm.rstrip("0123456789")
            if arm[0] in "ZRC" and ver == "v2":
                method = {"Z": "adam, all parameters, uniform start", "R": "random search", "C": "cma-es from peaks"}[arm[0]]
            else:
                method = METHOD.get(arm, METHOD.get(base, arm))
            out.append({
                "id": f"table-invdesign-{ver}-{tname}-{arm}",
                "kind": "run", "origin": "simulation", "task": "inverse-design: a Table world's contact sound as an editable Faust instrument",
                "family": "table.invdesign.modal", "split": "holdout" if tname in HOLDOUT else "train",
                "rights": {"license": "self-generated", "consent": "table-generated", "uses": ["reference", "analysis", "train"]},
                "verification": {"status": "passed", "by": "the Table played the fitted program (libfaust wasm) and scored it", "score": "mrstft log L1, lower is better"},
                "payload": {
                    "target": tname, "observed": {"strikes": rec.get("strikes"), "slide_segments": rec.get("slide_segments")},
                    "structure": STRUCT.get(arm[:2], "strikes -> modes"), "modes": rep.get("modes"), "method": method,
                    "budget": d.get("evals"), "wall_s": d.get("s"), "table_score": d["table"], "peaks_kept": d["kept"],
                    "structure_kept": rec.get("structure_kept"), "seed": arm[-1] if arm[-1].isdigit() else None,
                },
                "source": f"Renat-table-v2 evidence/invdesign-2026-12-14/report-{ver}.json",
            })
for r in out:
    print(json.dumps(r, ensure_ascii=False, sort_keys=True))
