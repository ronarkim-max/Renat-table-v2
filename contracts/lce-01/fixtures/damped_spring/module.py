"""Stateful mass-spring-damper (semi-implicit Euler) driven by an external force signal."""
import numpy as np


class DampedSpring:
    def init(self, params, seed):
        self.p = dict(params)
        self.x, self.v = float(self.p["x0"]), 0.0
        return {"ready": True}

    def step(self, inputs, n, rate_hz):
        if rate_hz <= 0:
            raise ValueError("rate_hz required")
        dt = 1.0 / rate_hz
        f = inputs.get("force", np.zeros(n))
        if len(f) != n:
            raise ValueError("force block length != n")
        m, k, c = self.p["mass"], self.p["stiffness"], self.p["damping"]
        xs, vs = np.empty(n), np.empty(n)
        x, v = self.x, self.v
        for i in range(n):
            a = (f[i] - k * x - c * v) / m
            v += a * dt
            x += v * dt
            xs[i], vs[i] = x, v
        self.x, self.v = x, v
        return {"position": xs, "velocity": vs}

    def reset(self):
        self.x, self.v = float(self.p["x0"]), 0.0
        return {"reset": True}

    def snapshot(self):
        return {"x": self.x, "v": self.v}

    def restore(self, state):
        self.x, self.v = float(state["x"]), float(state["v"])
        return {"restored": True}

    def health(self):
        return {"ok": bool(np.isfinite(self.x) and np.isfinite(self.v))}

    def dispose(self):
        return {"disposed": True}
