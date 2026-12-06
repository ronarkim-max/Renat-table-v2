# ACS-01 — Adaptive Creative Space

## 현행 탐색·창작 문법 개정
2026-12-06 최종 외부 검토 반영 · 현행 개발 지침. 아래 개정 사항이 이전 실행 순서·시간 목표와 충돌하면 우선한다. 기존 목표·권한·잠금 평가·역사 기록은 보존한다. 이는 설계 확정이며 구현/실측 완료가 아니다.
Continuous(연속 정밀 조형), Critical(분기/임계/위상전이/히스테리시스), Structural(그래프·규칙·알고리즘 변경), Anomaly(예측 밖 감각적 현상) 네 방향을 기존 후보/Experiment Record로 제공. 안전·권한·실행 오류와 예술적 이상을 분리. 자동 축은 측정에 기반한 힌트이지 미학적 판정이나 필수 UI가 아니다. 사용자 정의 축/수식/매크로/원시 파라미터, 극단·불연속 구간의 안전한 강제 탐색을 동등 지원. 국소 Jacobian/SVD/거리의 한계를 표시하며 임계점·경계 샘플링·반대 규칙·이질 분야 교차를 비교한다.
탐색→발견→인과적 이해(실제 개입·반사실·대조 snapshot과 인과 경로, 추정과 관측 분리)→변형(규칙 반전·제약 해체·상태 교차·의도적 파괴의 격리 실험)→창작 문법 외재화→재투입. 반복 패턴을 사용자 편집 가능한 노드/수식/레시피/규칙으로 pin·버전·재사용; 숨겨진 선호 학습만으로 대체 금지. 개인화는 편의와 창작 다양성 분리. 내부 L0~L4/권한/분기 등은 필요할 때만 노출. 생성된 축은 사용자가 익힌 mapping을 무단 변경하지 않으며 보호 편집은 ARCHITECTURE의 Override 규칙 준수. DDSP/미분 가능 연산·역설계는 선택적 연구 후보로, 전 엔진 미분 가능 강제 금지. P2에서 실제 A 수직 요구로 평가; 수동 대조 및 통제감/편집 비열등 실패시 자동화 축소.

---

2026-12-06 · 사용자 요청에 따라 V2와 RENAT AI에 통합하는 공통 설계. 구현·효과·수치 기준은 검증 전. [LCE-01](LIVE_CREATIVE_EXTENSIBILITY.md) 및 [AQB-001](ARTISTIC_QUALITY_BENCHMARK.md)의 보완 계약이며 기존 UCE, IR/UCR, ABI, UISurfaceSpec, Experiment Record, 개인 registry를 재사용한다.

## 1. 목표와 불변 원칙
표현 가능한 전체 공간의 개방성과 인간이 지금 탐색할 수 있는 공간을 분리한다. 기능의 무한 생성, 프롬프트 의존, 고정 프리셋 강제 중 어느 것도 목적이 아니다. 인간은 조작하면서 의도하지 않았던 현상을 발견할 수 있어야 하며, 이미 배운 기술을 다른 작품에 이식하고 정확히 재현할 수 있어야 한다. 범용 기본 파라미터 목록을 모든 작품에 강제하지 않는다. 검증된 기존 도구/전문 파라미터의 자발적 재사용은 허용한다. 원시 포트/코드/정밀 편집과 무목적 실험은 항상 남긴다. AI는 미적 결정을 대신하거나 창작 가능성을 비가역적으로 삭제하지 않는다. 필수 안전·물리·실행 계약과 선택 가능한 예술적 제약을 구분한다. 전문 작품 품질은 AQB의 독립 게이트이며 탐색 편의로 상쇄하지 않는다.

