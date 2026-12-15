"""CLAP audio embeddings (laion/larger_clap_music) of every WAV in a folder; for each target, the cosine similarity of
each answer to it, and a few text probes. CPU. (V2-IMPL-67)"""
import json, sys, glob, os
import numpy as np, soundfile as sf, librosa, torch
# transformers returns a tensor or an output object, by version
T = lambda r: r if torch.is_tensor(r) else next(v for v in (getattr(r, 'audio_embeds', None), getattr(r, 'text_embeds', None), getattr(r, 'pooler_output', None)) if v is not None)
from transformers import ClapModel, ClapProcessor
torch.set_num_threads(4)
m = ClapModel.from_pretrained("laion/larger_clap_music").eval(); p = ClapProcessor.from_pretrained("laion/larger_clap_music")
files = sorted(glob.glob(os.path.join(sys.argv[1], "*.wav")))
emb = {}
for f in files:
    x, sr = sf.read(f); x = librosa.resample(x.astype(np.float32), orig_sr=sr, target_sr=48000)
    with torch.no_grad():
        e = T(m.get_audio_features(**p(audio=[x], sampling_rate=48000, return_tensors="pt")))[0].numpy()
    emb[os.path.basename(f)[:-4]] = e / np.linalg.norm(e)
probes = ["a bright metallic bell-like tone", "a warm soft tone", "a harsh buzzing distorted tone", "a noisy breathy sound", "a plucked string", "an electronic synthesizer tone"]
with torch.no_grad():
    te = T(m.get_text_features(**p(text=probes, return_tensors="pt", padding=True))).numpy()
te = te / np.linalg.norm(te, axis=1, keepdims=True)
out = {"model": "laion/larger_clap_music", "similarity": {}, "probes": {}}
for k, e in emb.items():
    out["probes"][k] = {q: float(e @ te[i]) for i, q in enumerate(probes)}
    t, arm = k.split("__")
    if arm != "target": out["similarity"].setdefault(t, {})[arm] = float(e @ emb[t + "__target"])
json.dump(out, open(sys.argv[2], "w"), indent=1)
print("ok", len(emb))
