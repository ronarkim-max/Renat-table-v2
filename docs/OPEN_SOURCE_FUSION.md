# Open-source-first native fusion — 2026-11-26

## 2026-12-12 — 기술 흡수와 제품 융합은 동시에 충족
[Unreal 기술 흡수 계획](UNREAL_TECHNOLOGY_ABSORPTION.md). 기존 OSS-001과 3-Primitive Core를 유지하고, 기술별 별도 상태/편집/실행 경로의 나열 대신 공통 정본·typed ABI·clock·거래 및 사용자 경험으로 내재화한다. 라이선스가 다른 외부 기술은 적법한 재사용/독립 구현 경계를 지킨다. UE 5.9의 공개 소스 배포 허용은 자유 오픈소스 전환이 아니다. 보호 코드의 복제·번역·구조적 모방은 기본 경로에서 제외하고 허용적인 독립 구현/공개 원리 우선. 별도 전문 실행/격리는 그 자체로 문제 아님. 품질·전체 비용·직접 편집으로 판단.

## 2026-12-12 — 기존 외부 통합 기술까지 우선 활용
[Sculta 및 다매체 경량화 조사](TECHNOLOGY_PORTFOLIO.md#2026-12-12--ai-native-표현실행-초경량화-sculta-및-다매체-기술-흡수). 외부 원리의 일률적인 재구현보다 라이선스·독립 실행·보안/성능·공통 계약을 만족하는 공개 코드/데이터/실험/결합 레시피 재사용과 개조를 우선한다. Sculta Goal Planner, Faust→Cmajor, code-mode 연구는 이미 결합한 사례. 본 문서는 설치/배포/공통 계약 변경 승인이 아니다. 작품 요구·기존 구현과 비교해 가장 작은 필요 능력만 흡수.

[AI-native 독자 실행 설계](UNIVERSAL_CREATIVE_ENVIRONMENT.md)의 연산 계층과 독자 실행 기준을 적용한다. Lenia/NCA 등 분야별 항목은 수요가 있는 작품의 후보로 유지한다.

## 확정 방향
- 핵심 제품은 외부 상용 전문 프로그램 없이 실행한다. TouchDesigner/Max는 선택적 확장 및 프로젝트 호환용이며 설치 여부가 핵심 부팅·실험·편집에 영향을 주지 않는다.
- 오픈소스의 검증된 구현을 적극 흡수·수정·재조합하고, 빠진 연산을 독자적으로 연구한다. 프로그램 수가 아니라 공통 그래프에서 새롭게 가능한 행위가 성과다.
- 엔진 전체를 무조건 복제하지 않는다. 내장 라이브러리, 소스 차용, 독립 재구현, 플러그인, 선택적 브리지 중 가장 적합한 방식을 기술별로 선정한다. 내부 격리 워커는 별도 프로세스여도 하나의 설치·상태·편집 계약을 제공한다.
- 사용자 요청의 '훔쳐오기'는 허용된 라이선스의 코드 재사용과 공개 아이디어 연구를 뜻한다. 비공개 코드·무단 복제·라이선스 우회 금지.

## 후보 지도 (선정 확정 아님)
| 영역 | 후보 | 연구할 기술 |
|---|---|---|
| 그래프·렌더·3D | Bevy, Godot, Blender | ECS, 스케줄링, 렌더 그래프, Geometry Nodes, 메시, 재질 |
| 실시간 AV | cables.gl, ossia score, OpenTouchDesigner | GPU 연산자, 의존성 평가, 동적 그래프, 타임라인·센서·미디어 |
| 음향 DSP | libpd, Faust, SuperCollider | DSP 서브그래프, 컴파일, 실시간 합성, 정확한 이벤트 |
| GPU 및 물리 | wgpu, Rapier, Taichi, OpenVDB | compute, 충돌, 시뮬레이션, 희소 볼륨 |
| 영상·입출력 | FFmpeg, GStreamer, OpenCV | 스트리밍, 디코딩, 비전, 카메라 |
| 인공생명·진화 | Lenia, NCA 연구, pyribs | 국소 규칙, 생태계, 행동 다양성, 아카이브 |
| 로컬 AI | llama.cpp, ONNX Runtime, PyTorch | 모델 이식, 추론, 학습 및 실행기 |
| 전문 호환 | TouchDesigner, Max, Unreal | 선택적 연결/공개 설계 연구; 핵심 의존 금지 |

Godot MIT; Bevy MIT/Apache-2.0; Rapier Apache-2.0; libpd BSD 계열; Blender GPL. Unreal은 소스 열람 가능한 EULA 소프트웨어이지 OSI 오픈소스가 아니다. cables 패치 실행 구성은 공식 설명상 MIT지만 구성 요소별 확인 필요. ossia 공식 문서에 GPLv3와 CeCILL 서술이 공존하므로 실제 채택 커밋의 LICENSE 검토. 위 나머지 후보 라이선스/버전/성숙도 미감사. FFmpeg 등 빌드 옵션/의존성에 따라 조건이 달라진다. GPL 결합 및 재배포 의무는 아키텍처와 배포 정책 결정 전 검토; 프로세스 분리만으로 해결됐다고 단정하지 않는다. 자체 제품의 공개/상업화 정책은 미확정.

## TouchDesigner 대체는 단일 앱 선정이 아니라 능력별 흡수
TOP(영상 텍스처), CHOP(채널·제어), SOP/POP(형상·입자), DAT(구조 데이터), COMP(복합 구성), GLSL/compute, 카메라·OSC·MIDI 등 실제 작업 목록을 만든다. 공통 typed IR에 texture, signal, geometry, table, event, state 타입을 도입하고 호환되는 연산은 직접 재조합한다. 각 영역에 대해 대표 TD 작업과 동일 조건의 결과/지연/메모리/직접 편집을 비교. AI가 API와 상태를 직접 이해하도록 타입·도움말·예제·검증 도구를 생성한다. 완전 대체를 실측 전 주장하지 않는다.

## 흡수 파이프라인
1. 기능 단위 요구와 대표 작품, 비교군, 최소 수용조건 정의.
2. 소스 후보 조사: 라이선스, 버전/커밋, 유지보수, 의존성, 빌드, Windows/다른 플랫폼, AI 조작성.
3. 샌드박스에서 실제 실행 및 결과 비교. 가장 단순한 조합으로 성능/품질/창작 가능성 달성 여부 확인.
4. 공통 타입·시간·상태·거래 계약에 연결. 전문 연산을 손실 없이 표현할 수 없으면 opaque typed island로 보존하고 한계를 표시.
5. 차용 원본 URL·커밋·라이선스·수정 기록·SBOM·업스트림 동기화 정책 작성. 테스트와 문서까지 재사용 가능 여부 확인.
6. 기존과 신규의 실측 비교 및 독립 검토 후 채택; 실패 후보도 지식으로 기록.

## 수용조건 OSS-001
- Max/TD/Unreal이 없는 깨끗한 Windows 환경에서 핵심 그래프·음향·영상·3D·실험 동작. 기존 프로젝트는 재현 가능한 형식으로 열고 직접 수정, Undo, 저장/재개.
- 선택적 외부 확장이 없거나 오류나도 핵심 상태·실시간 경로에 영향 없음. 확장 한계는 표시.
- 기술 차용마다 근거 및 배포 가능성 검토. 비용·설치·권한·공개 라이선스 결정은 승인 게이트 유지.

## 출처 (공식/원본 우선)
- https://godotengine.org/license/ ; https://github.com/bevyengine/bevy ; https://github.com/dimforge/rapier
- https://www.unrealengine.com/license ; https://www.unrealengine.com/eula/unreal ; https://www.blender.org/about/license/ ; https://github.com/libpd/libpd/blob/master/LICENSE.txt
- https://ossia.io/visual-programming.html ; https://ossia.io/score/about.html ; https://github.com/ossia/score ; https://github.com/cables-gl ; https://cables.gl/docs/faq/licence_payment/userlicence/userlicence ; https://github.com/Ar9av/opentouchdesigner
- 후보는 도입 완료가 아니며 실제 빌드·벤치마크 없음.

## 2026-12-05 창작 중 선택적 기술 흡수
[LCE-01](LIVE_CREATIVE_EXTENSIBILITY.md)의 AI 주도 합성 루프로 기존 흡수 파이프라인을 실행한다. 원리/권리 허용 코드 선별, 프로젝트별 설치/lock/adapter, 일반 UI 자동 생성, 실행 증거. 전문 라이브러리의 핵심을 무조건 재작성하거나 외부 에이전트 프레임워크를 다수 설치하지 않는다. 핵심 독립 실행과 선택적 작품 확장은 양립한다.