## 2. 창작 공간의 계층
- L0 실제 실행 공간: 전체 Creative IR/코드/노드/타입화 포트와 모듈 파라미터. 항상 접근 가능; AI 없어도 실행.
- L1 안정적인 조작 문법: 선택/연결/편집/정밀 숫자 입력/매핑/자동화/비교/분기/잠금/Undo. 의미·단위·조작 방향은 안정적. 공통 문법이지 모든 작품의 공통 미적 파라미터가 아니다.
- L2 작업 공간: 현재 선택, 매체, 사용자 목표/열린 선택, 능력 registry 및 실제 관측으로 구성하는 임시 탐색 축·제약·후보. 빈 작품에서도 구조적 출발점, 작은 실행 가능한 실험과 예시를 제공한다. 장르나 완성물 강제 금지.
- L3 확장: 기존 능력 재조합, 파라미터 매핑, 새 모듈 생성, 새 제약/법칙 연구. 현 공간의 경계를 넘어갈 때 LCE를 사용; 기존 작품을 자동 변경하지 않는다.
- L4 축적: 사용자가 고정한 공간/도구/매크로를 프로젝트 및 개인 registry에 버전 관리. 여러 작품에 재사용하거나 변형한다. 검증된 범용 자산 승격은 선택 사항.

## 3. 탐색 루프 및 시작 조건
사용자 선택/작품 상태/직접 요청 또는 빈 캔버스 → 기존 능력과 열린 의도 조회 → 의미 있게 다른 탐색 방향 2~4개(초기 실험값, 강제 아님) → 실제 작은 후보 실행·관측 → 사용자 비교/조작/부분 선택 → 국소 확대, 새로운 방향, 구조 자체 변경, 원시 편집 중 선택 → 채택/거부/보존 → 재사용 가능한 경험.
탐색은 요청형이 기본이며 사용자가 허용한 때만 선제 제안. 재생/연주/집중 작업 중 모달 인터럽트 금지. 무목적 모드에서는 의도나 미적 점수 강제 금지; 기존 작품이 없으면 중립적인 실제 작은 씨앗(예: 장/규칙/신호/형태), 가져온 자산, 빈 시작을 선택 가능. 단순히 챗으로 아이디어를 나열하는 것이 아니라 조작 가능한 실행 후보를 제공한다. 후보는 현재 revision에서 격리된 분기로 실행하고 실패/미실측/예측/저해상도 결과를 명시. 적용은 명시적 선택; 여러 후보의 구성 요소만 취할 수 있다.

## 4. 창작 축(creative axis) 설계
축은 raw parameter 자체 또는 여러 파라미터와 실제 구조 변환을 연결하는 편집 가능한 매핑이다. 상위 의미(예: 결속/불안정/기억)와 실제 인과의 대응을 기록한다. 연속 노브와 이산 구조 교체는 분리한다. 임의 정규화로 물리 단위를 숨기지 않는다. 축의 매핑, 실제 단위, 범위, 안전범위, 기본값, nonlinear curve, rate/smoothing, 영향 대상, 독립성, 관측 근거를 확인 가능하게 한다. 원래 변수와 수식을 직접 수정할 수 있어야 한다. 축이 여러 매체를 바꿀 경우 어떤 공통 원인과 관계를 구현하는지 명시; 무관한 동시 변경을 인과로 부르지 않는다.
최소 후보 생성: 모듈 스키마 및 그래프 의존성 확인 → 기준 상태와 여러 seed/시간 구간에서 작은 perturbation/sweep → 출력 특징 변화와 비용·불안정성·제약 위반 측정 → 중복 후보/무반응 후보 표시 → 사람이 선택한 축으로 편집 가능한 매핑 제안. 연속형은 국소 민감도/유한차분, 상호작용/비선형은 제한된 교차 샘플·다른 상태 및 범위 확인, 이산/위상 변화는 분기 비교. 필요 시 Jacobian/SVD·feature correlation·Morris/Sobol 등은 비용 대비 효과 검증 후 선택; 지각적 특징은 매체별로 검증하며 보편적 미학 좌표로 취급하지 않는다. 작은 변화에도 큰 결과가 생기는 구간은 확대 탐색, 히스테리시스/상태 초기화/확률성을 표시. 중복/무반응은 숨김 제안이지 삭제가 아니며 의도에 따라 중요해질 수 있다. 자동 조작 중 사용자가 익힌 축 의미나 방향을 재정의하지 않는다.

