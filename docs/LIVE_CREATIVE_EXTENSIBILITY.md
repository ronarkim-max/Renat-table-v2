# Live Creative Extensibility — RENAT AI × Renat Table V2

## 현행 LCE 우선 경로·실행 경계
2026-12-06 최종 외부 검토 반영 · 현행 개발 지침. 아래 개정 사항이 이전 실행 순서·시간 목표와 충돌하면 우선한다. 기존 목표·권한·잠금 평가·역사 기록은 보존한다. 이는 설계 확정이며 구현/실측 완료가 아니다.
A(기존 검증된 빌딩블록 재조합) → B(필요한 제한된 수식/셰이더/DSP/코드 합성)를 우선 검토. 적합하지 않은 이유를 기록하면 C(외부 의존성 흡수)/D(신규 알고리즘 연구) 가능. C/D의 신규 설치·실행/비용/네트워크·연구 자원은 기존 명시 승인 범위 확인; 범위 밖은 별도 승인. 타입/포트/단위/스키마 결정론적 생성·컴파일러 검사 → 격리 실행·관측/오류 → 모델의 국소 수정 → 재검증. 권리/공급망/버전 잠금, 자원(시간/CPU/GPU/RAM/VRAM/IO/프로세스/오디오 deadline) 및 재시도 상한을 과제별 시작 전에 명시하고 집행. 초기 정책 제안: 자동 수정 최대 2회, 총 3회 시도, 별도 승인으로 예산 확대 가능; 실제 p50/p95와 실패 비용에 따라 사전등록 정책 개정. 한도 초과·권한 불명·타임아웃·검증 실패 시 중단, 임시 상태 폐기/격리, 기존 유효 graph/revision·출력 보존, 원인 및 A/B 대안/수동 경로 표시. 미검증 코드는 정본/실시간 경로 투입 금지; sandbox도 완전 안전 보장 아님.
기존 재사용 10초/단순 변경 1분/일반 5–10분/복잡 60분은 역사적 탐색 가설로 보존하고 현행 보장/SLA/일률 완료 게이트로 사용하지 않는다. 경로·복잡도·cold/warm·preview/creative-ready/production-ready별 측정 및 실패 포함. 사용 중단/rollback은 별도 수용시험. P0 최소 계약·격리, P1 AI 없는 작품 A 기본 루프, P2 실제 창작에서 본격 LCE. 보호 충돌 시 [아키텍처](ARCHITECTURE.md)의 원본 우선 및 충돌 대기 규칙 적용.

---


**V2-NATIVE-01 적용:** [AI-native 독자 실행 설계](UNIVERSAL_CREATIVE_ENVIRONMENT.md)가 제품 범위를 정의한다. 이 문서가 공통 계약의 유일한 정본이다. 외부 전문 앱 없이 실행되는 핵심 경로를 실증하며 A2UI·Diffusion UI·Gestalt는 [후보 검증](GENERATIVE_UI.md)을 거친다. 기존 계약 필드와 시험 목표는 유지하며 구체 스키마 버전은 공동 시험 후 고정한다.
2026-12-05 · LCE-01 · 사용자 승인 설계 방향. 구현·성능 실측은 아직 미검증.
이 문서는 두 제품이 공유하는 확장 계약의 정본이다. 기존 Creative State/Typed Creative IR, Capability ABI, UCR, Native Convergence, 내부 UISurfaceSpec, 거래/Undo 및 개인 능력 레지스트리를 확장하며 대체하거나 복제하지 않는다. 구체 스키마/백엔드는 공동 호환 시험 후 버전 고정한다.

구현 브랜치의 [실행 명세·수용 시험](V2_EXECUTION_CONTRACT.md)과 [구현 현황](IMPLEMENTATION_STATUS.md). (이전 L0 시제품 `lce/`는 코어로 대체되어 git 기록에만 있다.)

