# V2 실행 및 공동 계약 구현 명세

2026-12-05 · V2-NATIVE-01 / LCE-01 · 구현 브랜치의 설계 제안. 상위 계약은 [LCE-01](LIVE_CREATIVE_EXTENSIBILITY.md)과 [UCE](UNIVERSAL_CREATIVE_ENVIRONMENT.md)를 따른다. `lce-preview/0.1`은 호환성을 먼저 검증하기 위한 실험 버전이다.

## 1. 공통 Module Protocol과 UCR

Table이 저장 상태와 실행의 정본을 소유한다. CLI·기본 편집기·생성 UI·MCP·Code Mode는 동일 명령과 관측을 사용한다. RENAT AI의 Genesis Creative World는 같은 명세를 읽고 계획과 수정 후보를 제출한다. standalone은 동일 런타임 진입점을 호출한다.

| 계층 | 제안하는 구현과 불변식 |
|---|---|
| UCR 프로젝트 | `schemaVersion, projectId, branchId, revision, parentRevision, snapshotHash`. 안정 ID와 정규화 형식으로 객체·노드·자산·간선·시간·법칙·제약·seed를 저장. 분기와 revision은 단조 증가. 버전 미지원은 읽기 전용으로 열고 원본 바이트 및 알 수 없는 구조를 보존. 버전 변환은 별도 복사본과 진단을 쓰고 golden round-trip으로 검증. |
| 모듈 pin | `id/version/abi, source/entrypoint, runtime, contentHash, dependencyLock, assets, provenance, rights, permissions, limits, tests, evidence`. lock에 대상 OS/아키텍처, 정확한 버전·해시 및 라이선스. 작품 실행은 고정된 내용만 해석하고 이름이 같은 새 버전은 명시적 이관 요청을 사용. |
| 포트 | `id/direction/type/shape/unit/space/timeDomain/rate/timestamp/latency/buffering`. 오디오 버퍼·이벤트·텍스처·메시·필드는 크기와 소유권이 지정된 핸들로 전달. 단위/좌표/샘플 속도 변환은 명시적 노드. 0 지연 순환 거절, 지연 간선은 초기값과 최소 지연 포함. |
| 파라미터 | `id/type/default/range/unit/updatePolicy/smoothing/modulatable`. UI·AI·자동화가 같은 검증과 제약을 공유. 실시간 갱신은 제어 이벤트, 재구성이 필요한 갱신은 새 실행 계획. 예전 바인딩은 안정 ID로 유지. |
| 명령 | `targetId, expectedRevision, expectedSnapshotHash, commandId, operations`. 대상과 포트/권한/보호 범위 확인 후 순수한 diff 계산. preview는 원본과 외부 시스템에 쓰지 않음. 승인된 commit은 revision/hash를 다시 비교. 동일 ID 재시도는 실행 결과를 재사용. 값 덮어쓰기와 부분 채택은 승인한 연산만 적용. |
| 관측 | `runId/projectId/revision/moduleHash/backend/timeRange/seed, artifacts, measuredValues, status`. 측정·시뮬레이션·모델 예상·사용자 미학 평가를 따로 표시. unknown/cancel/timeout/crash 상태를 성공으로 보고하지 않음. |

원자적 저장은 검증한 임시 결과를 같은 파일시스템에 기록한 뒤 게시. 실패 시 직전 정상 스냅샷을 유지한다. 완성 경로는 저장 저널과 체크포인트로 undo/redo 및 복구를 제공한다. 모듈 상태 변환은 사전·사후 범위와 버전을 확인하며 실패 시 스냅샷 유지 또는 사용자 선택 재시작. 기기별 일시 상태는 복구 가능 범위를 따로 기록.

## 2. Table 실행 코어

- **그래프 컴파일**  타입과 타임 도메인 검사 → 안정 순서의 실행 계획 → 버퍼/수명 계획 → 그래프 차이에 영향을 받은 노드만 준비. 키는 모듈/lock/플랫폼/실행기/입력과 상태 버전이다.
- **시간과 상태**  오디오 정수 샘플, 프레임/물리 고정 틱, 정렬된 시간표시 이벤트를 논리 타임라인에 매핑. 늦은 이벤트와 드롭 정책을 관측 가능하게 한다. 오디오 콜백에서 할당·디스크·네트워크·컴파일·LLM·IPC 대기를 금지한다. 오프라인 실행도 같은 계획과 seed를 사용하며 교차 플랫폼 오차는 연산별 기준을 사전등록한다.
- **실행 모드**  신뢰된 내장 연산, 비동기 GPU/관리 worker, 선택적 호환 브리지. Blender·TouchDesigner·Max·Pure Data·Ableton 설치나 원격 프로세스는 핵심 작품의 전제 조건에 없다. 선택적 누락은 해당 섬만 비활성화하고 지원 외 상태의 원본과 설명을 보존한다.
- **안전 교체**  준비 → 격리 시험 → 사용자 preview → 프레임/오디오 블록 경계에서 실행 계획 교체 → 관측. 기존 재생에 오류를 전파하지 않고 직전 정상 계획으로 복귀. 실시간 후보는 처리 기한·드롭·상태 연속성을 통과해야 한다.

