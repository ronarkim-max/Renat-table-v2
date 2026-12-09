# Generative Creative Interface — 안정적인 편집과 적응형 UI

## 현행 적응형 편집 기준
[ACS](ADAPTIVE_CREATIVE_SPACE.md)와 [Override](ARCHITECTURE.md) 적용. 자동 축/제안은 보조, 수동 조작·사용자 수식·전문 파라미터·고정 매핑 동등 지원. P1 안정 기본 UI/직접 편집 먼저, P2 실제 요구에서 적응형 UI. 내부 계층·버전 복잡성 최소 노출, 충돌 대기 상태와 명시적 해결을 제공.

---

2026-12-05 · 적응형 UI 방향 확정, 외부 기술은 검증 조건부. 아래 상세 구현·시험 계획은 제안이며 구현 완료가 아니다.

## 1. 결정과 목표
기본 캔버스/뷰포트·선택·탐색·타임라인·저장·Undo/Redo·직접 편집은 언제든 사용 가능해야 한다. 작업 의도와 선택된 작품 요소에 따라 포트·노브·패널·간이 편집기를 추가한다. 사용자는 UI 변경을 미리 보고 고정·거부·되돌릴 수 있으며 포커스와 진행 중인 편집을 보존한다. AI 모델이나 외부 서비스가 끊기면 로컬 기본 편집기와 저장된 상태로 계속 작업한다. [결정 계보](DECISIONS.md).

