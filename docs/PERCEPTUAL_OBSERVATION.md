# 독립 시청각 관측·창작 피드백 — 2026-12-12

> **목표 중심 실행 원칙 (2026-12-12):** 이 문서의 기술 목록, 설계 후보, 세부 실험 및 순서는 참고용이다. 신규 연구의 실제 접근·순서·세부 구현·실험 선택은 현재 증거와 병목에 따라 실행자가 자율 결정한다. 더 우수한 공개 성과가 있으면 대체할 수 있다. 전부 설치·구현하거나 제안된 수치를 강제하지 않는다. 기존 확정 계약·P/G 게이트·잠금 평가·권리·안전·승인/예산은 유지한다. 목표 달성과 실측 증거를 우선한다.

## 결정
GPT-6.3 Astra가 보여준 네이티브 AV 이해, 필요한 구간 재관측, 장시간 실험·개선 및 공학적 추론의 능력을 RENAT 고유 기술로 흡수한다. Astra API/SDK/서비스/외부 모델 호출을 Table의 제품·런타임 의존성으로 넣지 않는다. AI 단절/오프라인에서도 핵심 실행·관측·편집·저장·복구가 가능해야 한다. 모델 지각·추론·학습은 RENAT AI 책임, Table은 정본·실행·정확한 관측·인과 개입·직접 편집 책임. 기존 World Graph & Revision, Typed Capability ABI, Execution Islands 유지. 별도 데이터 버스/런타임/에이전트 조직/정본 금지.

