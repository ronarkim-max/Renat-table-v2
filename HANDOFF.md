# HANDOFF — Renat Table V2 구현

갱신 2026-12-09. 구현 에이전트 인수인계용 요약이다. 상세는 링크된 문서에만 있다(복제하지 않음). 사용자의 최신 지시와 main의 [AGENTS](AGENTS.md)·[NEXT](NEXT.md)가 우선한다.

## 어디서 시작하나
- 작업 브랜치: **`claude/v2-handoff-2026-12-09`** = `claude/v2-runtime-02`(6b8719e) + main(2b54b8e) 병합 + 이 문서. 여기서 새 브랜치를 따서 작업한다. 이전 브랜치 `claude/v2-core-vertical-01`(f730760)·`claude/v2-runtime-02`는 기록으로 보존.
- main은 설계 정본이며 구현이 병합되지 않았다. 구현의 main 병합은 사용자 승인 사항.
- 상태 판정: [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md)(증거 등급 실기/실행/시험/코드만/미구현). 결정: [docs/DECISIONS.md](docs/DECISIONS.md) V2-IMPL-01/02(구현 결정)와 2026-12-06 최종 검토(설계 결정). 우선순위: [docs/ROADMAP.md](docs/ROADMAP.md) P0~P5.
- 검증: `npm install && npm run check` (2026-12-09 병합 후 Node 시험 28/28 + Python 계약 시험 통과, Linux).

## 한눈에 보는 상태
| 구분 | 내용 |
|---|---|
| 검증 완료 | 작품 문서·typed 명령·저장/Undo/재열기, 보호 파라미터, 상태 고정/복원, 장애 격리, 실행 중 모듈 추가(제안→격리 검증→사람 승인→적용), 사람/에이전트 주체 분리, 공유 계약 `01-draft.2` 교차 런타임(Linux), RFC 8785 벡터, **Windows+WSL2 격리 16/16·제품 경로 smoke(사용자 PC 실기)**, 공통 시간축·지연 간선 피드백·자체 DSP, 실시간 경로(Node·헤드리스 Chrome AudioWorklet이 배치와 수치 일치) |
| 코드만 (미검증) | WebGPU 렌더러·compute(실제 GPU에서 한 번도 안 돌림), 실제 오디오 장치 재생, UI 상호작용 |
| 미구현 | Override & Pin 중 보호 외 5종, 충돌 대기 후보 격리·부분 채택(명령), 제안 영속화, 네이티브 모듈 버전 migration, frame/event 도메인, 오디오↔GPU 실시간 연결, V1 자산 감사, 동시 AI 부하 측정 |
| 승인됨·미실행 | 사용자 PC GPU 실측(`scripts/windows/gpu-bench.ps1`, 임시 Chrome 프로필만, 2026-12-09 승인) |

## 다음 작업 (순서 = ROADMAP P0 → P1)
1. **계약 재합류 (P0-A)**. PR #5(ee76fc7)·RENAT AI `genesis/lce-01`(8d2a483)의 "실패 메시지 관측값" 변경을 `01-draft.2`에 반영하고, RENAT AI 쪽을 draft.2로 올릴지 함께 결정한다(RENAT AI LCE-001 실측 기록 c3c91c2·원본 7ecfbeb 보존). 완료 기준: 두 저장소가 같은 `contracts/lce-01` 해시(UPSTREAM.json)로 같은 fixture를 돌려 같은 digest. 영구 고정은 하지 않는다.
2. **사용자 PC 실측 (P0-C, E4/R2)**. `gpu-bench.ps1` 검토 후 실행(WebGPU 어댑터·메시 프레임 시간·compute 정확도). 이어서 실제 오디오 장치 AudioWorklet(언더런/드롭아웃: `AudioContext.playoutStats` 가용 시, 지연, CPU), 오디오+GPU 동시 부하. VRAM은 WebGPU가 노출하지 않으므로 Windows 성능 카운터로. 완료 기준: `evidence/`에 JSON, 미측정 항목 명시. RENAT AI 모델 동시 부하는 모델 준비 시에만(미실측으로 기록).
3. **Override·복구 (P0-B, R1)**. 기존 보호·store 위에 최소 확장: 충돌하는 AI 명령을 거부 대신 "대기 후보"로 저널에 보존 → 사람이 전체/부분 채택·거절, 대상 삭제·stale 시 기존 revision 유지, 재열기 후에도 유지. 완료 기준: 보호된 수정 무단 소실 0, 재열기/Undo 일치 회귀 시험.
4. **작품 A 최소 수직 경로 (P1)**. 기존 예시 작품을 출발점으로 오디오→시각 실시간 연결(재생 시간에 맞춘 GPU 시각), 재생 중 안전한 수정(계획 재적재 시 상태 이전), 저장/재열기, AI 없이 편집. 특정 작품 하드코딩 금지.
5. **V1 감사 (P1과 병렬)**. [docs/V1_INVENTORY.md](docs/V1_INVENTORY.md)·[V1_MIGRATION](docs/V1_MIGRATION.md) 기준으로 모듈레이션·매크로·정밀 편집·Capture/Closure·Branch/Shadow·DSP 자산 재사용성 판단.

