# Inverse design v2/v3 — limits checked (V2-IMPL-48)

Targets: scripts/research/strike-target.ts with six material pairs (plate–ball), all events kept. Scores are the Table's playback, multi-resolution log-STFT L1 (lower is better); in parentheses the target's 16 strongest peaks kept within 3 %.

## v3 — discrete structure search over observed causes, then gradients (frequencies held)

| target | S0 strikes→modes | S1 + slides→modes | S2 + slides→band | CMA-ES on S2 (same time) | kept |
|---|---|---|---|---|---|
| brass-glass | 0.2053 (12/16) | 0.9109 (12/16) | 0.9122 (12/16) | 1.5419 (6/16) | S0 |
| wood_hard-metal | 8.5163 (14/16) | 3.0874 (14/16) | 3.0201 (15/16) | 3.2484 (10/16) | S2 |
| porcelain-stone | 7.6631 (12/16) | 3.0529 (12/16) | 3.0447 (12/16) | 3.3836 (9/16) | S2 |
| glass-glass | 6.1248 (15/16) | 2.5095 (14/16) | 2.4287 (14/16) | 3.0977 (7/16) | S2 |
| slate-brass | 7.6795 (16/16) | 3.2078 (15/16) | 3.1917 (15/16) | 3.3856 (10/16) | S2 |
| cardboard-wood | 8.9378 (12/16) | 3.1589 (12/16) | 3.0995 (13/16) | 3.4802 (9/16) | S2 |

v2 (strikes only, one compile): per target, score (peaks kept of 16); Z/R/C the best of 3 seeds

| target | P | G | H1 | H | best Z | best R | best C (CMA-ES) | N |
|---|---|---|---|---|---|---|---|---|
| brass-glass | 2.3878 (12/16) | 0.7553 (6/16) | 0.2053 (12/16) | 0.2023 (12/16) | 0.9616 (5/16) | 1.4045 (3/16) | 0.8246 (7/16) | 2.0139 (12/16) |
| wood_hard-metal | 9.0697 (15/16) | 8.9986 (4/16) | 8.5163 (14/16) | 8.9616 (8/16) | 9.0639 (4/16) | 8.9614 (2/16) | 8.3602 (6/16) | 8.9599 (15/16) |
| porcelain-stone | 8.1559 (12/16) | 8.3454 (3/16) | 7.6631 (12/16) | 7.844 (9/16) | 8.5607 (4/16) | 8.562 (3/16) | 7.8746 (4/16) | 7.9895 (12/16) |
| glass-glass | 6.2266 (15/16) | 7.6002 (1/16) | 6.1248 (15/16) | 6.8416 (8/16) | 7.7042 (2/16) | 7.2253 (4/16) | 6.7564 (2/16) | 6.1604 (15/16) |
| slate-brass | 8.0596 (14/16) | 8.0639 (3/16) | 7.6795 (16/16) | 7.769 (9/16) | 8.0378 (4/16) | 8.2098 (4/16) | 7.6146 (7/16) | 7.9733 (14/16) |
| cardboard-wood | 10.4004 (12/16) | 9.8602 (1/16) | 8.9378 (12/16) | 9.3449 (9/16) | 9.7285 (6/16) | 9.7025 (4/16) | 9.2241 (5/16) | 10.308 (13/16) |

Costs (container CPU, 2 cores shared): Faust compile 0.14 s; first JIT forward 14.61 s, gradient 29.25 s; then 0.006 s a forward, 0.0243 s a forward+backward; 300 steps ≈ 10.79 s; the whole v2 run (6 targets × 14 arms, Table playback included) 816.3 s; v3 (3 structures compiled, 6 targets) 474.4 s.
