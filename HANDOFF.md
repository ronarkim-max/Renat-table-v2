# HANDOFF — Renat Table V2 구현

갱신 2026-12-09. 구현 에이전트 인수인계용 요약이다. 상세는 링크된 문서에만 있다(복제하지 않음). 사용자의 최신 지시와 main의 [AGENTS](AGENTS.md)·[NEXT](NEXT.md)가 우선한다.

## 어디서 시작하나
- 작업 브랜치: **`claude/v2-p0-03`** = `claude/v2-handoff-2026-12-09`(d38264b) + 계약 재합류·PC 실측·충돌 대기 후보. 여기서 이어서 작업하거나 새 브랜치를 딴다. 이전 브랜치 `claude/v2-core-vertical-01`(f730760)·`claude/v2-runtime-02`(6b8719e)·`claude/v2-handoff-2026-12-09`는 기록으로 보존.
- main은 설계 정본이며 구현이 병합되지 않았다. 구현의 main 병합은 사용자 승인 사항.
- 상태 판정: [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md)(증거 등급 실기/실행/시험/코드만/미구현). 결정: [docs/DECISIONS.md](docs/DECISIONS.md) V2-IMPL-01/02(구현 결정)와 2026-12-06 최종 검토(설계 결정). 우선순위: [docs/ROADMAP.md](docs/ROADMAP.md) P0~P5.
- 검증: `npm install && npm run check` (2026-12-09 `claude/v2-p0-03`: Node 시험 32/32 + Python 계약 시험 6 통과(1 생략: 공식 숫자 파일 미지정), 공동 호환 시험 통과, Linux).

## 한눈에 보는 상태
| 구분 | 내용 |
|---|---|
| 검증 완료 | 작품 문서·typed 명령·저장/Undo/재열기, 보호 파라미터, **충돌 대기 후보(AI 충돌 명령 보존 → 사람만 전체/부분 채택·거절, 재열기 유지)**, 상태 고정/복원, 장애 격리, 실행 중 모듈 추가(제안→격리 검증→사람 승인→적용), 사람/에이전트 주체 분리, 공유 계약 `01-draft.2`(관측값 실패 메시지 반영) 교차 런타임(Linux), RFC 8785 벡터, **Windows+WSL2 격리 16/16·제품 경로 smoke(사용자 PC 실기)**, 공통 시간축·지연 간선 피드백·자체 DSP, 실시간 경로(Node·헤드리스 Chrome AudioWorklet이 배치와 수치 일치) |
| 실기 (2026-12-09, 사용자 PC) | WebGPU compute·1M 삼각형 렌더 시간, 제품 worklet의 실제 오디오 장치 실시간 재생, `playbackStats` 언더런(4구간 중 1회 10 ms), 오디오+GPU 동시 부하, DSP 처리량, VRAM, **라이브 뷰(51만 삼각형, 오디오 탭 → GPU) A/V 동기 0 ms**(출력 타임스탬프 기준) — [evidence/pc-2026-12-09](evidence/pc-2026-12-09/README.md) |
| 측정 못 함 | 들리는 재생 품질, 마이크·포토다이오드 기준 실제 A/V 차이, GPU 사용률 해석, 렌더 픽셀 정확성, 작업 공간 UI 조작의 PC 실측(컨테이너 Chrome에서는 사람 편집 루프·충돌 대기·선택적 되돌리기를 자동 확인) |
| 미구현 | Override & Pin 중 보호·노드 고정·Relative Override·충돌 대기 외(Functional/Regional Override, Constraint Pin), 네이티브 모듈의 파라미터 자동 migration(버전 보관은 구현), frame/event 도메인, 오디오↔GPU 실시간 연결, V1 자산 감사, 동시 AI 부하 측정(모델 미준비) |

## 다음 작업 (순서 = ROADMAP P0 → P1)
완료(2026-12-09, `claude/v2-p0-03`): P0-A의 Table 쪽(관측값 메시지 draft.2 반영), P0-C 첫 실측, P0-B 최소 범위(충돌 대기 후보). 근거는 [IMPLEMENTATION_STATUS](docs/IMPLEMENTATION_STATUS.md), 결정은 [DECISIONS](docs/DECISIONS.md) V2-IMPL-03.
1. **작품 A 최소 수직 경로 (P1) — 진행 중**. 완료: 재생 중 구조 편집 상태 이전(시험), `mesh_view` + 실시간 탭으로 오디오→GPU 시각(시험·실행), 들리는 순간에 맞춘 A/V 동기(PC 실기 0 ms, 출력 타임스탬프 기준). 재생 중 편집은 실제 Chrome worklet에서도 확인했다(`scripts/verify-worklet-edit.py`, 편집 후 차이 0.0). 경계(1초·반복 시작)에 맞춘 예약 반영도 표본 단위로 확인했다. 30 Hz는 모니터 설정(3840×2160 @ 30 Hz) 때문이다. 남은 것: (b) 실제 작업 공간을 PC GPU에서 열어 편집·저장·재열기까지 사람 조작 경로로 확인(지금은 벤치 페이지만 GPU 실측, UI 자동 조작 도구를 PC에 들이지 않음), (c) 메시 형상 자체의 실시간 변화(지금은 회전·크기·부풀림·색만).
2. **RENAT AI 쪽 계약 정렬 (P0-A 나머지, RENAT AI 담당)**. RENAT AI `claude/handoff-2026-12-09`의 첫 작업(두 갈래 통합)에서 계약 사본을 이 브랜치의 `contracts/lce-01`로 올리고, `genesis/table_link.py`가 409 `conflict-pending`을 "사람 결정 대기"로 다루게 한다. 완료 기준: 두 저장소가 같은 계약 해시로 같은 digest. Table 쪽에서 RENAT AI 저장소를 직접 고치지 않는다.
3. **오디오 끊김 측정 보완 (P0-C 나머지)**. Windows에서 `playbackStats`가 0인 이유 확인(플래그·출력 장치·버전), 대안으로 worklet 안 `currentFrame` 연속성 검사와 보이는 창에서의 rAF 측정. GPU 사용률은 큰 캔버스·긴 실행으로 재측정. RENAT AI 모델 동시 부하는 모델 준비 시에만.
4. **Override & Pin 확장 (P0-B 나머지)**. 완료: 반복 제안 억제, 대상이 사라진 후보 표시, 제안 영속화. 남은 것: Structural Pin(연결 고정)·Relative Override 등은 실제 작품에서 필요가 확인될 때만 추가한다.
5. **V1 재사용 (P1과 병렬)**. 판단 완료: [docs/V1_REUSE_2026-12-09.md](docs/V1_REUSE_2026-12-09.md). 선택적 되돌리기(D7)를 옮겼다(시험 + 실제 Chrome). 옮긴 것: 선택적 되돌리기, 경계 예약 적용, D6 의존성 제안, 버전 저장·비교·부분 되가져오기, 편집 시연 → 재사용 도구. 다음 후보: Shadow 늦음 정책, 여러 갈래 동시 편집(필요 시), 작품을 넘는 도구 라이브러리, Capture/Closure(P2).

