# Renat Table V2 — 작업 원칙

Table은 AI 없이도 실행·편집할 수 있는 독립형 다매체 창작 환경이다. 인간과 AI가 같은 작품 구조를 탐색하고, 새로운 표현 법칙을 실제로 실행·검증하며, 발견을 다시 편집 가능한 도구로 사용한다.

- 현재 사용자 요청과 [NEXT](NEXT.md)를 먼저 읽는다. 실제 작업 브랜치·코드·테스트·증거를 확인하고 완료된 일을 반복하지 않는다. [ROADMAP](docs/ROADMAP.md)의 P0~P5는 우선순위, 과거 G/L/UI 등은 성숙도·시험 이력이다.
- [AI-native 표현·실행 초경량화](docs/TECHNOLOGY_PORTFOLIO.md#2026-12-12--ai-native-표현실행-초경량화-sculta-및-다매체-기술-흡수): 유명/독립 개발자 개별 기술뿐 아니라 선행 결합 연구·코드·실험·실패를 먼저 조사하고 적법하게 재사용/개조. 기존 typed graph/ABI를 유지하며 표현·컨텍스트·실행의 불필요한 비용을 줄인다. 필요한 잔차만 구현/검증한다.
- ICP/VEP: 본질적 표현력을 보존하고 중복을 줄인다. 실제 작품의 전문 품질·창작 자유·직접 편집·실시간 성능을 검증한 뒤 확장한다. 기술 후보, 연구 가설, 과거 예시와 제안 수치는 구현 명령이 아니다. 근거에 따라 더 좋은 방법을 선택한다.
- World Graph & Revision, Typed Capability ABI, Execution Islands를 공통 기반으로 유지한다. Table은 실행·관측·편집 정본, RENAT AI는 연구·판단·합성·학습 주체다. 양쪽 계약 버전/fixture를 검증하며 중복 런타임·기억·하네스·상시 에이전트 조직 금지.
- 핵심 경로는 외부 전문 앱 및 AI 연결 없이 작동해야 한다. 기존 작품·원본·사용자 pin/Override·직접 편집·Undo/Redo·저장/재열기를 보존한다. 충돌 시 기존 유효 revision을 유지하고 명시적 해결을 기다린다. 실시간 callback에서 LLM/I/O/IPC wait/할당·컴파일 금지.
- V1과 구현 브랜치·검증 기록을 보존한다. 사용자 승인 없는 V1 수정, 구현의 main 병합, 무단 비용·설치·권한 확대·외부 전송·강제 reset/push 금지. 비공개 AI 자료를 공개 저장소에 복제하지 않는다. 권리·라이선스·보안·격리·평가 잠금·독립 검증·복구 조건 유지.
- **외부 성과 우선(2026-12-11)**: 새로 만들기 전에 개별 기술과 이미 결합된 사례·공개 구현(독립 개발자 포함)을 찾아 적법한 재사용·개조·결합을 먼저 하고, 직접 구현은 Table 계약·결정성·실시간·복구에 필요한 부분에 집중한다. 극한 효율은 측정으로 병목을 찾아 추구한다. 핵심 경로는 외부 전문 앱 없이 작동하고, RENAT AI와는 API 묶음이 아니라 같은 그래프·타입·명령·검증으로 융합한다. 상세: [TECHNOLOGY_PORTFOLIO](docs/TECHNOLOGY_PORTFOLIO.md#현행-방법론--외부-성과-우선-2026-12-11-사용자-지시-renat-ai-전략-개편과-같은-방향).
- 계획으로 끝내지 말고 가능한 실제 구현·실험·회귀를 수행한다. 실행/모의/추정/실패/미검증을 구분하고 테스트 명령·결과·근거·위험·다음 작업을 기록한다. 실제 독립 검토 없이 검토 완료를 주장하지 않는다.

## 필요한 문서만 읽기

[README](README.md)는 지도, [DECISIONS](docs/DECISIONS.md)는 결정 원본, [ROADMAP](docs/ROADMAP.md)은 우선순위다. 관련 설계 결정이나 문제 해결 전에 해당 문서만 찾아 읽는다.

| 작업 | 상세 참조 |
|---|---|
| 실행·편집·복구 | [ARCHITECTURE](docs/ARCHITECTURE.md), [NATIVE](docs/NATIVE_CONVERGENCE.md) |
| V1 이관 | [V1_MIGRATION](docs/V1_MIGRATION.md) |
| 새 모듈/AI 계약 | [LCE](docs/LIVE_CREATIVE_EXTENSIBILITY.md), [SUBSTRATE](docs/RENAT_AI_SUBSTRATE.md) |
| 탐색·미학·개인화 | [ACS](docs/ADAPTIVE_CREATIVE_SPACE.md), [AQB](docs/ARTISTIC_QUALITY_BENCHMARK.md), [PERSONAL](docs/PERSONAL_EVOLUTION.md) |
| 기술 선택·UI·플러그인 | [TECHNOLOGY_PORTFOLIO](docs/TECHNOLOGY_PORTFOLIO.md), [UI](docs/GENERATIVE_UI.md), [PLUGIN](docs/PLUGIN_HOSTING.md) |

기존 승인 및 공통 계약·잠금 평가가 상세 연구 후보보다 우선한다. 중요 충돌만 사용자에게 묻고, 세션마다 모든 문서를 읽거나 별도 계획을 중복 작성하지 않는다.
