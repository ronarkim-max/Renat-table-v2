# 기술 포트폴리오 — 연구 자산과 선택 지도

2026-12-09 기존 문서에서 조사·제안된 기술을 용도별로 정리한 탐색 지도다. 신규 조사/설치/도입 완료 또는 라이선스 감사가 아니다. 구현 브랜치에 이미 사용된 방법인지 확인하고 현재 병목과 동일 조건 비교로 선택한다. 외부 원리를 연구하여 독자 설계·검증을 우선하며, 적법한 재사용은 효과가 입증될 때 선택한다. 전 기술을 설치하거나 중복 엔진을 구축하지 않는다.

| 영역 | 알고리즘·기술·프로젝트 후보 | 연구할 원리·판정 | 상세 |
|---|---|---|---|
| 공통 상태/실행 | typed IR/UCR, World Graph & Revision, Capability ABI, Execution Islands, 위상 정렬, 증분 캐시, content-addressed snapshot, journal, JCS | 하나의 상태·트랜잭션·시간·타입, 직접 편집/복구/재현 | [ARCHITECTURE](ARCHITECTURE.md), [NATIVE](NATIVE_CONVERGENCE.md), [runtime 구현](https://github.com/ronarkim-max/Renat-table-v2/tree/6b8719e6010c89f93ccf5ef8453f3735dc5a341e) |
| 실시간·격리 | AudioWorklet, cpal, Rust/C++ ABI, Python worker, WASM/WASI, timestamped buffers, async worker, resampling, PDC | 샘플 정확도, 여러 시간영역, deadline, crash/timeout 격리 | [NATIVE](NATIVE_CONVERGENCE.md), [LCE](LIVE_CREATIVE_EXTENSIBILITY.md), [PLUGIN](PLUGIN_HOSTING.md) |
| 음향/DSP | Faust, libpd, SuperCollider, Incant Audio, DDSP, VST3 SDK, JUCE | 신호 그래프, 합성, JIT, 플러그인 상태·자동화·지연, 미분 가능 역설계 | [OSS](OPEN_SOURCE_FUSION.md), [PLUGIN](PLUGIN_HOSTING.md), [ACS](ADAPTIVE_CREATIVE_SPACE.md) |
| 그래픽/3D | WebGPU/wgpu, Bevy, Godot, Blender/bpy, Geometry Nodes, cables.gl, OpenTouchDesigner, ossia score | ECS, 렌더 그래프, 메시/셰이더, 다매체 시간·연산 재조합 | [OSS](OPEN_SOURCE_FUSION.md), [NATIVE](NATIVE_CONVERGENCE.md) |
| 물리/미디어/입출력 | Rapier, Taichi, OpenVDB, FFmpeg, GStreamer, OpenCV, SVG, glTF/OpenUSD, MIDI/OSC, FMI | 솔버·희소 볼륨·동영상·공간/센서·교환 형식·시간 계약 | [OSS](OPEN_SOURCE_FUSION.md), [UCE](UNIVERSAL_CREATIVE_ENVIRONMENT.md), [LCE](LIVE_CREATIVE_EXTENSIBILITY.md) |
| 동적 능력 합성 | ToolMaker/ToolRosella, Repo2Run/Graph2Env, FuncNodes/magicgui, ChopChop/llguidance, ToolArena/Hypothesis/EvolveTool-Bench, DreamCoder | 소스→도구·타입→UI·문법 제약·실행/회귀·검증된 추상화 | [LCE](LIVE_CREATIVE_EXTENSIBILITY.md) |
| 편집 UI | UISurfaceSpec/카탈로그, A2UI, Diffusion UI, Gestalt | 상태/행동/픽셀의 일치, 직접 편집, 로컬 지연·접근성, 고정 매핑 | [UI](GENERATIVE_UI.md), [ACS](ADAPTIVE_CREATIVE_SPACE.md) |
| 창작 탐색 | seeded sweep, perturbation, 유한차분, Jacobian/SVD, Morris/Sobol, feature correlation, Novelty Search, MAP-Elites/Quality-Diversity, active preference learning, manifold visualization, Lenia/NCA | 연속/임계/구조/이상 탐색, 반사실, 의미 축·표현 문법, 다양성과 품질 분리 | [ACS](ADAPTIVE_CREATIVE_SPACE.md), [PERSONAL](PERSONAL_EVOLUTION.md), [OSS](OPEN_SOURCE_FUSION.md) |
| AI 인터페이스 | MCP, Skills, Code Mode/CLI, Hermes Agent, DSPy/GEPA, OpenHands, Deep Agents/LangGraph | 동일 typed action, 검증·컨텍스트·경험 기반 개선; AI 지능 책임은 RENAT AI | [SUBSTRATE](RENAT_AI_SUBSTRATE.md), [LCE](LIVE_CREATIVE_EXTENSIBILITY.md) |
| 선택적 호환 | Max amxd~, RNBO, TouchEngine, 외부 Blender/Unreal 등 | 지원 범위·권리·실행 상태·지연, 핵심 앱 의존 방지 | [PLUGIN](PLUGIN_HOSTING.md), [NATIVE](NATIVE_CONVERGENCE.md) |

원문·공식 출처·라이선스의 조사 출발점은 각 상세 문서에 유지한다. 특히 과거 SUBSTRATE의 모델 router/학습/에이전트 역할은 별도 Table 지능 시스템 구축 명령이 아니다. UI/엔진/모델 후보는 현행 P0~P5에 맞는 실제 요구가 있을 때만 연구한다. 기술 선택의 근거, 비교군, 권리, 실제 결과, 기각 사유를 해당 결정/증거에 기록한다. 공개 저장소에 비공개 AI 연구·가중치·개인 자료를 복제하지 않는다.
