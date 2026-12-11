# RENAT AI ↔ Table 호환 시험 (2026-12-11)

사용자 지시(2026-12-11 18:51): RENAT AI의 최신 구현 브랜치와 공통 계약을 비교하고 `lce_conformance.py`·`test_messages.py`의 불일치를 해결한 뒤 양쪽 호환 시험을 수행.

## 비교

- RENAT AI 최신 구현 브랜치: `genesis/integration-01` a6e4b2f(2026-12-11 18:37). `claude/handoff-2026-12-09`와 같은 날. 둘 다 계약 사본은 같다.
- 계약 사본의 차이(파일 해시 비교): RENAT AI의 `tools/lce_conformance.py`가 Table 쪽 85d5de6(실패 메시지가 관측값을 보여 줌) 이전 판이고, `tools/test_messages.py`가 없다. 나머지 32개 파일은 같다.
- 함께 고친 공유 도구 결함(시험 5에서 기록): fixture의 `@resume_equals_uninterrupted`가 없는 단계를 가리키면 `score`가 IndexError로 죽었다. 이제 "step N does not exist (the case ran M step(s))"로 실패를 말한다(포트가 없을 때도). 회귀 시험 2개를 `test_messages.py`에 추가.

## 해결

- Table(정본): 위 수정, `SHA256SUMS` 갱신.
- RENAT AI: 같은 두 파일과 `UPSTREAM.json`의 해시를 맞춘 커밋을 만들었다(`claude/lce-01-resync-2026-12-11`, 로컬). 이 세션은 RENAT AI 저장소에 올릴 권한이 거부되어 패치 파일로 사용자에게 전달했다. 적용 전까지 RENAT AI의 사본은 옛 판이다(아래 시험상 호환에는 문제가 없음).

## 시험 (컨테이너, Linux)

| 시험 | 결과 |
|---|---|
| RENAT AI `tests/test_lce01.py`, `tests/test_table_link.py`(아이디어 → 적용된 능력 → AI 없이 다시 열기 종단 시험 포함), `contracts/lce-01/tools` — 옛 사본, 이 Table에 대해 | 19 통과, 1 건너뜀(ES6 숫자 파일 미제공) |
| 같은 것 — 맞춘 사본 | 24 통과, 1 건너뜀 |
| RENAT AI 시험 전체 — 맞춘 사본 | 80 통과, 9 건너뜀 |
| Table 쪽 계약 도구 시험(`pytest contracts/lce-01/tools`) | 8 통과, 1 건너뜀 |
| 보호·충돌·복구 교차 시험(RENAT AI의 `genesis.table_link`로 실제 호스트에): 사람이 보호한 값에 대한 에이전트 명령 → 409 `conflict-pending`, 작품 그대로, 후보 대기; 호스트를 강제 종료(SIGKILL)하고 바로 다시 열기 → 같은 머리, 보호와 후보 유지; 보호되지 않은 값의 에이전트 명령은 적용 | 7/7 — [table-link-cross.json](table-link-cross.json) |

## 시험이 찾은 결함 (Table, 고침)

호스트를 강제 종료하고 곧바로 다시 열면 "work is open in process N"으로 실패했다: 죽은 호스트의 Rust 엔진이 닫힌 파이프를 알아채고 끝나기 전에 새 호스트가 잠금을 봤다. 이제 열 때 그 잠금이 사라지기를 최대 3초 기다린다(다른 곳에서 정말 열려 있으면 그 뒤 실패). 회귀 시험: `test/rust-store-restart.test.ts`(고치기 전 실패 확인).
