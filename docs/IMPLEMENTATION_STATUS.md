# 구현 현황 (구현 브랜치 기준)

갱신 2026-12-09 · 기준 코드: **`claude/v2-p0-03`**(인수인계 브랜치 `claude/v2-handoff-2026-12-09` d38264b에서 분기: 계약 재합류, PC 실측, 충돌 대기 후보).
요약과 다음 작업은 [HANDOFF](../HANDOFF.md). 설계 정본은 main의 [ARCHITECTURE](ARCHITECTURE.md)·[ROADMAP](ROADMAP.md)·[DECISIONS](DECISIONS.md).

증거 등급: **실기**(사용자 PC에서 실행) · **실행**(클라우드 Linux 컨테이너에서 실제 프로세스·파일·브라우저로 실행) · **시험**(자동 회귀 시험) · **코드만**(작성했으나 그 경로를 실행하지 않음) · **미구현**. Mock 없음. 컨테이너: x86-64, Node 22.23, Python 3.13 + numpy 2.5, GPU 없음, 오디오 장치 없음. 사용자 PC: Windows 11 (10.0.26300), Node 24.22, WSL2 Ubuntu 26.04 (커널 6.18.58.1), GTX 1660 SUPER 6 GB, RAM 16 GB.

## 1. 3-Primitive Core 대응표

| 논리 구조(ARCHITECTURE) | 현재 구현 | 상태 |
|---|---|---|
| World Graph & Revision | `src/core/types.ts` 작품 문서(`renat.work/0.1`), `document.ts` typed op 18종, `store.ts` 내용 주소 스냅샷 + fsync 저널(저장·revision·Undo/Redo·재열기·복구 단일 메커니즘), 충돌 대기 후보 `pending.jsonl`(Override & Pin), 노드 안정 ID | 시험 |
| Typed Capability ABI | `contracts/lce-01`(`01-draft.2`: 스키마·`modhost.py`·`lce_conformance.py`·fixture·RFC 8785 벡터), `registry.ts`(네이티브와 저장 모듈을 같은 manifest로), `contract.ts`(파라미터·포트·단위·도메인), 명령/주체(사람·에이전트) 검사 `server.ts` | 시험 + 교차 런타임(Linux) |
| Execution Islands | 배치 엔진 `engine.ts`(SCC·지연 간선·도메인별 표본수·캐시·장애 격리), 실시간 `rtgraph.ts` + `ui/audio-worklet.ts`, 공유 커널 `kernels.ts`, 격리 python worker `python-worker.ts`(Linux/WSL2), GPU `ui/gpu.ts`(WebGPU) | 아래 표별 |

별도 정본·스케줄러·registry를 추가하지 않았다. 배치와 실시간은 같은 커널과 같은 작품 문서를 쓰고, 실시간 계획은 작품에서 매번 파생한다(`rtplan.ts`).

## 2. 완료와 증거

