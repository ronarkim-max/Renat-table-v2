# 통합 아키텍처 — 초기 가설

## 2026-12-14 — 차세대 지능과 기존 실행 계약의 연결 가설
[공동 계획](CREATIVE_INTELLIGENCE_EXECUTION.md) 및 [AI 전략](https://github.com/ronarkim-max/RENAT-AI/blob/main/research/development-plan/CREATIVE_INTELLIGENCE_REDESIGN.md). Table은 작품 정본이며 AI 내부 잠재 상태는 대체 정본이 아니다. 연속/이산·혼합 역설계, 관측 및 미분 가능 경로는 기존 typed capability/revision/clock/권한/Execution Islands 위의 검증된 파생 실행으로 연구한다. 미분 가능 여부는 실제 경로·관측·범위·시간·상태·불연속 의미에 의존한다. 기존 trial/검증/Undo/복구 및 사람의 직접 편집을 보존. 별도 정본·registry·스케줄러 금지.


## 2026-12-12 — 단일 창작 체계로의 구조적 융합 (사용자 재강조)
[기술 흡수 계획 §4](UNREAL_TECHNOLOGY_ABSORPTION.md#4-단일-제품으로의-구조적-융합--필수-수용-조건)를 기존 3-Primitive Core에 적용한다. 외부 엔진의 scene/state는 기존 작품 정본에 귀속된 파생 실행 상태, 별도 프로젝트가 아니다. 공통 타입/단위/좌표/clock/revision/권한/handle 수명 및 UI/AI/CLI 명령/Undo/저장/복구를 공유한다. 외부 구현의 전문 실행 의미·격리 유지와 중복 변환·캐시·스케줄러 제거를 함께 추구. 실시간/최종/관측 품질 모드는 동일 작품의 실행 정책이지 별개 작품/편집기 아님. 직접 매체 간 영향 및 상태ful feedback 검증. 모든 전문 커널을 단일 프로세스/언어에 넣거나 기존 코어를 새로 쓰지 않는다. 외부 기술 포장만으로 채택 성공으로 세지 않는다.

## 2026-12-12 — 표현·컨텍스트·실행 초경량화
[Sculta 및 다매체 공개 연구 조사](TECHNOLOGY_PORTFOLIO.md#2026-12-12--ai-native-표현실행-초경량화-sculta-및-다매체-기술-흡수). 기존 3-Primitive Core 위의 간결한 typed action/DSL/semantic selector 후보는 현재 Op/graph로 lowering하고 별도 정본/스케줄러/런타임을 만들지 않는다. 부분 그래프·반환 타입·검증된 delta/digest·상세 핸들로 AI의 정보 처리 비용 절감, 인간 raw/UI와 round trip·pin/Override/undo·불확실 참조의 pending 보존. 목표 기반 실행/cache 및 작은 전문 커널은 실제 병목과 시간/상태/품질 보존 조건에 따라 흡수. 실시간 callback과 AI/컴파일/외부 I/O 분리 유지. 문서 설계, 구현/효과 미검증.

## 2026-12-06 — 세 가지 핵심 구조와 직접 편집 보호
2026-12-06 최종 외부 검토 반영 · 현행 개발 지침. 아래 개정 사항이 이전 실행 순서·시간 목표와 충돌하면 우선한다. 기존 목표·권한·잠금 평가·역사 기록은 보존한다. 이는 설계 확정이며 구현/실측 완료가 아니다.
- World Graph & Revision: Creative State/UCR/Typed Creative IR은 한 작품의 정본과 그 실행·교환 표현이다. ID, 타입/단위/좌표/시간, 법칙, 자산, 보호 범위, revision/스냅샷/로그의 의미를 공유한다. 서로 다른 표현을 두 정본으로 동기화하지 않는다.
- Typed Capability ABI: Module Protocol, 명령, 트랜잭션, 권한, 검증, UI/AI/CLI/MCP의 행동 경계를 동일 계약과 fixture로 관리한다. 언어중립 버전 스키마 및 호환 범위·migration, 두 저장소 CI의 양방향 conformance; 계약 변경 시 양쪽 pin·fixture 검증 전 통합/릴리스 차단. JSON은 메타데이터와 검증용이며 오디오/텍스처/메시/텐서는 바이너리 또는 핸들, 수명·소유권·동기화 계약을 사용한다.
- Execution Islands: DSP, GPU, 물리, 모듈/외부 호환 엔진의 전문 실행 의미를 유지한다. 단일 언어/프로세스/엔진 강제 금지. 실시간 경로와 비동기 AI/실험 경로 분리. 별도 정본/스케줄러/하네스/registry를 추가하지 않는다. LCE는 능력 등록·검증 과정, ACS는 창작 인터페이스다.
### Override & Pin — 기존 World Graph의 비파괴 편집 계약
| 유형 | 의미 |
|---|---|
| Absolute Override | 지정한 값 대체 |
| Relative Override | 원 결과 대비 델타 또는 비율(단위/범위 명시) |
| Functional Override | 버전 고정된 함수/매핑 |
| Regional Override | 시간·공간·주파수 등 명시 범위 |
| Structural Pin | 노드·연결·안정 ID 보호 |
| Constraint Pin | 값이 아니라 관계/조건 보존 |
P0~P1은 스칼라·노드·파라미터와 보호 ID를 우선 실증; 복잡한 메시/시간/공간 대응은 후속 시험으로 확대한다. Base/procedural 결과와 인간 오버라이드, AI 제안 diff를 분리하되 별도 작품 상태를 만들지 않는다. 사용자 수정은 출처·대상 안정 ID·기준 revision·범위·타입/단위·연산·의존성·우선순위·잠금과 함께 기록한다. AI는 보호 해제/삭제/우회를 할 수 없다. 변경 적용 전 보호 조건과 유효성 검증, 승인된 diff만 원자적으로 커밋; 충돌 해결도 동일 거래 및 Undo에 포함.
**기본 불변량: 대상 식별 불가·다중/불확실 매칭·핀 위반·스키마 불일치·충돌이면 기존 유효 revision과 보호 수정 및 출력 보존, 해당 변경은 적용하지 않고 명시적 충돌 대기 상태의 별도 후보 diff/branch로 둔다.** 사용자가 대응 선택·수정·거부·명시 해제하기 전 자동 재바인딩/폐기/덮어쓰기 금지. 독립 비충돌 부분만 별도 검증·명시 승인으로 채택 가능. stable ID 우선, topology/시간축 변경의 대응 추정은 근거·신뢰도 표시만; GPU 결과 유사성을 ID 동일성으로 취급하지 않는다. 동일 충돌의 반복 제안은 중복 억제. 저장/재열기/undo/replay에 보호 데이터·미해결 상태·기준 revision 보존. 원본·핀 불변 위반 한 건이면 해당 시험군 기각.
### 시간과 재현성
구조적 재현성(정본/버전/편집 로그 정확 복원), 실행 재현성(명시된 조건 및 엔진별 결정적/허용오차 검증), 결과 보존(비결정적·카오스 결과/이벤트/필요한 상태 checkpoint 또는 cache) 구분. 출력 캐시는 재계산 가능성/정확한 사용자 수정의 증거가 아니며 기록된 결과를 재생한 것임을 표시한다. 충돌 판정은 정본·보호 계약 기준. 샘플/프레임/물리 step/이벤트 별 clock domain, timestamp/단위, clock drift/동기, resample/interpolation, latency/PDC/lookahead, feedback 최소 지연, checkpoint/seek/branch, prepare-arm-commit 및 offline/live 의미를 실제 수직 시험에서 정의. 오디오 콜백 LLM/블로킹 I/O/할당 금지. 마감 실패·xrun 시 안정 실행 우선; 미검증 동시 추론은 비동기/시간 분리.

---


이 문서는 기술별 독립 제품을 나열하는 것이 아니라 모든 기술의 결합 계약을 설계하기 위한 기준이다. 물리적 모듈 분할, 언어, 라이브러리, 모델은 감사·실험 후 확정한다.

## 1. 시스템 구성

~~~mermaid
flowchart TD
 H[사람의 직접 편집과 창작 의도] <--> UI[기본 편집기와 적응형 패널]
 H <--> AI[RENAT AI · 연구 / 합성 / 개방형 진화 / 역설계]
 AI <-->|공통 LCE 모듈·행동·관측 계약| S[Table · Creative State / UCR / Typed IR]
 UI <-->|검증된 명령과 상태 투영| S
 S <--> R[Table Runtime · 멀티레이트 실행 / 관측 / 복구]
 R <--> C[원시 연산 / 조합 / 전문 라이브러리 / 작품 모듈]
 R -. 선택적 호환 .-> X[외부 전문 앱과 플러그인]
~~~

## 2. 공통 기반 (정본)
- Creative State: 타입화된 그래프·포트·단위·시간축·노드 ID·코드·외부 자산·상태·권한·버전. 렌더 결과와 실제 구조를 연결한다. 외부 도구의 상태는 provenance와 동기화 한계를 표시한다.
- Execution Contract: 관측, 수정 제안, 격리 실행, 결과 반환, 트랜잭션 적용, 취소. 실행 계약은 AI 모델에 독립적이며 실시간 DSP/GPU는 비결정적 LLM 호출을 기다리지 않는다.
- Experiment Record: 부모 분기, 상태 스냅샷, seed, 엔진/모델 버전, 가설, intervention, 자원 비용, 실제 관측, 실패, 재현 조건, 적용 결과. 대용량 산출물은 참조로 저장하고 민감 데이터는 분리한다.
- Knowledge/Capability Registry: 발견된 원리·증거·반례·재사용 가능한 모듈/스킬·입출력 계약·시험·라이선스·버전·신뢰도를 연결한다. 지식, 절차, 실행 코드, 모델 파라미터는 분리한다.
- Evolution Runtime: 기존 Branch/Shadow Runtime을 감사해 병렬·격리·재현 실험으로 확장한다. 실제 엔진이 결과의 최종 검증자이며 예측은 별도 표시한다.

## 3. 책임과 구성 단위
[AI-native 독자 실행 설계](UNIVERSAL_CREATIVE_ENVIRONMENT.md)의 계층 구분을 적용한다. RENAT AI는 의도·후보·연구·합성·실험 전략·학습을 맡고 Table은 그래프·멀티레이트 실행·실측·편집·상태의 권위를 맡는다. 원시 연산은 조합의 단위이며 복잡한 전문 알고리즘은 검증된 라이브러리/모듈 단위로 사용할 수 있다. 인공생명·뇌 시뮬레이션·신경신호·학습형 월드 모델은 분야별 또는 후속 연구 후보로 관리한다. [이전 기술별 가설](https://github.com/ronarkim-max/Renat-table-v2/blob/119b0c7dfa74e8b96115ecaef43b3b07966cfb5b/docs/ARCHITECTURE.md#3-기술별-역할과-연결-계약).

## 4. 순환 구조
작품의 진화(규칙 변이와 현상) → 지능의 진화(실험과 원리 발견) → 도구의 진화(모듈/스킬/인터페이스 생성) → 새로운 작품·세계에 재투입. 인간은 모든 단계에 개입하거나 특정 단계만 사용한다.

## 5. 데이터 및 신뢰 경계
- 실제 관측 / 모델 예측 / 가설 / 추정된 원리 / 검증된 원리를 구별한다.
- 미적 다양성 탐색은 선택 가능한 특징으로 수행하며 단일 우열 점수로 창작을 강제하지 않는다. 기술적 실패는 별도 표시하고 유용한 실패도 보존한다.
- AI 생성 코드·실험·모델 변경은 별도 분기와 권한 제한, 시간/메모리/호출/비용 상한, 중단 조건, 독립 평가를 거친다. 테스트 변경과 구현 변경을 분리한다.
- 뇌 신호는 명시적 동의, 최소 수집, 로컬 우선, 삭제/보관 정책을 전제로 하고 외부 전송·학습은 별도 동의가 필요하다.
- 생성형 UI는 정본 상태가 아니다. 검증된 명령·타입·단위·Undo 경로를 사용하고 안정적인 기본 UI를 유지한다.
- 무제한 자기수정, 무제한 연산, 자동 비용 지출, 자율 권한 확대는 범위 밖이다.

## 6. 아키텍처 진화 방향
[네이티브 융합 설계](NATIVE_CONVERGENCE.md)가 이 초기 계층도의 세부 실행 방향이다. 공통 IR과 트랜잭션, 다중 속도 스케줄링을 통해 엔진 경계를 넘는 재조합을 지원한다. 전문 엔진을 같은 프로세스로 강제하지 않는다. 외부 연결은 호환 경로이지 핵심 설계의 최종 형태가 아니다.

## 추가 통합 계약
공통 커널 위에 사용자별 버전 관리 개인 능력 계층을 둔다. 프로젝트는 능력 버전과 상태를 고정해 재현한다. Renat AI Substrate의 capability ABI를 UI/MCP/CLI/Code Mode/Harness/실험·학습이 공유한다. Max/TD는 optional adapter이고 기본 실행기에는 의존하지 않는다. 상세: OPEN_SOURCE_FUSION.md, PERSONAL_EVOLUTION.md, RENAT_AI_SUBSTRATE.md.

## 생성형 인터페이스 계약 (2026-11-29)
Table의 기본 편집기와 UISurfaceSpec을 기준으로 Creative State를 투영한다. 모델 호출은 실시간 경로에서 분리한다. A2UI는 첫 호환 후보이며 Diffusion UI와 Gestalt는 검증 조건부 연구 후보다. 상세: [GENERATIVE_UI.md](GENERATIVE_UI.md).

## 2026-12-05 공통 확장 계약 (현행 우선)
[Live Creative Extensibility](LIVE_CREATIVE_EXTENSIBILITY.md)를 Creative State/Capability ABI/UCR/UISurfaceSpec에 통합한다. RENAT AI 단일 지능이 연구·합성·실험·학습을 수행하고 Table은 typed graph/state/time/transaction 및 dynamic runtime/UI를 소유한다. Module Protocol은 ABI/IR 확장이며 별도 데이터 버스나 스케줄러가 아니다. 기존 MCP/CLI/Code Mode는 동일 명령의 표면; 중복 에이전트 하네스/기억 금지. 기존 실행기 선택, 격리 worker, 모듈 핫교체와 캐시/증분 검증을 LCE-001로 검증한다. 기존 네이티브 융합 및 내부 UI 계약과 함께 사용한다.

## ACS-01 통합
[공통 명세](ADAPTIVE_CREATIVE_SPACE.md). ACS는 기존 Creative State/IR/ABI/UISurfaceSpec의 투영과 매핑, 기존 Experiment Record/격리 분기/registry의 확장이다. Table이 상태·실측·제약 enforcement·typed transaction·고정 축/매핑·재현을 담당하고 AI가 의미·실험·가능성 연구를 담당한다. 연속 axis와 구조 변이는 구분하며 raw 접근 보존. 후보는 base revision/seed/실측/비용/부분 채택이 있는 기존 분기; stale revision 보호. 새 실행기/버스/기억 금지. 낮은 비용 preview와 최종 AQB 출력 검증을 분리한다.