## 실행 환경
- 클라우드 컨테이너: Node 22.23, Python 3.13 + numpy/jsonschema/pytest, Chrome 158 + python playwright, GPU·오디오 장치 없음.
- 사용자 PC: Windows 11, Node 24.22, git, WSL2 Ubuntu 26.04(사용자 `userronarkim`, Python 3.14). Table 전용 venv `~/.renat-table/py`(WSL, `scripts/setup-wsl-python.sh`로 생성; 지우면 원복). 시험용 클론 `%USERPROFILE%\Documents\Codex\renat-table-v2-wsltest`(버리는 클론, CRLF 차이만 있음). 원격 실행 방법: agent-desktop MCP로 `wscript scripts\windows\run-hidden.vbs <script.ps1>` → 결과 파일을 연결된 폴더에서 읽음([scripts/windows](scripts/windows/README.md)).
- 사용자 PC의 다른 에이전트 로컬 작업(건드리지 말 것): `Documents\Codex\2026-12-05\...-2\work\Renat-table-v2` `codex/v2-native-lce-slice` 51ecfa5(미푸시, 이 브랜치에 c222bfa로 내용 반영), `...\work\RENAT-AI` `codex/genesis-lce-native-slice` c140b1b(미푸시; Table의 대체된 `lce-preview` 대상이라 옮기지 않음).

## 다른 RENAT 프로젝트와의 의존
- **RENAT AI** (`ronarkim-max/RENAT-AI`): 브랜치 `claude/lce-01-draft2`(2fdf2f8) — 계약 사본(UPSTREAM 고정), `genesis/table_link.py`(에이전트 주체만), Table과의 종단 실행 기록. `genesis/lce-01`(7ecfbeb, 2026-12-09 21:07 다른 Genesis 에이전트가 실측 원본 보존 커밋 추가 — 진행 중일 수 있음) — L2 합성 루프·LCE-001 holdout 부분 실측(Windows 격리 부재로 PC GPU 경로 미사용 기록 → Table의 WSL2 격리를 재사용할 수 있음, 중복 구현 금지). 모델·학습·합성 지능은 RENAT AI 책임.
- RENAT AI 쪽 인수인계: `claude/handoff-2026-12-09`(01b0a2d, 다른 Genesis 세션)의 `HANDOFF.md` — 두 갈래(genesis/lce-01 vs claude/lce-01-draft2) 통합을 첫 작업으로 둔다. 이 문서의 1번 작업과 같은 일이므로 한쪽에서만 진행·조율한다. (그 문서가 적은 `claude/lce-01-draft2` 8782362 이후 2fdf2f8까지는 기록 추가만 있음.)
- **V1** (`ronarkim-max/creative-workstation`): 수정 금지. 단위 표만 ADAPT.
- 공개 이슈: Table #1(지능 계획, 대기), #2(렌더 엔진 백로그). 열린 PR: #3(UCE 개정), #5(LCE draft.1).

## 지켜야 할 경계
원본·V1·다른 에이전트 브랜치 보존, force push/reset 금지, main 병합·유료 자원·새 권한·외부 전송은 승인 필요. 사용자의 기존 Chrome 프로필·로그인 변경 금지. 실기/실행/시험/코드만/미측정을 구분해 기록. Obsidian은 선행 조건이 아니며 접근이 거부되면 GitHub 문서가 정본.
