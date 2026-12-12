# RENAT AI ↔ Table 호환 재확인 (2026-12-12)

- RENAT AI `genesis/integration-01` `cbadf0f`(table_link.observe가 Table식 typed digest를 채택): 그 저장소의 계약 사본 `tools/lce_conformance.py`·`tools/test_messages.py`가 Table의 것과 같은 바이트(sha256 앞 12자리 f025de64444f, 3dd24b557aa0). 그쪽이 스스로 맞췄으므로, 사용자 승인 뒤 올린 `claude/lce-01-resync-2026-12-11`(070f1b9)는 같은 내용의 별도 가지로 남는다(병합·PR 없음).
- RENAT AI의 Table 시험(`tests/test_table_link.py`, `tests/test_table_digest.py`, `contracts`)을 현재 Table(Act·probe·Faust 뒤)로: 14 통과, 1 건너뜀.
- 교차 시험(보호 → 409 대기 후보 → 작품 불변 → 강제 종료·재열기 뒤 head·보호·후보 유지 → 보호 안 된 값 적용): 7/7.
