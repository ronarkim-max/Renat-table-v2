# 구현 현황 — Core Vertical 01

2026-12-05 · 브랜치 `claude/v2-core-vertical-01` · [V2-IMPL-01](DECISIONS.md#v2-impl-01--2026-12-05--구현-결정-실측-근거). 상위 계약: [UCE](UNIVERSAL_CREATIVE_ENVIRONMENT.md), [LCE-01](LIVE_CREATIVE_EXTENSIBILITY.md), [실행 명세](V2_EXECUTION_CONTRACT.md).

증거 등급: **실행**(실제 프로세스·파일로 실행해 관찰) · **시험**(자동 회귀 시험 통과) · **실측**(시간·메모리 측정값) · **코드만**(작성했으나 그 환경에서 실행 안 함) · **미구현**. Mock은 쓰지 않았다. 모든 실행·실측은 Anthropic 클라우드 Linux 컨테이너(x86-64, Node 22.23, Python 3.13, numpy 2.5)에서 했다. **사용자 PC(Windows, GTX 1660 SUPER)에서는 아직 실행하지 않았다.**

## 첫 수직 기능에서 동작하는 것

| 능력 | 구현 위치 | 증거 |
|---|---|---|
| 작품 문서(UCR 실행·편집 표현)와 typed op 17종 | `src/core/document.ts`, `types.ts` | 시험 |
| 저장·revision·Undo/Redo·재열기·충돌 복구를 하나의 메커니즘으로: 내용 주소 스냅샷 + fsync 저널 + 원자적 head | `src/core/store.ts` | 시험: 재열기 후 redo 유지, 저널 마지막 줄 손상 허용, 스냅샷·모듈 변조 거부 |
| 명령 검증: stale revision, 보호 파라미터(AI 변경 불가, 보호 해제는 사람만), 범위·타입·미지 ID, 포트 타입·시간영역·단위 차원, 0-지연 순환, 원자적 다중 op, commandId 멱등 | `document.ts`, `contract.ts` | 시험 |
| 노브 드래그 병합(coalesce) Undo | `store.ts` | 시험 |
| 능력 레지스트리: 내장 primitive와 작품별 모듈 저장소를 같은 manifest로 | `src/core/registry.ts`, `primitives.ts` | 시험 |
| 내장 primitive 6종(oscillator, noise, math, map_range, integrator, sweep_tube) — 장르 기능이 아닌 조합 단위 | `primitives.ts` | 시험·실행 |
| python3 모듈 관리 worker: 영속 세션(`modhost.py --serve`), Linux user/net/pid/mount namespace + tmpfs 루트에 시스템·Python만 읽기 전용(작업 폴더·토큰·$HOME·Table 소스 비가시) + rlimit, 환경 변수 비상속, 자원 요청 상한, 소스 바이트에서만 로드(.pyc 무시), 모듈 stdout 분리 | `src/core/python-worker.ts`, `modhost.py` | 시험·실행 |
| 엔진: 위상 정렬, 노드별 콘텐츠 키 캐시(편집한 노드와 하류만 재실행), 정적·제어 시간영역, mesh/signal 출력 계약 검사 | `src/core/engine.ts` | 시험·실측 |
| 상태 있는 모듈의 상태 고정: 재생 위치에서 snapshot → 작품에 저장 → 재열기 후 restore. 이어 실행 = 중단 없는 실행(1e-6) | `engine.ts`, `session.ts` | 시험 |
| 장애 격리: worker 강제 종료·무한 대기 모듈 → 해당 노드만 `failed`, 마지막 정상 출력 유지, 독립 가지 영향 없음, 다음 실행에서 새 worker | `engine.ts` | 시험 |
| 모듈 명세 → 노드·인스펙터 UI 자동 생성(슬라이더·로그 스케일·스테퍼·토글·선택·단위·보호·live/rebuild 표시) | `src/core/ui-spec.ts` | 시험·실행 |
| 실행 중 새 능력 추가: 제안(소스+manifest+fixture) → 공유 도구 검증 → Table 격리 런타임에서 fixture 실행 → 사람 결정 → 하나의 Undo 단계로 적용(admit·pin·노드·연결·패널) | `src/host/session.ts` | 시험·실행 |
| 후속 요청에 따른 모듈 버전 교체: 파라미터·보호·연결 유지 | `session.ts` (`replaceModule`) | 실행(RENAT AI E2E) |
| AI가 만든 편집 패널(SurfaceDoc): 카탈로그 밖 컨트롤·없는 파라미터 바인딩 거부 | `document.ts` | 시험·실행 |
| 로컬 호스트: 두 주체 분리 — 사람은 일회용 실행 링크로 받은 HttpOnly·SameSite 쿠키 + 전용 헤더, 에이전트는 세션 파일 토큰(ai:/tool: origin만, 제안 적용·보호 변경·사람 사칭 불가). 모든 /api 호출 인증, Host 헤더 검사, SSE | `src/host/server.ts` | 시험 |
| 작업 화면: 의도 입력줄, 결과 스테이지(시간 스크럽·재생·메시 회전), 자동 인스펙터, 값 라벨 드래그, 구조 그래프(연결 드래그·노드 이동·삭제), AI 패널, 제안 목록, 기록, 단축키 | `src/ui/` | 실행(헤드리스 Chrome 스크린샷), UI 자동 시험 없음 |
| AI 없이 실행·편집·저장·복원 | 전체 | 시험(재열기 테스트들은 AI 프로세스 없이 실행) |

## 공동 계약과 RENAT AI 연동

- `contracts/lce-01`을 `01-draft.2`로 갱신: JCS 정규화(언어 무관 해시), `--serve` 영속 세션, `plan/score` 분리. RENAT AI `claude/lce-01-draft2` 브랜치가 같은 파일을 해시 고정(UPSTREAM.json)으로 공유한다. **실행**: RENAT AI 전체 시험 70/70(기존 66 + 신규 4), Table 시험 22/22.
- **첫 양쪽 호환 실측**: 공유 fixture 4종이 Table 런타임에서 모두 통과(격리 fixture 포함), 비교 가능한 7개 사례에서 출력 digest가 참조 호스트와 일치. `evidence/lce01-conformance-linux.json`.
- **RENAT AI ↔ Table 종단 실행**(`RENAT-AI/research/genesis/lce/e2e-2026-12-05/`): 사람 아이디어 → 기존 능력 탐색(없음) → 새 모듈 제안 → Table 격리 검증 4/4(1.1 s) → 사람 승인 적용(291 ms, 렌더 포함) → 사람 직접 편집(결합 0 → r=0.13, 4 → r=0.99) → 보호된 파라미터에 대한 AI 수정 거부·다른 파라미터 허용·에이전트의 사람 사칭과 제안 적용 403 → 후속 요청으로 v0.2 교체(1.15 s, 파라미터·보호·연결 유지) → 호스트 종료·AI 없이 재열기 → 같은 head, 같은 출력 → 재열기 후 Undo로 v0.1 복귀.
- **정직한 한계**: 이 종단 실행의 두 모듈 소스는 RENAT AI 독자 모델이 아니라 이 세션의 **개발용 외부 모델**(Claude)이 작성했고, origin `ai:dev-external(claude-opus-5-5)`로 기록했다. RENAT AI 측 실제 합성 루프(의도 → 연구 → 코드 생성)는 아직 없다. Table 쪽 경로는 누가 썼든 동일하게 검증한다.

## 독립 검토와 수정 (2026-12-05)

구현과 분리된 검토 에이전트가 b65f84f를 실험으로 검토해 18개 결함을 보고했다(치명 2, 높음 4). 재현 확인 후 모두 수정했고 결함별 회귀 시험을 `test/review-regressions.test.ts`에 두었다. 검토자의 재현 스크립트를 수정본에 다시 돌려 차단을 확인했다.

| 결함 | 조치 |
|---|---|
| 저널 마지막 줄이 찢긴 뒤 재열기 → 다음 commit이 붙어 유실·열기 불가 | 재열기 시 마지막 정상 줄까지 잘라냄 |
| 제안 검증 단계(승인 전)에 모듈 코드가 실제 파일시스템 접근(토큰 읽기·작업 폴더/소스/$HOME 쓰기·Unix 소켓) | mount namespace + 읽기 전용 최소 루트(chroot), 작업 폴더·토큰·$HOME 비가시 |
| manifest의 `trust: first-party` 자기 선언으로 격리 정책 우회 | 무격리 실행은 Table이 배포한 fixture 해시만 |
| 토큰만 있으면 origin "human" 사칭·자기 승인 | 사람/에이전트 주체 분리(위 표) |
| AI가 replaceModule/removeNode로 보호 파라미터 변경 | 비-사람 주체는 보호 값을 바꾸는 교체·삭제·보호 생성 불가 |
| `__pycache__` .pyc로 봉인 모듈 코드 바꿔치기 | 소스 바이트에서 compile, 목록 외 파일 있으면 검증 실패 |
| 동시 render/capture가 worker op을 섞어 잘못된 상태 저장 | 엔진 렌더 직렬화, worker 시작도 같은 큐 |
| 모듈 print가 프로토콜을 영구히 어긋나게 함 | 모듈 stdout을 stderr로 |
| 같은 commandId·다른 내용이 조용히 무시 | 명령 해시 비교 후 거부 |
| 자원 요청 무제한(타이머 overflow) | Table 상한(600 s, 8 GB) 초과 제안 거부·실행 시 clamp |
| 비-head 스냅샷 손상 미검출, 같은 프로세스 이중 열기, 잘못된 입력 500, AI가 사람의 Undo 취소, lone surrogate 불일치, 거절 제안 staging 잔존, 삭제된 노드 worker 잔존, stale 미전파 | 각각 수정 |

남은 것: 격리 없는 플랫폼(Windows/macOS)에서 시간 초과 시 손자 프로세스 잔존(격리 구현과 함께 해결), 디렉터리 fsync 미실시.

## 실측 (Linux 컨테이너, 예시 작품 5노드·제어 100 Hz·8 s)

| 항목 | 값 |
|---|---|
| 첫 렌더(격리 python worker 기동 포함) | 243 ms (파일시스템 격리 전 75 ms) |
| 명령 commit(fsync 포함) | 4.1 ms |
| 편집 → commit → 증분 렌더 p50 / p95 (30회) | 5.6 ms / 9.7 ms |
| 60 s @ 1 kHz(노드당 60k 샘플) 전체 렌더 | 153 ms |
| Undo | 2.4 ms |
| 새 모듈 제안 검증(공유 도구 + 4개 fixture 격리 실행) | 1.1 s |
| 호스트 RSS | 132 MB |

LCE 시간 목표 대비: "기본 UI 생성 ≤1 s"와 "재사용 ≤10 s"는 이 경로에서 충족 범위다. 단 RENAT AI의 연구·합성 시간은 포함되지 않았다.

## 아직 없는 것 (다음 작업 순서)

1. **Windows 실행 검증**: Node ≥22.18 필요. Windows에는 OS 격리가 없어 `ai-generated` 모듈이 현재 정책상 거부된다 → Windows 격리(Job Object 자원 제한 + AppContainer/Restricted Token) 구현 또는 모듈별 사람 승인 정책 결정 필요(아래 승인 항목).
3. **실시간 오디오 경로**: AudioWorklet 또는 네이티브(cpal) — 콜백 내 할당·IPC·LLM 금지 계약 준수, 64/128 프레임 xrun 실측. 현재는 batch/offline만.
4. **GPU 연산·렌더링**: WebGPU(브라우저/Electron) 우선 비교, wgpu 네이티브는 실측 후. 현재 메시는 Canvas 2D.
5. 다중 속도(오디오/프레임/이벤트) 실행과 지연 간선(피드백), 매체 간 양방향 연결.
6. wasm 런타임(성능이 필요한 모듈의 네이티브급 경로), Faust 비교.
7. A2UI 1.0 어댑터(SurfaceDoc ↔ A2UI 메시지) 비교 시험. Diffusion UI·Gestalt는 미평가.
8. V1 자산 이관: units 표는 ADAPT 완료. 다음은 V1 Pd-lite/AudioWorklet DSP와 history(immer patch)·selective revert 비교.
9. UI 자동 시험(Playwright), 분기(branch) UI, 사람·AI 동시 편집 충돌 화면.
10. Electron 패키징(V1 하네스 재사용).