## 5. 다양성·발견·제약
국소 미세조정, 구조적 변이(그래프/규칙/매핑 변경), 낯선 원리 전이의 후보를 구별한다. 초기에는 결정론적 small sweep/seeded sampling/거리 기반 다양성 선택, 사용자 anchor 주변 확대, 직접 분기부터 구현. 고차원 탐색은 필요한 경우 quality-diversity/MAP-Elites, active preference learning, manifold visualization 등을 실험 대조 후 채택. feature distance는 참신성의 대리 지표일 뿐이며 평가·노출을 단일 미적 모델로 최적화하지 않는다. 익숙한 후보/의도에 부합하는 새 후보/의도 밖 후보의 노출을 선택 가능하게 한다. 사용자에게 무관한 추천을 반복하지 않는다. 미학적 모호성·오류처럼 보이는 유용한 현상을 보존할 수 있다.
제약은 사용자 선택의 수정 가능한 작품 규칙(예: 반복 제한, 공통 원인, 자원 보존, 특정 매체 독립성)으로 표현. 적용 범위, hard/soft(예술적 hard는 사용자가 해제 가능), 위반 관측, 충돌, 유효 기간, 해제/분기/비교를 제공. 안전·권한·실시간 한계는 우회할 수 없다. 제약을 없애거나 반전하여 새 공간 탐색. 가능한 규칙만 실행하며 구현되지 않은 제약은 가설 표시.

## 6. 최소 논리 데이터 계약 (기존 구조 확장, 새 저장소/런타임 금지)
CreativeSpace view: stable space_id/version, project/branch/base_revision, source capability refs+version, intent/open choices, axis refs, constraint refs, anchors/candidate refs, lock/pin/visibility/interaction policy, budget/provenance. 저장된 view는 Creative State/UISurfaceSpec의 투영이며 정본 그래프의 복제 금지.
Axis: stable axis_id, label/semantic claim, raw target refs+units, mapping source/version/type, admissible domain/validity conditions, default/anchor, update mode/smoothing, observed effects/evidence/uncertainty, lock/migration. 파라미터·매핑은 기존 typed command/ABI를 사용한다.
Constraint: stable ID, type/predicate/penalty, scope, author, applicability, status/evidence, user-editable, expiration/conflict.
Candidate: existing Experiment Record/graph diff, base revision, seed/state/dependency hashes, preview refs/quality, measured features/cost/error, explanation, adoptable components. 동일 renderer/engine에 실제 실행하고 AI 텍스트를 증거로 쓰지 않는다. stale revision은 재기반 또는 새 분기; 원본 덮어쓰기 금지.
UI/작품 버전·축·자동화·MIDI/OSC/센서 바인딩·키맵·단위를 pin한다. 의미 변경은 새 version/axis ID 또는 명시적 migration과 diff; 숨겨진 재매핑 금지. 상태 저장/재열기/AI 단절/Undo/redo/복구를 시험. 소스·실제 포트 접근 가능, opaque는 표시.

## 7. 책임 및 자원
Table: 실제 상태/실행/관측, 격리 후보와 비교, 직접 조작, 제약 enforcement, UI 카탈로그/기존 transaction 및 version pin, 사용자 승인. AI: 의도/미지 가능성 발견, 축/제약/실험 가설, 원리·모듈 연구/합성, 탐색 전략, 의미/근거 설명, 경험 일반화. standalone은 같은 계약으로 지원 가능한 직접 편집/실행을 제공; Table과 동일한 UI를 복제하지 않는다. 결정론적 샘플링/렌더/측정/클러스터링/검증은 도구; LLM은 의미 및 연구 판단 중심. Preview는 낮은 해상도/짧은 길이/캐시/증분 실행 허용, 품질 판단은 최종 해상도·실제 시간 조건에서 재검증. 사용자 예산, 중단, GPU/CPU/RAM, cold/warm, 음향 callback 비차단, 자율 설치·외부 전송·비용 권한 유지. ICP: 측정 이점 없는 후보 최적화나 새 에이전트/별도 그래프/기억 금지.

## 8. 구체 사례 (고정 기능 목록이 아님)
A. 빈 장면에서 입자 흐름/자기조직화/재귀/붕괴의 실제 작은 실험. 선택한 규칙의 결속·임계성 축을 관측 기반 생성, 주변에서 탐색하다 선택한 상태와 노드 구조를 저장; 조명/재질/카메라 전문 편집으로 최종 작품 polish.
B. 합성기에서 raw FM ratio/index/envelope를 유지하면서 지각적 거칠기·시간 변화·스펙트럼 밀도 축을 실제 오디오 sweep으로 후보화. 음량 차이가 선호를 왜곡하지 않도록 비교용 레벨 매칭; aliasing 및 latency 검증. 새 비선형 합성은 LCE; 기존 Operator식 숙련도와 직접 수치 제어 보존.
C. 자원 경쟁 다매체: 공통 자원 배분/회복 규칙의 변화가 음향 밀도·형태·빛에 미치는 실제 관계를 측정. 동일 희소성 라벨로 단순 매크로만 연결하지 않음. 개입/반사실 비교 후 독립적 매체 조정 및 규칙 잠금 가능.

