# Renat Table V2

AI-native 독자 실행 창작 환경. 음악·영상·3D·빛·공간·센서 등 모든 매체를 하나의 편집 가능한 작품 구조에서 탐색한다. 새로운 표현 규칙을 실행·관측·검증하고 도구로 재사용한다. RENAT AI는 연구·합성·학습을 맡고 Table은 실행·편집의 정본이다.

## 구현 브랜치 (main 미병합)
main은 설계 정본이다. 실행 코드와 검증 증거는 구현 브랜치에 있으며 현재 상태와 다음 작업은 [HANDOFF](HANDOFF.md), 상세 현황은 [구현 현황](docs/IMPLEMENTATION_STATUS.md)에 있다.
```bash
npm install && npm run check                      # 타입검사 + UI 빌드 + 시험 + LCE-01 공동 호환 시험
node scripts/make-example-work.ts work-example    # 예시 작품
npm start -- work-example                         # 터미널에 출력된 실행 링크를 브라우저로 연다
```
직접 듣고 써 보기(시험 곡, 재생 중 반영 시점, 위치 건너뛰기·구간 반복·버전 바꿔 듣기·한 노드만 듣기, 되먹임 고리, WAV·붙잡기, 조각·도구 공유, 자동 배치): [TRY_IT](docs/TRY_IT.md). 실제 Chrome 화면 점검 전부: `npm run verify:ui`.

## 시작

**Windows:** 폴더 맨 위의 `RENAT Table 시작.cmd`를 두 번 누르면 시작 화면이 열립니다. 시작 화면에는 예제 여섯 개와 내 작품 목록, 새 작품 만들기가 있습니다. 다른 OS에서는 `npm run home`을 실행하고 출력된 링크를 엽니다. 자세한 내용은 [USABLE_RELEASE §1](docs/USABLE_RELEASE.md#1-start)에, 화면별 사용법은 [GUIDE](docs/GUIDE.md)에 있습니다.
개발 에이전트: [AGENTS](AGENTS.md) → [NEXT](NEXT.md). 전체 방향: [VISION](docs/VISION.md) / [ROADMAP](docs/ROADMAP.md) / [DECISIONS](docs/DECISIONS.md). main은 설계 중심이며 실제 구현 브랜치와 검증 현황은 NEXT의 링크에서 확인한다.

## 상세 문서 지도
| 영역 | 정본 |
|---|---|
| 공통 구조 | [ARCHITECTURE](docs/ARCHITECTURE.md), [UCE](docs/UNIVERSAL_CREATIVE_ENVIRONMENT.md), [NATIVE_CONVERGENCE](docs/NATIVE_CONVERGENCE.md) |
| 기술 연구 | [TECHNOLOGY_PORTFOLIO](docs/TECHNOLOGY_PORTFOLIO.md), [OPEN_SOURCE_FUSION](docs/OPEN_SOURCE_FUSION.md) |
| 새 능력/AI 연동 | [LCE](docs/LIVE_CREATIVE_EXTENSIBILITY.md), [RENAT_AI_SUBSTRATE](docs/RENAT_AI_SUBSTRATE.md) |
| 창작 공간·개인화 | [ACS](docs/ADAPTIVE_CREATIVE_SPACE.md), [PERSONAL_EVOLUTION](docs/PERSONAL_EVOLUTION.md) |
| 전문 품질·UI·플러그인 | [AQB](docs/ARTISTIC_QUALITY_BENCHMARK.md), [GENERATIVE_UI](docs/GENERATIVE_UI.md), [PLUGIN_HOSTING](docs/PLUGIN_HOSTING.md) |
| 이관 | [V1_MIGRATION](docs/V1_MIGRATION.md) |

## 개발과 보존
ICP/VEP와 현행 P0~P5를 적용한다. AI 없는 작품 A 기본 경로부터 전문 품질·ACS/LCE 검증을 거쳐 전 매체로 확장한다. 이전 Genesis/Fusion/OSS/UI 연구는 성숙도와 시험 계보로 보존한다. 기술 선택은 검증 후 결정한다.
[V1 원본](https://github.com/ronarkim-max/creative-workstation)은 독립 보존한다. V2는 감사된 자산을 선별 이관하며 무단 수정/병합하지 않는다. 이전 문서 전문은 [정리 전 커밋](https://github.com/ronarkim-max/Renat-table-v2/tree/52da78be6b8b36a788e55241557c7255a7a24a08)에서 확인할 수 있다. 계획·코드·시험·실측을 구분한다.
