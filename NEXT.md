# 현재 작업 — 2026-12-09

> **목표 중심 실행 원칙 (2026-12-12):** 이 문서의 기술 목록, 설계 후보, 세부 실험 및 순서는 참고용이다. 신규 연구의 실제 접근·순서·세부 구현·실험 선택은 현재 증거와 병목에 따라 실행자가 자율 결정한다. 더 우수한 공개 성과가 있으면 대체할 수 있다. 전부 설치·구현하거나 제안된 수치를 강제하지 않는다. 기존 확정 계약·P/G 게이트·잠금 평가·권리·안전·승인/예산은 유지한다. 목표 달성과 실측 증거를 우선한다.

## 2026-12-12 — 독립 시청각 관측과 창작 피드백 (후속 실행)
[상세 조사·공통 관측 계약](docs/PERCEPTUAL_OBSERVATION.md). Astra는 목표 능력의 공개 사례일 뿐 제품·런타임 의존성이 아니다. 능동적 관측/재관측, 시청각 시간 정렬, raw/typed compact return, 증거 캐시 및 장시간 실험·복구를 기존 World Graph & Revision / Typed Capability ABI / Execution Islands와 Sculta 계열 최적화에 흡수한다. 최신 로컬/원격 HEAD, 열린 PR #5 및 기존 관측/ABI/실행기부터 확인. 동일 작품/예산에서 uniform vs adaptive, raw/typed·정렬/누락·xrun/VRAM·복구·직접 편집 비교. 실제 단계/승인 범위 내 최소 통합. AI 단절·오프라인 실행·pin/override/Undo·원본 보존 및 안전 유지. 새 실행기/버스/에이전트 조직 금지. 명세 변경이며 구현·실측 완료 아님.

## 최신 개발 지시 — 2026-12-12
[Sculta 및 다매체 초경량화 조사](docs/TECHNOLOGY_PORTFOLIO.md#2026-12-12--ai-native-표현실행-초경량화-sculta-및-다매체-기술-흡수)의 실제 원본과 관련 구현을 더 깊게 확인한다. 기존 branch/dirty/실측/계약 우선, 이미 있는 기능 재사용. 개별 프로젝트와 **결합된 연구·코드**부터 흡수. 우선 표현/참조/부분 관측의 작은 적용, 이후 실제 P단계 작품에서 필요한 DSP/geometry/animation/render/video/goal-based cache 기술만 선별 통합. 품질/토큰/속도/메모리/편집·회귀 검증. 문서 목록은 의무 구현 아님; 신규 비용/설치 및 AI 계약 변경 승인 별도.

세션용 브리프. 사용자 최신 요청이 우선한다. 상세 명세를 복제하지 않고 실제 증거에 따라 갱신한다.

## 목표
기존 V2 구현을 감사해 [P0~P5](docs/ROADMAP.md)의 다음 미완료·차단되지 않은 수직 과제를 수행한다. 작품 A의 독립 실시간 음향/시각·편집·저장/재열기를 안정화하고, 실제 창작 요구에서 새 표현 규칙·모듈의 실행/관측/편집으로 확장한다. AI 모델 연구는 RENAT AI의 책임이다.

## 현재 확인된 저장소 상태
main은 설계 중심. [core vertical 구현](https://github.com/ronarkim-max/Renat-table-v2/tree/f730760e08e82a5e5e609e9093bcf3818554d6ff), [runtime 구현](https://github.com/ronarkim-max/Renat-table-v2/tree/6b8719e6010c89f93ccf5ef8453f3735dc5a341e), [LCE 계약 브랜치](https://github.com/ronarkim-max/Renat-table-v2/tree/ee76fc75ce00a89b994c552b051a9b7faf743a10)가 존재한다. runtime 브랜치에는 AudioWorklet, GPU, 격리/WSL2 등의 코드·증거 파일이 있다. 이전 [구현 현황](https://github.com/ronarkim-max/Renat-table-v2/blob/6b8719e6010c89f93ccf5ef8453f3735dc5a341e/docs/IMPLEMENTATION_STATUS.md)은 12-05 보고이므로 최신 완료 판정으로 사용하지 않는다. 실제 브랜치/로컬 상태와 계약·테스트를 재확인한다. 본 정리에서 코드를 실행하지 않았다.

2026-12-09 구현 인수인계: 구현 브랜치 `claude/v2-p0-03`(이전 `claude/v2-handoff-2026-12-09`에서 이어짐)의 [HANDOFF](HANDOFF.md)와 [구현 현황](docs/IMPLEMENTATION_STATUS.md)이 최신 증거 기준이다(위 12-05 링크를 대체). 같은 날 사용자 PC 첫 GPU·오디오 장치 실측과 충돌 대기 후보가 추가됐다.

## 완료 조건
- 기존 구현과 계약의 차이를 확인하고 가장 가치 있는 실제 수직 작업을 선택한다. 무조건 새 구현을 시작하거나 이전 브랜치를 폐기하지 않는다.
- 실제 작품 또는 최소 실험에서 해당 기능이 실행·편집·복구되는 증거를 남긴다. 관련 회귀/격리/실시간/공통 fixture를 검증한다. P1 이전에 P2 고급 AI 기능을 강제하지 않는다.
- 결과, 재현 명령, 실패/차단, 다음 우선순위를 기록한다. 기존 승인 범위를 유지하며 미실측을 완료로 쓰지 않는다.

## 조사된 기술 후보
- 실행: typed dataflow/IR, 위상 정렬·증분 캐시, 다중 시간영역, AudioWorklet/cpal, WebGPU/wgpu, Rust/C++ ABI, Python worker/WASM.
- 전문 표현: Faust/libpd/SuperCollider, VST3 SDK/JUCE, Bevy/Godot/Blender, Rapier/Taichi/OpenVDB, FFmpeg/GStreamer/OpenCV.
- 동적 합성·UI: Module Protocol, ToolMaker/Repo2Run, FuncNodes/magicgui, llguidance, FMI, A2UI, Diffusion UI/Gestalt.
- 창작 탐색: perturbation/sweep, Jacobian/SVD, Morris/Sobol, Novelty Search/MAP-Elites, 반사실 실험, DDSP/미분 가능 역설계.
[기술 포트폴리오](docs/TECHNOLOGY_PORTFOLIO.md)에서 목적·근거·관련 상세 문서를 확인한다. 후보는 필수 도입 목록이 아니다. 현재 코드와 병목, 권리, 검증 결과로 선택한다.
