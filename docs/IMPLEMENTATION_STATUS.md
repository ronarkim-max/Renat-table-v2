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
| python3 모듈 관리 worker: 영속 세션(`modhost.py --serve`), Linux user/net/pid namespace + rlimit, 환경 변수 비상속, wall_s 초과 시 종료 | `src/core/python-worker.ts` | 시험·실행 |
| 엔진: 위상 정렬, 노드별 콘텐츠 키 캐시(편집한 노드와 하류만 재실행), 정적·제어 시간영역, mesh/signal 출력 계약 검사 | `src/core/engine.ts` | 시험·실측 |
| 상태 있는 모듈의 상태 고정: 재생 위치에서 snapshot → 작품에 저장 → 재열기 후 restore. 이어 실행 = 중단 없는 실행(1e-6) | `engine.ts`, `session.ts` | 시험 |
| 장애 격리: worker 강제 종료·무한 대기 모듈 → 해당 노드만 `failed`, 마지막 정상 출력 유지, 독립 가지 영향 없음, 다음 실행에서 새 worker | `engine.ts` | 시험 |
| 모듈 명세 → 노드·인스펙터 UI 자동 생성(슬라이더·로그 스케일·스테퍼·토글·선택·단위·보호·live/rebuild 표시) | `src/core/ui-spec.ts` | 시험·실행 |
| 실행 중 새 능력 추가: 제안(소스+manifest+fixture) → 공유 도구 검증 → Table 격리 런타임에서 fixture 실행 → 사람 결정 → 하나의 Undo 단계로 적용(admit·pin·노드·연결·패널) | `src/host/session.ts` | 시험·실행 |
| 후속 요청에 따른 모듈 버전 교체: 파라미터·보호·연결 유지 | `session.ts` (`replaceModule`) | 실행(RENAT AI E2E) |
| AI가 만든 편집 패널(SurfaceDoc): 카탈로그 밖 컨트롤·없는 파라미터 바인딩 거부 | `document.ts` | 시험·실행 |
| 로컬 호스트: 127.0.0.1, 변경 요청 토큰, Host 헤더 검사(DNS rebinding 차단), SSE 변경 알림 | `src/host/server.ts` | 시험 |
| 작업 화면: 의도 입력줄, 결과 스테이지(시간 스크럽·재생·메시 회전), 자동 인스펙터, 값 라벨 드래그, 구조 그래프(연결 드래그·노드 이동·삭제), AI 패널, 제안 목록, 기록, 단축키 | `src/ui/` | 실행(헤드리스 Chrome 스크린샷), UI 자동 시험 없음 |
| AI 없이 실행·편집·저장·복원 | 전체 | 시험(재열기 테스트들은 AI 프로세스 없이 실행) |

## 공동 계약과 RENAT AI 연동

- `contracts/lce-01`을 `01-draft.2`로 갱신: JCS 정규화(언어 무관 해시), `--serve` 영속 세션, `plan/score` 분리. RENAT AI `claude/lce-01-draft2` 브랜치가 같은 파일을 해시 고정(UPSTREAM.json)으로 공유한다. **실행**: RENAT AI 전체 시험 70/70(기존 66 + 신규 4).
- **첫 양쪽 호환 실측**: 공유 fixture 4종이 Table 런타임에서 모두 통과(격리 fixture 포함), 비교 가능한 7개 사례에서 출력 digest가 참조 호스트와 일치. `evidence/lce01-conformance-linux.json`.
- **RENAT AI ↔ Table 종단 실행**(`RENAT-AI/research/genesis/lce/e2e-2026-12-05/`): 사람 아이디어 → 기존 능력 탐색(없음) → 새 모듈 제안 → Table 격리 검증 4/4(738 ms) → 사람 승인 적용(254 ms, 렌더 포함) → 사람 직접 편집(결합 0 → r=0.13, 4 → r=0.99) → 보호된 파라미터에 대한 AI 수정 거부·다른 파라미터 허용 → 후속 요청으로 v0.2 교체(1.15 s, 파라미터·보호·연결 유지) → 호스트 종료·AI 없이 재열기 → 같은 head, 같은 출력 → 재열기 후 Undo로 v0.1 복귀.
- **정직한 한계**: 이 종단 실행의 두 모듈 소스는 RENAT AI 독자 모델이 아니라 이 세션의 **개발용 외부 모델**(Claude)이 작성했고, origin `ai:dev-external(claude-opus-5-5)`로 기록했다. RENAT AI 측 실제 합성 루프(의도 → 연구 → 코드 생성)는 아직 없다. Table 쪽 경로는 누가 썼든 동일하게 검증한다.

## 실측 (Linux 컨테이너, 예시 작품 5노드·제어 100 Hz·8 s)

| 항목 | 값 |
|---|---|
| 첫 렌더(python worker 기동 포함) | 75 ms |
| 명령 commit(fsync 포함) | 4.9 ms |
| 편집 → commit → 증분 렌더 p50 / p95 (30회) | 4.7 ms / 15.7 ms |
| 60 s @ 1 kHz(노드당 60k 샘플) 전체 렌더 | 160 ms (python 스프링 150 ms) |
| Undo | 1.9 ms |
| 새 모듈 제안 검증(공유 도구 + 4개 fixture 격리 실행) | 0.74 s |
| 호스트 RSS | 129 MB |

LCE 시간 목표 대비: "기본 UI 생성 ≤1 s"와 "재사용 ≤10 s"는 이 경로에서 충족 범위다. 단 RENAT AI의 연구·합성 시간은 포함되지 않았다.

## 아직 없는 것 (다음 작업 순서)

1. **Windows 실행 검증**: Node ≥22.18 필요. Windows에는 OS 격리가 없어 `ai-generated` 모듈이 현재 정책상 거부된다 → Windows 격리(Job Object 자원 제한 + AppContainer/Restricted Token) 구현 또는 모듈별 사람 승인 정책 결정 필요(아래 승인 항목).
2. 파일시스템 격리(Linux: mount namespace/landlock). 지금은 네트워크·PID·자원만 격리.
3. **실시간 오디오 경로**: AudioWorklet 또는 네이티브(cpal) — 콜백 내 할당·IPC·LLM 금지 계약 준수, 64/128 프레임 xrun 실측. 현재는 batch/offline만.
4. **GPU 연산·렌더링**: WebGPU(브라우저/Electron) 우선 비교, wgpu 네이티브는 실측 후. 현재 메시는 Canvas 2D.
5. 다중 속도(오디오/프레임/이벤트) 실행과 지연 간선(피드백), 매체 간 양방향 연결.
6. wasm 런타임(성능이 필요한 모듈의 네이티브급 경로), Faust 비교.
7. A2UI 1.0 어댑터(SurfaceDoc ↔ A2UI 메시지) 비교 시험. Diffusion UI·Gestalt는 미평가.
8. V1 자산 이관: units 표는 ADAPT 완료. 다음은 V1 Pd-lite/AudioWorklet DSP와 history(immer patch)·selective revert 비교.
9. UI 자동 시험(Playwright), 분기(branch) UI, 사람·AI 동시 편집 충돌 화면.
10. Electron 패키징(V1 하네스 재사용).
