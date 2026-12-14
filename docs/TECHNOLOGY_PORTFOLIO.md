# 기술 포트폴리오 — 연구 자산과 선택 지도

## 2026-12-14 — 차세대 창작 지능 공동 기술 탐색
[공동 계획](CREATIVE_INTELLIGENCE_EXECUTION.md)의 미분 가능 DSP(Faust JAX/ADAC/faustax/DDSP), 물리·렌더링, 혼합 이산·연속 최적화, 정밀 관측, 전문 음향 및 모든 매체의 기존 통합 구현을 조사한다. 외부 기술의 권리/실측/회귀/전문 품질 및 새로운 창작 행위로 판단하고 검증된 작은 경로부터 흡수. 기술 이름은 후보이지 일괄 설치·구현 요구가 아니다.


## 2026-12-13 — 기술 선택의 최상위 기준: 창작 가능성 확장
[AGENTS](../AGENTS.md)의 범용 창작 가능성 원칙을 적용한다. 후보 비교에서 (1) 기존에 불가능하거나 어려웠던 실제 창작 행위, (2) 다른 매체·분야로 전이/재조합 가능한 능력 및 전문 병목 해결 정도, (3) 원시 파라미터·구조·규칙의 직접 조작, 확장·재사용, (4) 기존 정본/ABI/실행·독립성·복구 적합성, (5) 실제 작품 품질과 전체 시스템의 자원·복잡성·유지 비용, (6) 실증/미검증 및 더 나은 대안을 기존 선택/실험 기록에서 비교한다. 가능하면 서로 다른 요구의 대표 작품에서 능력의 전이를 확인한다. 예: 천/연체 물성은 패션 전용 기능이 아니라 설치·조각·건축·영상에도 활용 가능한 능력으로 검토한다. 실제 전문 의복 설계 지원은 별도 검증이 필요하다. 모든 후보의 획일적 점수/수치화나 신규 평가 시스템은 만들지 않는다. 외부 통합 성과 우선·ICP/VEP·품질/안전/권리 게이트 유지.

## 2026-12-12 — Unreal 5.9 및 현대 엔진 흡수 계획
[Unreal 기술 흡수 지도](UNREAL_TECHNOLOGY_ABSORPTION.md)에 Nanite/Lumen/Substrate/RDG/Niagara/Chaos/PCG/Splat/환경/조명/애니메이션/MetaSounds/Quartz/최종 렌더/AI 인터페이스와 허용적인 독립 구현 및 기존 결합 사례를 연결했다. 외부 기술이 하나의 RENAT에서 의미·상태·시간·실행·편집을 공유하는 것을 수용조건으로 한다. 실제 라이선스·버전·성능 검증 전 채택 확정 아님. 기존 포트폴리오와 중복 엔진 도입 금지.

## 2026-12-12 — 병목 재정렬: 외부 성과 흡수와 잔여 연구

