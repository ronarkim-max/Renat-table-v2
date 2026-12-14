"""
A listening file for timbre inverse design (V2-IMPL-59): per target, the target, then each arm's answer as the Table
played it (search, full, fixed, random), each loudness-matched (RMS of its loudest 100 ms to −18 dBFS) with 0.4 s of
silence between, as one WAV; and the found programs beside it.
  python3 scripts/research/timbre_listen.py <report-dir> <targets-dir> <out-dir>
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np

SR = 48000
rep_dir, tdir, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
rep = json.loads((rep_dir / "report.json").read_text())
ARMS = ["search", "full", "fixed", "random"]


def level(x: np.ndarray) -> np.ndarray:
    w = int(0.1 * SR)
    r = max(np.sqrt(np.mean(x[i:i + w] ** 2)) for i in range(0, max(1, len(x) - w), w // 2))
    return x * (10 ** (-18 / 20) / max(r, 1e-9))


for name, t in rep["targets"].items():
    y = np.fromfile(tdir / f"{name}.f32", np.float32).astype(np.float64)
    parts = [level(y)]
    for a in ARMS:
        z = np.fromfile(rep_dir / name / "table" / f"{name}__{a}.f32", np.float32).astype(np.float64)
        parts += [np.zeros(int(0.4 * SR)), level(z)]
    x = np.clip(np.concatenate(parts), -1, 1)
    with wave.open(str(out / f"Timbre {name} - target then search full fixed random.wav"), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((x * 32767).astype("<i2").tobytes())
    (out / f"Timbre {name} - found program.dsp").write_text(t["arms"]["search"]["program"] + "\n")
print("ok", len(rep["targets"]))