### 기초 연산과 전문 라이브러리

| 순서 | 연산/후보 | 편입 시험 |
|---|---|---|
| 시작 | 정수 곱/더하기 → float·벡터, 정규화, 제한, 보간 | 정확한 값/경계, 명시적 단위, 스냅샷 재현 |
| 시간 및 매체 | delay/filter/mix/sample, typed event route, 좌표/행렬 변환, 곡선 샘플·메시 연결, 이미지 합성 | IR 속성/변환, 오디오 블록 불변성 및 노이즈, geometry 참조/렌더 비교 |
| 우선 비교 | V1 Pd-lite/AudioWorklet 및 V1 Rust 입자·푸시, V1 expression/WebGL | 기존 골든과 p95 비용·xruns·재구성·상태 호환, 실제 배포 권리 |
| 필요 시 전문 | Rapier(강체/관절 후보), Faust(DSP 후보), 유체·광선 추적·리토폴로지는 사용 사례로 후보 선정 | 핀/SBOM·배포 조건, 수치 오차/불변량·실제 작품 품질, 메모리 및 p95, 취소/실패 격리, 교체·롤백 |

라이브러리 채택은 기준선을 이기고 요구 능력을 유지할 때 별도 결정한다. 후보명은 현재 프로토타입의 의존성에 포함되지 않는다.

## 3. Dynamic Capability와 안전

RENAT AI는 재조합 → 직접 합성 → 라이브러리 흡수 → 신규 연구 중 검증 가능한 경로를 고른다. 건별 허용 권한/자원·작품 스냅샷을 읽고 manifest/lock/테스트/출처 및 결과를 후보로 제출한다. Table은 같은 레지스트리에 pinned 버전으로 등록하고 검증·미리보기·사용자 채택에서 안전한 단계를 적용한다. 실패하거나 취소된 후보는 활성 상태를 바꾸지 않는다. 반복되는 검증은 콘텐츠와 환경 해시 기준으로 재사용한다.

후보 상태는 `proposed → validated → staged → active`다. 검증에서 타입·버전·lock·권리·한도와 기준 출력을 확인한다. stage는 입력 스냅샷에 후보를 설치하고 현재 재생과 분리한다. 적용 시 후보의 출력 계약·스냅샷 해시·권한을 다시 검사하며 실패는 `rejected` 또는 `rolledBack` 이벤트로 남긴다. 지원되는 lifecycle은 manifest에 선언한다. 상태 있는 모듈은 `init → step/event → snapshot/restore → dispose` 경로와 timeout/cancel 후 복구를 각각 시험한다.

검증 정책·평가기·권한·예산·holdout은 모듈 수정 대상에서 제외. 기본 권한은 없음. 지원 worker가 확인되기 전 임의 생성 코드 실행을 비활성화한다. 향후 worker는 커널/OS 격리를 증명하고 네트워크·비밀·호스트 파일·장치·환경 상속을 기본 차단. 읽기 허용 자산과 작업용 쓰기 경로를 명시하고 CPU/메모리/출력/시간 상한과 취소·프로세스 트리 종료를 시험한다. native signal callback은 검증된 제품 코드만 사용하고, 전문 종속은 별도 권리·공급망 및 자원 검증을 거친다.

## 4. 직접 편집과 적응형 UI

기본 캔버스·구조/코드·시간·Inspector·재생·저장·Undo/Redo에서 모든 핵심 작업에 접근한다. Module Protocol의 포트와 파라미터로 제목·단위·범위·현재 값·편집 가능 여부를 표시한다. UISurfaceSpec에는 surface/catalog version, stable control ID, capability/parameter binding, commit policy, project/revision, provenance를 담고 허용된 카탈로그만 렌더한다. AI 패널은 같은 명령을 사용하며 상태 정본은 Table에 둔다. 오래된 바인딩은 읽기 전용/새로고침으로 처리한다. 사용자 고정·숨기기·키보드 편집·포커스 복원 및 기존 상태 유지가 필요하다. A2UI는 첫 비교 어댑터, Diffusion UI·Gestalt는 접근성/오프라인/권리/지연/교체를 검증할 후속 비교 후보로 둔다.

## 5. 단계별 수용 시험