## 기술 조사와 구분
[공식 발표](https://openai.com/index/introducing-gpt-6-3-astra/), [영상 도구](https://developers.openai.com/api/docs/guides/tools-video-understanding), [모델 가이드](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.3-astra), [시스템 카드](https://deploymentsafety.openai.com/gpt-6-3-astra/model-safety-and-behavior): AV 직접 이해, 시간 구간 및 프레임률 선택·재관측, 장시간 도구 실행은 공개 기능. 내부 신경망/학습/지속 상태 구현은 비공개. 아래는 대응 가능한 공개 기술이지 Astra 내부 구현으로 단정하지 않는다.
- [ICML OmniAgent](https://proceedings.mlr.press/v306/xing26g.html) / [코드](https://github.com/HarryHsing/OmniAgent): 필요한 감각 정보를 점진 탐색, 관측과 추론의 반복; 저자 LVBench 결과는 Table/Astra 실측이 아님.
- [Audio-Guided OmniAgent](https://github.com/KD-TAO/OmniAgent): 소리 기반 영상 검색·전문 도구 조율. 외부 API 의존을 가져오지 않는다.
- [SONIC-O1](https://vectorinstitute.github.io/sonic-o1-agent/architecture/): 구간 캐시·증거 재사용·검증. 다중 에이전트/서버를 그대로 설치하지 않는다.
- [WeMM-Video](https://github.com/Tencent/WeMM-Video), [Qwen3-Omni](https://github.com/QwenLM/Qwen3-Omni), [Nemotron Omni](https://github.com/NVIDIA-NeMo/Nemotron/tree/main/docs/nemotron/omni3): AI측 인코딩/학습/융합 후보. Table은 모델과 독립인 typed observation만 제공. MERT/MuQ/PE Audio Video, Qwen3.8-Omni-Flash 및 SleuthVLM은 AI측 상세 계획에서 권리·원문 재확인할 후보.
- 실제 관측 엔진 후보: [FFmpeg](https://ffmpeg.org/) / [libav](https://ffmpeg.org/documentation.html), [OpenCV](https://github.com/opencv/opencv), [librosa](https://github.com/librosa/librosa), [Essentia](https://github.com/MTG/essentia), 기존 DSP/렌더/physics backend. 기능·라이선스(빌드 구성 포함)·정밀도·복사/메모리·Windows/WSL/CUDA 호환을 감사 후 선별. 기존 커널 우선, 필요할 때 검증된 공개 구현 재사용. 전체 설치 지시 아님.
- 지속 실행은 기존 Experiment Record, Shadow/격리 분기, 체크포인트/취소/재개/재현의 확장. Sculta 계열 compact typed return/delta/handle/cache 및 선택적 컨텍스트와 연결. [AI측 기술 조사/계획](https://github.com/ronarkim-max/RENAT-AI/tree/docs/independent-perceptual-intelligence-2026-12-12). 권리/약관 준수, 비공개 자산 추출·외부 전송·무단 학습 금지.

## 공통 관측 계약 후보 (기존 ABI의 확장, 신규 버스 아님)
- Request: revision/asset handle/node/port, 공통 timebase(단위/clock), time range/ROI/fps 또는 sample range/rate/channel, feature type, quality/budget/cancel. 필요하면 metadata→저비용 preview→관심 구간 정밀 관측. 구간·프레임률·샘플레이트는 호출자의 요구 및 엔진 한계에 따라 실제값 반환.
- Response: 실제 timestamp/샘플 인덱스, asset hash/engine version/revision, requested vs actual sampling, channel/units, data handle 또는 compact typed result, 누락/오차/latency/cost/provenance. 실제 관측/시뮬레이션/예측 분리. 캐시 키에 revision/time/seed/engine/quality 포함, stale 결과 적용 거부. 원시 신호를 텍스트화 강제하지 말고 binary handle/버퍼 공유, 필요한 정밀 정보와 raw 접근 보존.
- 소리: 구간별 원시 PCM/스펙트럼/STFT/온셋/레벨·LUFS/클리핑/채널/오디오 타임라인 및 DSP graph/parameter/provenance. 수치 분석은 청각·미학 판단 대체 아님.
- 영상/3D/물리: timestamp/프레임, ROI/프록시/고해상도 재렌더, 카메라/셰이더/장면/노드 상태, 시뮬레이션 변수·센서 측정. 모든 매체를 단일 이미지로 축소하지 않음. 시청각 clock alignment, 실제 vs 요청 해상도/시간, 짧은 이벤트 누락·AV drift 측정.
- 물리 장치: 실제 센서/시뮬레이션 분리, 로컬 실시간 제어와 AI 상위 판단 분리, 승인·안전 한계·정지/격리 유지. AI 추론/디스크 I/O/외부 호출을 실시간 오디오 콜백에 넣지 않음.
- 관측→AI 제안→검증 diff→실험 사본 실행→전후 비교→사용자 승인/부분 채택→Undo/복구. pin/override/stale revision/원본 보호. 오프라인 실행 및 raw/직접 편집을 보존.

## 단계와 반증
P0: 현재 로컬 작업/원격 브랜치/PR #5 공통 계약/PR #3 상태, 기존 관측·렌더·ABI와 테스트를 감사. P0/P1 안정화를 우선한다. P1: 작품 A 독립 오디오+GPU 시각 공통 clock, 선택 관측·캐시·시청각 정렬의 작은 fixture만 필요할 때 추가; 기존 편집/undo/저장/재열기와 비동기 preview 검증. P2: LCE/ACS 실제 작품 A 복제본에서 AI가 선택한 관측과 원인 추적/수정/재실행 연결. P3: AQB 블라인드 인간 평가, 기술 문제와 미학 구분, 장시간 관측·재현·비용 평가. P4/P5: 작품 B 3D/물리/광학 및 센서/장치/새 매체에 동일 계약 재사용. 기존 P/G/VEP 및 잠금 시험 불변. 동시 추론이 실시간 기준 위반하면 시간 분리.
대조: uniform vs adaptive preview/관측, text-only vs 구조+raw handle, 단일 실행 vs 반복 수정, 전체 품질/조건부 품질 및 기술/인간 평가 분리. 같은 작품·예산에서 누락/오차/프레임·AV drift/xrun/VRAM/RAM/복사·디스크/시간/실패/복구·직접 편집 측정. 실제 엔진 미실측을 명세로 대체하지 말 것. 불필요한 새 엔진/설치/비용/학습 금지. 기존 승인 범위 내 최소 통합만. 독립 작동·원본 보존·rollback·상호 ABI fixture 및 실제 출력 개선 증거가 완료 기준. 이 문서는 변경 제안이며 구현·실측 완료가 아니다.
