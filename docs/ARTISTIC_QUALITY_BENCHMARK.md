# AQB-001 — Artistic Quality Benchmark

## 2026-12-12 — 실제 작품의 감각·비평·변혁적 표현 (implementation guidance)
[공동 창작 품질 워크플로](ARTISTIC_QUALITY_WORKFLOW.md)를 참고하여 실제 작품의 렌더→감각 관측→비평→revision 후보→독립 감상 비교를 기존 AQB에 연결한다. 기술/형식/감각·정서/개념/독창성/표현 공간 확장을 맥락별로 분리하며 고정 단일 미학 점수 금지. AI가 실제로 보거나 듣지 않은 경우 표시하고 의도된 왜곡/불연속과 결함을 구분. 기존 잠금 기준/전문 비교/하드 게이트 변경 없음. Q5는 기존 표현 체계의 실질적 확장·대안의 어려움/재사용 증거가 필요하며 세계 최초 단정 금지. 실제 융합 시험은 개발 증거이지 정식 AQB 전문 품질 인증이 아니다. 현재 정식 AQB 보정/전문 품질 비교 미검증.

## VEP and initial vertical paths (2026-12-06)
The shared [development order](ROADMAP.md) supersedes earlier scheduling, not locked test criteria. A (real-time audio/visual) must first run/edit/save/reopen without AI; P2 ACS/LCE evaluated in real creation, P3 professional quality. B (procedural geometry, physics, optics, materials, light, final render) at P4 must reuse the same graph/time/ABI/edit contract, record exceptions and reuse evidence. No hardcoded demos. Test sample accuracy, anti-aliasing/oversampling, routing/mix/PDC/spatial sound, scene-linear color/HDR/tone mapping/compositing, geometry/material/light/optics/solver stability, non-destructive localized overrides and preservation on regeneration. ACES/OCIO, Cycles, libpd/Faust, GPU/solver libraries are candidates, not selected dependencies. Fixed-time matched same-creator/counterbalanced comparisons and quality ceiling are separate; blinded independent assessment of craft, expression, novelty and technical quality separately; expertise/familiarity confounds reported. VEP does not permanently restrict depth to A/B, and Q5 novelty cannot compensate for lower professional quality. No measured parity claimed.

---

2026-12-06. User-approved requirement: professional artwork output quality is a release criterion, not merely successful execution. Protocol proposed for preregistration; no measured result, thresholds not yet ratified.

## Scope and ownership
Shared canonical benchmark for Renat Table V2 and RENAT AI (standalone and combined). Complements, never replaces, LCE-001, Creative Bench and existing locked evaluations. Distinguish engine capability ceiling (expert-led), human+AI workflow, and AI-only results. No claim of universal parity from a few demos.

## Levels
Q1 reproducible baseline; Q2 skilled practitioner quality; Q3 top professional domain quality; Q4 parity with multi-tool professional pipelines; Q5 exploratory work difficult to realize in conventional workflows, judged on novelty AND artistic coherence, not a substitute for Q3/Q4. Evaluate per domain, not one global pass.

## Reference suite
Preregister licensed/consented reference assets, briefs, comparable baselines and hidden project families. Cover procedural geometry, high-end materials/lighting/compositing, particles/fields/fluid/volumes, real-time reactive visuals, synthesis/DSP/music/spatial sound, integrated installation (sensor/light/audio/visual/space). Include polished short works and finished longer works, offline and real-time separately. Reference tasks compare technical capability; original briefs compare artistic craft without rewarding copying. Include out-of-distribution briefs. Report missing hardware/physical installation validation explicitly.

## Experimental design
Compare matched expert practitioners in Blender/TouchDesigner/DAW and combinations as appropriate, versus Table human-only, Table+RENAT AI, RENAT AI alone where applicable; report experience/training, hardware/time/output resolution/frame rate, assets, external dependencies and compute/cost budgets. Counterbalance within-subject order with different matched briefs to reduce practice/transfer; retain independent evaluators and held-out families. Fixed-time and maximum attainable quality arms; multiple seeds/artists; count failed and abandoned tasks. No benchmark-specific hardcoding, cherry-picked output, or post-hoc threshold changes.
Record native independent execution versus optional external app assistance separately. Do not penalize legitimate offline rendering by comparing it to real-time targets.

## Evaluation
Hard gates appropriate to task: reproducibility, source/editability and replay without AI (Table), rights, safety, physical validity, artifact-free stability and required real-time performance. Record objective domain-specific measures (e.g. render reference error for controlled scenes, temporal flicker, frame-time/dropout, spectral/aliasing error, latency, audiovisual synchronization, sensor reliability). Do not use pixel similarity or an AI aesthetic score as general artistic quality.
Blinded randomized expert pairwise judgments on technical execution, composition/form, material/light/color or timbre/mix, temporal articulation, concept-to-form coherence, artistic intentionality, originality (original briefs only), and finished-work polish. Record rationales, inter-rater agreement, uncertainty, ties, preferences by genre. Human judges primary for aesthetics; AI assistance supplementary. Technical fidelity and aesthetics separately reported; no average that conceals severe failures.
Preregister noninferiority margin for professional parity, sample size/power, evaluator expertise, scoring, exclusion rules and confidence intervals (cluster by artist/task family) before testing. Q3/Q4 require domain-specific professional-reference noninferiority and all hard gates; no fixed numeric claim until calibrated. Q5 requires independent assessment and demonstration of the conventional alternative's difficulty; no claim of impossibility without evidence.
Report p50/p90 time to first meaningful artifact and polished output, iterations, compute/energy/cost, author control/editability and workload in addition to quality.

## Release and implementation
A0 collect references/rights, expert rubric and calibration; A1 controlled renderer/audio fixtures and professional baseline; A2 full original artwork comparisons; A3 cross-media and real installation; A4 repeat locked suites on release candidates. Gating is per capability and hardware tier. New quality regressions require explicit resolution; report domains not yet tested. Current stage: specification only; no test suite or quality parity verified.