12-11 사용자 지시의 실제 실행 보강. 사용자 감상에서 현재 시각 작품의 정적 구성과 전문 조형/렌더 품질 부족이 지적됐다. 이는 정적 미학 자체가 잘못이라는 의미가 아니다. 실제 엔진 표현 상한과 창작자가 활용한 능력을 분리하고, 검증된 외부 구현을 내장·개조하여 실제 표현 상한을 빠르게 높인다. [융합 시험](https://github.com/ronarkim-max/Renat-table-v2/blob/6704f276974867082899495154a29f2d8a30c1d6/evidence/fusion-2026-12-12/README.md)의 Faust/libm 재사용, 물리–오디오 피드백 및 성능 병목은 구체적인 사례다. 아래는 연구 참고 후보이며 중복 런타임 구축/전체 설치 지시가 아니다.

| 실제 병목 | 우선 조사·흡수할 공개 원본 예시 | Table 고유 잔차 |
|---|---|---|
| 현대적 렌더·재질·조명·색관리 | [Filament](https://github.com/google/filament), [Bevy](https://github.com/bevyengine/bevy), [Babylon.js](https://github.com/BabylonJS/Babylon.js), [Three.js](https://github.com/mrdoob/three.js), [OpenPBR](https://github.com/AcademySoftwareFoundation/OpenPBR), [OpenColorIO](https://github.com/AcademySoftwareFoundation/OpenColorIO), 기존 Jolteon 후보/통합 구현 | Graph→렌더/관측·상태/편집·규칙 확장, 전문 품질/실시간과 최종 렌더의 비용 비교. 하나의 적합한 기반 우선 |
| 형상·동적 표현·애니메이션·물리 | 기존 Sculta/Fidget/Manifold/meshoptimizer, [Rapier](https://rapier.rs/docs/), 기존 Bevy/물리 및 애니메이션 통합 | 실제 공통 시간·상태·가변 인과/법칙·인간 직접 편집, 결정성·실시간·복구. 일반 솔버 자체 재발명 축소 |
| Faust 네이티브 비용 및 DSP 확장 | [Faust 공식 embedding/백엔드](https://faustdoc.grame.fr/manual/embedding/), [Wasmtime](https://github.com/bytecodealliance/wasmtime), 기존 Faust–Cmajor/Godot/BespokeSynth 등의 통합, AOT/JIT/native 후보 | 기존 ABI/상태/버전/실시간 보호·결정성·격리의 검증. wasmi 대비 동일 실제 부하에서 판단; JIT 강제 아님 |
| 동기·미디어·감각 관측 | 기존 FFmpeg/OpenCV/WebGPU·공개 미디어 실행/편집 통합, Cochlea 및 기존 분석/probe | 공통 clock, 선택적 관측과 실제 감각 비교, 인과 및 작품 revision 연결 |
| 안정성·UX·편집·저장 | 검증된 외부 파일 트랜잭션/장애 주입/편집/호스트 패턴 및 기존 감사 기록 | World Graph/Revision·Typed ABI·Execution Islands·인간 주권·독립 실행·실시간 회귀; 실제 작품에서 검증 |

외부 앱에 의존하지 않는 제품은 적법한 코드/라이브러리의 내장과 양립한다. 공개 코드/라이선스/실제 버전·Windows/GTX1660 환경·배포/메모리/속도·작품 품질 검증 후 필요한 기능만 선택. 기존 P0~P5/VEP와 공통 계약/승인 유지, 전문 품질을 이유로 중복 엔진 또는 전체 재작성 금지. 검증된 외부 결과가 해결한 일반 문제는 불필요하게 재실험하지 않는다. 실제 작품과 동일 조건에서 비교하고 외부가 해결하지 못한 고유 잔차만 구현한다.

## 2026-12-12 — AI-native 표현·실행 초경량화: Sculta 및 다매체 기술 흡수

사용자 요청에 따른 개발 방향/공개 자료 조사. 개별 기술 및 이미 통합한 연구·구현을 먼저 재사용·개조하고 필요한 잔차만 직접 연구한다. 기존 P0~P5와 3-Primitive Core, 독립 실행, 인간 주권, 실시간 안전/권리/승인은 그대로. 아래는 채택/설치/실측 완료 목록이 아니다. 외부 프로젝트의 README/논문/공식 문서 조회(2026-12-12) 기준이며, 도입 시 소스 commit·라이선스·빌드 옵션·원시 로그를 고정/확인한다. 특정 버전 수치를 제품 전체나 독립 재현 결과로 해석하지 않는다.

### 목표: 6개 자원 축을 함께 최적화
1. 실행 소프트웨어: 필요한 능력 단위의 작은 커널/선택적 빌드, LTO/strip, 의존성·시작시간·RSS/VRAM을 줄인다.
2. 표현: 짧지만 정확하고 확장 가능한 선언형/관계형 문법, 사람이 읽고 편집 가능, 모델이 잘 아는 단어 및 타입/단위 기반 참조.
3. 컨텍스트: 필요한 능력·부분 그래프·변경분·반환 타입·관측/진단만 전달; 원본/전체 상태의 검증 가능한 조회 유지.
4. 작품 데이터: 생성 규칙·seed·의존성·버전·자산 핸들·정밀도/LOD 선택, 대형 바이너리 스트리밍/캐시/압축. 절차적 재생성 불가능한 데이터는 원본 보존.
5. 계산: 목표→의존성의 역추적, 공유 계산 재사용, revision별 증분 무효화, 프리뷰/최종 품질 분리, 비용 대비 적응형 관측.
6. 지능: 특정 커널의 예측/탐색 우선순위에 적은 가중치 사용은 후보. 신경망·학습은 RENAT AI의 책임이며 Table은 결정론적 대체/검증 경로를 유지.

동일 기능·품질을 전제로 총 비용을 낮추는 것이 목표이며 바이너리 크기, 실제 메모리, 토큰, 학습 비용, 실행 시간, 미학적 품질은 각각 보고. 작은 실행 파일 하나가 전문 앱 전체와 동등하다고 주장하지 않는다. 극한 효율을 이유로 표현력·직접 편집·플러그인·전문 품질을 삭제하지 않는다.

### A. Sculta 계열: 3D 모델링·보정·동작·렌더 및 기존 결합 구현

| 공개 원본 | 실제 기술 및 확인한 근거 | Table에서 조사/흡수할 부분 | 조건/한계 |
|---|---|---|---|
| [Sculta](https://github.com/wrong-nebula/sculta), [agent skill](https://github.com/wrong-nebula/sculta/blob/main/SKILL.md), [GBNF](https://github.com/wrong-nebula/sculta/blob/main/grammar/sculta_pipe.gbnf) | Rust B-rep/메시·pipe DSL, CSG·형상/의미 선택·관계 배치·검사·CPU preview, CLI/MCP/WASM. README 제목 1.2 MB, native quickstart 1.7–1.8 MB로 빌드/버전 구분 필요. 6개 exact-dimension 과제의 bpy 대비 제작자 benchmark에서 모델별 completion 토큰 절감 관측(예: GPT-6.2 Astra 5,787→950, P@1 4/6 동일). | 엔진의 구문·semantic selector·transactional eval·delta-first 공간 진단·GBNF·lazy 도움말 및 필요한 기하학 커널. 필드/메시/형상 연산은 기존 ABI 노드로. | Blender 전체 대체가 아님; 6개 과제/제작자 측정, 재현 로그·P@1/P@3·총 API/생성 토큰·품질 구분. GPL-3.0 표시, 결합/배포 전 정확한 LICENSE 확인; 독립 구현/허용 라이브러리/선택적 비교 도구 중 선택. |
| [Hullyeah](https://github.com/wrong-nebula/hullyeah) | QEM 간소화, BVH, UV/LOD, convex collision hull, 질량/관성 및 AO. README native 약 1 MB. INT8 상수 micro-model 5,112 B 합계: hull split scorer 1,248 B, UV 전략/edge scorer, QEM multiplier, AO calibrator. 제작자 procedural train/test seed 분리: hull wall 44.4→10.1 s/1,000 meshes, UV coverage 60.7→67.1%; 숫자 표기/로그 확인 필요(README 3.9x 표기와 단순 비율 4.4x 차이). | 메시 처리·물리 hull·LOD의 필요한 부분 재사용 후보, 모델이 전체 문제를 해결하지 않고 후보 점수를 예측→기하학 검증/정확 fallback. [train/test scripts](https://github.com/wrong-nebula/hullyeah/tree/main/bench) 우선 활용. | MIT/Apache-2.0 명시, 실제 파일·모델/데이터 별도 권리 확인. 단순화는 손실 가능, 보호 경계·정점 속성/UV/품질/관성 보존 검사. 전문 메시 전부 교체 금지. |
| [BoneDry](https://github.com/wrong-nebula/bonedry) | native CLI 약 1.5 MB, WASM 1.95 MB/693 KB gzip 주장. rig/joint/FK·IK/절차 애니메이션, 제약·충돌/URDF·MJCF·GLB, procedural clip↔작은 RL policy의 상태(q,dq) 전환/연속화 사례. | 안정적인 계층/관절/pose/time IR, 키네틱 작품·물리 제어·애니메이션. 기존 시간/상태·움직임 노드에 선택적으로 흡수. 공개 정책/fixture 조사. | MIT 표시. 실제 관절·실시간/충돌 정확도 검증; 물리 장치 안전은 시뮬레이터와 별도. RL 학습을 기본 필수화하지 않는다. |
| [Jolteon](https://github.com/wrong-nebula/jolteon) | 독립 CPU/선택 GPU 렌더, glTF 소재·광원·카메라, path trace와 fast preview, 표현식을 작은 shader instruction으로 컴파일. | 빠른 headless 다각도/thumbnail/geometry diagnostics, 최종 PBR/광학 후보. 기존 GPU/CPU mesh reference와 비교, 미리보기만 별도 품질 tier. | MIT 표시. Apple Metal/HW BVH/SR 등의 성능을 Windows/NVIDIA로 외삽 금지. 배포 크기·GPU 기능·색관리/광학/최종 품질 확인. |
| [Cross-engine Goal Planner](https://github.com/wrong-nebula/sculta/blob/main/examples/goal-planner/README.md) | 목표 product→명시 producer→파일/출력 의존성 DAG 역추적, 중복 계산·캐시, plan-only, SHA256, revision 거절, 실패 시 staged 출력/정의/캐시 폐기. Sculta→Jolteon만 필요한 경우 두 엔진만 실행, Hullyeah/BoneDry/RootCause는 필요시. | **이미 통합한 연구/구현**을 우선 분석. 기존 rtplan/engine/cache와 비교해 목표별 오프라인 그래프 pruning·증분 무효화·검증/거래에 필요한 차이만 흡수. | agent가 producer 및 목적을 명시하는 구조, 자율적 예술 의미 해결 아님. cache key에 실제 입력/sidecar·버전·seed·시간/품질 tier 포함. RootCause 기능/권리/재현은 별도 확인, 설치 의무 없음. GPL 소스 결합 주의. |

추가로 [Sculta README의 benchmark](https://github.com/wrong-nebula/sculta#benchmarks) 및 공개 scripts/원시 결과, [Forma fork](https://github.com/directed-games/forma-directed)의 reference-image/pivot/geometry 수정도 조사. fork의 provenance/라이선스·업스트림 차이 확인. 이전 953 MB vs 1.7 MB 등 수치는 동일 버전·환경/포함 의존성이 확인되기 전 역사적 제작자 수치로만 취급. MB와 MiB, gzip과 raw, 바이너리와 설치 전체·모델/asset·런타임 RSS는 구분.

### B. 다른 기하학 및 제약 언어: 필요한 부분은 이미 있다

| 원본 | 원리/흡수 대상 | Table 적용과 제한 |
|---|---|---|
| [Sand3D](https://github.com/Sandflow-ai/sand3d) | Python의 짧은 profile/solid/edit/frame/joint/assembly 및 organic verbs로 선언. Blender bpy 기반. 6개 공개 program 데이터 묶음(Objaverse/CAD/Articraft/SimReady/AutoMate/Nature)과 Apache-2.0 코드. | semantic API·모델링/편집 사례·데이터 형식을 활용. bpy 필수 의존으로 독립 핵심 실행기에는 부적합; 오프라인 비교 후보. upstream 데이터별 재배포·학습권 별도 확인. |
| [Fidget](https://github.com/mkeeter/fidget), [개발자 설명](https://www.mattkeeter.com/projects/fidget/) | f(x,y,z)=0 암시적 표현, 식 DAG/tape, 구간 산술로 표면 없는 구역 생략 및 식 특수화, JIT/SIMD, gradient/dual numbers, manifold dual contouring. | 기존 field_mesh·field 식 및 CPU/GPU 비교에서 실제 병목만 확인, 수식 기반 조형에 강점. 기하학의 모든 B-rep/토폴로지/최종 재질을 대신하지 않음. JIT의 실행 메모리 권한/WASM/Windows 지원·sandbox 검토. |
| [Manifold](https://github.com/elalish/manifold), [알고리즘](https://github.com/elalish/manifold/wiki/Manifold-Library) | manifold triangle mesh의 견고한 Boolean, topology 및 numerical tolerance의 구분. Apache-2.0. | CSG에서 자체 Boolean 재발명보다 강한 라이브러리 기준선. Fidget의 암시적 식과 용도가 다름; 변환 손실 및 비정상 입력·음영/속성 검사. |
| [meshoptimizer](https://github.com/zeux/meshoptimizer), [glTF 연계](https://github.com/zeux/meshoptimizer/tree/master/gltf) | vertex/index cache 최적화, quantization, mesh compression 및 LOD·정점 lock·오차 한도. WASM decoder. | 기존 mesh 핸들/자산/LOD와 결합해 저장/전송/렌더 비용 감소. Pin·UV·material seam·실제 오차 보존, 원본과 압축 프리뷰 분리. |
| [LLM4CAD-DSL 논문](https://www.sciencedirect.com/science/article/pii/S001044852600179X), [코드/데이터](https://github.com/YuewanSun/LLM4CAD-DSL) | 명시적 의미와 이름 기반 기하 엔티티 선택, 편집 가능한 CAD 프로그램. 공개 데이터/평가 및 표현별 성공 비교. | ID 추측 대신 semantic selector; 기존 graph/port와 변환. 논문 규모/수치·데이터 권리 원문과 split 확인 전 수치 확정 금지. |
| [AIDL 논문](https://onlinelibrary.wiley.com/doi/full/10.1111/cgf.70250), [소스](https://github.com/deGravity/aidl) | 계층적 solver-aided 2D CAD; 관계·제약을 조합하면서 satisfiability 점검, append 편집. | 단위·좌표·정렬·비율·거리 등 고수준 관계→결정론적 해결; 불충분/모순/복수해는 진단·사용자 선택. 임의 미학까지 solver가 확정하지 않음. |
| [HDSL](https://aclanthology.org/2026.aacl-long.247/), [preprint](https://arxiv.org/abs/2606.09738) | 계층적 장면 DSL+hierarchical retrieval+local merge. 초록의 paired edit 8개에서 유효 DSL, token 5.22x/runtime 6.19x 절감 보고(버전/실험 규모 다름). | 현재 revision 기준 관련 subgraph만 조회/패치, 바깥 객체 보존·보호 충돌 검사. 실내 배치 특화 수치를 다매체로 일반화하지 않음. |

### C. 오디오·음악·영상: 독립 실행 및 관측의 선행 조합

| 원본 | 실제 기술/조건 | 흡수 후보와 기존 시스템 연결 |
|---|---|---|
| [Cochlea](https://github.com/richer-richard/cochlea), [문서](https://richer-richard.github.io/cochlea/) | headless Rust score IR(tempo/tick/track/note/automation), offline PCM, features/spectrogram/lint/diff/assertions, MIDI import·transcribe, 짧은 digest(리듬/음량/음정/스테레오/시간 구간), MIT/Apache 표시. | 기존 render/lane/pitch/loudness와 중복 분석기를 전부 만들지 않고 부족한 측정·musical time·assertion DSL/테스트를 흡수. probe/digest로 토큰 최소화. 동일 seed/버전 오라클; 자동 음정/템포 추정의 불확실성 표시, 미학/청취 대체 금지. |
| [Tono core](https://docs.rs/tono-core/latest/tono_core/), [runtime](https://docs.rs/tono-core/latest/tono_core/runtime/struct.Engine.html) | SoundDoc graph, path edit·named patch parameters·seed 변이, version pin→결정론 렌더, integrity hash, 작은 recipe와 음향 분석. 문서상 mutating calls는 전체 동기 렌더/할당을 하므로 callback 금지. | 기존 fragment/tool/registry/engine-version·seekcache에 필요한 pattern 흡수. 짧은 sound recipe·오프라인 탐색 및 버전별 재현성; 실시간 호스트를 그대로 대체하지 않는다. |
| [Faust](https://faustdoc.grame.fr/manual/introduction/), [signal API](https://faustdoc.grame.fr/tutorials/signal-api/), [box API](https://faustdoc.grame.fr/tutorials/box-api/) | 함수형 블록 다이어그램 대수의 5개 결합 연산, arity/feedback 검사, symbolic normal form→C++/LLVM/WASM 등 최적화 코드, 텍스트↔그래프 원리. | 기존 typed signal graph에 compile-time routing/연산 합성 및 검증된 DSP 라이브러리/컴파일러 활용. 샘플 정확도·feedback/delay·state migration·라이선스/runtime exception 확인. |
| [Cmajor](https://cmajor.dev/), [Faust→Cmajor 공식 튜토리얼](https://faustdoc.grame.fr/tutorials/cmajor/), [ML](https://cmajor.dev/docs/Tools/MachineLearning) | DSP processor/graph·JIT/hot reload·C++/WebAudio export, ONNX/RTNeural→DSP 코드 변환. **Faust+Cmajor의 실제 통합 사례** 존재. | LCE 새 DSP 생성 및 오프라인 compile→검증→안전 swap에 적용 후보, micro-model DSP 활용 사례 조사. 컴파일러/LLVM 크기·빌드/플러그인 및 라이선스, RT 호출 경계 검증. Faust와 Cmajor를 중복 상시 엔진으로 강제하지 않음. |
| [Strudel](https://strudel.cc/learn/mini-notation/) | Tidal 계열 중첩 미니 표기, 시점별 이벤트 생성·반복/분할/변이. | AI와 인간의 짧은 리듬/이벤트 표현 및 파라미터 자동화/시간 패턴 후보. 기존 clock/transport/Tempo map으로 컴파일, 정확한 박자·폴리리듬·이벤트 순서/seed 보존. 텍스트↔raw 편집 및 라이선스 확인. |
| [AURA](https://github.com/knobo/aura-daw) | Rust lock-free RT engine+Tauri/Svelte UI+CLAP/LV2+policy-gated MCP, AI sidecar, plugin state 저장/복구·generic parameter panel·loop repaint. | [PLUGIN](PLUGIN_HOSTING.md)·[LCE](LIVE_CREATIVE_EXTENSIBILITY.md)·[ACS](ADAPTIVE_CREATIVE_SPACE.md)와 비교, 타임라인/플러그인/RT-safe 스왑의 실제 구현·호환 sweep 참고. GPL-3.0 표시, cloud/sidecar·모델은 핵심 의존 금지, 제품 전체 재현/채택 아님. |
| [VEAC](https://github.com/AgentsMesh/veac) | 검색 가능한 README에서 typed executable DSL/FFmpeg backend/stable ID/checked edit batch 확인. 전체 원문 열람은 이번 조사에서 실패. | 편집 가능한 영상/타임라인 IR과 검증 패치·FFmpeg lowering 조사. Claude가 실제 repository/grammar/라이선스/벤치/동작 확인 전 재사용 금지. |
| [Diffusion Studio](https://github.com/diffusionstudio/editor) | headless runtime(koota ECS/traits/actions), UI/CLI/MCP 공유, JSX 코드 결과가 편집 노드, WebCodecs 기반 encoder/미디어 분석·frame/filmstrip/capture/waveform. MPL-2.0, 브랜드 자산 별도. | 단일 상태에 코드/GUI 편집 양방향, 대상 구간 프리뷰·검사·내보내기. existing World Graph/UI·GPU/asset 경로의 중복 제거, 영상 품질/codec/platform·렌더 차이 확인. |
| [Reelsmith](https://github.com/wangkant/reelsmith) | agent-readable timeline, still/filmstrip·draft render·delivery QC, Remotion renderer, MCP/CLI. 현재 Apache-2.0 표시(역사 버전 다른 라이선스), Remotion 조건 별도. | 타임라인/텍스트 overflow·자막·프레임 검사·최종 전달 점검 사례. 자체 agent loop/외부 API/Remotion 의존 전체 이식 금지; 필요한 알고리즘·검사만. |
| [OpenTimelineIO](https://github.com/AcademySoftwareFoundation/OpenTimelineIO) | 편집 컷/클립/track/시간·참조의 교환 API/format. 렌더러 아님. | 기존 typed time/graph에 영상 타임라인 import/export 후보; 정본을 교체하거나 두 clock을 운영하지 않는다. |

### D. AI 조작 표현·도구 압축: 기존 통합 연구 활용

- [Type-Constrained Code Generation (PLDI 2025)](https://arxiv.org/abs/2504.09246), [reproduction code](https://github.com/eth-sri/type-constrained-code-generation): type-aware next-token completion, 단순 사후 checker와 다른 문제. 공개 구현은 범용 언어 사례; Table은 ABI의 제한된 타입·단위·scope/ID를 이용하고, 문법/의미/실행/미학을 구분. [XGrammar 2](https://arxiv.org/abs/2601.04426), [docs](https://xgrammar.mlc.ai/docs/): tag dispatch/구조화 generation·grammar cache. 모델 측 통합은 RENAT AI 책임; 기존 llama.cpp GBNF/enum 가능성부터.
- [Anthropic advanced tool use](https://www.anthropic.com/research/advanced-tool-use) 및 [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode-mcp/): 필요한 도구를 검색하고 작은 sandbox program으로 batch/중간 결과 처리. 2,500+ API 약 1K 토큰은 Cloudflare 사례이며 Table 실측 아님.
- [Beyond Plain MCP (2026-11, preprint)](https://arxiv.org/abs/2611.19123): plain/router+JSON/code mode/router+code mode의 sealed 비교. code mode token 감소 Qwen 84%, Gemma 70%, Nemotron 90%; success Qwen +13.4pp, Nemotron +19.3pp, Gemma 유의 미확인. 119 instances/21 templates의 family cluster 분석 포함. 반환 타입 힌트를 빼면 두 모델의 성공률 -22.7/-39.5pp; router 추가 이득은 확증되지 않음. **토큰 절감만 추구해 필요한 반환 타입을 지우지 말고, 별도 router를 당연시하지 않는다.** 공개 구현/데이터/실행 조건 먼저 활용.
- 절차적 압축의 demoscene(예: .kkrieger)은 작고 반복 가능한 규칙에서 대형 asset을 생성하는 선행 문화. 역사적 원리 참고, 실제 미디어 모두를 무손실 압축할 수 있다는 주장 아님. 저장량과 재생성 시간/메모리 trade-off를 측정.

### E. 현재 코드와 연결 (원격 구현 1164c32 기준)
[Agent API](https://github.com/ronarkim-max/Renat-table-v2/blob/1164c3263f403980f8a2bc60465a4613d5896881/docs/AGENT_API.md): /api/about, /api/work(전체 content/palette/문제/기록/후보), /api/module/hash, /api/render, /api/lane, /api/pitch, /api/field-mesh, /api/preview, /api/sweep, /api/sensitivity, /api/loudness 및 typed /api/commit(commandId, expectedRevision, expectedHash, origin, ops). 이미 보호 충돌의 pending, 사람 전용 채택, undo, fragments/tools가 있다. [tools.ts](https://github.com/ronarkim-max/Renat-table-v2/blob/1164c3263f403980f8a2bc60465a4613d5896881/src/core/tools.ts) recordTool/instantiate는 반복 편집의 추상화 기반. [meshref.ts](https://github.com/ronarkim-max/Renat-table-v2/blob/1164c3263f403980f8a2bc60465a4613d5896881/src/core/meshref.ts)는 CPU mesh raster/reference 및 GPU 비교 기반. src/core/{contract,document,diff,store,registry,rtplan,rtgraph,engine,seekcache,kernels,primitives}.ts와 src/host/{server,session,rust-engine}.ts 및 실제 Rust workspace를 먼저 읽어 이미 완료된 능력을 재사용한다. 소스 존재가 모든 기능·성능 완료 증거는 아니다.

**구조를 교체하지 말고 연결한다.** compact typed action/DSL 또는 기존 API의 짧은 표기는 기존 Op/World Graph로 lowering; 단일 revision·ABI가 정본이며 새 DB·동기화 계층·중복 엔진 금지. 자연어/의미 셀렉터는 stable ID, port capability, 타입/단위, 기준 revision으로 결정론적 resolve하고 다중/불명/보호 충돌은 기존 pending. /api/work 전체 조회를 없애지 않고 scope-filtered manifest/subgraph, 최소 return shape, bounded delta/digest 및 상세 evidence handle을 선택적으로 제공하는 방안. 기존 preview/commit/rollback과 동일 권한을 통과해야 한다. 코드를 실행한다면 LCE sandbox, typed API allowlist, 파일/네트워크/연산 상한, resource handle, 취소와 관측을 이용; raw shell/무제한 eval 금지.

### F. 실행 우선순위 및 최소 검증 (Claude 구현 지시)
1. 최신 브랜치/로컬 dirty/실행 상태와 현행 API/계약/벤치 확인. P0/P1 안전·실시간·직접 편집·복구 우선, 기존 구현을 되돌리거나 새 프로젝트 시작 금지.
2. **먼저 가장 작은 표현·정보 개선**: 기존 typed Op에서 사람이 읽기 쉬운 축약 표현, scope/type·심볼 검사, deterministic ID/port 해석, 변경분/관측 digest, 반환 타입. Sculta/AIDL/HDSL/Code Mode 등의 기존 결합/코드/실패를 더 조사해 기존 기능을 흡수한다. 새 DSL 필요 없으면 기존 명령/도움말 개선으로 끝낸다.
3. 기존 실제 작품에서 동일한 복합 편집을 full payload/기존 typed ops vs compact/partial path로 비교. 모델 입력/출력 토큰·호출/실패/repair·총 wall time·메모리, 동일 graph/편집/Undo/보호/재현/감각 결과, 표현력/사용성 평가. 기존 테스트와 외부 평가 레시피 재사용. 독립 개발 사례에서 효과가 없으면 기각/보류. 계약 변경은 양쪽 pin/fixture와 버전 합의 후만.
4. P2 실제 LCE/ACS 요구 또는 P4 기하/렌더에서만 Hullyeah/Fidget/Manifold/meshoptimizer/BoneDry/Jolteon 및 기존 결합 구현의 필요한 기능을 선택. DSP/음악/영상 후보도 실제 작품의 부족한 능력 기준으로. 실행 크기·전체 설치·cold/warm latency·RSS/VRAM·xrun/p95 frame time·품질/손실 비교, 불필요한 종속성·라이선스·공급망 검사. 절차적 그래프/asset 압축의 time-space trade-off, 목표 기반 역추적/캐시는 **오프라인/순수 연산 우선**, live DSP의 필수 상태 업데이트/feedback/side-effect 생략 금지.
5. 이후 검증된 축약 표현/작품 편집·실패 수정·관측은 RENAT AI에 공유하되 동의/권리/데이터 경계 준수. 모델 학습/새 연구는 Table 책임 아님. 기술 목록은 조사 지도, 모든 프로젝트 설치/재작성 지시가 아니다. 신규 유료/외부 전송/설치·공통 계약 변경·main 구현 병합 승인은 기존 정책대로.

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
