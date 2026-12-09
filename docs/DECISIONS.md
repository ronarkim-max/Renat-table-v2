# 결정 기록

## 2026-12-06 최종 검토 반영 — 현행 기준
세 차례 외부 평가 및 최종 조건부 검토를 반영한다. VEP·3-Primitive Core·Override & Pin(충돌시 원본 보호 및 명시 대기)·재현성 3종·LCE A/B 우선 및 제한된 C/D·ACS 네 탐색/창작 문법·P0~P5 작품 중심 개발·저자원 특화 프론티어급 가설을 기존 명세에 통합. [ARCHITECTURE](ARCHITECTURE.md), [ROADMAP](ROADMAP.md), [LCE](LIVE_CREATIVE_EXTENSIBILITY.md), [ACS](ADAPTIVE_CREATIVE_SPACE.md), [AQB](ARTISTIC_QUALITY_BENCHMARK.md)가 세부 정본이다. 이전 일정/시간 목표/장비 고정 해석에 우선. 기술 선정·재시도 정책 수치·평가 수치·하드웨어 구매는 미확정/별도 검증 승인. 기존 V2-NATIVE-01, LCE-01, ACS-01, AQB-001, 원본·권리·안전 및 역사 보존. 실제 PC/전문 품질/독자 모델 성능 미검증. 사용자 요청에 따른 문서 반영이며 코드 변경/지출/학습 실행 승인 아님.

---


