# RENAT Embodied Co-Creation — 초고자유도 실시간 공동 창작
2026-12-15 사용자 방향에 따른 공동 연구 계획. 작업명이며 별도 제품/엔진/팀을 뜻하지 않는다.
AI 실행 책임: [EMBODIED_INTERACTION](https://github.com/ronarkim-max/RENAT-AI/blob/main/research/development-plan/EMBODIED_INTERACTION.md). 기존 [공동 실행 계획](CREATIVE_INTELLIGENCE_EXECUTION.md), AGENTS, P0~P5, ACS, LCE, AQB 및 AI의 독립 지능/극한 압축 전략을 보존한다.

## 0. 목표와 비교 기준
Skydive의 실시간 대화·실행·중단 가능성, 영화 JARVIS의 공간적 공동 작업을 넘어 인간과 AI가 표현 법칙, 도구, 작품 및 실험 환경 자체를 함께 발명한다. 단순 음성 명령, 손짓 마우스, 홀로그램 외형, 외부 API 래퍼, 앱 기능 모음으로 축소 금지. 인간은 기존 마우스/키보드/악기/터치/펜부터 음성·손·몸·시선·센서·실물까지 임의 조합하며 연속 제어와 추상 개념 표현을 오갈 수 있다. AI는 작품의 구조·법칙·감각 결과를 이해하고, 예시/반례/실험/대안을 시연하고, 사람이 즉시 개입할 수 있게 한다. 신체 입력과 출력도 작품의 재료. 모든 매체, 기존 및 미발명 매체, 추상/비현실적 법칙, 물리 전시까지 열린 확장.
Skydive와의 실제 공정 비교는 같은 과제·품질·허용 권한·측정 구간에서 수행. 영화는 정량 비교 대상이 아니라 비전. 범용 모델 지능 초월과 Table 특화 협업 성능 초월을 구분한다.

## 1. 현재 기반과 책임 경계
2026-12-15 확인 Table dev 82c3ce53a2d6d4923788f303bbaa3a1d65c5c311; AI dev 0cc2b67e971aa78adc23866443d54dc713c6f2f4. 최신 HEAD·로컬 상태를 다시 확인하고 기존 실험/작품을 이어간다. Table의 World Graph & Revision, Typed Capability ABI, Execution Islands, Field Language/renat-ir, Act, 실시간 plan, take, events, probe/look/listen, preview/commit, proposal/trial, undo, pin/override, ACS/LCE/UISurfaceSpec를 먼저 감사·재사용. 기존 API 존재가 전체 실시간 협업 검증을 뜻하지 않는다.
Table = 정본·실행·관측·직접 편집·기기 및 조작 UI. AI = 감각/의도 추론·창작·연구·발명·경험 학습. 공유 인터페이스는 현재 ABI와 이벤트를 최소 확장; 별도 canonical world, 사용자 모델 저장소, 에이전트 조직, 메시지 브로커, 스케줄러, 렌더러, 상시 서버를 무조건 만들지 않는다. 전문 커널 필요시 유지. AI 없이도 동일 기능의 직접 조작/기록/재현/저장/복구 가능.

## 2. 핵심 계산 구조
- 입력은 기존 clock 및 take/event에 시간표, source, coordinate frame, confidence/validity, stable target reference/revision을 필요한 만큼 표현. 장치 고유의 물리 좌표/단위/시간과 작품 좌표를 구분. 단안 웹캠의 손 좌표를 보정된 절대 공간 위치라 주장하지 않는다.
- 연속 제어(핀치·곡선·필드·연주·시점)는 결정론적 고속 경로로 수행. LLM을 프레임마다 호출하지 않는다. 의미 있는 변화·의도 후보만 압축하여 지능에 전달. 관측은 선택적·증분·필요시 원본 음향/영상; 마우스 클릭이나 전체 화면 재해석보다 그래프 직접 참조 우선.
- 음성·손짓·스케치·선택·시선·작품 상태를 시간적 참조와 대상 후보에 결속. '이거', '이만큼', '아까처럼' 등을 공동 해석. 애매하면 가역 preview/후보 또는 짧은 확인. 손이 가려짐/유실/잘못된 인식 시 안전하게 정지 또는 해제. 일상적 움직임을 명령으로 자동 확정하지 않는다.
- 빠른 상호작용과 장시간 추론은 같은 창작 맥락을 공유하면서 비동기적으로 진행. 취소/중단 토큰·revision·사용자 보호를 지키며 낡은 결과가 최신 인간 편집을 덮지 않게 한다. 음성 중단과 이미 완료한 작품 수정의 취소를 구분. 연속 드래그는 기존 coalescing/undo 의미 유지.
- AI가 새 조작 도구를 만들면 기존 UISurfaceSpec/LCE/typed capability로 실행·검증·편집·저장·재사용. 조작법·센서 매핑을 사용자가 예시로 가르칠 수 있게 한다. 몸짓을 고정 명령 사전에 가두지 않는다. 수학적 곡선/시간 규칙/물리·음향/시각 법칙으로 역설계할 수 있게 발전. 연속 신호와 이산 의도 구분; 임의 기기 행동은 사전 권한/안전 제약.
- AI의 발화·포인터·강조·공간 시연·작품 변화 타임라인이 동일 대상/시간에 정렬. 독립적인 아바타나 감정 추측 모델을 기본 요구로 하지 않는다. 예측 가능성/사용자 개입/접근성 우선.

## 3. 최대 흡수 기술 지도 — 후보이지 일괄 설치 지시 아님
우선 이미 통합된 구현의 전체 작동 경로, 라이선스/리비전/가중치 권리/환경/재현 결과/실패/포크/PR을 조사. 검증된 통합 구현 재사용→개조→공통 표현 및 계산으로 융합→경량화/내재화→잔여 독자 연구. 중복 기능은 하나를 선별하되 전문 품질은 포기하지 않는다.
- 상호작용 참조: [Skydive](https://openai.com/index/meet-skydive/) (2026-12-14 공개; 동시 대화/작업, 저지연 제어·안전). [Thinking Machines Interaction Models](https://thinkingmachines.ai/blog/interaction-models/) 연속 입력/출력 및 비동기 심층 추론 설계. 발표 성능과 우리 실측 구별.
- 이미 통합된 공간 환경: [Google XR Blocks](https://github.com/google/xrblocks) (Three.js/WebXR/제스처 이벤트/공간 UI/scene 이해/desktop simulator); 현 renderer와 중복된 runtime을 추가하지 않고 실제 호환되는 부분을 먼저 흡수. [Sensible Agent](https://research.google/pubs/sensible-agent-a-framework-for-unobtrusive-interaction-with-proactive-ar-agent/), [Human I/O](https://research.google/blog/human-io-detecting-situational-impairments-with-large-language-models/), [AgentHands](https://research.google/pubs/agenthands-generating-interactive-hands-gestures-for-spatially-grounded-agent-conversations-in-xr/): 입력 가용성/선제 도움의 비용/발화 동기 공간 제스처. 연구 프로토타입과 재사용 가능한 코드의 공개 범위를 별도 확인.
- 신체/공간 입력: [MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker), WebXR Hand Input, OpenXR, 기존 Three.js raycasting 및 worker. [web-ar-hand-tracking](https://github.com/damiansire/web-ar-hand-tracking) worker+Three.js 결합, [webxr-handtracking-playground](https://github.com/beemsoft/webxr-handtracking-playground) webcam/XR 교체 가능 입력, [Mirage](https://github.com/jushayden/Mirage) 등 독립 구현을 비교. 실제 코드·라이선스·품질 미검증 후보.
- 예시 기반 제스처·센서→표현: Wekinator, libmapper, $1/$P gesture recognizer, dynamic time warping, OSC/MIDI/HID, IMU/EMG/depth/eye tracking. 실제 필요한 입력만 기존 take/ABI에 연결. 미래 하드웨어 구매/설치는 별도 승인.
- 동적 UI: [A2UI](https://github.com/a2ui-project/a2ui), 기존 ACS/LCE/UISurfaceSpec, AG-UI 등 이벤트/선언형 UI. 스키마·권한·binding·streaming update·실행/저장/복구를 기존 시스템에 내재화. 외부 UI 전체 호스팅 강제 금지.
- 최신 HCI 연구: [CommSketch](https://arxiv.org/abs/2609.37813) 동시 발화/스케치, [Editing Reality](https://hcirxiv.org/2026.dis.270/) 현장 공간 공동 창작, [Spatial++](https://arxiv.org/abs/2612.15248) 2026-12 발표 신체화 창작 연구. 결과·원문·코드 가용성을 검증해 실험 설계에 흡수. 인간이 느끼는 통제 및 매핑의 가독성·피로 측정.
- 음성/멀티모달/신경망 상세 후보는 AI 문서 참조. 설치·모델 다운로드·상용/비상용 권리·외부 전송/비용은 기존 승인 경계. 외부 코드·아이디어는 공개되고 허용된 방식으로 활용/출처 보존.

## 4. 순차 수직 실증 (병렬 핵심 R&D 유지)
E0 기존 계약/API/real-time state/authority/latency baseline 및 입력 replay fixture 감사. Table/AI 각각 최신 코드 기준 기존 기능과 겹치는 부분부터 재사용.
E1 일반 웹캠+마이크+모니터: 손 추적 worker, 가리키기/핀치/양손 거리/곡선 연속 조작, 실제 작품 대상 참조, 끊김/복구/저장. AI 없어도 작동. 먼저 기존 승인 범위에서 합성/기록 입력을 replay; 실제 손 추적 모델 다운로드·기기 권한 별도 확인. 음성 스트리밍 및 typed preview/commit 연결. 단일 시연에서 대화하며 작품 조작/중단/수정/Undo.
E2 언어+몸짓+선택/스케치의 시간 결속, 실시간 AI 발화/행동 및 인간 개입, 공간 강조/시연, 충돌 보호. 한국어 기술용어·말 더듬기/정정·중간 침묵·작품 재생 중 음성·서로 가려진 손 검증. 자체 마이크 재수음/음악을 사람 발화로 오인하지 않게 테스트. 기존 로컬 모델과 강한 비교 기준선 분리.
E3 발명형 인터페이스: 예시에서 새 연속 매핑과 규칙을 만들고 기존 LCE로 검증/적용/재사용. 한 몸짓이 소리·공간·물리·시간을 결합하며 다른 작품에도 전이. 가상 실험의 분기·비교·관측/원인 설명·결과 재현. 별도 고정 장르 기능 대신 표현 공간 확장.
E4 WebXR/OpenXR 공간 모드: 같은 Graph/Act/법칙을 공간 UI 및 기기에서 직접 사용. 시점/좌표/앵커 보정, 공간 포인터, 정밀도·가려짐·햅틱/시선/손/물리 소품의 선택적 통합. 기기 없이 desktop simulator로 먼저 검증. 헤드셋/깊이 카메라/EMG 구매 전 승인. 실제 공간 해상도·디스플레이 한계 인정(무장치 자유공간 홀로그램 요구 아님).
E5 전시/실체화: OSC/MIDI 및 기존 안전한 장치 경계, 프로젝션/공간음향/조명/센서의 공동 법칙. 로봇·고전력/운동 장치 등 실제 위험이 있는 출력은 별도 사용자 승인·한계·정지·격리; 시뮬레이션으로 먼저 검증.
E0~E2 첫 유용한 경로를 빠르게 확보하되 제품에 무조건 모든 후보를 추가하지 않는다. E3~E5는 지능·실제 창작 요구·독립 검증에 맞춰 확장. 기존 스펙트럼/시각/법칙 엔진/신경망/감각/발명 연구를 중단하거나 평가를 변경하지 않는다.

## 5. 성공 기준/반증
- 첫 작품: 사용자가 한 손으로 대상을 가리키면서 한국어로 생성 법칙 변경을 설명, 양손으로 연속 조절, AI가 다른 규칙 후보를 시연하고 인간이 수정·중단·Undo, 다시 열고 같은 결과 재현. 녹화·작품 상태·실측·실패 제공. 두 번째 미지 작품에서 매체가 달라도 기존 인터페이스 재사용/새 규칙 발명. 실제 사용자 사용성 평가.
- 초기 목표치(측정 전 가설): 로컬 입력→가역 시각 preview p95 ≤80ms(60Hz 화면 포함), 직접 연속 입력 ≥30Hz, 음성 중단→재생 정지 p95 ≤250ms, 명확한 짧은 명령→첫 가역 반응 p95 ≤1.5s. 완성된 복잡한 창작 결과까지 1.5s라는 뜻 아님. 시작/종료/측정 방법 고정. 실제 6GB PC에서 CPU/RAM/VRAM, 오디오 xrun, 프레임, 추론/대기/렌더 비용 p50/p95/p99. 목표 미달은 사실대로 보고.
- 권한 외 적용/보호 편집 무단 소실/중단 후 오래된 작업의 commit 0건, replay/undo/저장 복구 시험; 동시 입력, 누락/순서 뒤바뀜/연결 장애 포함. 의도·대상 정확도와 오작동/false activation·정정 비용. 미확인 의도는 가역 미리보기.
- 인간 평가: 목표 달성 시간, 조작 횟수, 실험 다양성, 새 규칙 발명·전이, 창작 주권/정밀성/인지부하/팔 피로/접근성, 실제 전문 작품 품질. 같은 과제에서 mouse+keyboard, 음성만, multimodal, 강한 기존 AI 협업을 비교, 고정 장비/비용/권한 및 결과 품질 통제. 프런티어 비교 불가 시 미측정 표시. 자동 시험 수를 품질 근거로 과장 금지.
- 영상/마이크/시선/생체 원본은 로컬 최소 보존, 명시적으로 기록 여부 표시/선택/삭제. 외부 전송과 사용자 경험 학습은 별도 승인. 카메라 끄기, 마이크 끄기, 빠른 중단, 기존 직접 편집 fallback. 정신 상태·감정·의도 추측을 사실로 취급하지 않음.
- 기존 GTX1660 SUPER 6GB/16GB 환경 기준 CPU·worker·경량 인코더 및 이벤트 기반 처리 우선. GPU-HOLD 실제 runner 위치/적용/서버 VRAM 해제 확인, 실행 중 작업 강제 종료 금지. 이후 장비 증설은 조건부이며 지금의 검증에 포함하지 않는다.