## 9. ACS-001 — 인간 창작 능력 증진 벤치마크
별도 공통 프로토콜이며 AQB/LCE/기존 Creative Bench와 상호보완. 기존 잠금 시험 변경 금지. H1 탐색 구조가 blank-space 비용을 줄임, H2 고정/재사용 축이 숙련도 전이 개선, H3 구조적 다양성이 발견을 증가시키되 품질/주권을 떨어뜨리지 않음이라는 반증 가능한 가설.
대조군: 기존 전문 도구, Table 직접/LCE 요청형(동일 모델·기능·예산), ACS 전체, 필요시 AI 없음/고정 도구 패널/축 분석 없음/다양성 없음 등 ablation. 전문가·초보자·다매체 창작자 층화, 참가자 내 counterbalanced 순서와 동등 난이도 다른 brief; 열린 작업과 의도 작업, 빈 캔버스/진행 작품/새 분야, 처음 사용/반복 세션/지연 후 재사용. 교육시간·기존 숙련도·하드웨어/모델/자산·time cap 기록. 고정 시간 완성도와 최대 달성 품질 분리. 실패/포기/선택하지 않은 후보 포함.
지표: AQB 전문가 블라인드 품질(분야별 비열등), time to first meaningful artifact/first direct manipulation/polished output, 실제 서로 다른 원리/구조 발견 수(사전등록 rubric+독립 검토, 단순 seed 변이 제외), 탐색 coverage/diversity, 사용자 주도 결정/수정 성공·원시 구조 접근·AI 단절 replay, 인지부하(NASA-TLX 후보)/몰입/agency 자기보고, 다음 작품과 시간 지연 후 task transfer/재학습 시간, 인터페이스 churn/잘못된 자동 제안·무단 변경·비용/지연. 인간의 창작 능력 향상과 AI 단독 생성 품질을 구별. 사용자 편집 로그는 동의·최소 수집·로컬 기본; 기록 거부도 가능.
평가기준/표본/비열등 margin·통계·실패 처리/holdout을 시험 전 고정. 예술적 방향은 단일 점수로 승격하지 않음. hard gate: 권한/보호/rollback, 안정 mapping, 직접 편집, AI-free replay, 실제 증거와 예측 구분, AQB 해당 품질 게이트. 사전등록 효과/불확실성 보고; 시간 개선이 품질이나 주권 손실을 상쇄할 수 없다. 수치 목표는 pilot 후 사전등록, 아직 실측 없음.

## 10. 단계적 구현
S0 기존 IR/ABI/UI/registry/branch·Experiment Record 및 V1 자산 감사, fixture/논리 schema와 권한 확정; 기존 LCE 구현 우선과 충돌하지 않게 병행.
S1 기존 모듈 1개에서 raw 축+고정/Undo+저비용 sweep+실제 비교+선택적 채택+AI 없는 replay. 시각/음향 각각 최소 수직 경로.
S2 실제 sensitivity/interaction 측정, 의미 축 편집·원시 접근·제약/구조 분기, 빈 시작과 진행 작품의 탐색 UI; 다매체 인과 사례.
S3 미지 기술 LCE 연계, 개인 도구 pin/reuse/migration, 서로 다른 후보 탐색, AI 단절·자원 한도·실시간 회귀.
S4 ACS-001 pilot 및 고정 평가, AQB 병행 전문 작품 제작, 기존 workflow 대비 효율/품질/주권/숙련도 검증. 효과 없는 적응 기능 제거 또는 선택화.
S5 경험 일반화와 학습은 RENAT AI 기존 Dreaming/Experience/모델 승격 절차로 조건부 발전. 자동화나 가중치 학습을 ACS의 필수 선행 조건으로 삼지 않는다.
