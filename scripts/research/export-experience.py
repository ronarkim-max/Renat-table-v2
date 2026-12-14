"""
The Table's inverse-design runs as experience records for RENAT AI (V2-IMPL-48, corrected V2-IMPL-52): the same
record shape as RENAT AI's experience registry (genesis/experience.py: id, kind, origin, task, family, split, rights,
verification), without `hash`/`prev` — the registry chains them when it appends. Self-generated data only.

What each record says, and what it does not:
  payload.input    — what a learner may condition on: the target's name, what the world observation gave (strikes
                     and, in v3, slides) and at what resolution, the structure tried, the method and its budget.
  payload.outcome  — what happened: the Table's score of the played program, the target's peaks it kept, wall time.
  Nothing chosen from the outcomes of other records is in a record (the old `structure_kept` was the best score among
  all arms of a target — an answer, not an input). The choice is a separate `evidence` record per target, marked as
  derived from outcomes.
Arm names were overloaded and are spelled out: in v2, C0..C2 / R0..R2 / Z0..Z2 are CMA-ES / random search / Adam
from a uniform start with seeds 0..2 (all on the strikes-only structure); in v3, S0..S2 are structures 0..2 fitted by
Adam (no seed: deterministic) and C2 is CMA-ES (seed 1) on structure 2.
Independence: all targets are one physics scene (the same strike times and slides) with six material pairs; v2 and v3
fit the same six sounds. `scene` says so; split holds out two material pairs, not two scenes.
  python3 scripts/research/export-experience.py <evidence-dir> > experience.jsonl
"""
import json
import sys
from pathlib import Path

ev = Path(sys.argv[1])
HOLDOUT = {"glass-glass", "cardboard-wood"}
STRUCT = {0: "strikes -> modes", 1: "strikes + slides*noise -> modes", 2: "strikes + slides*noise -> modes + slides*noise -> band"}
RIGHTS = {"license": "self-generated", "consent": "table-generated", "uses": ["reference", "analysis", "train"],
          "derived_from": ["ThreeDWorld PyImpact material modes and scrape spectra (BSD-2-Clause, MIT 2020) - rung by the Table's foley",
                           "Faust libraries pm.modeFilter / fi.resonbp (compiled programs; Faust library terms)",
                           "faustax 343be21 (MIT / Apache-2.0) and Faust master-dev e141f80f2 NNX backend for fitting"]}
OBS = {"physics_hz": 60, "time_resolution_s": round(1 / 60, 5), "strike_time": "start of its physics step (before V2-IMPL-50 sub-step time)",
       "merging": "one contact per pair, kind and step (the fastest)", "scene": "strike-target: one glass/metal/... ball dropped on a plate; same physics for every material pair"}


def arm_meaning(ver: str, arm: str) -> tuple[int, str, int | None]:
    """(structure, method, seed)"""
    if ver == "v2":
        if arm in ("P",): return 0, "spectral peaks only (no fitting)", None
        if arm == "G": return 0, "adam, all parameters, from peaks", None
        if arm == "H1": return 0, "adam, frequencies held at peaks", None
        if arm == "H": return 0, "adam, frequencies held, then joint fine-tune", None
        if arm == "N": return 0, "nelder-mead from peaks", None
        m = {"Z": "adam, all parameters, uniform random start", "R": "random search", "C": "cma-es from peaks"}[arm[0]]
        return 0, m, int(arm[1:])
    if arm == "C2": return 2, "cma-es from peaks", 1
    return int(arm[1]), "adam, frequencies held at peaks", None


out = []
for ver in ("v2", "v3"):
    rep = json.loads((ev / f"report-{ver}.json").read_text())
    for tname, rec in rep["targets"].items():
        best = None
        for arm, d in rec["arms"].items():
            structure, method, seed = arm_meaning(ver, arm)
            observed = {"strikes": rec["strikes"] if isinstance(rec["strikes"], int) else len(rec["strikes"]),
                        "slide_segments": rec.get("slide_segments", 0 if ver == "v2" else None),
                        "slides_in_observation": ver == "v3",
                        **({"note": "v2 targets' observation lacked the slides (a bug in strike-target.ts asked for strikes only); the sound has them"} if ver == "v2" else {})}
            out.append({
                "id": f"table-invdesign-{ver}-{tname}-{arm}",
                "kind": "run", "origin": "simulation",
                "task": "inverse-design: a Table world's contact sound as an editable Faust instrument",
                "family": "table.invdesign.modal", "split": "holdout" if tname in HOLDOUT else "train",
                "rights": RIGHTS,
                "verification": {"status": "passed", "by": "the fitted program played by the Table (libfaust wasm) and scored there",
                                 "score": "multi-resolution log-magnitude STFT L1 against the target (lower is closer; not a quality judgement)"},
                "payload": {
                    "input": {"target": tname, "scene": "strike-target#1", "observation": {**OBS, **observed}, "modes": rep.get("modes"),
                              "structure": structure, "structure_text": STRUCT[structure], "method": method, "seed": seed, "budget_steps_or_evals": d.get("evals")},
                    "outcome": {"table_score": d["table"], "peaks_kept": d["kept"], "peaks_of": 16, "wall_s": d.get("s")},
                },
                "source": f"Renat-table-v2 evidence/invdesign-2026-12-14/report-{ver}.json arm {arm}",
            })
            if ver == "v3" and arm.startswith("S") and (best is None or d["table"] < best[1]):
                best = (int(arm[1]), d["table"])
        if ver == "v3" and best:
            out.append({
                "id": f"table-invdesign-v3-{tname}-selection", "kind": "evidence", "origin": "simulation",
                "task": "structure selection over observed causes", "family": "table.invdesign.modal",
                "split": "holdout" if tname in HOLDOUT else "train", "rights": RIGHTS,
                "verification": {"status": "passed", "by": "lowest Table score among the Adam-fitted structures of this target",
                                 "derived_from_outcomes": True},
                "payload": {"target": tname, "selected_structure": best[0], "selected_score": best[1],
                            "note": "derived from the outcomes of this target's S0..S2 runs: an answer, not an input"},
                "source": "Renat-table-v2 evidence/invdesign-2026-12-14/report-v3.json",
            })
