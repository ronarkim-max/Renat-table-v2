"""Procedural helix tube: curve sampling -> frame transport -> ring sections -> mesh (LCE-01 §1 example)."""
import numpy as np


class HelixMesh:
    def init(self, params, seed):
        self.p = dict(params)
        return {"ready": True}

    def step(self, inputs, n, rate_hz):
        r, pitch, turns = self.p["radius"], self.p["pitch"], self.p["turns"]
        tube, seg, sides = self.p["tube_radius"], self.p["segments"], self.p["sides"]
        t = np.linspace(0.0, 2 * np.pi * turns, seg)
        c = np.stack([r * np.cos(t), r * np.sin(t), pitch * t / (2 * np.pi)], 1)
        tan = np.stack([-r * np.sin(t), r * np.cos(t), np.full_like(t, pitch / (2 * np.pi))], 1)
        tan /= np.linalg.norm(tan, axis=1, keepdims=True)
        nor = np.stack([-np.cos(t), -np.sin(t), np.zeros_like(t)], 1)  # exact principal normal of a helix
        bin_ = np.cross(tan, nor)
        a = 2 * np.pi * np.arange(sides) / sides
        ring = np.cos(a)[None, :, None] * nor[:, None, :] + np.sin(a)[None, :, None] * bin_[:, None, :]
        verts = (c[:, None, :] + tube * ring).reshape(-1, 3)
        faces = []
        for i in range(seg - 1):
            for j in range(sides):
                a0, a1 = i * sides + j, i * sides + (j + 1) % sides
                b0, b1 = a0 + sides, a1 + sides
                faces += [[a0, b0, a1], [a1, b0, b1]]
        length = turns * float(np.hypot(2 * np.pi * r, pitch))
        return {"mesh": {"vertices": verts, "faces": np.asarray(faces, dtype=int)}, "length": np.array([length])}

    def health(self):
        return {"ok": True}

    def dispose(self):
        self.p = None
        return {"disposed": True}