| 능력 | 증거 | 등급 |
|---|---|---|
| 명령 검증: stale revision, 보호 파라미터(AI 변경·보호 생성·보호 해제·교체/삭제 우회 차단), 범위·타입·미지 ID, 포트 타입·시간영역·단위 차원, 0-지연 순환, 원자적 다중 op, commandId 멱등(내용 다르면 거부) | `test/work.test.ts`, `test/review-regressions.test.ts` | 시험 |
| 저장·재열기·Undo/Redo(재열기 후 유지)·노브 coalesce·찢긴 저널 꼬리 절단·스냅샷/모듈 변조 거부·같은 프로세스 이중 열기 거부 | 동일 | 시험 |
| 상태 있는 모듈의 상태 고정·재열기 후 restore(이어 실행 = 중단 없는 실행, 1e-6) | `work.test.ts` | 시험 |
| 장애 격리: 모듈 강제 종료·무한 대기 → 해당 노드만 실패, 마지막 정상 출력 유지, 다음 실행에서 새 worker | `work.test.ts` | 시험 |
| 실행 중 능력 추가: 제안(소스+manifest+fixture) → 공유 도구 검증 → 격리 fixture 실행 → 사람 승인 → 한 번의 Undo 단계로 적용, 모듈 버전 교체(파라미터·보호·연결 유지) | `test/session.test.ts`, RENAT AI `claude/lce-01-draft2` `research/genesis/lce/e2e-2026-12-05/` | 시험 + 실행 |
| 사람/에이전트 주체 분리(실행 링크 쿠키 vs 세션 토큰; 에이전트는 `ai:`/`tool:`만, 제안 적용·사람 사칭 불가), Host 검사 | `session.test.ts` | 시험 |
| **선택적 되돌리기**(V1 D7에서 가져옴): 과거 한 단계(사람·AI)만 되돌리고 이후 변경은 유지, 새 사람 revision(Undo 가능, `reverts` 기록). 같은 것을 바꾼 이후 단계가 있으면 목록과 함께 멈추고, 사람이 함께 되돌리기를 고를 수 있다. 파라미터·입력 단위 change key | `test/revert.test.ts`(3), `scripts/verify-revert-ui.py`(실제 Chrome) | 시험 + 실행 |
| **네이티브 커널 버전 보관**: 옛 버전의 manifest와 원래 커널 소스를 그대로 보관해, 옛 pin을 가진 작품이 같은 코드로 열리고 실행된다(배치·실시간). 팔레트에는 현재 버전만 나오고, replaceModule로 올리며 Undo 가능. 스크립트로 만든 보관본의 해시가 pin과 일치함을 실제 커널(filter, sweep_tube)로 확인 | `test/archive.test.ts`, `test/contract.test.ts` | 시험 |
| **버전**(V1 BRANCH-01·PD-09에서 가져옴): 지금 상태에 이름을 붙여 저장(`versions.jsonl`, 내용 주소라 비용이 작다) → 작업 계속 → 두 상태를 다시 렌더링해 노드·출력별 차이(점수·순위 없음) → 버전으로 되돌리는 변경을 typed 명령(`diffOps`)으로 만들어 후보로 올림 → 사람이 전체/부분 채택. 재열기 유지 | `test/versions.test.ts`, `test/diff.test.ts`, `scripts/verify-versions-ui.py`(실제 Chrome 5/5) | 시험 + 실행 |
| **편집 시연 → 재사용 도구**(V1 CW-605/606에서 가져옴): 기록의 연속 단계를 도구로 만든다(스냅샷 차분에서 typed 명령 복원). 기존 노드는 역할 변수, 기록 안에서 만든 노드·연결은 실행마다 새 ID, 기존 연결 끊기는 "역할의 입력 연결"로 일반화. draft → tested(시작 상태에 다시 적용하면 끝 상태와 같음) → registered(사람만) → 실행(역할 종류 검사, 한 명령 = Undo 한 칸, 새 노드는 역할 노드 기준 같은 상대 위치). 재열기 유지 | `test/tools.test.ts`(2), `scripts/verify-tools-ui.py`(실제 Chrome 6/6) | 시험 + 실행 |
| **능력 제안 영속화**(`proposals.jsonl`): 호스트 재시작 뒤 검증된 제안은 증거와 함께 남아 적용 가능, 저장 파일이 바뀐 제안·검증 중 끊긴 제안은 거절로 표시 | `session.test.ts` | 시험 |
| 독립 검토 결함 18개 수정(치명 2: 저널 유실, 승인 전 제안 코드의 파일시스템 접근) | `review-regressions.test.ts` | 시험 |
| 공유 계약 교차 런타임: fixture 4/4 Table 런타임 통과, 비교 가능한 7개 사례 digest 참조 호스트와 일치 | `npm run conformance`, `evidence/lce01-conformance-linux.json` | 실행 |
| RFC 8785: 공식 벡터 6/6, 공식 ES6 숫자 파일 앞 5,000,000줄(TS·Python), 중복 키·lone surrogate·NaN/Inf 거부 | `test/jcs.test.ts`, `contracts/lce-01/tools/test_jcs.py`, `evidence/jcs-rfc8785-2026-12-05.md` | 시험(숫자 파일은 실행) |
| Linux 격리: user/net/pid/mount namespace, 읽기 전용 최소 루트, 빈 환경, rlimit. 탈출 시도 16/16 차단(비-root). root 실행 시 RLIMIT_NPROC은 커널 예외 | `scripts/verify-isolation.ts`, `evidence/isolation-linux-*.json` | 실행 |
| **Windows(WSL2) 격리 16/16 차단**: Windows 드라이브·win.ini·사용자 프로필·작업 토큰·WSL interop·Windows exe·/tmp 실행·네트워크·loopback·파일 소켓·호스트 프로세스·환경 비밀·쓰기·프로세스 수 | `evidence/isolation-windows-wsl2.json`(c47d060), `evidence/isolation-windows-wsl2-7914140.json` | **실기** |
| **Windows 제품 경로**: 제안 → 격리 검증 3.1 s → 적용·렌더 392 ms → 편집 렌더 4 ms → 상태 고정 → AI 없이 재열기(같은 head·같은 출력) → Undo | `evidence/smoke-windows-wsl2.json`(7914140) | **실기** |
| 공통 시간축(제어/오디오 속도), 명시적 변환 노드만 허용, 지연 간선 피드백(닫힌식과 정확 일치, 블록 크기 무관) | `test/timeline.test.ts` | 시험 |
| 자체 DSP 커널(오실레이터 PolyBLEP·노이즈·biquad RBJ·딜레이·ADSR·셰이퍼·slew·변환·audio_out) | `timeline.test.ts`, `realtime.test.ts` | 시험 |
| 실시간 = 배치: 128프레임 콜백 RtGraph vs 배치(17노드, 다중 속도, 피드백, python 노드 사전 렌더) 최대 차 3e-8, Node 부하 1.2 %(16 kHz) | `test/realtime.test.ts` | 시험 |
| 실제 브라우저 AudioWorklet(OfflineAudioContext, 헤드리스 Chrome 158) vs Node RtGraph 최대 차 7.5e-9, 오프라인 렌더 부하 1.35 %(12노드 48 kHz) | `scripts/verify_worklet.py`, `evidence/worklet-chrome-linux.json` | 실행(장치 출력 아님) |
| **경계 예약 적용**(V1 Shadow에서 가져옴): 재생 중 구조 편집을 다음 경계(1초, 반복 시작 등)에 표본 단위로 반영. 기록은 즉시 저장. 준비는 메시지 처리에서, 경계에서는 숫자 복사만(콜백 내 할당 없음). 실제 Chrome에서 1.9 s 편집 → 정확히 2.0 s에 반영, 그 전 차이 0, 그 뒤 ×0.5와 차이 0.0 | `test/realtime-continue.test.ts`, `evidence/worklet-edit-boundary-chrome-linux.json` | 시험 + 실행 |
| 실제 브라우저에서 재생 중 구조 편집: 제품 worklet이 2초 시점에 API로 삽입한 ×0.5 게인을 이어받음. 편집 전 차이 0, 편집 후 끊김 없는 소리 × 0.5와 차이 0.0, 재시작 대조군 0.3 | `scripts/verify-worklet-edit.py`, `evidence/worklet-edit-chrome-linux.json` | 실행 |
| **충돌 대기 후보(Override & Pin)**: 사람이 아닌 명령이 stale·보호 값·보호 변경과 충돌하면 적용·폐기하지 않고 `pending.jsonl`에 보존(head·보호·사람 수정 불변, revision 아님). 사람만 전체/부분 채택(현재 head에 사람 revision, 출처 기록, Undo 가능) 또는 거절. 채택 실패 시 대기 유지. 멱등 재전송, 재열기 유지, 찢긴 꼬리 절단, HTTP 주체 검사. **같은 충돌의 반복 제안 억제**(같은 제안자·같은 op면 기존 후보, 거절 뒤에는 새 후보). **대상이 사라진 op 표시**(orphaned, 자동 재바인딩·폐기 없음). **부분 채택 의존성 제안**(V1 D6: 후보 안 addNode에 기대는 connect 등은 그 항목 번호와 함께 거절, 몰래 포함하지 않음) | `test/pending.test.ts`(6) | 시험 |
| **Relative Override(파라미터)**: 사람이 거는 "기본값 × 비율" 또는 "+ 차이". 기본값이 바뀌어도(AI가 바꿔도) 그대로 적용되고, 사용값은 파라미터 범위 안으로 맞춘다. 거는 것도 푸는 것도 사람만 한다. 배치·실시간·live 슬라이더·선택적 되돌리기(별도 change key)·버전 diff에 반영 | `test/override.test.ts`, `verify-workspace-ui.py` | 시험 + 실행 |
| **Functional Override(고정 매핑)**: 사용값 = 기본값을 버전 고정 함수 `map-linear/1`(꺾은선 점들, 범위 밖은 평평)에 넣은 값. 사람만 건다. 기본값이 바뀌어도 매핑은 유지된다. 모르는 함수 이름과 잘못된 점은 거절한다 | `test/override.test.ts` | 시험 |
| **수정한 기존 결함**: NaN 같은 JSON이 아닌 값이 든 명령에서 store가 예외를 던졌다 → `invalid-command`로 거절 | 동일 | 시험 |
| **Regional Override(시간 구간)**: 사람이 타임라인의 [from, to) 구간에서만 값을 정하거나(=) 더하거나(+) 곱한다(×). 배치는 구간 경계에서 나눠 실행하고, 실시간은 같은 표본에서 블록을 나눈다. 제어 속도 표본은 그 표본이 처음인 블록에서 바뀐다. 실시간 = 배치(1e-6), 반복 재생과 계획 이어받기 포함. 네이티브 신호 커널의 live 숫자 값만 된다(변환 노드·파이썬 모듈은 이유와 함께 거절) | `test/regions.test.ts`, `verify-workspace-ui.py` | 시험 + 실행 |
| **수정한 기존 결함**: 오실레이터가 위상을 블록 끝에서만 감아, 전체 실행(배치)과 128표본 블록(실시간)의 결과가 정확한 정수 위상에서 달랐다(naive saw에서 1.0). 블록 크기에 따라 결과가 달라지는 문제였다. 커널 0.1.1에서 매 표본 감는다. 0.1.0은 보관 장치로 그대로 남겨 옛 작품은 같은 결과를 낸다(첫 실제 사용) | `test/archive.test.ts` | 시험 |
| **수정한 기존 결함**: 엔진 캐시 키에 override와 domain이 빠져, 그것만 바뀌면 이전 결과를 돌려줬다 | `test/override.test.ts` | 시험 |
| **Constraint Pin(관계 고정)**: 사람이 두 숫자 값의 관계(비율 b = a×k, 차이 b = a+k, 순서 a ≤ b)를 고정한다. 기준은 실제로 쓰이는 값(override 포함)이다. 사람이 아닌 명령이 성립하던 관계를 깨면 적용하지 않고 후보로 둔다. 함께 바꿔 관계를 지키면 된다. 사람은 깰 수 있고 경고로 표시된다. 노드를 지워 깨지는 것도 막는다 | `test/constraint.test.ts`, `verify-workspace-ui.py` | 시험 + 실행 |
| **Structural Pin(노드 고정)**: 사람만 켜고 끈다. AI·도구가 고정된 노드의 값·이름/위치·seed·상태·모듈·연결(들어오고 나감)을 바꾸거나 노드를 지우면, 적용하지 않고 충돌 대기 후보로 둔다. 사람은 편집과 후보 채택이 가능하다 | `test/pending.test.ts` | 시험 |
| **단계 시퀀서 `steps`**(창작 시험 1의 첫 빈칸): 값 목록 문자열(`-` 쉼표), clock 상승 에지마다 한 칸, reset, 출력은 값 신호와 게이트. 목록은 init에서만 읽어 콜백 내 할당 없음. 실시간 = 배치(1e-6 미만), 재생 중 다시 읽기 비트 일치, 라인 교체 시 칸 위치 유지·짧아지면 감싸기. 창작 시험 2에서 시간 구간 8개를 노드 1개로 대체하고 베이스 음높이로 형태 회전 | `test/steps.test.ts`(3), `scripts/trials/pulse-piece.ts`, `docs/P2_TRIAL_2026-12-09.md` | 시험 + 실행(소리 품질 미청취) |
| **믹서 `mix`**(창작 시험 1의 3번 빈칸): 입력 8개, 입력별 게인과 전체 게인(live), 연결 안 한 입력은 무음, 상태 없음. 가중합 정확(1e-12), 실시간 = 배치(1e-6 미만). 시험 곡에서 덧셈 사슬 2개를 노드 1개로 | `test/mix.test.ts`(2), `scripts/trials/pulse-piece.ts` | 시험 + 실행 |
| **믹서·시퀀서 화면, 실제 Chrome**: 입력이 3개 이상인 노드는 입력 이름을, 출력이 2개 이상인 노드는 출력 이름을 점 옆에 표시한다(믹서 `in1`~`in8`, 시퀀서 `value`/`gate`). 입력 점 간격 13 px, 연결이 지정한 포트에 붙음. 시퀀서 값 목록은 넓은 입력 칸(196 px)에서 고치고 Enter → revision, Ctrl+Z로 복원. 기존 편집 루프 16/16 유지 | `scripts/verify-sequencer-ui.py`(7/7), `evidence/sequencer-ui-chrome-linux.json`·`.png` | 실행 |
| **무작위 사건 `chance`**(시험 1·3 공통 빈칸): 게이트 + 값. 초당 평균 빈도(표본 속도 무관) 또는 클록 에지별 확률, 최소 간격, 게이트 길이, 범위·목록에서 값 고르고 유지. seed와 표본 번호로만 정해져 블록 크기 무관, 실시간 = 배치, 다시 읽기 비트 일치. 시험 3에서 우회 노드 6개를 1개로 | `test/chance.test.ts`(5), `scripts/trials/drone-piece.ts` | 시험 + 실행 |
| **수정한 기존 결함(중요)**: 실시간 그래프가 `to_audio`에 제어 속도를 넘기지 않아 100 Hz로 가정했다. 클록이 100 Hz가 아닌 작품의 실시간 재생에서 제어 신호가 틀린 시점에 오디오로 넘어갔다(200 Hz면 절반 속도). 배치는 맞았다. 영향은 창작 시험 1~3의 실시간 소리. PC 실측·worklet 검증·예제 작품은 100 Hz라 영향 없음 | `test/realtime.test.ts`(50·200·441 Hz, 고치기 전 실패 확인), `evidence/worklet-200hz-chrome-linux.json`(200 Hz 작품: 실제 Chrome worklet = Node 실시간 차이 0, Node 실시간 = 배치 1.5e-8) | 시험 + 실행 |
| **실시간 = 배치 전수 점검**: 네이티브 신호 primitive 15종 × 파라미터 변형 25 × 두 도메인 × 제어 속도 50·200·441 Hz × 오디오 8·44.1 kHz × 블록 128·100, 322경우, 모든 출력을 표본 단위 비교(상대 1e-9), 그리고 재생 중 같은 계획을 다시 읽어도(adopt) 비트 단위로 이어지는지. 모두 일치. 상태 목록에서 `Chance`를 빼면 24경우가 실패한다. `to_audio` 결함을 되돌리면 7경우가 실패한다(시험이 실패할 수 있음 확인). 다른 primitive에서는 같은 종류의 결함이 없었다 | `test/rt-sweep.test.ts` | 시험 |
| **조각(Capture/Closure 중 Closure, V1 CW-504/505에서 가져옴)과 작품 간 라이브러리**: 노드 몇 개를 그 실행에 필요한 것과 함께 잘라 낸다(파라미터·보호·override·시간 구간·고정된 상태, 안쪽 연결, 안쪽 관계). 잘린 입력(필수/선택)·잘린 출력·빠진 관계를 적고 판정한다(runnable / needs-inputs / needs-binding). 모든 내용은 원본 한 revision에서 복사한 것이고 추정은 없다. 작품 간 공유 폴더(기본 `~/.renat-table/library`, 호스트 `--library`)에 내용 주소로 한 번만 저장하며, 잘라 내도 작품은 바뀌지 않는다. 다른 작품에 넣으면 새 ID, 지정 위치, 잘린 입력 연결 선택, 명령 하나 = Undo 한 칸이 된다. 같은 seed·시계에서 원본과 출력이 같다(차이 0). 에이전트가 넣으면 보통 검사(보호 생성 → 충돌 대기 후보)를 거친다. **네이티브가 아닌 모듈 운반(2026-12-10)**: 저장 모듈의 봉인 파일을 라이브러리 `modules/<hash>`에 복사 전후 검증하고, 조각에 `carried`로 적는다. 그 모듈이 없는 작품에 넣을 때는 사람만 들일 수 있고, 일반 모듈과 같은 공유 도구 검증과 해시 검사(`registry.admit`)를 거친다. 에이전트는 `needs-person`으로 거절된다. 라이브러리 사본이 바뀌면 들어오지 못한다. 넣은 작품에서 같은 출력(차이 0). **안 한 것**: 결과 구간 보존(Capture의 나머지), 원본의 stale 표시 | `test/fragments.test.ts`(4), `scripts/verify-fragments-ui.py`(실제 Chrome 8/8: Shift 선택 → 저장 → 다른 작품에서 넣기 → Ctrl+Z → 세 번째 작품에서 잘린 입력을 패널에서 그 작품의 출력에 연결해 넣기), `evidence/fragments-ui-chrome-linux.json`·`.png` | 시험 + 실행 |
| **작품 간 도구 공유**: 등록된 도구를 사람이 라이브러리에 올리고(`tools/`, 같은 도구면 같은 ID), 다른 작품에서 사람이 가져온다(등록 상태, 출처 표시, 두 번 가져와도 하나). 실행은 그 작품의 역할 검사와 명령 검사를 그대로 거친다. **함께 고친 결함**: 녹화 전에 이미 핀된 모듈은 도구에 pin이 없어, 그 모듈이 없는 작품에서는 `module-not-pinned`로 실패했다. 이제 실행 때 그 작품 registry로 pin을 더한다(빼면 실패하는 것 확인). 에이전트는 공유·가져오기를 못 한다 | `test/tools.test.ts`, `scripts/verify-shared-tools-ui.py`(실제 Chrome 5/5), `evidence/shared-tools-ui-chrome-linux.json`·`.png` | 시험 + 실행 |
| **템포를 따르는 경계 예약(게이트 에지)**: 재생 중 구조 편집을 "작품 안 게이트(예: 템포 신호로 도는 마디 클록)의 다음 상승 에지 뒤"에 반영한다. 반영 지점은 에지 다음 제어 표본이 시작되는 오디오 표본으로, 콜백 크기(128·100·37)와 무관하다(16 k/500, 44.1 k/200 모두). 기다리는 동안 옛 그래프를 제어 표본 하나씩 돌려 에지를 찾는다. worklet의 교체 논리를 브라우저 API 없는 `LiveGraph`(`src/core/rtswap.ts`)로 옮겨 Node에서 그대로 시험한다. 작업 공간 "반영"에 "다음 에지: …"(사각파 클록·게이트 출력)가 추가됐다. 실제 Chrome worklet의 교체 표본 = Node LiveGraph(103488), 전 차이 0, 후 ×0.5 차이 0 | `test/rtswap.test.ts`(4), `scripts/verify-worklet-edit.py --edge`, `evidence/worklet-edit-edge-chrome-linux.json` | 시험 + 실행 |
| **수정한 검증 스크립트 결함**: `verify-worklet-edit.py`가 suspend 지점을 렌더 퀀텀 반올림으로 계산해, 퀀텀 경계가 아닌 시각(예: 1.9 s)에서 정상 worklet을 실패로 판정했다. Chrome은 다음 퀀텀으로 올린다. 고친 뒤 1.9·2.0 s, 즉시·경계 모두 통과(바꾸기 전 worklet에서도 같은 실패가 나서 worklet 결함이 아님을 확인) | 동일 | 실행 |
| **실시간 계획용 부분 렌더**: `/api/realtime-plan`은 오디오 스레드가 못 돌리는 노드(파이썬·기하)와 그 상류만 배치로 렌더한다. 계획은 전체 렌더로 만든 것과 같다(외부 데이터 포함). 파이썬 노드 하류의 편집은 배치 작업 없이 계획이 나온다. 시험 5의 LCE 리듬 패턴 변경: 커밋 → 새 계획 0.29 s → 34~46 ms. 실제 Chrome worklet 검증(즉시·경계·에지, 파이썬 노드가 있는 예제 작품) 통과 | `test/realtime.test.ts`, `scripts/trials/lce-euclid.ts` | 시험 + 실행 |
| **소리 내보내기(WAV)와 붙잡은 순간(V1 Capture의 결과 구간)**: 작품의 스피커 출력(모든 `audio_out`의 합, 실시간과 같은 방식)을 전체나 구간으로, 32비트 float(엔진 출력 그대로) 또는 16비트 PCM(클리핑 수 보고)으로 받는다. "붙잡기"는 재생 위치 앞 8초와 그 revision을 `captures.jsonl`에 남긴다. 소리는 저장된 revision으로 다시 계산한다(녹음 아님, 기록에 `sound: recomputed from the revision`). 작품이 바뀐 뒤에도, 다시 연 뒤에도 같은 바이트다. 한계: live 슬라이더를 끌던 중의 중간값은 revision에 없어(마지막 값만 coalesce) 그 순간 들린 소리와 다를 수 있다 | `test/sound-out.test.ts`(2), `scripts/verify-sound-out-ui.py`(실제 Chrome 4/4: 다운로드 형식·길이 확인, 붙잡기, 편집 뒤 바이트 일치), `evidence/sound-out-ui-chrome-linux.json`·`.png` | 시험 + 실행 |
| **자동 배치**: 스크립트나 에이전트가 위치 없이 만든 노드(모두 0,0에 겹침)를 신호 흐름대로 왼쪽에서 오른쪽으로 놓는다. 열은 0-지연 간선의 최장 경로이고, 지연 피드백은 무시한다. 열 안의 순서는 이웃 평균 위치로 정한다(교차 감소). 높이는 포트 수로 계산한다. 명령 하나 = Undo 한 칸이다. 일부만 고르면 그 자리에서 정리하고 나머지는 그대로 둔다. 고정된 노드는 에이전트가 옮길 수 없다(후보로 대기) | `test/layout.test.ts`(2), `scripts/verify-layout-ui.py`(실제 Chrome: 노드 23개, 겹침 0, 역방향 연결 0, Ctrl+Z), `evidence/layout-ui-chrome-linux.json`·`.png` | 시험 + 실행 |
| **위치 지정·보류 후 반영(V1 Shadow의 나머지)**: 재생 중 구조 편집을 지정한 타임라인 위치에서(지난 위치면 반복 곡은 다음 회차, 아니면 즉시) 반영하거나, 보류해 두었다가 사람이 "보류된 변경 반영"을 누를 때 반영한다(즉시·경계·에지·위치 중 선택). 보류 중에도 기록은 이미 저장되어 있고, 소리와 기록이 다른 것은 사람이 고른 상태로 화면에 표시된다. 위치 반영은 콜백 크기와 무관하게 같은 표본이다. 실제 Chrome: 1.2 s에 보류, 2.7 s에 반영 → 그 전 차이 0, 2.7013 s부터 ×0.5 차이 0 | `test/rtswap.test.ts`(6), `scripts/verify-worklet-edit.py --hold-fire-at`, `evidence/worklet-edit-hold-chrome-linux.json` | 시험 + 실행(worklet 메시지 경로). 작업 공간의 "보류된 변경 반영" 버튼 경로는 미확인(컨테이너에 오디오 장치 없음) |
| **수정한 기존 결함**: 실시간 그래프가 반복 곡의 끝에서 블록을 자르지 않았다. 블록 크기가 반복 길이를 나누지 못하면 블록이 끝을 넘어갔고, 타임라인을 0으로 되돌릴 때 넘친 부분이 버려져 매 회차가 최대 한 블록 짧아졌다. worklet은 128프레임이라 반복 길이가 128의 배수가 아닌 곡(예: 44.1 kHz에서 4초)에서 생긴다. 이제 끝에서 정확히 감는다. 고치기 전 실패 확인. 에지 경계 시험이 반복 경계에서 콜백 크기에 따라 다른 지점을 내서 찾았다 | `test/rtswap.test.ts` | 시험 |
| **저장소 무작위 시험(R1)**: seed 4개 × 220단계, 사람·에이전트 명령 혼합(노드 추가·삭제, 값, 보호, 고정, 연결, 관계, override, 배치)과 사람의 후보 채택. 매 명령 뒤 확인: 거절·대기 명령은 head 불변. 통과한 에이전트 명령은 보호 값 변경 0, 고정 노드 변경·재연결 0, 성립하던 관계 깨짐 0. 40단계마다 확인: Undo k번 + Redo k번 → 같은 해시, 다시 열기 → 같은 head·내용. 실행량: 에이전트 99~114, 통과 155~181, 대기 후보 35~56. 고정 검사나 보호 검사를 끄면 실패한다(시험이 실패할 수 있음 확인). 발견 결함 0 | `test/store-fuzz.test.ts` | 시험 |
| **호스트 API 사람/에이전트 경계 전수 점검**: 에이전트 토큰으로 POST 경로 18개 호출. origin을 기록하는 11개(commit, preview, undo, redo, 상태 고정, 도구 녹화·실행, 자동 배치, 붙잡기, 조각 넣기, 버전)는 "human"을 주장하면 403이다. 사람만 하는 결정 7개(후보 채택·거절, 선택적 되돌리기, 제안 적용, 도구 등록·공유, 공유 도구 가져오기)는 무엇을 주장해도 거절된다. 끝나고 작품 head·도구 상태·후보 상태·라이브러리는 그대로였다. 에이전트의 조각 저장은 허용한다(작품을 바꾸지 않고, 운반 모듈을 다른 작품에 들이는 것은 사람만 한다) | `test/http-principal.test.ts` | 시험 |
| **수정한 기존 결함(화면)**: 폭 860~1400 px(흔한 노트북 화면)에서 오른쪽 패널을 숨기고 제안과 기록만 복사해 보여 줬다. 그래서 버전, 도구, 붙잡은 순간, 조각에 접근할 수 없었다. 이제 실제 패널을 편집기 아래에 둔다(복사 없음). 1280·1600·800 px에서 모든 칸이 보이고, 1280 px에서 기록의 "이것만 되돌리기"가 동작한다. 화면 오류 점검(노드 23개 선택, override 버튼, 붙잡기, 반영 선택지, 버전, Undo/Redo): 페이지 오류 0. 경고는 WebGPU 어댑터 없음 하나(컨테이너, 2D로 대체) | `scripts/verify-layout-ui.py`(실제 Chrome 7/7) | 실행 |
| **수정한 기존 결함(치명, 복구)**: 기록 파일(저널·후보·버전·도구·제안·붙잡기)의 마지막 줄이 완전하고 줄바꿈만 빠진 경우(쓰기 중 충돌로 생길 수 있음), 다시 연 뒤 다음 기록이 그 줄에 이어 붙었다. 그다음 열 때 합쳐진 줄이 찢긴 꼬리로 취급되어 **커밋된 사람 편집 두 개가 조용히 사라졌다**(재현: 저널 마지막 줄바꿈 제거 → 열기 → 커밋 → 다시 열기 → rev 5가 아니라 rev 3). 고친 방법: 읽을 때 완전한 마지막 줄에 줄바꿈을 붙인다. 쓸 때도 파일이 줄바꿈으로 끝나지 않으면 먼저 줄바꿈을 넣는다. 다섯 기록 파일을 마지막 기록 안 여러 바이트 위치에서 자르는 시험을 했다(줄바꿈만 빠진 경우 포함, 고치기 전 실패 확인) | `test/torn-logs.test.ts` | 시험 |
| **손상된 작품 열기**: 스냅샷이 없거나 변조되면 기본은 여는 것을 거절한다(독립 검토 #12/#13과 같다. 변조를 받아들이지 않는다). 오류 문구가 손상 위치와 복구하면 무슨 일이 생기는지를 알려 준다. 사람이 복구를 고르면(호스트 `--recover`) 검증되는 마지막 revision에서 연다. 읽을 수 없는 저널 꼬리와 버전은 `*.recovered-<시각>.jsonl`로 옮기고 지우지 않는다. 화면에 알리고, 그 뒤 편집·Undo·다시 열기가 정상이다. 첫 revision까지 손상되면 복구로도 열지 않는다. **함께 넣은 것(코드만)**: 원자적 쓰기와 새 기록 파일 생성 뒤 디렉터리 fsync. 전원 차단 시 저널이 가리키는 스냅샷 항목이 사라지는 것을 막는다. 전원 차단 시험은 하지 못했다 | `test/recover.test.ts`(3), `test/review-regressions.test.ts`, `test/work.test.ts` | 시험(디렉터리 fsync는 코드만) |
| **수정한 결함: 부분 렌더의 효과가 제품 화면에서는 나오지 않았다**: 작업 공간이 편집 뒤 전체 렌더(`/api/render`)를 먼저 기다리고 그다음 실시간 계획을 요청했다. 엔진은 렌더를 하나씩 돌리므로, 소리가 전체 렌더 뒤에 줄을 섰다(HTTP로 잰 편집 → 계획: 0.35~0.43 s). 고친 방법: 화면이 계획을 먼저 받은 뒤 전체 렌더를 요청한다. 엔진에는 급한 렌더가 아직 시작하지 않은 렌더를 앞지르는 줄을 넣었다(이미 도는 렌더는 끝난다). 결과: 30~46 ms. 동시에 보내면 먼저 도착한 전체 렌더가 먼저 돌아 0.33 s다. 그래서 화면 순서가 필요하다 | `test/realtime.test.ts`(우선 순서), HTTP 측정(시험 5 작품) | 시험 + 실행 |
| **편집 뒤 소리 경로 정리(측정 → 수정)**: (1) live 값만 바뀐 편집(값 입력, 그 Undo, 에이전트의 값 변경)은 새 계획 대신 param 메시지만 보낸다. 계획 서명(`src/host/plansig.ts`)은 live 파라미터 값만 뺀 계획 전체다. 오디오 스레드에서 그래프를 다시 만드는 비용(64보이스 중앙값 1.6 ms, 최대 4 ms, 256보이스 9.5/28 ms)이 렌더 퀀텀 2.7 ms를 넘을 수 있어서다. (2) 엔진이 노드 사이마다 이벤트 루프에 차례를 주고, 급한 렌더(실시간 계획)는 도는 렌더의 다음 노드 경계에서 먼저 돈다. (3) `/api/render` 응답은 렌더마다 한 번만 만들고, 만들 때도 노드 사이에서 쉰다(16초 곡 3.1 MB, 0.17 s를 한 번에 막던 것). 메시는 한 번만 보낸다(2.2 MB). HTTP 기준 편집 → 계획 4~6 ms, 화면이 렌더하는 동안 서버 응답 1~3 ms | `test/realtime.test.ts`(서명, 급한 렌더), `scripts/verify-live-params-ui.py`(실제 Chrome 5/5), `evidence/live-params-ui-chrome-linux.json` | 시험 + 실행 |
| **수정한 기존 결함(화면)**: 구조 그래프가 패널보다 넓으면(자동 배치한 곡) 넘친 부분이 편집기 아래에 그려져 누를 수 없었다. 이제 그래프가 패널 안에서 스크롤된다. 그리고 `verify-revert-ui.py`가 "여기부터 도구로" 버튼까지 잡아 실패하던 것을 고쳤다(도구 기능 뒤로 다시 돌리지 않았었다) | `scripts/verify-live-params-ui.py`, `scripts/verify-revert-ui.py` | 실행 |
| **수정한 결함(재생 중 화면)**: 소리를 켜면 재생 위치가 매 프레임 움직이면서 모든 신호 줄의 파형을 다시 그렸다. 그리고 2D 메시(면 19k)를 윤곽선까지 매 프레임 그렸다. 그래서 화면이 초당 **4프레임**(최악 267 ms)으로 떨어졌다(GPU 없는 컨테이너, 페이지 프로파일로 확인). 고친 방법: 파형은 데이터·크기가 바뀔 때만 화면 밖 캔버스에 그리고 매 프레임 복사한다. 2D 메시 실시간 보기는 재생 중 초당 10번까지 그리고, 촘촘한 메시는 윤곽선을 생략한다. 결과 44프레임(최악 83 ms). 이 동안 서버 응답은 1~3 ms였다. WebGPU가 있는 PC의 작업 공간에서는 재지 않았다 | `scripts/verify-live-params-ui.py`(초당 프레임 ≥ 25 확인 포함) | 실행 |
| **메모리**: 저장소의 스냅샷 캐시가 모든 revision을 끝없이 메모리에 쥐고 있었다(열 때 전체 기록을 검증하며 모두 올렸다). 이제 최근에 쓴 256개만 둔다. 나머지는 필요할 때 디스크에서 다시 읽고 검증한다(400번 편집 뒤 300번 Undo 시험). 재생 30초 동안 페이지 JS 힙은 4.5 MB로 그대로였다(헤드리스 Chrome, 드론 곡) | `test/work.test.ts` | 시험 + 실행 |
| **수정한 결함(화면)**: 페이지가 열린 채 호스트가 멈추면 "Failed to fetch" 페이지 오류가 나고 아무 안내가 없었다. 이제 마지막 화면을 유지하고, 사라지지 않는 안내(다시 시작하고 새 실행 링크를 열 것, 그 사이 편집은 저장되지 않음)를 띄운다 | `scripts/verify-host-down-ui.py` | 실행 |
| **되먹임 연결을 손으로 만들기(화면)**: 코어는 지연 연결로 고리를 허용했지만 화면에는 지연을 줄 방법이 없었다. 지연 없는 고리가 거절되면, 화면이 같은 연결을 지연과 함께 제안한다(오디오 128표본 = 한 블록, 제어 1표본. 노드가 오디오 영역에 놓였으면 오디오로 본다). 연결을 누르면 끝점·지연(표본, ms)·연결 삭제가 나오고, 지연을 바꾸면 revision 하나다(같은 연결 끊기+잇기 한 명령). 지연이 있는 선에는 "지연 N"이 보인다. 뒤로 가는 선(되먹임)은 노드 뒤에 숨지 않게 두 노드 아래로 돌려 그린다. 실제 Chrome: saw→sum→gain 뒤 gain→sum.b를 끌어 놓음 → 묻기 1번(128표본, 2.7 ms) → 지연 128 연결 → 480으로 바꿈 → 연결 하나·revision +1 → Ctrl+Z로 128. 렌더 파형에 되먹임이 보인다(sum 범위 ±1.0 → −1.3~1.6). **고친 결함**: 처음 판정은 포트 정의만 보고 오디오 노드를 제어로 여겨 1표본(10 ms로 잘못 표시)을 제안했다 | `scripts/verify-feedback-ui.py`(실제 Chrome 8/8, 노드 검사기의 연결 목록으로 키보드 선택, 고른 연결이 닫는 고리 강조 포함), `evidence/feedback-ui-chrome-linux.json` | 실행 |
| **임의 되먹임 그래프 시험과 찾은 기존 결함**: 독립 검토 대신 할 수 있는 만큼 스스로 깨 보려고 시드 고정 무작위 그래프 시험을 만들었다(소스, 더하기·곱하기·필터·자기 변조 발진기(위상·주파수)·delay·slew, 곱하기 이득의 시간 구간, 앞으로 가는 연결, 지연 1~200의 뒤로 가는 연결, 때때로 제어 고리, 콜백 128·37). 기본 30개, 400개도 통과(그중 고리 묶음이 생긴 그래프 약 200개, `FUZZ_STATS=1`로 분포 출력). 같은 그래프마다 무작위 위치로 건너뛰기와 무작위 구간 반복도 끊김 없는 재생과 표본 단위로 비교한다(150개 통과). 반복을 켤 때 이미 구간 안이면 구간 끝까지 이어서 재생한 뒤 처음으로 돌아간다(첫 시험 기대값이 이것을 빠뜨려 고쳤다). **찾은 결함(기존, 이번 변경과 무관)**: 작품 길이 × 제어 속도가 정수가 아니면(예: 0.25 s × 441 Hz = 110.25) 실시간 그래프가 작품 끝 직전에 배치에 없는 제어 표본 하나를 더 계산했다. 그래서 마지막 몇 오디오 표본이 배치와 달랐다(최대 2e-5, 콜백 37에서만 보임). 고친 방법: 실시간도 작품의 제어 표본 수(round(길이 × 제어 속도))를 넘겨 만들지 않는다. 끝없이 커지는 그래프(합만 있는 고리)는 f32 장치 버퍼를 넘으므로 비교에서 뺀다 | `test/rt-cluster-fuzz.test.ts`(`FUZZ_N=300`도 통과, `FUZZ_SEED=n`으로 한 그래프만) | 시험 |
| **배치 렌더의 짧은 고리 속도**: 배치 엔진은 고리를 지연 단위 블록으로 돌리는데, 블록마다 모든 구성원을 `await`하고 입력·출력 배열을 새로 만들었다(1표본 고리 = 표본마다). 시험 6 작품(6초, 1표본 고리 4개) 전체 렌더 942 ms, 20초 곡 약 2 s(화면은 편집마다 이것을 기다린다. 소리는 부분 렌더라 기다리지 않음). 이제 구성원이 모두 시간 구간 없는 네이티브 커널이면 동기적으로, 결과 버퍼의 view로 돌린다. 942 → 168 ms. 결과는 같다(닫힌 식 비교 블록 1·3·17, 실시간 = 배치 시험 전부) | `test/timeline.test.ts`, `test/rt-cluster.test.ts`, `test/realtime.test.ts` | 시험 + 실행 |
| **수정한 결함(실시간 비용): 짧은 고리가 그래프 전체를 잘게 잘랐다**: 지연이 블록보다 짧은 연결이 하나라도 있으면 모든 노드가 그 지연 단위로 돌았다(1표본 고리 = 모든 노드를 표본마다 호출). 드론 곡 + 상관없는 1표본 고리: 부하 0.84 % → 6.60 %. 이제 짧은 지연으로 닫힌 고리(강하게 연결된 노드들)만 그 단위로 돌고 나머지는 128표본 블록을 유지한다. 제어 속도 노드가 낀 고리는 예전처럼 전체를 줄인다. 고리가 아닌 짧은 지연 연결은 이제 아무것도 줄이지 않는다(생산자를 먼저 돌리고, 지연보다 최근 부분은 생산자의 이번 블록에서 읽는다). 결과 1.38 %. 큰 그래프(일반 64보이스 부하, 노드 384개, 이 컨테이너 Node): 1표본 고리를 붙이면 고치기 전 116~122 %(예산 초과 = 소리 끊김), 고친 뒤 39~40 %(고리 없을 때 36~38 %, 고리 없는 경우의 차이는 측정 잡음 안). `scripts/rt-loop-bench.ts`. PC에서는 아직 재지 않았다. 같은 날 함께 고침: 제어 연결의 지연을 오디오 표본으로 잘못 세어, 제어 1표본 지연(441 Hz에서 오디오 100표본)이 전체를 1표본 블록으로 만들었다. 이제 생산자 쪽 표본으로 센다(⌊d·오디오/제어⌋). 창작 시험 6(뜯는 현)에서 찾았다 | `test/rt-cluster.test.ts`(6: 실시간 = 배치, 콜백 128·100·37, 재생 중 다시 읽기·구조 편집 비트 일치, 비용 한도), 기존 실시간 시험 전부, `scripts/verify-guard-ui.py --delay 1`(실제 Chrome 5/5), 실제 Chrome의 제품 worklet 출력 = Node(시험 6 작품, 차이 0, `evidence/worklet-pluck-chrome-linux.json`), 제품 worklet의 재생 중 구조 편집(시험 6의 1표본 고리 작품, 편집 전 차이 0, 편집 뒤 기대값과 차이 0, `evidence/worklet-edit-1sample-loop-chrome-linux.json`), `docs/P2_TRIAL_2026-12-09.md` 시험 6 | 시험 + 실행 |
| **WAV 파일 이름에 revision**: 시험 1 뒤 사용자에게 준 WAV가 어느 렌더인지 기록이 없던 문제의 재발 방지. 내려받은 파일 이름이 `<제목>-<revision 해시 8자>.wav`다(붙잡은 순간은 그 순간의 revision). 한국어 등 다른 언어 글자를 지킨다(RFC 5987 `filename*`, 기호는 `_`). 실제 Chrome: 작품·붙잡은 순간 파일 이름 확인, curl: 한국어 제목 → `드론 곡 _1-9185c8b7.wav` | `scripts/verify-sound-out-ui.py`(실제 Chrome 6/6) | 실행 |
| **값 탐색(ACS S1의 최소 수직 경로)**: 노드 검사기의 "값 탐색"에서 숫자 값 하나와 범위·후보 수(2~12, 넓은 양수 범위는 로그 간격)와 잴 출력을 고르면, 호스트가 그 값을 바꾼 후보마다 작품을 **같은 엔진으로** 렌더하고(커밋 없음, 별도 엔진이라 작품의 캐시를 흐리지 않음) 그 출력의 모습(오디오는 가운데 30 ms 파형, 제어는 전체)과 잰 값(rms dB, 최대, 음높이 또는 교차 빈도)을 나란히 보여 준다. 반복 구간이 켜져 있으면 그 구간을 잰다. "이 값으로"는 보통의 사람 명령(Undo 됨)이다. 실행마다 기록이 남고(`<작품>/sweeps.jsonl`: 기준 revision, 대상, 값, 후보별 명령·특징), 같은 기록을 다시 돌리면 같은 숫자가 나온다(AI 없는 재현). AI가 만든 글을 근거로 쓰지 않는다. 아직 없는 것: 축 매핑(여러 값을 묶는 의미 축), 민감도·상호작용 측정, 구조 분기 비교, 후보 듣기 | `test/sweep.test.ts`(2: 음높이 = 값, 작품 불변, 재현 동일, 채택 → Undo, 거절), `scripts/verify-sweep-ui.py`(실제 Chrome 6/6: 110·220·440·880 Hz 후보의 잰 음높이, 필터 출력으로 재면 차단 주파수를 지날수록 크기가 줄어듦) | 시험 + 실행 |
| **되먹임 고리 음높이 재기(조율 도우미)**: 시험 6의 "음이 낮다(고리 안 필터의 지연)"를 손으로 맞출 수 있게 했다. 지연 연결의 검사기에 "음높이 재기"가 있다. 연결이 들어가는 노드의 출력을 재생 위치에서 자기상관으로 재고(`/api/pitch`: Hz, 가장 가까운 음, cent, 선명도), 그 음에 맞추는 지연을 제안한다. 고리 주기 = 연결 지연 + 고리 안 노드가 더하는 지연이라고 보고 차이만큼 바꾼다(비례가 아님). 연결 지연은 정수라 남는 오차는 고리 안 `delay` 노드로 맞추라고 알린다. 실제 Chrome: 지연 109(= 440 Hz여야 함)가 428.73 Hz(A4 −45 cent)로 울림 → 제안 106.1 → 106 입력 → 440.71 Hz(A4 +3 cent) | `scripts/verify-tune-ui.py`(실제 Chrome 4/4, 노드 검사기에서도 잼) | 실행 |
| **신호 줄 확대**: 줄은 곡 전체를 1,500칸으로 줄여 보여 줘서 짧은 고리의 주기(수 ms) 같은 세부가 보이지 않았다. 신호 줄에서 Ctrl+휠로 포인터 둘레를 확대하고(위쪽에 "확대 ×N · 시작–끝 s"), 두 번 누르면 전체로 돌아간다. 확대한 구간은 호스트에 그 구간만 화면 폭만큼 자세히 요청한다(`/api/lane`). 받기 전에는 개요 데이터를 잘라 보여 준다. 재생 위치·클릭·구간 고르기·반복 구간 음영이 확대 창을 따른다. 함께 고침: 소리를 끈 상태에서도 출력 크기 막대의 빈 틀이 보였다(CSS `display`가 `hidden`을 덮음) | `scripts/verify-zoom-ui.py`(실제 Chrome 6/6, 키보드 + · − · 0 포함: ×72에서 0.986–1.014 s, 확대 상태 클릭 위치 = 그 시간) | 실행 |
| **저장한 버전 듣기(A/B)**: 버전 목록의 "듣기"는 그 버전의 실시간 계획(`/api/versions/<id>/realtime-plan`, 오디오 스레드가 못 돌리는 노드만 렌더)으로 **지금 위치**에 건너뛴다(위 건너뛰기와 같은 방식이라 그 버전을 처음부터 재생했을 때의 소리). 위쪽 "버전 … 듣는 중 · 지금 작품으로"를 누르면 작품의 최신 계획으로 같은 위치에 돌아간다. 듣는 동안의 편집은 기록되지만 소리로 보내지 않고 알린다(돌아갈 때 들린다). 구간 반복·건너뛰기는 듣고 있는 쪽을 따른다. 작품은 바뀌지 않는다 | `scripts/verify-version-listen-ui.py`(실제 Chrome·AudioWorklet 6/6, worklet으로 가는 메시지를 페이지에서 읽음) | 실행 |
| **구간 반복(소리 켠 채)**: 위쪽 "구간 반복"과 시작·끝(초). 같은 계획의 새 그래프를 시작 위치까지 한 번 소리 없이 돌려 그 상태를 얼려 두고, 재생이 끝에 닿을 때마다 그 상태를 재생 그래프에 복사해 시작으로 돌아간다(콜백 안 할당 없음, 표본 단위로 콜백을 나눔). 그래서 매 회가 처음부터 재생했을 때의 [시작, 끝) 소리와 **표본 단위로 같다**(live 값은 지금 값). 새 계획·건너뛰기가 오면 반복이 끝나고 화면이 새 계획으로 다시 건다. 작품은 바뀌지 않는다 | `test/seek.test.ts`(콜백 128·100·37에서 세 회 연속 일치, 새 계획이 반복을 끝냄), `scripts/verify-seek-ui.py`(실제 Chrome 10/10, 신호 줄에서 Shift+끌기로 구간 고르기 포함: 2–3 s 반복 중 재생 위치가 구간 안에서 감김, 끄면 계속 감, 반복 중에는 WAV 링크가 그 구간) | 시험 + 실행 |
| **소리 켠 채 위치로 건너뛰기**: 지금까지 재생 막대는 화면 시간만 바꾸고, 소리는 계속 처음부터 흘렀다(60초 곡의 45초를 들으려면 45초를 기다려야 했다). 이제 소리를 켠 채 막대를 놓으면(슬라이더, 신호 줄) 오디오 스레드가 같은 계획의 새 그래프를 처음부터 그 위치까지 소리 없이 돌린 뒤 넘겨받는다. 그동안 지금 소리는 계속 난다. 그래서 그 위치부터 나는 소리는 처음부터 끊김 없이 재생했을 때와 **정확히 같다**(커널 상태, 지연선, 사건). 옛 상태를 새 시간으로 옮기는 방식이 아니다. 앞으로 돌리는 양은 콜백 시간의 약 35 %에 맞춰 worklet이 조절한다. 반복 곡은 끝을 넘는 위치를 마지막 표본으로 둔다. 건너뛰는 동안 새 계획이 오면 그 계획으로 다시 간다. 반영을 기다리는 구조 변경(보류·마디·위치)이 있으면 건너뛰기는 **지금 들리는 계획**으로 하고, 그 변경은 다시 기다린다(실제 Chrome 확인) | `test/seek.test.ts`(2: 넘겨받기 전 옛 소리 그대로, 뒤로는 끊김 없는 재생과 표본 단위 일치), `scripts/verify-seek-ui.py`(실제 Chrome·AudioWorklet: 20초 곡의 14초로 0.51 s 만에 넘겨받음, 그 뒤 재생 위치 14초부터) | 시험 + 실행 |
| **화면에서 새 모듈 버전으로 올리기**: 옛 버전에 묶인 노드는 지금까지 API(`replaceModule`)로만 올릴 수 있었다("사람이 올린다"고 적었지만 화면이 없었다). 이제 검사기가 같은 모듈의 새 네이티브 버전을 보여 주고("새 버전으로 올리기: 0.1.1 → 0.1.2"), 누르면 값·연결을 지킨 채 한 revision으로 바꾼다. 실행 상태는 처음부터 시작하고, Undo로 돌아간다. 최신 버전 노드에는 버튼이 없다 | `scripts/verify-upgrade-ui.py`(실제 Chrome 7/7) | 실행 |
| **`slew` 0.1.1 내려갈 때 시간(`fall_s`)**: 시험 9(사이드체인)에서 대칭 매끄럽게 하나로는 덕킹 깊이가 −2.5 dB(50 ms) 또는 −0.8 dB(200 ms)밖에 안 됐다. `fall_s`(0이면 `time_s`)를 더해 빨리 누르고 천천히 놓는다: −10.7 dB, 절반까지 3 ms, 약 0.4초에 회복. 0.1.0 보관, `fall_s` 0이면 0.1.0과 비트 동일 | `test/archive.test.ts`, `test/rt-sweep.test.ts`, `scripts/trials/sidechain.ts` | 시험 + 실행 |
| **발진기 위상 변조 입력(`oscillator` 0.1.2)**: 시험 8(되먹임 FM)에서 `freq_mod` 고리는 음높이가 내려가고(220 → 176 Hz) 직류가 생겼다. `phase_mod`(주기 단위)를 더했다. 0.1.1은 보관(옛 작품은 옛 커널로 실행), 잇지 않으면 0.1.1과 비트 단위로 같다. 위상 고리는 음높이를 지키고 배음이 늘며 직류 −32 dB 이하. 함께 고침(화면): 포트 설명이 노드가 오디오 영역에 있어도 "control"이라고 적었다(되먹임 제안 결함과 같은 종류, `portDomain` 하나로 합침). 그리고 모니터 검증 스크립트가 노드를 `has_text`로 찾아, 포트 설명의 "contro**lp**hase_mod"를 lp 노드로 잘못 잡던 것을 고쳤다 | `test/archive.test.ts`(2), `test/rt-sweep.test.ts`(새 입력 자동 포함), `scripts/trials/fm-feedback.ts`, `npm run verify:ui` 15/15 | 시험 + 실행 |
| **한 노드만 듣기(모니터)**: 고리나 사슬을 만들 때 중간 소리를 들어야 한다. 검사기의 "이 노드만 듣기"를 누르면 그 노드의 오디오 출력만 양쪽 스피커로 간다(이득 1, 스피커 보호는 그대로). 작품은 바뀌지 않는다(장치 쪽 선택). 위쪽에 "듣는 중: X · 스피커로"가 보이고 누르면 돌아간다. 재생 중 구조 편집 뒤에도 그 노드가 있으면 계속 듣고, 지워지면 스피커로 돌아가며 알린다. 제어 속도 노드에는 버튼이 없다 | `test/monitor.test.ts`(2), `scripts/verify-monitor-ui.py`(실제 Chrome·AudioWorklet 10/10, Space로 소리 끄기 포함) | 시험 + 실행 |
| **스피커 보호(오디오 스레드)**: 되먹임을 쉽게 만들 수 있게 되어 넣었다. 장치로 가는 소리만 지킨다(작품·렌더·WAV는 그대로). 숫자가 아닌 표본은 0, ±1을 넘는 표본은 잘라 낸다(처음 한 번 알림). 폭주(숫자가 아닌 값, 또는 \|x\| > 4)면 그 표본부터 무음으로 하고, 화면이 이유를 알리고 소리를 끈다. 다시 듣는 것은 사람이 정한다. 콜백 안에서 할당 없음. 시험: 이득 1.2 고리(지연 128)는 0.2초 안에 멈추고 장치로 ±1 넘는 값이 한 번도 가지 않는다. 이득 0.5는 4초 동안 멈추지 않는다. 실제 Chrome(실제 AudioWorklet): 이득 1.2 → 보호 안내(최대 4.3), 소리 꺼짐, head 그대로 → 이득 0.5로 고침 → 재생, 보호 없음(잘림 알림만, 최대 1.07), 페이지 오류 0. 들리는 소리는 확인하지 않았다(컨테이너). 같은 자리에서 출력 크기 표시(직전 0.1초 최대, 잘리기 전, dBFS, 0을 넘으면 빨강)도 위쪽에 보인다 | `src/core/outguard.ts`, `test/outguard.test.ts`(3), `scripts/verify-guard-ui.py`(실제 Chrome 6/6) | 시험 + 실행 |
| **RENAT AI 미연결·연결 실패 안내**: 입력줄의 안내 문구가 연결 상태를 따른다. 미연결이면 한국어로 알리고(직접 편집은 모두 됨) 영어 문구를 없앴다. 주소가 있는데 닿지 않으면 500 대신 502로, 어느 주소에 왜 못 닿았는지 알린다. 실제 Chrome 두 경우 모두 페이지 오류 0 | — | 실행 |
| **거절 안내를 한국어로**: 사람이 만나는 거절 코드 약 20개(순환, 범위 밖 값, 보호, 고정, 관계, 입력 점유, 오래된 화면, 되돌릴 수 없음, 넣을 수 없음, 역할 불일치, 사람 결정 필요, 후보 대기 등)를 한국어 문장으로 보여 주고, 호스트의 세부 문구는 괄호로 남긴다. 화면의 거절 표시 17곳에 적용했다(실제 Chrome: 보호 값 강제 변경 → 한국어 안내, 페이지 오류 0) | — | 실행 |
| **사람 편집 기본 루프(AI 없음), 실제 Chrome**: 팔레트로 노드 2개 추가 → 포트를 끌어 연결 → 숫자 입력 → 슬라이더(키보드) → 보호 → Ctrl+Z / Ctrl+Shift+Z → 노드 고정(에이전트 변경은 후보로) → 호스트 재시작 후 재열기에서 같은 head·내용, 화면에 노드 2개. 단계마다 API로 다시 읽어 확인 | `scripts/verify-workspace-ui.py`(16/16), `evidence/workspace-ui-loop-chrome-linux.json` | 실행 |
| 작업 공간의 충돌 대기 패널: op별 체크(현재값 → 제안값, 보호 표시), 고른 항목 채택·거절. 실제 Chrome에서 보호 op 해제 후 채택 → freq 유지·amp 적용·사람 revision·출처 | `scripts/verify-pending-ui.py`, `evidence/pending-ui-2026-12-09.png` | 실행 |
| **실제 GPU(WebGPU, GTX 1660 SUPER, Chrome 159)**: compute 1M×vec4 GPU 17 ms(전송 포함) vs JS 100 ms, 오차 1.9e-4. 1,023,488 삼각형 메시 프레임 중앙 3.5 ms·p95 6.9 ms, 업로드 98 ms | `evidence/pc-2026-12-09/` | **실기** |
| **실제 오디오 장치 실시간 재생**(제품 worklet, 64보이스·384노드, 48 kHz, 무음 gain): 오디오 시계/벽시계 1.00007, worklet 보고 111/111, 출력 지연 40 ms. **동시에** 1M 삼각형 연속 그리기 2,795회(중앙 3.3 ms): 시계 비 0.99965, 보고 101/101 | 동일 | **실기** (언더런 직접 측정 아님, 아래 3절) |
| worklet DSP 처리량(오프라인, PC): 16보이스 7.7 %, 64보이스 33.5 %, 256보이스 137.9 % (실시간 초과) | 동일 | **실기** |
| **재생 중 구조 편집이 끊기지 않음**: 계획을 다시 만들면 재생 위치·노드 상태·지연선 이력을 이어받는다(`RtGraph.adopt`). 같은 계획을 다시 불러오면 비트 단위로 같고, 게인 삽입 시 원래 소리 × 0.5 (1e-6) | `test/realtime-continue.test.ts` | 시험 |
| **오디오 → GPU 시각 연결이 작품 그래프 안에 있음**: `mesh_view` primitive(메시 + 회전·크기·부풀림·색 입력 = 파라미터 + 신호). 배치는 재생 위치 기준으로 같은 모습, 실시간은 오디오 스레드가 콜백마다 입력을 탭 버퍼(SharedArrayBuffer, COOP/COEP)에 쓰고 화면은 매 프레임 읽는다. 실시간 탭 = 배치 값(1e-9) | `test/live-view.test.ts`, 컨테이너 Chrome | 시험 + 실행 |
| **A/V 동기**: 탭 이력을 AudioContext 시각 기준으로 보관해 들리는 순간의 값을 그린다. PC: 최신 블록은 스피커보다 45~47 ms 앞서고, 그린 그림의 앞섬은 0 ms(Chrome 출력 타임스탬프 기준, 300프레임 모두 이력 안). 51만 삼각형 30 Hz, 그리기 3.9 ms, 언더런 0 | `evidence/pc-2026-12-09/` run3·run4 | **실기** |
| **수정한 실시간 결함**: 제어 표본이 없는 오디오 블록에서 `to_control`이 실행되지 않아 그 오디오가 사라졌다(RMS가 배치와 최대 0.047 차이) → 변환 노드는 매 블록 실행 | `test/live-view.test.ts` | 시험 |
| GPU 없는 환경에서 2D 경로 자동 전환 | 헤드리스 Chrome 스크린샷 | 실행 |
| 예시 작품: 물리 스프링(python worker)이 메시 형상과 필터 소리를 함께 움직이고 지연 피드백 에코 | `scripts/make-example-work.ts` | 실행 |

## 3. 작성했으나 검증하지 못한 것 (코드만)
- **오디오 언더런**: 백그라운드 억제를 끄면 `playbackStats`가 실제 값을 준다(처음의 0은 억제된 창 때문). 억제를 끈 뒤 10초 구간 6번 중 1번 언더런 1회(10 ms). 표본이 적어 비율은 말할 수 없다. 들리는 재생 품질은 미확인(무음 gain).
- 30 Hz 프레임: 원인 확인. 모니터가 3840×2160 @ 30 Hz로 설정돼 있다(run5). 출력 지연은 실행마다 다르다(평균 46.6 ms → 69 ms).
- A/V 동기 0 ms는 Chrome 출력 타임스탬프 기준이다. 마이크·포토다이오드로 잰 실제 지연 차이가 아니다.
- **GPU 여유**: nvidia-smi 사용률이 유휴(다른 앱, 약 32 %)와 실측 중(약 37 %)이 거의 같다. 원인 미해명(작은 캔버스·샘플링 주기 가능). VRAM은 실행 중 최대 +0.4 GB(1.9 → 2.36 GB).
- **화면 표시 속도에 맞춘 프레임 시간**: 원격 실행 창이 배경으로 취급돼 rAF가 보류되고 타이머가 1 Hz로 줄었다(run1). 동시 부하는 큐 완료 기준 연속 그리기로 측정했고, 보이는 창의 디스플레이 동기 프레임은 미측정.
- 메시 렌더의 시각 정확성(픽셀 비교) 미검증. 측정된 것은 시간뿐이다.
- UI 상호작용: 사람 편집 기본 루프는 실제 Chrome(헤드리스, 컨테이너)에서 자동 확인했다. 확인 못 한 것: 사용자 PC 화면에서의 조작(PC에는 브라우저 자동화 도구를 들이지 않았다), (소리 켠 상태의 live 파라미터와 800 px 배치는 이후 실제 Chrome에서 확인: `verify-live-params-ui.py`, `verify-layout-ui.py`.)
- `npm run conformance`의 참조 호스트 실행은 Windows에서 Windows Python을 쓴다(제품 경로는 WSL). Windows에서 미실행.

## 4. 미구현과 알려진 문제
- **계약 분기**: PR #5(`contracts/lce-01-draft1`, ee76fc7)와 RENAT AI `genesis/lce-01`(8d2a483 등)은 `01-draft.1`에 "실패 메시지에 관측값 요약"을 추가했고 LCE-001 실측(c3c91c2)도 그 위에서 진행됐다. 이 브랜치의 `01-draft.2`(JCS·serve·plan/score·엄격 파싱·Apache-2.0)와 합쳐지지 않았다.
- **계약 재합류 상태**: draft.1의 "실패 메시지 관측값"은 draft.2에 반영(85d5de6, 판정·digest 불변). RENAT AI 쪽 사본 갱신과 두 갈래 통합은 RENAT AI `claude/handoff-2026-12-09`의 첫 작업으로 남아 있다(이 브랜치는 RENAT AI 저장소를 바꾸지 않음).
- Override & Pin: 파라미터 보호, 노드 단위 Structural Pin, Relative Override(파라미터), Regional Override(시간 구간, 네이티브 커널), Functional Override(고정 매핑 `map-linear/1`), Constraint Pin(두 값의 비율·차이·순서), 충돌 대기 후보가 있다. 다른 함수 종류(곡선·식), 공간·주파수 구간, 변환 노드와 파이썬 모듈의 구간 값, 셋 이상의 관계식은 미구현이다. 후보 만료 없음(오래된 후보도 사람 결정까지 남는다).
- 에이전트 계약 변화: 충돌 시 `/api/commit`이 409 `conflict-pending`. RENAT AI `table_link.py`는 아직 이 코드를 모른다.
- 네이티브 primitive 버전: 이전 버전 보관 장치를 만들었다(`src/core/primitives-archive`, `scripts/archive-primitive.ts`, 보관 없이는 lock이 버전을 올리지 않음). 옛 pin은 옛 커널로 배치·실시간 모두 실행되고, 사람이 replaceModule로 올린다(시험, 2026-12-10부터 검사기 버튼). 첫 실제 보관: oscillator@0.1.0(블록 크기 의존 결함 수정 전 버전). 이어서 steps@0.1.0, oscillator@0.1.1(위상 입력 추가 전), slew@0.1.0(내려갈 때 시간 추가 전). 자동 migration(파라미터 변환)은 없다.
- 재생 중 편집: 계획 재적재는 이제 상태를 이어받는다. 단, 노드 종류가 바뀐 노드와 지연 길이가 바뀐 지연선은 새로 시작한다. 파이썬 노드(사전 렌더)의 변경은 배치 재렌더 뒤에 반영된다.
- `frame`·`event` 시간영역은 선언만. GPU 시각은 `mesh_view`의 4가지 제어(회전·크기·부풀림·색)만 있다. 메시 형상 자체(배치 결과)는 실시간으로 바뀌지 않는다.
- 격리 없는 플랫폼에서 시간 초과 시 손자 프로세스 잔존 가능. 디렉터리 fsync는 코드만 있고 전원 차단 시험은 없다. 동시 AI 추론 부하 미측정.
- V1 이관: 단위 표와 선택적 되돌리기(D7)를 ADAPT했다. 나머지 영역의 판단과 다음 후보는 [V1_REUSE_2026-12-09](V1_REUSE_2026-12-09.md). 가져오지 않은 것: Shadow 경계 예약, D6 의존성 제안, 분기·비교, 매크로/도구, Capture/Closure, 일반 파라미터 변조.

## 5. 실패한 접근과 원인
| 시도 | 결과 | 원인 / 조치 |
|---|---|---|
| `01-draft.1` 해시(Python `json.dumps`) | TS가 재현 불가 | 숫자 표기 차이 → RFC 8785 |
| 첫 구현(b65f84f) | 독립 검토 결함 18개 | 저널 꼬리, 파일시스템 개방, trust 자기 선언, origin 사칭 등 → 수정·회귀 시험 |
| Windows 첫 실행 | 셸 스크립트 실패 | git autocrlf CRLF → `.gitattributes`(`*.sh`/`*.py` LF) |
| Windows 두 번째 실행 | `WSL_INTEROP` 누출 1건 | WSL이 환경에 주입 → sandbox에서 `env -i` |
| `to_audio` 첫 구현 | 실시간≠배치(최대 0.35) | 블록마다 보간 기준이 달라짐 → 절대 시간 위치, 제어 표본 경계 `ceil` |
| 헤드리스 Chrome WebGPU | 어댑터 없음 | GPU 없는 컨테이너. 보안 약화 플래그는 쓰지 않음(거부됨) |
| PC 실측 1회차 | UI 빌드 실패 | `build-ui.ts`가 `URL.pathname` 사용 → Windows에서 `/C:/…` → `fileURLToPath` |
| PC 실측 2회차 | `setMesh` 스택 초과 | 6M 인덱스를 `push(...faces)`로 펼침 → 타입 배열을 그대로 사용 |
| PC 실측 3회차 | 결과 없이 시간 초과 | 어디서 멈췄는지 기록이 없음 → 단계별 부분 결과·시간 제한. 이후 재현되지 않아 원인 미확정 |
| PC 실측 4회차 | 동시 부하 11프레임 | 창이 배경 취급(rAF 보류, 타이머 1 Hz) → 큐 완료 기준 연속 그리기 |
| `run-hidden.vbs`에 전체 경로 전달 | 아무것도 실행 안 됨 | 인자는 vbs 폴더 안의 파일 이름 |
| agent-desktop로 PowerShell 직접 실행 | 같은 이름 프로세스 다수로 거부 | `wscript scripts/windows/run-hidden.vbs <ps1>` |
| Obsidian 볼트 쓰기 | 접근 요청 거부 | GitHub 문서를 정본으로 유지 |
| 되먹임 제안의 첫 판정(2026-12-10) | 오디오 노드에 제어 1표본(10 ms라고 잘못 표시) 제안 | 포트 정의만 보고 노드의 실행 영역(node.domain)을 안 봄 → `portDomain` 하나로 판정(포트 설명도 같은 결함이었다) |
| 스피커 보호 알림(1표본 고리) | 보호 안내가 "잘림" 알림에 덮임 | 같은 콜백에서 잘림 알림을 보호 알림 뒤에 보냄 → 보호가 걸리면 잘림 알림을 보내지 않음 |
| 클러스터 첫 구현 | 모든 실시간 시험 실패 | 순서표에서 "단일 노드"와 "클러스터 0"을 같은 값(−1)으로 표시 → 단일 노드는 0, 클러스터는 −(k+1) |
| `verify-all-ui.py` 첫 실행 | 400초 시간 초과 | `verify-*-ui.py` 패턴이 자기 자신을 포함해 재귀 실행 → 자기 이름 제외 |
| 모니터 화면 검증(발진기 0.1.2 뒤) | 다른 노드를 지움 | `has_text="lp"`가 포트 설명의 "contro**lp**hase_mod"와 맞음 → 노드 이름 텍스트를 정확히 비교 |
| 되먹임 FM 첫 측정 | "밝기"가 k와 함께 줄어드는 것처럼 보임 | 차분 기반 밝기 추정이 음높이 하강·직류에 속음 → 창 DFT로 음높이·배음·직류를 따로 잼(numpy FFT로 대조) |

## 6. 조사·채택한 기술과 출처
RFC 8785 JCS와 공식 벡터([cyberphone/json-canonicalization](https://github.com/cyberphone/json-canonicalization), Apache-2.0, `contracts/lce-01/vectors/rfc8785/SOURCE.md`), RFC 7493 I-JSON, Audio EQ Cookbook(RBJ) biquad, PolyBLEP, Tarjan SCC, util-linux `unshare`/`prlimit`·mount namespace·chroot, WSL2 interop(binfmt `WSLInterop`, `WSLENV` 경로 변환), AudioWorklet, WebGPU(WGSL), Node 내장 type stripping, A2UI 1.0(교환 규격 후보, 렌더러 미도입). 넓은 후보는 [TECHNOLOGY_PORTFOLIO](TECHNOLOGY_PORTFOLIO.md).

## 7. 재현 명령
```bash
npm install && npm run check                  # 타입검사, UI 빌드, Node+Python 시험, 공동 호환 시험
RENAT_JCS_NUMBERS=<es6testfile> npm test      # 공식 숫자 벡터 포함
node scripts/verify-isolation.ts              # 이 기계의 격리 검증 (Linux 또는 Windows+WSL2)
node scripts/smoke-session.ts                 # 제품 경로 smoke
python scripts/verify_worklet.py <workDir>    # 실제 브라우저 AudioWorklet 비교 (python playwright + Chrome)
node scripts/gpu-bench.ts                     # 출력된 URL을 WebGPU 브라우저로 열기 (Windows: scripts/windows/gpu-bench.ps1)
python scripts/verify-pending-ui.py           # 충돌 대기 패널을 실제 Chrome으로 확인
npm run verify:ui                             # 실제 Chrome 작업 공간 점검 21개 전부 (약 4분)
python scripts/verify-worklet-edit.py <dir> --from <node> --to <audio_out>   # 제품 worklet 재생 중 구조 편집
node scripts/rt-loop-bench.ts 16 64           # 큰 그래프 + 1표본 고리의 실시간 부하
node scripts/trials/<이름>.ts <dir>          # 창작 시험 1~8 (scripts/trials, P2_TRIAL)
node scripts/make-example-work.ts <dir> && node src/host/server.ts <dir>   # 예시 작품(스프링·소리·라이브 뷰)
```
Windows: WSL2 + `scripts/setup-wsl-python.sh`(Table 전용 venv `~/.renat-table/py`, numpy 2.5.3, jsonschema 4.26.0). 실측 도구: [scripts/windows](../scripts/windows/README.md).

## 이력
- 2026-12-05 `claude/v2-core-vertical-01`(f730760): 첫 수직 기능, 독립 검토와 수정.
- 2026-12-05 `claude/v2-runtime-02`(6b8719e): JCS 벡터·엄격 파싱, Apache-2.0, WSL2 격리 실기, 공통 시간축·피드백·DSP, 실시간 경로, WebGPU(미실측).
- 2026-12-09 `claude/v2-handoff-2026-12-09`: main(2b54b8e) 병합, 문서 정합, Windows 실측 스크립트 보존, HANDOFF.
- 2026-12-09 `claude/v2-p0-03`: 계약 관측값 메시지 draft.2 반영, 사용자 PC 첫 GPU·실제 오디오 장치·동시 부하 실측(버그 3개 수정), 충돌 대기 후보(Override & Pin) 저장·API·UI. P1: 재생 중 편집 상태 이전, `mesh_view` + 실시간 탭(오디오→GPU), A/V 동기(탭 이력), `to_control` 실시간 결함 수정, PC 실측 run3·run4.