**현행 우선:** 아래 [V2-NATIVE-01](#v2-native-01--2026-12-05--사용자-확정)은 초기 분야 기능 목록과 GEN-UI-01의 외부 도입 확정을 개정한다. 과거 기록은 결정 계보로 보존한다.

날짜: 2026-11-26. 이 문서는 대화에서 확정된 방향과 아직 검토할 설계안을 구분한다.

## 2026-11-26 사용자 확정 방향 (이력)
- Renat Table의 정체성을 워크스테이션에서 개방형 창작 지능 시스템으로 전환한다.
- V2는 기존 creative-workstation GitHub 저장소와 분리한다.
- 개방형 진화, 인공생명, 자율적 연구, 잠재공간 추론, 월드 모델, 자기개선, 뇌 파운데이션, Diffusion UI를 기존 기술 및 상호 결합 관점에서 발전시킨다.

## 초기 설계 제안 (변경 가능)
- 저장소 이름 renat-table-v2, V1과 동일하게 private 권장.
- 기존 자산 선별 이관, 공통 계약 중심 아키텍처, 세대별 능력 로드맵, Genesis 001.
- 지속학습·역설계·멀티 에이전트·분기·실행 계약을 연결하는 방식.

## 미확정 / 검증 필요
- V1의 실제 최신 브랜치·코드 상태 및 이관 가능한 범위.
- 각 모델, 구현 언어, 라이브러리, 하드웨어, 라이선스, 학습 데이터, 예산, 배포 구조.
- 실제 월드 모델/잠재공간 추론/확산 UI/뇌 파운데이션 연구의 제품 수준 가능성. 근사 구현을 실제 기술 완성으로 표시하지 않음.
- V2 제품 코드 구현 착수 시기, V1과의 동시 개발 배분, 출시/배포 및 병합 정책.

## 추가 사용자 확정 방향 — 2026-11-26
- 기술의 단순 연결보다 실질적인 내부 융합을 목표로 삼고 기존 아키텍처를 재설계하며 추가 개발한다.
- V1의 외부 오케스트레이션을 무조건 복제하지 않는다.
## 추가 설계 제안 (검증 후 결정)
- Native Convergence L0–L4, typed IR, 다중 시간영역 실행 커널, 엔진별 island, 능력 등록 계약, 독립 실행 시험.
- Rust 중심 코어, libpd, bpy, GPU 백엔드, 외부 호환 정책 등은 후보이며 구체 기술 선택과 배포 라이선스는 미확정.

## 2026-11-26 추가 확정 방향
- OSS-FIRST-01: 오픈소스 기술의 적극 흡수·융합 우선. Max/TouchDesigner는 선택적 부가 기능.
- PERSONAL-EVOLVE-01: 같은 제품이 사용자에 따라 구조적으로 진화. 편의 학습과 창작 결과의 패턴 고착 방지를 병행.
- OWN-AI-01: Renat 전용 MCP, Skills, Harness 및 관련 AI 기반을 구축하며 공개 구현·연구를 적극 차용·재설계하고 독자 학습·개발.
- 미확정: 엔진별 채택, 제품 라이선스, 배포 정책, 학습 모델·데이터, 자동 적용 권한, 예산, 탐색 비율·기술자·지표. OSS-001/EVOLVE-001/HARNESS-001은 설계안이며 시험하지 않았다.

## 2026-11-27 추가 확정 방향 — 플러그인 호환
- PLUGIN-HOST-01: Renat Table V2에서 VST3 악기·이펙터 및 호환 가능한 Max for Live 디바이스를 사용할 수 있도록 설계한다. 공통 그래프, AI 제어, 실험·상태 계약에 편입한다.
- 기존 OSS-first 원칙 유지: VST3 네이티브 호스팅 우선, Max/amxd~는 선택적 호환 연구 경로. Ableton/Max/TD 설치를 기본 제품에 강제하지 않는다.
- SDK/프레임워크, 구체 지원 범위, 라이선스, 지연/격리 설계 및 개발 순서는 검증 대상. [PLUGIN_HOSTING.md](PLUGIN_HOSTING.md)의 PLUGIN-001/AMXD-001은 수용조건 초안이며 실제 시험하지 않았다.

## 2026-11-29 사용자 확정 방향 — 생성형 UI (이력)
- GEN-UI-01: A2UI를 V2 초기 생성형 UI 기반으로 우선 도입한다. 기존 Diffusion UI 연구는 폐기하지 않고 공식 공개 및 통합 가능성 검증 후 후속 도입한다. 이 결정은 2026-11-26의 Diffusion UI 도입 순서를 구체화하며, 나머지 기존 방향은 유지한다.
- 상세 기획: [GENERATIVE_UI.md](GENERATIVE_UI.md). Creative State/ABI 기반 동적 창작 패널, 로컬 실시간 제어, 기본 편집기 보존, 도구화·개인화·검증·복구. 구체 SDK/렌더러 및 UI0~UI4 세부 순서와 UI-001은 검증할 설계안이며 실제 구현·시험은 아직 하지 않았다.

## LCE-01 · 2026-12-05 · 사용자 승인
Renat Table V2와 RENAT AI를 공통 모듈 계약으로 연결한다. AI는 연구·의사결정·코드 합성·검증 분석·학습 주체, Table은 편집/실행 정본. 외부 기술의 원리 선별, 단일 적응형 합성 루프, 기존 ABI/IR/UCR·UI·registry 재사용, 프로젝트별 모듈 동적 확장/증분 적용. 고정된 분야 기능·다중 상시 에이전트 대신 미지 분야 범용성과 통합 속도 우선. [정본·LCE-001](LIVE_CREATIVE_EXTENSIBILITY.md). 구체 라이브러리/스키마/성능은 비교 시험 후 결정. 기존 V1/V2 기록과 Genesis/Fusion 및 승인 경계 유지.

## V2-NATIVE-01 · 2026-12-05 · 사용자 확정

- Table V2는 AI-native 독자 창작 실행·편집 환경이다. 핵심 경로는 외부 전문 앱의 설치·프로세스·프로젝트 상태에 의존하지 않는다. 검증된 내장 라이브러리, 격리 worker, 선택적 호환은 가능하다.
- 원시 연산·조합·전문 알고리즘·생성 도구를 구분한다. RENAT AI가 개방형 진화·역설계와 능력 탐색·합성·학습을 맡고 Table이 실행·관측·편집·안전한 적용을 맡는다. 인공생명·뇌 시뮬레이션 및 신경신호 처리 등은 필수 기능에서 제외한다.
- V1은 작품·실행 증거와 함께 감사한 뒤 KEEP / ADAPT / REPLACE / DEFER를 적용한다. [이관 기준](V1_MIGRATION.md).
- 적응형 UI를 기본 설계로 채택한다. A2UI는 첫 비교 후보, Diffusion UI와 Gestalt 등은 검증 조건부 후보다. Table의 기본 편집기, 내부 UI 명세 및 로컬 명령이 기준이다. [UI 검증](GENERATIVE_UI.md).
- UCE가 제품 범위를, LCE-01이 양쪽 실행 계약을 정의한다. 두 프로젝트는 초기부터 동일 버전·시험 자료로 통합 검증한다. [UCE 현행 설계](UNIVERSAL_CREATIVE_ENVIRONMENT.md) · [LCE 계약](LIVE_CREATIVE_EXTENSIBILITY.md).
- 언어·런타임·라이브러리, V1 항목별 이관, UI 후보 채택, 스키마·호환 버전, 수용 기준 수치 및 실제 제품 성능은 미확정이다. 이 기록은 제품 구현 또는 설치·지출·권한 변경 승인이 아니다.

## ACS-01 — 2026-12-06 사용자 요청 반영
사용자 문제 제기: 무한 자유도와 매번 새 파라미터를 생성하는 방식은 창작 능력과 품질을 떨어뜨릴 수 있다. 고정 기본 파라미터의 일괄 도입은 요구하지 않는다. 결정 방향: [적응형 창작 공간](ADAPTIVE_CREATIVE_SPACE.md)을 기존 UCE/LCE에 통합하고 전문 품질 [AQB-001](ARTISTIC_QUALITY_BENCHMARK.md)을 별도 게이트로 유지. 세부 구현과 수치/알고리즘 채택은 검증 전 설계; 기존 정책·평가·V1 보존.

## DOCS-01 — 2026-12-09 문서 운영 정리
사용자 요청에 따라 [AGENTS](../AGENTS.md)는 안정적인 원칙, [NEXT](../NEXT.md)는 짧은 현재 작업 브리프, [README](../README.md)는 문서 지도, [TECHNOLOGY_PORTFOLIO](TECHNOLOGY_PORTFOLIO.md)는 기존 연구 기술의 참조 지도에 집중한다. 목표·완료 기준·권리/공통 계약은 엄격하게 유지하고 알고리즘/구현 방식은 실제 증거에 따라 위임한다. 창작 규칙 발명은 기존 UCE/LCE/ACS 실행·검증 책임에 연결하며 Table에 독자 지능 학습 시스템을 중복 구축하지 않는다. 상세 계약, 경로, 역사, 기존 구현 브랜치, 승인 및 잠금 평가 유지. 이 변경은 문서 정리이며 코드 병합·설치·비용·권한 확대 승인이 아니다. 이전 정본: 52da78be6b8b36a788e55241557c7255a7a24a08.

## V2-IMPL-01 · 2026-12-05 · 구현 결정 (실측 근거)

이미 승인된 범위 안의 기술 선택이다. 근거·대안·재검토 조건을 함께 기록하며, 결과는 [구현 현황](IMPLEMENTATION_STATUS.md)에 있다.

- **코어 언어: TypeScript, Node 22.18+ 내장 type stripping으로 빌드 없이 실행.** 이유: 실행 중 모듈 추가가 언어 차원에서 공짜(코어 재빌드 0), V1의 TS 모델(units·commands·history)을 ADAPT 가능, 동일 코드가 UI·호스트·향후 Electron에서 돈다. 대안 Rust 코어는 상태·편집 계층에서 실측 이점이 아직 없다. 실시간 오디오·GPU 커널은 별도 경로(AudioWorklet/wasm 또는 네이티브)로 두고 L3 실측에서 재검토한다. 의존성: 개발용 `typescript`, `esbuild`만.
- **저장·Undo·revision·복구 = 하나의 메커니즘**(내용 주소 스냅샷 + fsync 저널). Undo는 이전 스냅샷을 가리키는 새 revision이라 재열기 후에도 유지되고, AI와 사람이 한 기록을 공유한다. 분기는 같은 스냅샷 저장소 위에 추가한다.
- **LCE-01 `01-draft.2`**: 해시 정규화를 RFC 8785(JCS)로 교체. `01-draft.1`은 Python `json.dumps` 표기(`1e-06`, `1000000.0`)에 묶여 다른 언어 런타임이 해시를 재현할 수 없었다. 영속 worker(`--serve`)와 `plan/score` 분리를 추가해 검사·digest 구현은 하나만 둔다. RENAT AI와 같은 파일을 해시 고정으로 공유한다.
- **python3 모듈은 공유 참조 호스트(`modhost.py`)를 Table의 관리 worker로 그대로 쓴다.** 두 번째 호스트를 만들지 않는다. 노드당 영속 프로세스(첫 기동 약 70 ms, 이후 ms 단위). 격리는 플랫폼별로 결과에 기록하고, 격리가 없으면 first-party만 실행한다.
- **내장 primitive도 같은 manifest·lifecycle을 쓰는 일반 모듈**이다. 소스 고정은 `primitives.lock.json`(커널 텍스트 해시)으로 하여 번들링 방식이 작품 pin을 바꾸지 않게 한다.
- **단위 정책**: 같은 차원 다른 단위(ms→s)는 명시적 변환 노드 요구, 다른 차원은 거부, 무차원(`1`)은 경고와 함께 허용. V1 TYPE-01/CW-307 규칙을 확장.
- **제안된 모듈은 자기 fixture 시험을 반드시 포함**하고, Table 격리 런타임에서 통과해야 적용 후보가 된다. 네트워크·subprocess·장치 권한 요청은 별도 사람 승인 기록이 필요해 자동 거부한다. 적용은 사람 결정만 가능하다(`by`가 기록에 남음).
- **UI 기준: 내부 SurfaceDoc(카탈로그 제한, 파라미터·포트 바인딩)이 정본.** A2UI 1.0은 같은 성격(선언형·카탈로그 기반)의 교환 규격이므로 렌더러를 들여오지 않고 어댑터로 비교한다. Diffusion UI·Gestalt는 이번에 평가하지 않았다.
- **`lce/`(lce-preview/0.1, 로컬 커밋 51ecfa5)는 대체됨.** 그 규칙(expectedRevision·해시, 보호 파라미터, 불변 revision, 재열기)은 코어 store와 `test/work.test.ts`로 이관했다. 원본은 git 기록에 보존한다.
- 미결정이던 항목의 처리(2026-12-05 사용자 지시): Windows 일반 권한 직접 실행은 채택하지 않음 → WSL2 + 동일 Linux 격리(V2-IMPL-02). 공유 계약·합성 fixture는 Apache-2.0(`contracts/lce-01`만). 계약 영구 고정은 다매체 실행·교차 런타임 검증 뒤로 보류.

## V2-IMPL-02 · 2026-12-05 · 구현 결정 (구현 브랜치 `claude/v2-runtime-02`, 실측 근거)

구현 에이전트의 기술 선택이며 사용자 확정 결정이 아니다. 근거와 측정은 [구현 현황](IMPLEMENTATION_STATUS.md)·`evidence/`.
- **신호 커널 하나를 배치와 실시간이 공유**(`src/core/kernels.ts`, import 없는 순수 TS, process()에서 할당 금지). 실시간은 AudioWorklet 안의 `RtGraph`, 배치는 같은 커널을 감싼 `KernelInstance`. 두 경로의 출력 차이를 시험으로 고정(Node 3e-8, Chrome 7.5e-9). 네이티브 언어(Rust/C++/wasm) 전환은 이 부하·지연 실측이 기준 미달일 때 재검토.
- **공통 시간축**: 하나의 timeline을 도메인별 속도(제어 `rate_hz`, 오디오 `audio_hz`)로 표본화. 도메인이 다른 연결은 명시적 변환 노드(`to_audio`/`to_control`)만 허용. 변환 커널은 절대 시간 위치로 계산해 블록 크기와 무관.
- **피드백 = 지연 간선**(`edge.delay` 샘플). 0-지연 순환은 거부. 루프(SCC)는 가장 짧은 지연 이하 블록으로 실행.
- **Windows 격리 = WSL2 안에서 같은 sandbox 스크립트**(user/net/pid/mount namespace, 읽기 전용 최소 루트, 빈 환경, Table 전용 venv `~/.renat-table/py`). Windows 일반 권한 직접 실행 금지(사용자 지시).
- **GPU = WebGPU(브라우저)**, 어댑터가 없으면 기존 2D 경로로 자동 전환. 호스트(Node) 쪽 GPU 연산은 도입하지 않음. 실제 GPU 성능은 미측정.

## V2-IMPL-03 · 2026-12-09 · Override & Pin 최소 구현: 충돌 대기 후보 (구현 브랜치 `claude/v2-p0-03`)

구현 에이전트의 기술 선택이며 사용자 확정 결정이 아니다. 시험: `test/pending.test.ts`, 브라우저 확인 `scripts/verify-pending-ui.py`.
- **충돌의 범위**: 사람이 아닌 명령이 `stale`(그 사이 작품이 바뀜)·`protected`(보호된 값)·`forbidden`(보호 변경 등 사람만 할 수 있는 일)로 실패하면 거부로 끝내지 않고 후보로 보존한다. 잘못된 명령(미지 파라미터·범위·타입)과 사람의 명령은 지금처럼 오류로 돌려준다.
- **저장 위치**: `<work>/pending.jsonl`(append-only, fsync, 찢긴 꼬리 절단). revision 저널과 분리했다. 후보는 revision이 아니므로 head가 움직이지 않고 다른 편집자가 stale이 되지 않는다. 재열기 시 재생.
- **해결은 사람만**: 전체 또는 고른 op 번호를 *현재* head에 적용하는 일반 사람 revision(Undo 가능, 저널에 `adopts: {pending, proposer, ops}` 기록) 또는 거절. 적용이 실패하면(예: 아직 보호됨) 아무것도 바뀌지 않고 후보는 대기로 남는다. 보호된 값을 바꾸려면 사람이 먼저 직접 보호를 풀어야 한다: 채택이 보호를 대신 풀지 않는다.
- 같은 commandId 재전송은 같은 후보(멱등), 내용이 다르면 거부. 사람의 제안 승인(apply)은 즉시 행동이므로 후보로 보내지 않는다.
- **에이전트 쪽 계약 변화**: 충돌 시 `/api/commit`이 409 `{code: "conflict-pending", pending, reason}`를 돌려준다(이전: 409 `protected`/`stale`). RENAT AI `genesis/table_link.py`는 이 코드를 "사람 결정 대기"로 다뤄야 한다(RENAT AI 쪽 작업).
- 미구현이던 것 중 같은 날 구현: Structural Pin(노드 단위, `pinned`, 충돌 코드 `pinned`), 대상이 사라진 후보 표시, 반복 억제. Relative Override(파라미터 `overrides`, 사람만, change key `node:<id>#<param>~override`)도 같은 날 구현. Constraint Pin(두 값의 ratio/offset/order, 사람만, 성립하던 관계를 깨는 비인간 명령은 `constraint` 충돌 → 후보, 사람의 위반은 경고)도 같은 날 구현. Regional Override(시간 구간 `regions`, 네이티브 신호 커널의 live 값, 배치·실시간이 같은 표본에서 바뀜)도 같은 날 구현. Functional Override(`mode: map`, `fn: map-linear/1`: 함수 이름에 버전을 넣어 같은 문서가 늘 같게 매핑)도 같은 날 구현. 아직 없음: 다른 함수 종류, 공간·주파수 구간, 후보 만료.

## V2-IMPL-04 · 2026-12-09 · 재생 중 편집·A/V 동기·네이티브 커널 동결 (구현 브랜치 `claude/v2-p0-03`)

구현 에이전트의 기술 선택이며 사용자 확정 결정이 아니다. 근거: `evidence/pc-2026-12-09/`, `evidence/worklet-edit-*.json`, `test/realtime-continue.test.ts`, `test/live-view.test.ts`.
- **재생 중 구조 편집 = 상태를 이어받는 계획 교체**. 기록은 즉시, 소리는 즉시 또는 고른 경계(`every_s`)에서 바뀐다. 경계 교체는 메시지 처리에서 준비하고, 콜백 안에서는 숫자 복사만 한다. 상태 필드 표(`STATE_FIELDS`)는 커널 밖에 둔다.
- **오디오 → 시각 연결은 작품 그래프의 노드(`mesh_view`)**. UI 전용 바인딩을 따로 두지 않는다. 실시간 값은 공유 메모리 탭(COOP/COEP)으로 전달한다.
- **A/V 동기 = 들리는 순간의 값**. 탭 이력을 AudioContext 시각으로 기록하고 `getOutputTimestamp`로 조회한다. PC에서 최신 블록은 스피커보다 45~63 ms 앞섰고, 그린 그림의 앞섬은 0 ms였다(출력 타임스탬프 기준).
- **live 파라미터 메시지의 지연은 최대 한 렌더 퀀텀(128 표본)**. 메시지가 퀀텀 사이에 처리되기 때문이며 실제 Chrome에서 확인했다. 표본 정확도가 필요한 변경은 경계 예약(`every_s`)을 쓴다.
- **네이티브 커널 코드는 지금 동결한다**. 프로파일(64/256보이스 부하): biquad 계수 재계산(매 표본 cos/sin/pow)과 tanh 셰이퍼가 대부분이다. 커널 소스를 바꾸면 pin 해시가 바뀌어 저장된 작품이 열리지 않는다. 이전 버전 보관(같은 클래스 소스를 버전별 모듈로 보관하고 해시로 실행 커널 선택)을 구현하기 전에는 성능 때문에 커널을 고치지 않는다. 지금 부하(64보이스 34 %)는 작품 A에 충분하다. → 같은 날 보관 장치를 구현했다(`primitives-archive`). 커널을 바꾸기 전에 `scripts/archive-primitive.ts <name>`를 실행하면 된다.

## V2-IMPL-05 · 2026-12-09~10 · 창작 시험이 고른 primitive, 사건은 신호로, 조각 라이브러리, 늦음 정책 (구현 브랜치 `claude/v2-p0-03`)

구현 에이전트의 기술 선택이며 사용자 확정 결정이 아니다. 근거: `docs/P2_TRIAL_2026-12-09.md`(창작 시험 1~3), `test/steps|mix|chance|fragments|rt-sweep.test.ts`, `evidence/sequencer-ui-*`, `fragments-ui-*`, `shared-tools-ui-*`, `worklet-200hz-*`.
- **새 primitive는 실제 곡 시험이 비싸다고 보인 것만 만든다**: `steps`(시험 1: 시간 구간 8개 → 노드 1), `mix`(덧셈 사슬 → 노드 1), `chance`(시험 3: 우회 노드 6 → 1). 후보 목록 전체를 구현하지 않는다.
- **음악 시간(BPM·박·마디)은 보류**. 박 있는 곡(시험 1)에만 필요했고 박 없는 곡(시험 3)에는 필요 없었다. 문서 형식(클록)이 바뀌므로 박 있는 다른 곡 시험이 더 필요를 보일 때 정한다.
- **사건(트리거)은 새 도메인이 아니라 신호(게이트 + 값)로 둔다**. `steps`와 `chance`가 같은 모양(게이트, 값)을 쓴다. 표본 번호와 seed로만 정해지게 해서 실시간 = 배치와 다시 읽기 이어짐을 지킨다(`rt-sweep`가 primitive 전부를 확인). event 도메인은 셋잇단·스윙처럼 신호로 비싼 요구가 나올 때 다시 본다.
- **조각과 공유 도구는 작품 밖의 라이브러리 폴더 하나**(기본 `~/.renat-table/library`, 호스트 `--library`). 작품 안 기록과 섞지 않는다. 조각은 원본 한 revision의 복사이고 판정(runnable / needs-inputs / needs-binding)을 함께 둔다. 네이티브가 아닌 모듈은 파일을 옮기지 않는다(옮기려면 사람 승인과 공유 도구 재검증이 필요하다). 공유와 가져오기는 사람만 한다.
- **Shadow 늦음 정책: 기본 "다음 경계로 미룸"만 둔다**. worklet은 계획이 도착한 순간을 기준으로 다음 경계를 잡으므로, 늦게 온 계획은 자연히 그다음 경계로 간다. V1의 cancel은 채택하지 않는다. V2는 기록을 먼저 저장하므로, 소리 적용을 취소하면 작품과 소리가 어긋난 채 남는다. asap는 기존 "즉시" 반영과 같다. 늦음은 경계 몇 ms 앞의 편집에서만 생긴다.
- **푸시는 `npm run check`가 통과할 때만** 한다(2026-12-09 4b8fca3을 실패한 채 푸시한 뒤로 명령을 `check && push`로 묶었다).
