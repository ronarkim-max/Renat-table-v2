# Renat Table V2
**Open-Ended Creative Intelligence System / 개방형 창작 지능 시스템**

상태: 초기 기획·연구 설계. 코드 구현 완료나 기존 V1 이관 완료를 의미하지 않는다.

Renat Table V2는 인간, AI, 작품, 창작 도구가 상호작용하며 새로운 창작 가능성을 발견하고 발전시키는 독립형 다매체 창작 지능 시스템이다. V1의 정밀 편집과 실제 생성 구조 추적을 보존하면서, 발견→실험→이해→도구화→재투입의 순환을 지원한다.

## 문서
- [VISION.md](docs/VISION.md): 정체성과 철학
- [ARCHITECTURE.md](docs/ARCHITECTURE.md): 공통 기반과 기술 결합 설계
- [V1_MIGRATION.md](docs/V1_MIGRATION.md): V1 전수 감사 및 이관 전략
- [ROADMAP.md](docs/ROADMAP.md): 능력 중심 개발과 검증
- [DECISIONS.md](docs/DECISIONS.md): 확정 사항과 연구 가설
- [AGENTS.md](AGENTS.md): 에이전트 작업 지침

## V1과의 관계
원본: https://github.com/ronarkim-max/creative-workstation (비공개). V1은 독립적으로 보존하고 진행 중인 안정화 작업을 무단 중단하지 않는다. V2는 별도 저장소이며, V1의 검증된 자산을 감사 후 이관한다. 이 초기 문서에는 V1 소스 코드나 비밀 정보가 포함되지 않는다.

## 첫 번째 목표
Genesis 001: 기존 실제 실행 엔진 위에서 새로운 규칙을 탐색하고, 현상을 발견하고, 원인을 검증하며, 실제 생성 구조를 추출해 새로운 모듈로 만들고, 다시 실험 세계에 투입하는 종단 순환을 검증한다. 특정 작품 예제에 하드코딩하지 않는다.

## V2 최상위 설계 방향 — Native Convergence
외부 앱·AI 기술의 연결을 최종 구조로 삼지 않는다. 검증된 엔진의 내장·공통 상태·시간·타입·행동 계약·연산 재조합을 통해 하나의 제품으로 작동하도록 재설계한다. 자세한 설계와 이관 게이트: [NATIVE_CONVERGENCE.md](docs/NATIVE_CONVERGENCE.md).

## 추가 핵심 원칙 (2026-11-26 사용자 결정)
- [OPEN_SOURCE_FUSION.md](docs/OPEN_SOURCE_FUSION.md): 오픈소스 네이티브 흡수, Max/TouchDesigner 선택적 확장, 후보 및 라이선스.
- [PERSONAL_EVOLUTION.md](docs/PERSONAL_EVOLUTION.md): 사용자별 실제 구조 진화, 편의 학습과 창작 개방성 분리.
- [RENAT_AI_SUBSTRATE.md](docs/RENAT_AI_SUBSTRATE.md): 전용 MCP·Skills·Harness·학습·평가 기반.

## 플러그인 호환 (2026-11-27 사용자 결정)
- [PLUGIN_HOSTING.md](docs/PLUGIN_HOSTING.md): VST3 악기·이펙터 네이티브 호스팅, 선택적 Max for Live 호환, 공통 그래프·AI·실시간 실행 및 수용조건.

## 생성형 창작 인터페이스 (2026-11-29 사용자 결정)
- [GENERATIVE_UI.md](docs/GENERATIVE_UI.md): A2UI 우선 도입, Renat 전용 동적 창작 도구·실시간 엔진 연결·개인화, Diffusion UI 공식 공개 및 통합 검증 후 후속 도입.

## 2026-12-04 최상위 방향 — Universal Creative Environment
[통합 개정 명세](docs/UNIVERSAL_CREATIVE_ENVIRONMENT.md)를 이후 개발의 상위 기준으로 사용한다. RENAT AI와 Table이 공통 작품 표현·실행·편집 계약을 공유하며, 예술적 행위를 새로운 연산·도구·매체로 확장할 수 있는 환경을 개발한다. 2D 직접 그림, 음악, 영상/3D, 물리/키네틱, 실제 전시 공간, 상호작용 및 새로운 매체를 포함한다. 외부 앱은 선택 호환이며 기존 기능을 삭제하지 않고 증거 기반으로 전환한다. AI 없는 직접 창작/실행 경로와 안전·재현성은 필수다.
