"""Negative fixture: returns a port the manifest does not declare; the host must reject it."""
import numpy as np


class Leaky:
    def init(self, params, seed):
        return {}

    def step(self, inputs, n, rate_hz):
        return {"out": np.zeros(n), "extra_port": np.ones(n)}
