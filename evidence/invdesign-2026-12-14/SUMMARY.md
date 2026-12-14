# Differentiable inverse design on a Table subgraph — results (V2-IMPL-47)

Target: `scripts/research/strike-target.ts` (glass marble on brass plate, world_sound, 0.6 s from 5 ms before the first strike). Program: observed strikes (Session.worldEvents) into N `pm.modeFilter` modes. Faust master-dev e141f80f2 `-lang nnx` via faustax 343be21 (MIT/Apache-2.0); score = multi-resolution log-STFT L1 of the program **played by the Table** (libfaust WebAssembly). Budget 300 gradient steps; R and N get as many forwards as the same wall time buys.

| modes | seed | P peaks | G gradient | H held+gradient | Z gradient, uniform start | R random | N Nelder–Mead |
|---|---|---|---|---|---|---|---|
| 8 | 0 | 1.921 (8/16) | 1.0088 (8/16) | 0.5574 (8/16) | 1.0407 (3/16) | 1.3216 (1/16) | 1.6691 (8/16) |
| 8 | 1 | 1.921 (8/16) | 1.0088 (8/16) | 0.5574 (8/16) | 1.0928 (4/16) | 1.275 (1/16) | 1.5941 (9/16) |
| 8 | 2 | 1.921 (8/16) | 1.0088 (8/16) | 0.5574 (8/16) | 1.1926 (3/16) | 1.3196 (3/16) | 1.6875 (9/16) |
| 12 | 0 | 2.3878 (12/16) | 0.5402 (8/16) | 0.2028 (12/16) | 0.9323 (6/16) | 1.48 (2/16) | 2.0133 (12/16) |
| 12 | 1 | 2.3878 (12/16) | 0.5402 (8/16) | 0.2028 (12/16) | 0.746 (3/16) | 1.4228 (1/16) | 2.0138 (12/16) |
| 12 | 2 | 2.3878 (12/16) | 0.5402 (8/16) | 0.2028 (12/16) | 1.0284 (4/16) | 1.4045 (4/16) | 2.0132 (12/16) |

(score, then target peaks kept within 3 %). Forward JAX vs Table: rel. RMS 6.50e-04. Gradient vs central differences: {"f0": {"grad": -13.73873519897461, "fd": -4.033923149108887}, "t1": {"grad": 0.8287891745567322, "fd": 0.8232592940330505}, "g2": {"grad": 0.34830448031425476, "fd": 0.349640816450119}}. Costs (container CPU, 12 modes, 28,800 samples): compile 0.16 s, first jit forward 14.51 s, first jit gradient 19.54 s, forward 0.0027 s, forward+backward 0.0124 s.