| 단계 | 입력과 실행 | 통과 조건 |
|---|---|---|
| L0 수직 시제품 | Table 테스트에서 같은 fixture를 RENAT AI producer와 실제 CLI로 교환 | 초기 11 → 검토 16 → 새 파일에 적용·재열기 → 직접 편집 21. 중복 대상 파일, 오래된 revision, 같은 revision의 다른 해시, 보호 필드, 허용 범위, 잘못된 module hash, 크기 초과 거절. AI 프로세스 종료 후 수동 편집/재열기. |
| L1 기본 UI·저장 | 전문 앱과 AI가 없는 깨끗한 호스트에서 모듈 등록·기본 UI 연결·직접 편집·저장·재열기 | 실제 출력과 상태 일치, Undo/Redo 및 복구, 스키마 왕복, 키보드·소형 화면 검사. 기존 사용자 작품 형식 누락 시 손실 보고. 지원되는 수동 사용자 모듈 1개를 코어 재빌드 없이 등록. |
| L2 실제 합성 | Genesis에서 허용된 로컬 환경으로 외부 라이브러리 하나를 조사·실행하고 후속 포트 변경 | 같은 manifest/lock/fixture, 실제 렌더 및 계측, source와 직접 편집과 원본 보존, AI 장애 시 독립 재실행, 권리 및 등급 기록. 성공과 추론 모델 출처 구분. |
| L3 멀티레이트/격리 | 오디오·프레임·이벤트 교차 연결, 누락 종속·timeout·crash·취소·메모리 상한 주입 | 비교 블록·재열기 일치, 장기 재생 중 정상 계획, 허용되지 않은 권한 미부여, 오류·rollback 기록, baseline에 합의한 성능 회귀 상한. |
| L4 LCE-001 / UCE | 독립 검증자가 미지 분야 패키지와 평가를 사전 고정. 대표 작품 UCE-001/002/004 및 용도별 003/005 확대. | 소스·작품 직접 편집과 출력, clean host, AI 단절, 원본 보호 및 사람 평가. cold/warm/reuse p50/p90/p95, 실패·비용·지연·권리 분리. 사전등록 목표와 실제 수치를 함께 기록. |
| L5 Genesis 경험 | 고정 자원과 잠금 평가로 retrieval-only와 학습 후보를 비교 | 권리·opt-in·계보·출처·복구와 G0–G6 게이트 그대로 적용. 외부 개발 모델·파생 가중치·독자 가중치의 점수를 각각 기록. |

현재 시험은 L0의 일부분이다. CLI Inspector는 화면 명세의 근거이며 그래픽 UI와 다매체, worker 격리, LCE-001 및 제품에 포함된 깨끗한 호스트를 확인할 후속 시험이 남아 있다. 인공생명과 뇌 시뮬레이션은 선택 연구 사례다. 개방형 진화·역설계·자율 연구·모델 학습 책임은 RENAT AI에 있다.

L3의 첫 오디오 대조는 같은 48 kHz 입력으로 64/128/256 프레임을 각각 시험한다. 128프레임 콜백의 물리 기한은 약 2.667 ms다. 실제 장치에서 10분 재생, 후보 취소·교체·실패 동안 xrun 0을 첫 시험 목표로 두고 p95/p99/최대 시간과 사용 하드웨어를 기록한다. 비트 일치 경로는 그대로 비교하고, 전문 라이브러리 근사의 절대/상대 오차는 입력·출력 단위와 함께 시험 전에 결정한다. L4에서는 호환 라이브러리 5~10분, 복잡한 초기 통합 60분, 재사용 10초, 기본 UI 생성 1초, 단순 변경 1분이라는 기존 목표를 기록한다. 안전·권리·원본 보호 실패는 속도 개선과 별개로 실패다.

## 6. 실제 시제품 wire 형식 (대체됨 — 2026-12-05 V2-IMPL-01)

아래 `lce-preview/0.1` 형식은 코어 구현으로 대체되었다. 현행 wire 형식은 `src/core/types.ts`의 `Command`/`Op`와 `contracts/lce-01`(`01-draft.2`)이며 구현 현황은 [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). 아래는 기록으로 보존한다.


Table의 `lce/affine.json`에 내장된 선언형 정수 모듈만 시제품에서 허용한다. `lce/project.fixture.json`은 스키마, 작품 ID, revision, 모듈 ID/버전/JSON 정규화 해시, 입력, 파라미터, 보호 파라미터를 기록한다. Table `inspect`는 스키마, ID, revision, revision hash, 출력과 컨트롤을 반환한다. `set-parameter`는 같은 스키마와 ID, expectedRevision, expectedRevisionHash, parameter, value를 보낸다. `preview`는 메모리에서 검증·실행, `apply`와 수동 `edit`는 새로운 스냅샷으로 저장한다. 이전 파일을 다시 열어 복귀할 수 있다. 각각의 저장 파일은 immutable revision이며 전체 편집기 undo 저널은 L1 범위다.