## 실행 환경
- 클라우드 컨테이너: Node 22.23, Python 3.13 + numpy/jsonschema/pytest, Chrome 158 + python playwright, GPU·오디오 장치 없음.
- PC 실측 실행: 스크립트를 `Documents\Codex\2026-12-05\referenced-chatgpt-conversation-this-is-an-2\outputs\claude-transfer\win\`에 두고 `wscript …\run-hidden.vbs gpu-bench.ps1`(인자는 파일 이름만). 결과 `gpu-bench-window.json`(+`.partial`), `gpu-bench-samples.csv`, `gpu-bench.log`. Chrome 159, NVIDIA 드라이버 610.88, nvidia-smi 있음.
- 사용자 PC: Windows 11, Node 24.22, git, WSL2 Ubuntu 26.04(사용자 `userronarkim`, Python 3.14). Table 전용 venv `~/.renat-table/py`(WSL, `scripts/setup-wsl-python.sh`로 생성; 지우면 원복). 시험용 클론 `%USERPROFILE%\Documents\Codex\renat-table-v2-wsltest`(버리는 클론, CRLF 차이만 있음). 원격 실행 방법: agent-desktop MCP로 `wscript scripts\windows\run-hidden.vbs <script.ps1>` → 결과 파일을 연결된 폴더에서 읽음([scripts/windows](scripts/windows/README.md)).
- 사용자 PC의 다른 에이전트 로컬 작업(건드리지 말 것): `Documents\Codex\2026-12-05\...-2\work\Renat-table-v2` `codex/v2-native-lce-slice` 51ecfa5(미푸시, 이 브랜치에 c222bfa로 내용 반영), `...\work\RENAT-AI` `codex/genesis-lce-native-slice` c140b1b(미푸시; Table의 대체된 `lce-preview` 대상이라 옮기지 않음).

## 다른 RENAT 프로젝트와의 의존
- **RENAT AI** (`ronarkim-max/RENAT-AI`): 브랜치 `claude/lce-01-draft2`(2fdf2f8) — 계약 사본(UPSTREAM 고정), `genesis/table_link.py`(에이전트 주체만), Table과의 종단 실행 기록. `genesis/lce-01`(7ecfbeb, 2026-12-09 21:07 다른 Genesis 에이전트가 실측 원본 보존 커밋 추가 — 진행 중일 수 있음) — L2 합성 루프·LCE-001 holdout 부분 실측(Windows 격리 부재로 PC GPU 경로 미사용 기록 → Table의 WSL2 격리를 재사용할 수 있음, 중복 구현 금지). 모델·학습·합성 지능은 RENAT AI 책임.
- RENAT AI 쪽 인수인계: `claude/handoff-2026-12-09`(01b0a2d, 다른 Genesis 세션)의 `HANDOFF.md` — 두 갈래(genesis/lce-01 vs claude/lce-01-draft2) 통합을 첫 작업으로 둔다. 이 문서의 1번 작업과 같은 일이므로 한쪽에서만 진행·조율한다. (그 문서가 적은 `claude/lce-01-draft2` 8782362 이후 2fdf2f8까지는 기록 추가만 있음.)
- **V1** (`ronarkim-max/creative-workstation`): 수정 금지. 단위 표만 ADAPT.
- 공개 이슈: Table #1(지능 계획, 대기), #2(렌더 엔진 백로그). 열린 PR: #3(UCE 개정), #5(LCE draft.1).

## 지켜야 할 경계
원본·V1·다른 에이전트 브랜치 보존, force push/reset 금지, main 병합·유료 자원·새 권한·외부 전송은 승인 필요. 사용자의 기존 Chrome 프로필·로그인 변경 금지. 실기/실행/시험/코드만/미측정을 구분해 기록. Obsidian은 선행 조건이 아니며 접근이 거부되면 GitHub 문서가 정본.
