# 기술 포트폴리오 — 연구 자산과 선택 지도

## 현행 방법론 — 외부 성과 우선 (2026-12-11, 사용자 지시; RENAT AI 전략 개편과 같은 방향)

Table에 적용하는 방식이다. 설계(World Graph & Revision, Typed Capability ABI, Execution Islands), LCE 공통 계약, 사용자 편집 권한·pin·Undo/복구, 기존 작품 호환은 그대로 둔다.

- **먼저 찾고, 필요한 것만 만든다.** 새 구현 전에 개별 기술뿐 아니라 이미 결합된 사례(통합 코드, 엔진, 레시피, 벤치, 실패 기록)를 찾는다. 학계·기업 자료와 함께 독립 개발자·소규모 팀의 공개 저장소·포크·이슈·릴리스·커뮤니티 토론도 출발점으로 삼는다. 유명도가 아니라 코드·재현·라이선스·유지 상태로 판단하고, 커뮤니티 주장은 발굴 신호이지 검증된 사실이 아니다.
- **선택 순서**: 적법한 기존 구현 재사용(라이브러리·crate·셰이더·알고리즘 그대로) → 부분 개조 → 검증된 결합 → Table 계약·결정성·실시간·복구 때문에 꼭 필요한 부분만 직접 구현 → 정말 풀리지 않은 문제만 자체 연구. 외부에서 이미 결론 난 것을 다시 실험하지 않는다. Table 조건(결정성 TS = Rust = GPU, 실시간 콜백 제약, 저장/복구, 권리)에서의 적합성·회귀·성능은 확인한다.
- **극한 효율**: 같은 품질에 더 적은 연산·메모리·지연. 측정으로 병목을 찾고(근거 없는 최적화 금지) 이미 알려진 기법을 먼저 쓴다. 예: [V2-IMPL-20](DECISIONS.md) 무리 GPU 걸음은 결정적 병렬 합의 표준 기법(고정소수점 누적)으로 3.9~5.4배.
- **독립성**: 핵심 창작 경로는 외부 전문 프로그램이나 네트워크·AI 없이 작동한다. 외부 기술은 Table 안으로 들여와(링크·포함·이식) Table의 타입·시간·저장 규칙을 따르게 하거나, 선택적 호환 경계(플러그인·교환 형식)로만 둔다. 외부 앱을 필수로 띄우는 연결은 핵심 경로가 될 수 없다.
- **RENAT AI와의 실질 융합**: 단순 API 묶음이 아니라 같은 작품 그래프·타입·명령·검증을 공유한다. AI가 Table의 타입 언어(식, 모듈 계약)로 직접 생성하고, Table 안에서 실행·관측·편집·검증되며, 사람의 편집과 같은 기록·보호 규칙을 따른다([V2-IMPL-19](DECISIONS.md) 제안 시험/듣기).
- **모든 매체와 새로운 표현에 열림, 전문 품질과 창작 자유**: 매체를 고정 목록으로 닫지 않는다. 기술 선택은 단위 시험보다 실제 작품의 표현 품질과 직접 편집 편의로 평가한다.
- 기록: 후보·출처(URL·리비전·날짜)·비교 조건·채택/보류/기각 이유를 해당 결정/증거에 남긴다. 고정 비율이나 과도한 조사 양식은 두지 않는다. 비공개 RENAT AI 자료는 이 공개 저장소에 옮기지 않는다.

## 탐색 지도 (2026-12-09)

2026-12-09 기존 문서에서 조사·제안된 기술을 용도별로 정리한 탐색 지도다. 신규 조사/설치/도입 완료 또는 라이선스 감사가 아니다. 구현 브랜치에 이미 사용된 방법인지 확인하고 현재 병목과 동일 조건 비교로 선택한다. 전 기술을 설치하거나 중복 엔진을 구축하지 않는다. 선택 순서는 아래 현행 방법론을 따른다(2026-12-11 이전의 '원리를 배워 독자 설계 우선'을 대체).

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