# v4: eight independent scenes (holdout fixed by index before looking at results: s6, s7)
V4_HOLDOUT = {"s6", "s7"}
scenes = {}
sf = ev / "scenes-v4.txt"
if sf.exists():
    for line in sf.read_text().split("\n"):
        if line.strip():
            i, pl, ba, h, r, vx = line.split()
            scenes[i] = {"plate": pl, "ball": ba, "drop_height_m": float(h), "ball_radius_m": float(r), "sideways_speed": float(vx)}
v4 = ev / "report-v4.json"
if v4.exists():
    rep = json.loads(v4.read_text())
    for tname, rec in rep["targets"].items():
        for arm, d in rec["arms"].items():
            S = d["structure"]; cma = arm.startswith("C"); seed = int(arm.split("s")[-1]) if cma else None
            out.append({"id": f"table-invdesign-v4-{tname}-{arm}", "kind": "run", "origin": "simulation",
                "task": "inverse-design: a Table world's contact sound as an editable Faust instrument", "family": "table.invdesign.modal",
                "split": "holdout" if tname in V4_HOLDOUT else "train", "rights": RIGHTS,
                "verification": {"status": "passed", "by": "the fitted program played by the Table (libfaust wasm) and scored there", "score": "multi-resolution log-magnitude STFT L1 (lower is closer; not a quality judgement)"},
                "payload": {"input": {"target": tname, "scene": f"strike-target#{tname}", "scene_params": scenes.get(tname),
                                      "observation": {"physics_hz": 240, "time_resolution_s": round(1 / 240, 5), "strike_time": "time of impact inside the step (V2-IMPL-50)", "merging": OBS["merging"],
                                                      "strikes": rec["strikes"], "slide_segments": rec["slide_segments"], "slides_in_observation": True},
                                      "modes": rep["modes"], "structure": S, "structure_text": STRUCT[S], "method": "cma-es from peaks" if cma else "adam, frequencies held at peaks", "seed": seed,
                                      "budget": "equal wall time per structure (CMA-ES: Adam's fit time + Adam's extra gradient JIT share)", "budget_steps_or_evals": d["evals"]},
                            "outcome": {"table_score": d["table"], "peaks_kept": d["kept"], "peaks_of": 16, "wall_s": d["wall_s"]}},
                "source": f"Renat-table-v2 evidence/invdesign-2026-12-14/report-v4.json arm {arm}"})
# shape discovery: the observation is the target's mesh (points and normals); the input a learner may use is the
# target's name and its observed surface size; the outcome is the chosen program and its chamfer. Holdout: the last two.
sh = ev.parent / "discovery-2026-12-14" / "shape.json"
if sh.exists():
    rep = json.loads(sh.read_text()); names = list(rep["targets"])
    for tname, rec in rep["targets"].items():
        for arm in ("G", "C"):
            d = rec[arm]
            out.append({"id": f"table-shape-discovery-{tname}-{arm}", "kind": "run", "origin": "simulation",
                "task": "shape discovery: a field-language program for a surface the Table polygonized", "family": "table.discovery.shape",
                "split": "holdout" if tname in names[-2:] else "train",
                "rights": {**RIGHTS, "derived_from": ["Table's own field language and polygonizer; no third-party data"]},
                "verification": {"status": "passed", "by": "the found law polygonized by the Table and compared to the target surface", "score": "symmetric chamfer distance, m"},
                "payload": {"input": {"target": tname, "observation": {"kind": "mesh points and normals", "surface_points": rec["surface_points"], "polygonizer_res": 48},
                                      "program_space": "4 primitives, single or pairs by union/intersection/subtraction (52 programs)", "method": "adam per program" if arm == "G" else "cma-es per program, equal wall time",
                                      "selection": "fit + 2e-6 per literal"},
                            "outcome": {"structure": d["structure"], "law": d["law"], "fit_loss": d["loss"], "chamfer_m": d["chamfer_m"]},
                            "label_only": {"target_law": rec["target_law"], "note": "the hidden law that made the target: an answer, never an input"}},
                "source": "Renat-table-v2 evidence/discovery-2026-12-14/shape.json"})
for r in out:
    print(json.dumps(r, ensure_ascii=False, sort_keys=True))