| 후보 | 역할 및 편입 기준 |
|---|---|
| A2UI | 선언형 교환 프로토콜의 첫 비교 후보. 실제 V2 렌더러·버전·사용권·카탈로그·typed action·로컬 지연을 검증해 어댑터로 채택할지 결정한다. [공식 사양 저장소](https://github.com/a2ui-project/a2ui) |
| Diffusion UI | 시각·상호작용 가설 후보. 공식 접근 경로 및 사용권, 픽셀·구조·행동·히트 영역의 일치, 프레임/입력 지연, 접근성, 상태 재현을 실제 프로젝트에서 검증한다. |
| Gestalt 등 디자인 AI | 디자인 시스템·컴포넌트·레이아웃 제안 후보. 정확한 제품·버전·공식 문서부터 식별하고 제공 형식, 반출·권리, 브랜드 일관성, 접근성, 교체 가능성 및 편집 품질을 확인한다. 실행과 편집 권한은 Table에 둔다. |

## 2. 내부 UI 계약과 A2UI 어댑터 후보
- 공식 A2UI 프로토콜·렌더러를 우선 평가하고 실제 V2 프런트엔드 및 지원 버전에 맞춰 어댑터를 선택한다. 버전·카탈로그·의존성을 고정하고 호환성 및 라이선스를 검토한다. A2UI는 선언적 구조/데이터/행동 교환이며 임의 신규 컴포넌트를 발명하거나 DSP를 실행하는 모델이 아니다.
- AI 또는 Module Protocol → 내부 UISurfaceSpec 검증 → Surface Manager → Renat Creative Component Catalog → 제품 렌더러. A2UI를 채택하는 경우에만 변환 어댑터를 통해 이 경로에 진입한다. Surface의 데이터 모델은 Creative State의 투영이며 정본이 아니다.
- 역방향: 사용자 입력 → 등록된 로컬 핸들러 → capability ABI 검증 → typed command/transaction → 엔진 적용 → 상태·관측 갱신. AI 해석이 필요한 사건만 비동기로 agent에 전달한다. 표준 이벤트/함수와 자체 로컬 실시간 바인딩을 구분한다.
- 모델/공급자/전송에 독립적인 내부 UISurfaceSpec(설계 후보)을 둔다. surface ID, catalog version, project/branch ID, stable component ID, capability ID/parameter path, 타입·단위·범위, state revision, action 권한, update policy, provenance를 표현한다. A2UI는 교환 어댑터이며 내부 상태 계약을 대체하지 않는다.
- 엔진→UI의 고빈도 계측/미터/스펙트럼/영상은 기존 렌더 버퍼·핸들·구독을 이용한다. 모델 토큰이나 JSON 스트림을 샘플/프레임마다 생성하지 않는다. UI 갱신과 엔진 연산을 분리하며 입력은 로컬 큐/자동화·prepare→arm→commit 등 기존 시간 계약을 사용한다. 연속 조작에 단위·보간·스무딩·타임스탬프를 적용하고 Undo는 제스처 단위로 합친다. AI 중단/네트워크 단절에도 이미 로드된 조작 패널은 기능한다.

## 3. Renat 전용 카탈로그
초기: 버튼/슬라이더/노브/선택·토글·XY pad·곡선 편집기·관측 그래프·미터·파형·스펙트럼·미디어 미리보기·실험 비교 카드. 기존 V1/내장 컴포넌트를 감사하여 재사용하고 누락분만 개발한다.
확장: 노드/포트 편집, 시퀀서/타임라인 부분 뷰, 2D/3D 조작, 등록된 작품 모듈의 파라미터, 분기·계보·실험 증거, 다매체 매핑 및 매크로, 플러그인 파라미터. 모든 행동은 등록된 capability와 실제 실행 상태를 참조한다. 무단 코드 실행/권한 변경은 불가.

## 4. 실제 사용 시나리오
- 창작 의도: 소리와 절차적 형상의 상호작용을 탐색하면 현재 그래프의 실제 형상의 간격·회전·음향/영상 매핑을 검색하고, 유효 파라미터만 연결된 조작 패널을 생성한다. 시각 관측과 음향 미터를 함께 표시한다.
- 실험: 변이 후보·대조군·실제 결과·예측을 구분해 비교 UI를 생성하고, 분기 생성/실행/채택은 동일 트랜잭션으로 수행한다.
- 발견→도구화: 반복 조작이나 유용한 복합 매핑을 단일 매크로/커스텀 조작 도구로 승격한다. 실제 그래프/코드와 테스트가 있는 capability로 등록하고 UI만 생성한 경우 새 엔진 기능을 만들었다고 하지 않는다.
- 직접 창작: AI 없이도 생성된 패널을 편집·고정·공유·재사용한다. 작업 맥락/선택 노드 변화에 맞추어 후보 패널을 제안하되 현재 조작을 방해하지 않는다.
- 개인화: 동의받은 UI 채택/거부/편집 로그를 PERSONAL_EVOLUTION의 개인 능력 계층에 연결한다. 편의 학습과 새로운 창작 방식 탐색을 분리한다. 프로젝트에는 카탈로그/레이아웃/능력 버전 및 바인딩을 고정하고 재열기/내보내기 시 재현한다.

## 5. 검증 및 신뢰 경계
스키마·등록 컴포넌트·함수 allowlist, 권한·타입·단위·범위·state revision 검사, 잘못된 경로/삭제된 노드/오래된 업데이트/중복 이벤트 처리, 과다 생성 제한, UI 오류 격리, 키보드 접근성 및 레이아웃 안정성, 원본 보호 및 Undo/Redo. 위험한 변경/실험 비용/외부 전송은 기존 승인 정책을 따르며 UI가 권한을 새로 발급할 수 없다. 신규 컴포넌트 코드 생성은 별도 샌드박스·테스트·승인·버전 등록 경로에서만 수행한다. 생성형 UI가 실패하면 기본 UI로 복귀한다.

## 6. 단계별 계획
UI0 (G0): V1/V2 UI·상태·capability 감사, 공식 A2UI 버전/렌더러/카탈로그 비교, 스키마/명령 경계·local binding 수직 시제품.
UI1 (G1): 작품 선택/맥락에 따른 동적 패널, 실제 오디오/시각 제어, 검증·고정·Undo·offline fallback.
UI2 (G2): 다매체 매크로와 실험/분기/증거 UI, 저장·재사용·사용자 편집, Genesis/Fusion 실제 연결.
UI3 (G3): 개인화된 UI/도구 라이브러리, 새로운 컴포넌트 개발 후보·독립 평가·롤백, EVOLVE-001 연결.
UI4 (G4 또는 병렬 연구): Diffusion UI/Interface World Model 공개 후 공식 SDK/API/모델 접근성, 라이선스, 로컬/클라우드 자원, 지연, 상태 일관성, 접근성, 재현성 확인. 출시 여부만으로 자동 채택하지 않는다. 조건 충족 시 대안 인터페이스 형태·상호작용 프로토타입을 생성하고, 의미 있는 UI 구조·상태·히트 영역·행동을 기존 검증 가능한 UISurfaceSpec/카탈로그/ABI에 연결한다. 픽셀 생성 자체를 실제 엔진 제어로 간주하지 않는다. 이미지→구조 변환 또는 신규 컴포넌트 생성은 별도 연구이며 자동 변환 가능성을 전제하지 않는다. 실패 시 내부 카탈로그 기반 기본 편집과 생성 UI를 유지. Gestalt 등도 동일 기준선과 비교.

## 7. UI-001 수용시험 (미실행)
동일 실제 작품에서 기본 편집기와 내부 적응형 UI를 비교하고, 각 외부 후보의 추가 이점을 분리 측정: 의도→패널 생성→실제 파라미터 연결→연속 조작→관측→분기/Undo→저장/재열기→다른 작품 재사용. 존재하지 않는 capability·잘못된 값·권한 위반 거부, agent 연결 중단/잘못된 UI에서 기본 편집 가능, stale state 및 중복 방지. p50/p95/p99 입력→엔진 적용/가시 반영 지연, audio xrun, frame time, CPU/GPU/메모리, 모델 호출/토큰, 과제 시간·오류·사용자 통제 비교. 기준 수치는 기준선 실측 후 독립 고정하며 성능 향상을 사전 보장하지 않는다. Diffusion UI 도입 시 같은 시험과 픽셀/구조/행동 일치성 시험을 추가한다.

## 공식 참고
- https://github.com/a2ui-project/a2ui
- https://github.com/a2ui-project/a2ui/blob/main/specification/v1_0/docs/a2ui_protocol.md
- https://a2ui.org/concepts/catalogs/
- https://a2ui.org/concepts/data-flow/
- https://a2ui.org/concepts/actions-and-functions/
기존 Creative State, Native Convergence, Renat AI Substrate, Personal Evolution을 보존한다. 실제 설치·구현·벤치마크는 수행하지 않았다.

## 2026-12-05 모듈 정의로부터 자동 UI
[LCE-01](LIVE_CREATIVE_EXTENSIBILITY.md)의 Module Protocol metadata를 기존 UISurfaceSpec/카탈로그에 매핑하여 노드, port, parameter, 기본 편집 UI를 자동 구성한다. AI가 필요할 때만 복합 패널 생성; A2UI는 외부 교환 어댑터의 첫 비교 후보. 파라미터는 실제 local binding 및 modulation, live/rebuild update policy, stable ID/version/revision, 타입/단위/범위 검증을 공유한다. 포트 추가·UI 수정은 증분 diff, preview/commit/undo; 사용자 직접 편집 및 AI 없는 실행 유지. UI-001과 LCE-001 연계; 기본 UI 생성 1초 목표는 실측 전 가설.

## ACS-01 탐색 인터페이스
[공통 명세](ADAPTIVE_CREATIVE_SPACE.md) L1/L2. 기존 카탈로그로 raw control/의미 축/실제 후보 비교/constraint scope/anchor/부분 채택/원시 구조 접근을 제공. 관측된 mapping과 단위·범위·근거·미실측을 표시, 연속 제어와 topology 변경 구분. 사용자 pin, ID·조작 방향·자동화·키맵 유지 및 명시적 migration. 비동기 후보는 집중 작업을 방해하지 않으며 요청형 기본, opt-in 선제 제안. AI 단절에도 저장된 UI가 실행·편집 가능. 기존 UI 후보는 이 계약을 만족할 때만 활용.
