# 구현 현황 (구현 브랜치 기준)

갱신 2026-12-09 · 기준 코드: `claude/v2-runtime-02` @ `6b8719e` (+ 인수인계 브랜치 `claude/v2-handoff-2026-12-09`의 main 병합·문서·스크립트 보존 커밋, 코드 동작 변경 없음).
요약과 다음 작업은 [HANDOFF](../HANDOFF.md). 설계 정본은 main의 [ARCHITECTURE](ARCHITECTURE.md)·[ROADMAP](ROADMAP.md)·[DECISIONS](DECISIONS.md).

증거 등급: **실기**(사용자 PC에서 실행) · **실행**(클라우드 Linux 컨테이너에서 실제 프로세스·파일·브라우저로 실행) · **시험**(자동 회귀 시험) · **코드만**(작성했으나 그 경로를 실행하지 않음) · **미구현**. Mock 없음. 컨테이너: x86-64, Node 22.23, Python 3.13 + numpy 2.5, GPU 없음, 오디오 장치 없음. 사용자 PC: Windows 11 (10.0.26300), Node 24.22, WSL2 Ubuntu 26.04 (커널 6.18.58.1), GTX 1660 SUPER 6 GB, RAM 16 GB.

## 1. 3-Primitive Core 대응표

| 논리 구조(ARCHITECTURE) | 현재 구현 | 상태 |
|---|---|---|
| World Graph & Revision | `src/core/types.ts` 작품 문서(`renat.work/0.1`), `document.ts` typed op 18종, `store.ts` 내용 주소 스냅샷 + fsync 저널(저장·revision·Undo/Redo·재열기·복구 단일 메커니즘), 노드 안정 ID | 시험 |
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
| GPU 없는 환경에서 2D 경로 자동 전환 | 헤드리스 Chrome 스크린샷 | 실행 |
| 예시 작품: 물리 스프링(python worker)이 메시 형상과 필터 소리를 함께 움직이고 지연 피드백 에코 | `scripts/make-example-work.ts` | 실행 |

## 3. 작성했으나 검증하지 못한 것 (코드만)
- **WebGPU 메시 렌더러·`gpuMap` compute**(`src/ui/gpu.ts`): 실제 GPU 어댑터에서 한 번도 실행되지 않았다. 렌더 정확성·성능·VRAM 모두 미검증. `scripts/gpu-bench.ts` + `scripts/windows/gpu-bench.ps1` 준비(사용자 승인 2026-12-09, 미실행).
- **실제 오디오 장치 재생**(`소리 켜기`): 언더런·지연·CPU 미측정. 오프라인 렌더만 검증.
- UI 상호작용(드래그 연결, 슬라이더 → 오디오 스레드 live 파라미터): 스크린샷 수준, 자동 시험 없음.
- `npm run conformance`의 참조 호스트 실행은 Windows에서 Windows Python을 쓴다(제품 경로는 WSL). Windows에서 미실행.

## 4. 미구현과 알려진 문제
- **계약 분기**: PR #5(`contracts/lce-01-draft1`, ee76fc7)와 RENAT AI `genesis/lce-01`(8d2a483 등)은 `01-draft.1`에 "실패 메시지에 관측값 요약"을 추가했고 LCE-001 실측(c3c91c2)도 그 위에서 진행됐다. 이 브랜치의 `01-draft.2`(JCS·serve·plan/score·엄격 파싱·Apache-2.0)와 합쳐지지 않았다.
- Override & Pin: 보호(값 고정)만 있다. Relative/Functional/Regional Override, Structural/Constraint Pin 미구현. 충돌 시 AI 명령은 **거부**된다. "충돌 대기 후보로 격리 → 명시적 해결·부분 채택"은 명령에 없다. 능력 제안에만 validated/rejected/applied 상태가 있고 메모리에만 있어 호스트 재시작 시 사라진다.
- 네이티브 primitive 커널이 바뀌면 버전이 올라가고 기존 작품 pin이 깨진다(이전 버전 보관·자동 migration 없음).
- 실시간 계획 재적재 시 DSP 상태 초기화(구조 편집 중 클릭 가능). live 파라미터는 즉시 반영.
- `frame`·`event` 시간영역은 선언만. 오디오↔GPU 시각의 실시간 연결 없음: 메시는 배치 결과의 정적 표시.
- 격리 없는 플랫폼에서 시간 초과 시 손자 프로세스 잔존 가능. 디렉터리 fsync 미실시. 동시 AI 추론 부하 미측정.
- V1 이관: 단위 표만 ADAPT. 정밀 편집·모듈레이션·매크로·Capture/Closure·Branch/Shadow Runtime·DSP 자산 감사 미착수.

