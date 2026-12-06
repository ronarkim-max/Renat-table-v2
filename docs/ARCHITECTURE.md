# 통합 아키텍처 — 초기 가설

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
