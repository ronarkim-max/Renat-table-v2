import os, json, torch
M = r"D:\renat-models\clap-music"
sd = torch.load(os.path.join(M, "pytorch_model.bin"), map_location="cpu", weights_only=True)
out = {}
for k in ("text_model.embeddings.word_embeddings.weight", "text_model.embeddings.position_embeddings.weight",
          "text_model.encoder.layer.0.attention.self.query.weight", "text_model.encoder.layer.11.output.dense.weight",
          "text_projection.linear1.weight", "audio_model.audio_encoder.patch_embed.proj.weight", "audio_projection.linear1.weight"):
    t = sd.get(k)
    out[k] = None if t is None else {"std": float(t.float().std()), "mean": float(t.float().mean()), "absmax": float(t.float().abs().max())}
# the word embeddings of a few frequent tokens: trained embeddings differ in norm by frequency, initialised ones do not
w = sd["text_model.embeddings.word_embeddings.weight"].float()
out["row_norms_first_tokens"] = [round(float(x), 4) for x in w[:8].norm(dim=1)]
out["row_norm_spread"] = float(w.norm(dim=1).std() / w.norm(dim=1).mean())
json.dump(out, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "clap-textdiag6.json"), "w"), indent=1)
