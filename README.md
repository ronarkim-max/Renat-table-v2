# Renat Table V2
**AI-native 독자 실행 창작 환경**

상태: 첫 수직 기능 구현(브랜치 `claude/v2-core-vertical-01`). 상태 있는 동적 모듈·직접 편집·Undo·저장/복원·실행 중 능력 추가가 Linux에서 실행·시험됐다. Windows 실행, 실시간 오디오, GPU는 아직이다. [구현 현황](docs/IMPLEMENTATION_STATUS.md).

## 실행
Node.js 22.18 이상, Python 3.10+ 와 numpy(python 모듈용).
```bash
npm install
npm run build:ui
node scripts/make-example-work.ts work-example   # 예시 작품(선택)
npm start -- work-example                         # 터미널에 출력된 실행 링크를 브라우저로 연다
npm run check                                     # 타입검사 + UI 빌드 + 시험 + LCE-01 공동 호환 시험
```
새 작품: `node src/host/server.ts <dir> --create <workId> --title "제목"`. RENAT AI는 `<dir>/.table-session.json`으로 같은 로컬 API에 연결한다.

Renat Table V2는 인간, AI, 작품, 창작 도구가 상호작용하며 새로운 창작 가능성을 발견하고 발전시키는 독립형 다매체 창작 지능 시스템이다. V1의 정밀 편집과 실제 생성 구조 추적을 보존하면서, 발견→실험→이해→도구화→재투입의 순환을 지원한다.

## 현행 설계
[UCE · AI-native 독자 실행 설계](docs/UNIVERSAL_CREATIVE_ENVIRONMENT.md) · [V2-NATIVE-01 결정](docs/DECISIONS.md#v2-native-01--2026-12-05--사용자-확정). Table은 공통 작품 상태와 직접 편집·독자 실행을 소유한다. RENAT AI는 연구·능력 합성·개방형 진화·역설계와 학습을 담당한다.

## 문서
- [VISION.md](docs/VISION.md): 정체성과 철학
- [ARCHITECTURE.md](docs/ARCHITECTURE.md): 공통 기반과 기술 결합 설계
- [V1_MIGRATION.md](docs/V1_MIGRATION.md): V1 전수 감사 및 이관 전략
- [ROADMAP.md](docs/ROADMAP.md): 능력 중심 개발과 검증
- [DECISIONS.md](docs/DECISIONS.md): 확정 사항과 연구 가설
- [AGENTS.md](AGENTS.md): 에이전트 작업 지침

## V1과의 관계
원본: https://github.com/ronarkim-max/creative-workstation (현재 공개). V1은 독립적으로 보존하고 진행 중인 안정화 작업을 무단 중단하지 않는다. V2는 별도 저장소이며, V1의 검증된 자산을 감사 후 이관한다. 이 초기 문서에는 V1 소스 코드나 비밀 정보가 포함되지 않는다.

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
- [GENERATIVE_UI.md](docs/GENERATIVE_UI.md): Renat 전용 적응형 편집과 기본 UI. A2UI는 첫 비교 후보이며 Diffusion UI와 Gestalt는 검증 조건부 연구 후보.

## 핵심 사용자 경험 — Live Creative Extensibility (2026-12-05)
[공통 확장 계약 LCE-01](docs/LIVE_CREATIVE_EXTENSIBILITY.md): 창작 도중 새로운 기술을 RENAT AI가 연구·합성·통합하고, Table에서 즉시 조작·반복 편집한다. V2는 독립 실행 환경이며 RENAT AI가 지능의 주체다. LCE-001은 G0/G1 선행 검증이다. 구현 완료 아님.
