"""Score timbre answers against their targets from CLAP embeddings (V2-IMPL-69).

Table computes no CLAP embedding of its own any more: the embeddings come from the one pinned copy of
laion/larger_clap_music (Apache-2.0, revision a0b4534a14f58e20944452dff00a22a06ce629d1) that the AI team keeps and
verifies (REVISION.json, sha256), produced by their embedder in its format
  {"audio": {path: [512 floats, L2-normalised]}, "text": {...}, "sim": {path: {text: cosine}}}.
This script only reads that format, so Table needs no model files, no network and no AI-team code. Measured: the
shared embedder and Table's former separate copy agree to 1.3e-7 on all 32 answer/target pairs and 240 text probes.

  python clap-score.py <embeddings.json> <out.json>      # WAV names: <target>__<arm>.wav, arm 'target' is the reference
"""
import json, os, sys
import numpy as np

src = json.load(open(sys.argv[1]))
emb = {os.path.basename(p.replace("\\", "/"))[:-4]: np.asarray(v, np.float64) for p, v in src["audio"].items()}
out = {"embeddings": os.path.basename(sys.argv[1]), "similarity": {}, "probes": {}}
for k, e in emb.items():
    p = next((v for q, v in src.get("sim", {}).items() if os.path.basename(q.replace("\\", "/"))[:-4] == k), None)
    if p: out["probes"][k] = p
    t, arm = k.split("__")
    if arm != "target" and t + "__target" in emb: out["similarity"].setdefault(t, {})[arm] = float(e @ emb[t + "__target"])
json.dump(out, open(sys.argv[2], "w"), indent=1)
print("ok", len(emb))