## 1. 목적과 사용자 경험
Creative Universality: 미리 내장하지 않은 창작 방법도 대화와 직접 편집을 오가며 구현한다. 사람이 아이디어를 제시하면 RENAT AI가 원리·방법·한계를 설명하고, 사용자가 선택하면 승인 범위 내 기술 설치/코드 작성/어댑터/포트/파라미터/노드/UI/검증/현재 작품 삽입까지 수행한다. 사용자는 AI 없이도 편집·실행·복원할 수 있다. 후속 요청은 모듈의 정의와 연결을 함께 증분 변경한다. 예시: 곡선·변환·메시 조합으로 절차적 형상 → 실제 포트/노브 바인딩 → 모듈 후속 변경 및 직접 편집. [이전 신경 동역학·EEG 사례](https://github.com/ronarkim-max/Renat-table-v2/blob/119b0c7dfa74e8b96115ecaef43b3b07966cfb5b/docs/LIVE_CREATIVE_EXTENSIBILITY.md#1-목적과-사용자-경험)는 선택적 연구 예시로 보존한다. 임의 아이디어의 물리적·계산적 실현 가능성은 별도 판단한다.

## 2. 책임과 최소 구성
- RENAT AI: 단일 지능/정책 주체. 의도 분석, 연구, 기술 선택, 코드·명세 합성, 개방형 진화의 탐색·후보 계획과 역설계, 실행 관측에 기반한 수정, 미학적 공동 탐색, 경험 학습. 기존 Genesis Intelligence Core/Creative World/Experience & Evolution/Adaptive Compute에 흡수. 별도 상시 에이전트 조직, 중복 기억/모델 라우터/하네스 금지. 외부 교사·모델은 선택적이고 교체 가능한 지원이며 실제 독자 능력과 구분.
- Table: Creative State/작품 revision의 정본. 공통 ABI/IR·그래프·다중 속도 시간/상태/자원·노드/UI·실행·권한·거래·복구의 결정론적 담당. 독립 실행과 Table이 동일 모듈 규격 및 시험 fixture를 공유한다. 별도 모듈 버스/스케줄러/레지스트리/편집기를 중복 개발하지 않는다.
- 외부 기술: AI가 직접 선택하는 연산 라이브러리/패키지/컴파일러 등 실행 자원. 설치 및 권리·호환성 확인 후 선택적으로 사용. 외부 에이전트 프레임워크를 필수 의존성으로 삼지 않는다. 외부 앱 없이 핵심 창작 경로 작동; 작품별 신규 라이브러리는 허용. 불투명한 엔진은 opaque island로 표시하며 내부 제어를 과장하지 않는다.

## 3. 단일 적응형 Capability Synthesis Loop
의도·제약·권한·현재 revision → 기존 registry/경험/원리 탐색 → 구현 경로 선택 → 소스/문서/실제 API 분석 → 격리된 환경·코드 및 명세 → 실행/측정/독립 검증 → stage/preview → 안전 경계 commit → 직접 편집/추가 요청 → 경험 기록.
A 기존 능력 재조합, B 직접 코드/수식/DSP 합성, C 외부 라이브러리/CLI/API 흡수, D 새로운 연구/알고리즘 개발. 가장 싼 검증 가능한 경로를 AI가 선택한다. 결정론적 설치/빌드/스키마 검사/테스트는 도구가 수행한다. 고정 단계의 중복 추론 금지. 실패 시 API 문서와 오류 기반 제한된 수정, 시간/토큰/자원 상한 및 중단/취소. 기존 재생 유지. 시간 예산 초과 시 가능한 안전한 부분 결과·정확한 차단 이유·대안 제시; 미검증 모듈을 성공으로 표시 금지.

## 4. 공통 RENAT Module Protocol (논리 스키마, 기존 ABI의 확장)
- 안정 module ID/version/hash, source/entrypoint/runtime/ABI version, capabilities 및 프로젝트 revision, dependency lock(플랫폼/버전/해시), asset references/rights/provenance, 사용 권한·자원·부작용, 테스트와 증거.
- 포트 stable ID/direction/type/shape/unit/coordinate/time domain/rate/timestamp/latency/buffering; signal/event/tensor/texture/geometry/field/graph/table/state/custom typed payload. 고유 구조 보존, handle 기반 전송 및 검증된 변환기; 자동 손실 변환 금지.
- parameter stable ID/type/default/range/unit/update mode(live/rebuild)/modulatable/smoothing/validation. parameter는 기존 모듈레이션 입력과 동일 경로. 재구성 필요 파라미터와 실시간 제어 구분.
- lifecycle init/process-or-step/event/reset/cancel/health/dispose; snapshot/restore 및 state migration 가능 범위, deterministic/seed, offline/realtime/batch 지원. 모든 모듈이 모든 lifecycle을 지원한다고 가정하지 않는다.
- UI는 schema 기반 기본 노드/컨트롤 자동 생성, 기존 UISurfaceSpec 및 카탈로그에서 필요에 따라 커스텀 패널. UI는 정본이 아니며 typed command/transaction으로 편집. 모든 기능은 기본 UI/코드에서도 접근 가능.
- AI 생성물은 source/manifest/lock/tests/evidence를 프로젝트 또는 개인 registry에 저장. 프로젝트별 version pin, 변경 preview, protected range, 원자적 graph diff·undo/redo·부분 채택·분기·export/reopen/rollback. 호환되지 않는 state 변경은 안전한 reset/새 분기 및 사용자 통제. concurrent edit는 revision 비교 후 충돌 해결; 조용히 덮어쓰지 않는다.
- 실행 가능한 초안(이 브랜치: `01-draft.2`, 임시 공동 기준·미고정): [contracts/lce-01](../contracts/lce-01/README.md)의 스키마·공통 conformance 도구·합성 fixture를 Table과 RENAT AI가 같은 파일로 사용한다. 주의: PR #5와 RENAT AI `genesis/lce-01`은 `01-draft.1`+관측값 실패 메시지(ee76fc7/8d2a483)로 별도 진행 중이며 아직 draft.2와 합쳐지지 않았다([HANDOFF](../HANDOFF.md)). 양쪽 실행 보고서가 일치하기 전에는 호환 완료로 표시하지 않는다.

## 5. 실행과 품질
기존 UCR에 native realtime, 격리 script/worker, GPU, optional external API/CLI의 실행 방식을 선택적 추가. Python은 프로젝트별 환경 및 캐시(uv 후보), 실제 보안 격리는 OS 권한·파일/네트워크 제한·CPU/GPU/RAM/시간 한도. 임의 설치 스크립트/공급망, 출처·라이선스·SBOM·플랫폼 확인. 신뢰된 API introspection은 격리 환경에서 수행하고 서명만으로 의미·안전·단위를 추정하지 않는다. 외부 문서/코드는 비신뢰 데이터. 비밀/개인 데이터 외부 전송 및 비용·권한 확대는 별도 승인.
오디오 callback에서 LLM, IPC wait, I/O, 할당/컴파일 금지. 외부 계산은 timestamped buffer/event, asynchronous worker, precompute/cache 또는 offline; 필요 시 resampling/보간 및 피드백 지연 계약. 준비→검증→안전 경계 교체; 실패/crash/timeout은 격리 및 마지막 정상 버전 복귀. 기존 작품 정밀도·상태·지연·사용자 직접 편집 보존. Faust JIT는 DSP 후보(기존 엔진과 비교, 라이선스/실시간 검증 후); Wasm 등 추가 런타임은 실측 이점이 있을 때만.
Preview(기본 실행과 최소 안전/정확성) → Creative-ready(편집/포트/상태/저장) → Production-ready(필요시 최적화/깊은 검증). 단계 표시, 검증되지 않은 품질 주장 금지. 타입/단위/원본 API 대조·수치 오차/경계/property/state 테스트, 보안/리소스/재현/실시간 측정; DSP는 응답·앨리어싱·xrun 등 실제 요구 기준. 미학은 인간과 AI 공동 판단. 평가기·권한·holdout 변경 금지. 증분 재빌드·영향 범위 테스트·콘텐츠 해시 캐시로 속도 향상.

## 6. 연구 원리 선별 및 학습
ToolMaker/ToolRosella(저장소→도구), Repo2Run/Graph2Env(환경 복구), FuncNodes/magicgui(타입→UI), ChopChop/llguidance(제약 생성), Incant Audio/Faust(DSP 합성), ToolArena/Hypothesis/EvolveTool-Bench(실행/회귀 검증), FMI(시간·상태 계약), DreamCoder(라이브러리 학습)에서 원리만 선별. 프로젝트별 직접 도입은 실제 코드·라이선스·가용성·비용·비교군 검증 후. 후보명은 설치 결정이나 성능 보장이 아니다. 기존 AI Dreaming에서 반복되는 어댑터/코드/오류 해결 패턴을 추상화하여 registry 후보로 등록하고 독립 holdout에서 속도·품질 이점을 검증. 경험 검색과 가중치 학습 구분, 권리 및 사용자 동의 확인, 별도 모델 승격 기준 유지. 임시 작품 모듈은 공용화 자동 강제 금지.

## 7. 공동 로드맵 및 검증 LCE-001
L0: 기존 코드/IR/ABI/시간/권한/UI/Code Mode 및 V1 자산 감사; 양쪽 구현 브랜치의 계약 버전 및 fixture 고정. L1: 외부 Python 함수/상태ful step 모듈을 수동 최소 명세로 등록, 자동 UI, 직접 연결, 재열기/undo/rollback; 본체 재빌드 없음. L2: RENAT AI 자연어→새 모듈 실제 설치/생성/검증/적용, 후속 포트 변경, live/offline 경로. L3: 여러 속도·매체 간 양방향 연결, crash 격리, 증분 검증·캐시·예산·DSP 후보 비교. L4: 사전 미지 분야 holdout 및 인간 직접 편집, AI 단절/교체, cold/warm 비교, 실패 포함. L5: 경험 재사용/추상화·학습으로 시간·성공률 개선; 공용 등록은 독립 검증 후.
시간 목표(실측 전): 재사용 <=10s; 기본 UI 생성 <=1s; 단순 기능/포트 <=1min; 일반 호환 라이브러리 창작 가능 통합 5–10min(장기 5min); 복잡한 초기 통합 <=60min 목표, 불가능한 사례 별도. 완전 연구/다운로드/고성능 최적화에 일률 시간 보장 없음.
벤치마크: 사전등록 미지 패키지/분야(신경과학, 경제, 생태, 물리, 기하, DSP, 센서, 가상 법칙), 미리 작성한 adapter 금지. 고정 하드웨어·모델·네트워크·예산·평가, cold/warm/재사용 구분. 대화 후 승인된 실행 시작부터 실제 유효 노드/출력/편집 성공까지 wall time, 최초 preview와 creative-ready 분리, 설치/추론/빌드/검증 breakdown, 실패율 및 p50/p90/p95·토큰/비용/자원, 원본 일치·재현·사용자 편집/AI 없는 replay, 오디오 dropout 및 코어 재빌드 횟수(목표 0). 동일 모델로 공통 기반 유무 대조, 동일 하네스에서 모델 비교. 잠금 시험/권리/안전/원본 보호/회귀 실패는 시간 이점으로 상쇄 불가. 수치는 목표이며 결과 미실측.

### 독자 실행 및 양쪽 호환 확인
Table에 저장한 대표 작품을 외부 전문 앱이 설치되지 않은 환경에서 재열고 실행·수동 편집·저장·Undo·rollback한다. AI를 끊고 같은 출력·상태를 재현하며, 지원하는 모듈은 standalone과 같은 계약·시험 자료로 결과를 비교한다. 모듈 실패, stale revision, 누락된 선택적 의존성을 따로 시험한다. UI 후보를 제거한 기본 경로도 확인한다. 통과 여부와 허용 오차는 실제 증거로 기록한다.

## ACS-01 연계
[Adaptive Creative Space](ADAPTIVE_CREATIVE_SPACE.md)는 LCE의 대체가 아니다. 기존 능력·실제 축 탐색을 먼저 활용하며 새로운 구조가 필요할 때 LCE A/B/C/D 경로를 호출한다. parameter mapping/constraint/candidate는 기존 IR/ABI/UISurfaceSpec/Experiment Record/transaction으로 표현, 원시 제어와 독자 실행 보존. ACS의 새로운 축·제약·모듈은 실제 근거, revision, 사용자 채택 및 pin을 요구한다. LCE-001과 ACS-001, AQB-001은 별도 시험.
