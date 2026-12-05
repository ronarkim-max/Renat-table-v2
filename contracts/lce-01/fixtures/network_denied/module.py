"""Isolation fixture: declares network=false, then checks whether any outbound route exists.

Zero-traffic probe: a UDP connect() to 192.0.2.1 (RFC 5737 TEST-NET-1) only asks the kernel for a route
and sends no packet. Inside a network-isolated host there is no route, so it must fail.
"""
import socket

import numpy as np


class NetProbe:
    def init(self, params, seed):
        return {}

    def step(self, inputs, n, rate_hz):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("192.0.2.1", 9))
            reached = 1.0
        except OSError:
            reached = 0.0
        finally:
            s.close()
        return {"reached": np.array([reached])}
