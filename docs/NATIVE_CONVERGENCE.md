# Native Convergence Architecture — V2 융합 재설계 계획

## 현행 실행 구조
[3-core/시간 및 재현성/Override](ARCHITECTURE.md), [P0~P5](ROADMAP.md) 적용. 기존 L0–L4는 통합 깊이의 평가이지 별도 실행기나 고정 일정이 아니다. 엔진 island의 실제 상태·시간·데이터 핸들·재현 등급은 수직 경로에서 검증.

---


[AI-native 독자 실행 설계](UNIVERSAL_CREATIVE_ENVIRONMENT.md)의 독자 실행 기준을 적용한다. 표의 Blender/bpy·TD·Max 등은 V1 감사 또는 선택적 호환 후보이며 핵심 수직 경로는 해당 앱과 분리한다. Fusion 001의 3D 계산기·DSP·GPU 구현 후보는 실제 독립 실행을 기준으로 평가한다. [이전 융합 설계](https://github.com/ronarkim-max/Renat-table-v2/blob/119b0c7dfa74e8b96115ecaef43b3b07966cfb5b/docs/NATIVE_CONVERGENCE.md)는 설계 계보를 보존한다.
2026-11-26 · 사용자 확정: 단순 연결을 넘어 하나의 시스템으로 융합. 아래 세부 설계는 연구·검증 대상이며 구현 완료가 아니다.

## 1. 목표와 비목표
핵심 창작 경로는 별도 전문 앱을 직접 설치·실행·조작하지 않아도 Renat Table에서 사용 가능해야 한다. 모든 매체와 AI가 공통 작품 상태, 행동, 시간, 실험, 지식 체계를 공유하며 다른 기술에서 유래한 연산을 사용자가 동일한 방식으로 편집·재조합한다. 외부 파일과 플러그인, 클라우드 모델은 선택적 호환/확장 경로로 유지한다. 단일 언어·단일 프로세스·모든 모델 로컬 실행·전문 소프트웨어 전체 재작성은 목표 자체가 아니다.

통합 수준: L0 원격 제어 / L1 관리된 외부 앱 / L2 라이브러리 또는 관리되는 내장 실행기 / L3 공통 상태·시간·편집·트랜잭션·관측 / L4 연산을 서로 재조합하거나 새로운 연산으로 도구화. 목표는 가능한 범위의 L3–L4이며 opaque 연산은 관측 한계를 표시한다.

## 2. 공통 실행 구조 (후보)
- Typed Creative IR: 안정 ID, 타입 및 단위, 샘플/프레임/이벤트 속도, 차원·좌표계, 노드 스키마, 의존성, 외부 자산 참조, 버전. 실행 데이터 전체를 단일 객체에 복사하지 않는다. 엔진 전용 IR/패치/장면은 보존하고 손실 변환을 표시한다.
- Graph compiler: 타입 검사, 의존성 분석, 피드백의 지연 의미 확인, 엔진별 서브그래프(섬) 배치, CPU/GPU 전송 계획, 스케줄·버퍼 준비. 전문 엔진을 한 노드씩 임의 분할하면 스케줄·상태 의미가 깨질 수 있으므로 연결된 Pd 패치는 엔진 단위로 검증한다. 비용/장치/데이터 이동을 실측한다.
- Multi-rate execution: 오디오 샘플 기준의 하드 실시간 경로, GPU/영상 프레임 경로, 이벤트/센서 경로, 가변 시뮬레이션 스텝, 비동기 AI/실험 경로. 공통 시간 표현과 변환·보간·타임스탬프를 사용하되 단일 루프·동일 속도 강제 금지. 오디오 콜백에서 LLM, IPC 대기, 할당, 디스크 접근 금지. 변경은 prepare→arm→commit 또는 안전한 경계에서 적용한다.
- Runtime ownership: Renat Table이 작품 버전, 변경 명령, 실행 계획의 정본. 엔진이 자기 내부 상태의 권위를 가질 수 있으며 snapshot/restore 가능한 범위를 명시한다. 렌더 버퍼는 핸들 기반, GPU 공유와 zero-copy는 가능한 조합만 실증. 상태/시간 일관성을 숨겨서 성공 처리하지 않는다.
- 공통 제어: 직접 편집·UI·AI가 검증된 명령을 사용. 트랜잭션·Undo·부분 채택·분기·원본 보호 유지. 실시간 경로와 실험 경로 분리, worker crash는 격리/복구. 임의 생성 코드는 샌드박스에서 제한 권한으로 실행.
- 언어 후보: Rust 코어 + C/C++ ABI + Python 전문 엔진/모델 + GPU shader. 기존 TS 코드 이관 비용과 성능 비교 후 확정. 전체 Rust 재작성 금지(근거 및 승인 없이).

## 3. 기존 기술별 전환
| 영역 | 우선 연구 | 최종 방향 및 제약 |
|---|---|---|
| Pure Data | libpd 내장, 연결된 Pd island를 통째로 실행, 그래프 포트에 매핑 | 샘플 스케줄·feedback·externals·재현성 보존. 필요한 primitive만 점진 네이티브 구현 |
| Blender | V1 bpy/sidecar 조사, 관리되는 내장 worker, Geometry Nodes/장면 구조와 평가 결과 노출 | 장면·메시·재질·애니메이션을 공통 그래프에 매핑. Python/C++ 원엔진 유지 가능. GPL 및 배포 검토. 모든 Blender 기능을 재작성하지 않음 |
| TouchDesigner | 기존 TD 의존 기능 목록 및 TouchEngine 비교 | 네이티브 GPU 데이터플로로 필요한 연산을 독립 구현, TD 호환 옵션. TouchEngine 유료 라이선스 의존 때문에 무료 완전 독립 경로로 간주 금지 |
| Max | 기존 Max/Pd 기능 차이, RNBO C++ export 가능 범위 | Pd/네이티브 DSP 우선. RNBO는 호환 후보이며 Max 전체 내장 불가, 라이선스 검토 |
| VST 등 | 호스트 규격/샌드박스/지연 보상 연구 | 선택적 플러그인 호환; 내부 상태가 불투명하면 원리 추출을 주장하지 않음 |
| MCP/CLI/Code Mode | 기존 행동 경로 비교 | 내부에서는 typed action/transaction API 중심. 외부 어댑터는 호환 경계로 이동 |

공식 근거: https://github.com/libpd/libpd ; https://docs.blender.org/api/main/info_advanced_blender_as_bpy.html ; https://docs.derivative.ca/TouchEngine ; https://docs.cycling74.com/userguide/rnbo/ ; https://support.cycling74.com/hc/en-us/articles/10730637742483-RNBO-Export-Licensing-FAQ . 라이선스 적용 범위는 실제 배포 구조와 함께 추가 검토한다.

## 4. AI 융합 계약
모델들을 일일이 연결하는 대신 공통 Observation/Action/Prediction/Experiment/Discovery/Capability 계약을 사용한다. Observation에는 실제 상태와 출처·시간·불확실성; Action에는 권한·예상 변경·취소; Prediction에는 모델 버전·예측 범위·오차; Experiment에는 상태/seed/자원/관측; Discovery에는 가설·반례·재현성; Capability에는 실제 실행 그래프/코드·시험·의존성·버전을 포함한다.
- 월드 모델: 실제 실행 상태와 개입 로그에서 학습/예측. 예측은 실제 관측과 구별하며 엔진 실행으로 검증.
- 개방형 진화는 RENAT AI가 규칙·변이·탐색 후보를 설계하고 Table이 공통 IR의 실험 분기를 실행·관측한다. 인공생명은 작품별 예시 후보다.
- 자율 연구·역설계는 RENAT AI가 동일한 관측과 명령으로 가설과 구조 후보를 만들고 Table 실행 증거로 검증한다. 근사와 실제 인과를 구분.
- 자기개선·지속학습: 결과를 지식/스킬/전략 후보로 등록. 독립 holdout 평가 및 롤백. 평가 기준·권한·자원 상한은 자기수정 불가. 모델 가중치 학습은 별도 승인/검증.
- 잠재공간: 매체별 표현과 구조를 탐색/매핑, 실제 그래프로 해석하여 검증. 임베딩을 실제 모델 내부 latent reasoning으로 과장 금지.
- 선택적 신경 신호 연구 가설: 동의받은 신호 특징을 일반 입력 포트 및 선택적 의도 후보로 전달. 로컬 우선, 신뢰도·보정·삭제, 외부 학습 별도 승인.
- 적응형 UI: 내부 UISurfaceSpec과 Renat 카탈로그를 기준으로 구성하고 A2UI는 첫 교환 후보로 검증한다. 실제 변경은 공통 명령과 로컬 실시간 바인딩을 통과한다. Diffusion UI/인터페이스 월드 모델은 공식 공개 및 통합 검증 이후 후속 도입. 생성 이미지로 편집기 동작을 대체하지 않으며 안정 UI를 유지한다. 상세: [GENERATIVE_UI.md](GENERATIVE_UI.md).
- 각 AI 기술은 독립 연구/교체 가능하되 공통 상태를 읽고 증거를 쓰며 도구를 재사용한다. API 모델은 교체 가능한 공급자이며 로컬 추론은 하드웨어/라이선스 검증 후 지원. 하나의 거대 모델로 합치는 것과 시스템 수준 융합은 다르다.

## 5. 실행 로드맵 (병렬 연구, 게이트 기반)
F0: V1 최신 SHA 고정, 실제 의존성·상태 소유권·전송 경로·성능·기능/라이선스 전수 감사. KEEP/ADAPT/REPLACE/DEFER와 L0–L4 목표 설정.
F1: 공통 IR, 시간, 명령, 관측, 엔진 adapter/island 계약 및 replay fixture. 직접 편집·Undo 기준 유지.
F2: Pd 내장, bpy worker, GPU native primitive의 작은 수직 시제품. 기존 연결 방식과 동일 작품·품질·예산으로 비교. 외부 앱 미실행 상태에서도 핵심 경로 동작 확인.
F3: 멀티레이트 컴파일/스케줄러, 공통 데이터 전송, 실험 분기 및 Capture/Closure. 교차 매체 피드백 및 상태 복원 검증.
F4: AI 기술별 연구를 공통 실험/행동/능력 계약에 연결. 기존 UI와 AI 모두 동일 명령 사용. Genesis 001 수행 및 독립 평가.
F5: 품질·호환·실측 게이트를 통과한 기능만 이관 완료 선언. V1 브리지 제거는 기능 손실·라이선스·성능 검토 후. 실패/미검증은 유지. 출시 계획은 별도.

## 6. Fusion 001 — 최초 종단 검증
1. Blender·Pure Data·TouchDesigner·Max·Ableton 전문 앱이 설치되지 않은 환경에서 제품을 시작하고 포함된 Pd 실행기, 3D 계산기, GPU 연산으로 음향-형태-입자 양방향 그래프 구성. 유료/외부 앱 설치 필요 시 제한 명시.
2. 3D 측정→DSP 파라미터, DSP 특징→형태/입자 변화. 피드백 지연·단위·속도 변환을 명시. 실측 신호로 검증, 영상만 시연 금지.
3. 동일 작품을 UI와 AI가 편집, 안전한 실행 경계에서 적용, Undo/Redo/분기/저장·재열기·replay. opaque state 한계 명시.
4. RENAT AI가 규칙 변이와 개입 실험을 설계하고 Table 실행기가 관측, 추출된 규칙을 독립 모듈로 등록해 다른 작품에 재투입. 고정 대본 금지.
5. 비교: V1 실제 브리지 경로 대비 p50/p95/p99 지연, audio underrun/xrun, CPU/GPU 메모리, 프레임 시간, 신호/메시 정확도, 상태 복원, 기존 작품 편집 자유, AI 호출·비용. 합격 수치는 사전 기준 측정 후 독립 고정. 성능 향상을 사전 보장하지 않는다.

## 7. 완료의 기준
핵심 경로 독립 실행, 공통 상태와 편집 의미, 시간 정확도, 실제 원리 접근, 매체 간 재조합, AI 간 경험 재사용, 외부 장애 격리, V1 기능·품질 회귀 방지. 단순 UI 내장, 외부 앱 숨김, 어댑터 숫자 증가, Rust 전환만으로 PASS 금지. 기존 프로젝트와 원본 보존. 실제 최신 코드 감사·벤치마크·라이선스 확인은 아직 하지 않았다.

## 사용자 추가 결정
오픈소스 우선 융합, Max/TD 선택적 확장, 개인별 구조 진화 및 자체 AI 기반을 포함한다. 관련 상세는 OPEN_SOURCE_FUSION.md, PERSONAL_EVOLUTION.md, RENAT_AI_SUBSTRATE.md 참조. 개인별 변형과 공통 커널의 실행 계약을 분리하며, 모델 및 라이브러리 도입은 검증 후 결정한다.

## 2026-12-05 동적 융합
[LCE-01](LIVE_CREATIVE_EXTENSIBILITY.md)의 Module Protocol은 기존 typed IR/Capability ABI의 확장. 창작 중 관리되는 external worker도 공통 상태·시간·편집·관측과 정확한 한계를 제공하면 초기 통합으로 허용한다. 더 깊은 네이티브 최적화는 실제 요구·실측 병목에 따라 선택. 코어 재빌드 없이 프로젝트 모듈 추가, 안전 경계 전환·실패 rollback, 기존 재생 유지. LCE-001은 F1~F4에 걸쳐 검증한다.