## 5. 실패한 접근과 원인
| 시도 | 결과 | 원인 / 조치 |
|---|---|---|
| `01-draft.1` 해시(Python `json.dumps`) | TS가 재현 불가 | 숫자 표기 차이 → RFC 8785 |
| 첫 구현(b65f84f) | 독립 검토 결함 18개 | 저널 꼬리, 파일시스템 개방, trust 자기 선언, origin 사칭 등 → 수정·회귀 시험 |
| Windows 첫 실행 | 셸 스크립트 실패 | git autocrlf CRLF → `.gitattributes`(`*.sh`/`*.py` LF) |
| Windows 두 번째 실행 | `WSL_INTEROP` 누출 1건 | WSL이 환경에 주입 → sandbox에서 `env -i` |
| `to_audio` 첫 구현 | 실시간≠배치(최대 0.35) | 블록마다 보간 기준이 달라짐 → 절대 시간 위치, 제어 표본 경계 `ceil` |
| 헤드리스 Chrome WebGPU | 어댑터 없음 | GPU 없는 컨테이너. 보안 약화 플래그는 쓰지 않음(거부됨) |
| agent-desktop로 PowerShell 직접 실행 | 같은 이름 프로세스 다수로 거부 | `wscript scripts/windows/run-hidden.vbs <ps1>` |
| Obsidian 볼트 쓰기 | 접근 요청 거부 | GitHub 문서를 정본으로 유지 |

## 6. 조사·채택한 기술과 출처
RFC 8785 JCS와 공식 벡터([cyberphone/json-canonicalization](https://github.com/cyberphone/json-canonicalization), Apache-2.0, `contracts/lce-01/vectors/rfc8785/SOURCE.md`), RFC 7493 I-JSON, Audio EQ Cookbook(RBJ) biquad, PolyBLEP, Tarjan SCC, util-linux `unshare`/`prlimit`·mount namespace·chroot, WSL2 interop(binfmt `WSLInterop`, `WSLENV` 경로 변환), AudioWorklet, WebGPU(WGSL), Node 내장 type stripping, A2UI 1.0(교환 규격 후보, 렌더러 미도입). 넓은 후보는 [TECHNOLOGY_PORTFOLIO](TECHNOLOGY_PORTFOLIO.md).

## 7. 재현 명령
```bash
npm install && npm run check                  # 타입검사, UI 빌드, Node+Python 시험, 공동 호환 시험
RENAT_JCS_NUMBERS=<es6testfile> npm test      # 공식 숫자 벡터 포함
node scripts/verify-isolation.ts              # 이 기계의 격리 검증 (Linux 또는 Windows+WSL2)
node scripts/smoke-session.ts                 # 제품 경로 smoke
python scripts/verify_worklet.py <workDir>    # 실제 브라우저 AudioWorklet 비교 (python playwright + Chrome)
node scripts/gpu-bench.ts                     # 출력된 URL을 WebGPU 브라우저로 열기
```
Windows: WSL2 + `scripts/setup-wsl-python.sh`(Table 전용 venv `~/.renat-table/py`, numpy 2.5.3, jsonschema 4.26.0). 실측 도구: [scripts/windows](../scripts/windows/README.md).

## 이력
- 2026-12-05 `claude/v2-core-vertical-01`(f730760): 첫 수직 기능, 독립 검토와 수정.
- 2026-12-05 `claude/v2-runtime-02`(6b8719e): JCS 벡터·엄격 파싱, Apache-2.0, WSL2 격리 실기, 공통 시간축·피드백·DSP, 실시간 경로, WebGPU(미실측).
- 2026-12-09 `claude/v2-handoff-2026-12-09`: main(2b54b8e) 병합, 문서 정합, Windows 실측 스크립트 보존, HANDOFF.
