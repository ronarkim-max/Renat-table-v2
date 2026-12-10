# HANDOFF — Renat Table V2 구현

갱신 2026-12-09. 구현 에이전트 인수인계용 요약이다. 상세는 링크된 문서에만 있다(복제하지 않음). 사용자의 최신 지시와 main의 [AGENTS](AGENTS.md)·[NEXT](NEXT.md)가 우선한다.

## 어디서 시작하나
- 작업 브랜치: **`claude/v2-p0-03`** = `claude/v2-handoff-2026-12-09`(d38264b) + 계약 재합류·PC 실측·충돌 대기 후보. 여기서 이어서 작업하거나 새 브랜치를 딴다. 이전 브랜치 `claude/v2-core-vertical-01`(f730760)·`claude/v2-runtime-02`(6b8719e)·`claude/v2-handoff-2026-12-09`는 기록으로 보존.
- main은 설계 정본이며 구현이 병합되지 않았다. 구현의 main 병합은 사용자 승인 사항.
- 상태 판정: [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md)(증거 등급 실기/실행/시험/코드만/미구현). 결정: [docs/DECISIONS.md](docs/DECISIONS.md) V2-IMPL-01~05(구현 결정)와 2026-12-06 최종 검토(설계 결정). 우선순위: [docs/ROADMAP.md](docs/ROADMAP.md) P0~P5.
- 검증: `npm install && npm run check` (2026-12-09 `claude/v2-p0-03`: Node 시험 102/102 + Python 계약 시험 통과(1 생략: 공식 숫자 파일 미지정), 공동 호환 시험 통과, Linux).

## 한눈에 보는 상태
| 구분 | 내용 |
|---|---|
| 검증 완료 (시험·실행) | 작품 문서·typed 명령·저장/Undo/재열기, 상태 고정/복원, 장애 격리, 실행 중 모듈 추가(제안→격리 검증→사람 승인→적용, 제안 영속화), 사람/에이전트 주체 분리, 공유 계약 `01-draft.2` 교차 런타임(Linux), RFC 8785 벡터, 공통 시간축·지연 간선 피드백·자체 DSP, 실시간 = 배치(Node·실제 Chrome AudioWorklet). **Override & Pin**: 파라미터 보호, 노드 고정(Structural), 비율/차이(Relative), 고정 매핑(Functional `map-linear/1`), 시간 구간(Regional), 관계 고정(Constraint), 충돌 대기 후보(전체/부분 채택·의존성 제안·반복 억제·대상 소실 표시). **편집 계층**: 선택적 되돌리기, 버전 저장·비교·부분 되가져오기, 편집 시연 → 재사용 도구, 재생 중 구조 편집(상태 이어받기, 경계 예약 반영). **작품 A 경로**: `mesh_view` + 실시간 탭(오디오 → GPU), 들리는 순간에 맞춘 A/V 동기. 네이티브 커널 버전 보관(oscillator@0.1.0 → 0.1.1 → 0.1.2, steps@0.1.0, slew@0.1.0). 사람 편집 루프는 실제 Chrome에서 16/16. **2026-12-09~10 추가**: 창작 시험 1~5가 고른 primitive `steps`·`mix`·`chance`. 실시간 = 배치 전수 점검(primitive 15종, 322경우, 다시 읽기 이어짐 포함). 실시간 `to_audio` 100 Hz 가정 결함 수정. 재생 중 반영 시점: 즉시·경계·게이트 에지(템포 따름)·위치·보류 후 반영(`LiveGraph`, Node 시험 + 실제 Chrome). 작품 간 라이브러리: 조각(Closure, 네이티브가 아닌 모듈은 사람 승인 + 재검증으로 운반)과 공유 도구. WAV 내보내기와 붙잡은 순간(Capture). 자동 배치. 실시간 계획용 부분 렌더(LCE 모듈 편집 0.29 s → 34~46 ms). 되먹임 고리를 화면에서 손으로 만들기(지연 연결 제안·연결 검사기·뒤로 가는 선 경로, 실제 Chrome 6/6). 오디오 스레드의 스피커 보호(NaN·잘림·폭주 시 무음, 작품 불변, 시험 3 + 실제 Chrome 5/5). 짧은 되먹임 고리만 잘게 돌리기(결함 수정: 1표본 고리가 그래프 전체를 표본 단위로 돌렸다, 6.60 % → 1.38 %, `test/rt-cluster.test.ts`). 창작 시험 6(뜯는 현). 한 노드만 듣기(작품 불변, 실제 Chrome 9/9). 창작 시험 7(타격마다 색)·8(되먹임 FM)·9(사이드체인, `slew` 0.1.1 `fall_s`)·10(빌드업과 드롭: 시간에 따른 연출). `oscillator` 0.1.2 위상 변조 입력(0.1.1 보관, 잇지 않으면 비트 동일), 검사기에서 새 모듈 버전으로 올리기, 소리 켠 채 위치로 건너뛰기·구간 반복(처음부터 재생한 소리와 정확히 같음), 저장한 버전을 같은 위치에서 바꿔 듣기(A/B), 출력 크기 표시, 신호 줄 확대, 되먹임 고리 음높이 재기(조율 도우미), 충돌 대기 후보를 들어 보고 결정, 소리 전환의 딸깍 방지 페이드, 반복 시작점까지 앞으로 돌리기의 시간 조절(결함 수정: 반복 켤 때 언더런 14번 → 0), 건너뛰기·반복 시작을 오디오 스레드 밖에서 계산(그래프 상태 내보내기·들이기, 64보이스도 1초 안), **값 탐색(ACS S1 최소 경로: 후보 렌더·특징 비교·후보 듣기·선택 채택·기록 재현, 영향 보기)**, **센서 녹음(`take`, 마이크·카메라(밝기·움직임), 작품은 해시만, V2-IMPL-10, 실제 Chrome 가짜 장치 14/14)**, **위상이 바뀌는 형상(`field_mesh`, 거리 식 → 메시, V2-IMPL-12)**, **작품의 흐름 개요(시간 구간이 있는 값 전부를 한 시간 축에, 누르면 그 곡선)**, **움직임의 충돌(`mesh_view` 0.1.6 `solid`: 거리 식 고체, 되튕김, GPU = CPU)**, **3D 공간 소리(`place`, 소리가 떠난 시점으로 도착·크기·방향, 도플러가 물리와 같음, 시험 14 지나가는 소리, V2-IMPL-11)** |
| 실기 (2026-12-09, 사용자 PC) | Windows+WSL2 격리 16/16, 제품 경로 smoke, WebGPU compute·1M 삼각형 렌더, 제품 worklet 실제 장치 재생, 언더런(억제 해제 후 10초 구간 8개 중 1회 10 ms), 오디오+GPU 동시 부하, DSP 처리량, VRAM, 라이브 뷰 A/V 동기 0 ms(출력 타임스탬프 기준) — run1~run8(run7 = 2026-12-10 코드, 회귀 없음; run8 = 건너뛰기·구간 반복 언더런 0, run9 = 재생 중 편집 20번(즉시·경계·보류 후 반영) 언더런 0, run10 = 오디오 스레드 밖 건너뛰기 16보이스 0.25 s·64보이스 0.98 s, run11 = 체크포인트로 64보이스 0.43 s, 모든 단계 언더런 0, run12 = GPU 메시 픽셀이 CPU 기준과 같음(차이 최대 1/255), run14 = 식 언어(형상·색·빛·움직임)도 실제 GPU에서 CPU 기준과 같음, 언더런 10 ms 2회), [evidence/pc-2026-12-09](evidence/pc-2026-12-09/README.md) |
| 치명 결함 수정 (2026-12-10) | 기록 파일 마지막 줄의 줄바꿈만 빠진 뒤 다음 기록이 이어 붙으면, 다시 열 때 커밋 두 개가 사라졌다. 읽기·쓰기 양쪽에서 고쳤고, 바이트 위치별 절단 시험을 추가했다(`test/torn-logs.test.ts`)  그리고 **R1 위반 1건**: 에이전트가 고정 노드의 이웃을 지우면 그 연결도 지워져 고정 노드가 사람 승인 없이 재연결됐다. 저장소 무작위 시험의 seed를 4 → 40으로 늘려 찾았다. 둘째, 사람이 Undo한 AI 단계를 AI가 다시 Redo할 수 있었다(반대도). 이제 사람이 옮긴 단계는 사람만 옮긴다. 셋째, 에이전트가 노드를 지우면 사람이 건 override·시간 구간이 함께 사라졌다. 셋 다 수정·회귀 시험(`test/pending.test.ts`, `test/store-fuzz.test.ts`) |
| 측정 못 함 | 들리는 재생 품질, 마이크·포토다이오드 기준 실제 A/V 차이, GPU 사용률 해석, 작업 공간 UI 조작의 PC 실측(PC에 브라우저 자동화 도구를 들이지 않음), 로컬 추론 동시 부하(R2: 일반 로컬 모델 대리 측정은 사용자 승인 대기, RENAT AI 모델은 미준비), 오늘 코드의 독립 검토 |
| 미구현 | 함수 종류 확장(곡선·식), 공간·주파수 구간, 변환 노드·파이썬 모듈의 시간 구간, 셋 이상 관계식, 파라미터 자동 migration, frame/event 도메인(사건은 신호로 결정, V2-IMPL-05), 메시 형상·색·움직임(쉬는 자리·이웃 항 포함)은 식으로 첫 경로가 있다(V2-IMPL-08, 남은 것: 정점 수·위상 변화, 충돌), 여러 갈래 동시 편집 |

## 다음 작업 (2026-12-10 갱신)
**0. Rust 전환 (사용자 지시 2026-12-10, [V2-IMPL-06](docs/DECISIONS.md))**. 1단계 실시간 DSP 코어(`rust/renat-dsp`)는 TS와 동등함을 확인했다(555경우, `npm run check:rust`). 2단계 LiveGraph·스피커 보호도 옮겼고, 호스트의 WAV·붙잡은 순간은 Rust 엔진 프로세스가 만든다(`RENAT_RUST=0`이면 TS). 건너뛰기 계산도 호스트 Rust로 옮겼다(체크포인트 포함, 이득은 1.2~1.3배: 결정성을 위한 `libm` 비용). 다음 순서: PC 네이티브 재생(cpal) → 브라우저 오디오 스레드(WASM, 타깃 다운로드가 막혀 대기) → store/document(JCS·해시·명령 적용 `applyOps`는 `rust/renat-core`로 옮겨 TS와 같음을 확인(18,000경우). `validate`·저장소(기록 파일·Undo/Redo·대기 후보·버전·복구)도 같음, 서로의 파일을 연다. 선택적 되돌리기·버전 되가져오기도 같음. 호스트는 `RENAT_STORE=rust`로 Rust 저장소를 쓸 수 있다(동기 다리 `rust-sync.ts`, 전체 시험 통과). 기본값은 아직 TS(IPC로 내용을 받는 비용, 노드 400개 커밋 2.96 → 5.02 ms). 다음: 호스트 API 자체를 Rust로(그러면 왕복이 없어짐)) → 호스트 API. 각 단계는 동등성·회귀·성능·복구 시험 뒤에 TS 경로를 대신한다. 음향만이 아니라 시각·형상·이벤트 쪽 작품 시험도 함께 한다.
2026-12-09~10 `claude/v2-p0-03`에서 P0 Table 쪽, P1 기본 루프, V1 이관 목록 전부, P2 창작 시험 1~5를 마쳤다(근거는 [IMPLEMENTATION_STATUS](docs/IMPLEMENTATION_STATUS.md), 시험은 [P2_TRIAL](docs/P2_TRIAL_2026-12-09.md), 결정은 [DECISIONS](docs/DECISIONS.md) V2-IMPL-03~05).
1. **독립 검토 (가장 먼저, 사용자 승인 대기)**. 우선 범위:
   - store: 충돌 대기, 되돌리기, 버전, 관계, 구간, 기록 파일 줄바꿈 복구, 손상 작품 `--recover`.
   - 실시간: `rtgraph`(adopt, **상태 내보내기·들이기 `exportState`·`importState`**, 에지 감시, 반복 끝 자르기, **고리 묶음 스케줄 `planSchedule`·`stepCluster`·`readRing`**), `rtswap`(LiveGraph: 즉시·경계·에지·위치·보류, **건너뛰기 `seek`, 구간 반복 `setLoop`, 모니터**), worklet(**스피커 보호 `outguard`, 앞으로 돌리기 예산 `FfPacer`**), 화면의 `seek-worker`(늦게 온 결과 버리기, 계획이 바뀌면 다시 계산).
   - 배치 엔진의 동기 고리 경로(`runLoop` 직접 경로), 커널 버전 올림(oscillator 0.1.2, slew 0.1.1).
   - 작품 간 라이브러리: `fragments.ts`(운반 모듈 admit), 도구 공유.
   - 부분 렌더(`realtimeBatchNodes`).
   - 독립 검토 없이 검토 완료라고 쓰지 않는다. 완료 기준: 발견 결함의 회귀 시험과 수정.
2. **R2 로컬 추론 동시 부하 (사용자 승인 대기)**. 이미 설치된 일반 로컬 모델(Ollama)로 라이브 뷰 + 오디오와 동시에 생성한다. "RENAT AI 모델이 아닌 대리 부하"로 기록한다.
3. **RENAT AI 쪽 계약 정렬 (RENAT AI 담당)**. Table 쪽 버전 목록은 `src/core/versions.ts`, 계약 파일 해시는 `contracts/lce-01/SHA256SUMS`(`npm run versions`)이다. RENAT AI의 `UPSTREAM.json`과 이 목록을 비교하면 어긋난 파일이 드러난다. 계약 사본 갱신, 409 `conflict-pending` 처리. 그리고 공유 도구 `lce_conformance.py score`가 잘못된 단계 번호의 fixture에서 IndexError로 죽는 것(시험 5). `UPSTREAM.json` 해시로 묶여 있어 양쪽이 함께 고친다.
4. **P2 남은 것**:
   - 시각 폭: 형상 식(`mesh_view` `shape`, Rust 컴파일 → GPU, [V2-IMPL-08](docs/DECISIONS.md))이 들어왔다. GPU 픽셀 = CPU 평가 픽셀은 컨테이너에서 확인(덮임 차이 3~12픽셀). 시험 11(숨 쉬는 조각): 형상이 킥을 따름(상관 0.99987), 보호된 형상에 AI 변경은 대기 후보, 틀린 식은 AI·도구 명령에서 호스트가 거절. 색 식(`mesh_view` 0.1.2 `colour`)도 들어왔다(GPU = CPU). 움직임 식(`mesh_view` 0.1.3 `motion`, 힘의 장으로 정점을 GPU에서 움직임, GPU = CPU)도 들어왔다. 시험 12(터졌다가 모이는 형상)에서 쉬는 자리 `r`이 필요해 더했다. 변형된 표면의 법선도 GPU에서 다시 계산한다. 검사기에 식 편집 칸(쓰는 동안 확인, 틀린 곳 표시)이 있다. 이웃 항 `l`로 표면이 함께 움직인다(걸음당 GPU 한 번 계산). 뷰 제어값도 시간 구간을 받는다(`mesh_view` 0.1.4, 시험 13: 기승전결이 명령 1개). 빛도 식이다(`mesh_view` 0.1.5 `light`). 공간: `pan`(좌우·거리, TS = Rust). 남은 매체: 센서 입력(마이크·MIDI·카메라), 3차원 공간음. 다음: 충돌·자기 교차, PC GPU에서 움직임 실측(Rust 빌드 승인 대기).
   - **2026-12-10 오후 추가**: 센서(마이크 녹음·카메라 밝기/움직임 → `take`, 작품은 해시만, V2-IMPL-10), 3D 공간 소리(`place`, 소리가 떠난 시점 기준, 도플러가 물리와 같음, 시험 14, V2-IMPL-11), 움직임의 충돌(`mesh_view` 0.1.6 `solid`), 작품의 흐름 개요(시간 구간이 있는 값 전부를 한 시간 축에), Rust 저장소 커밋 5.42 → 3.50 ms(TS 3.30). 화면의 물리가 소리로(`mesh_view` 0.1.7 `hits`·`impact`, 배치가 같은 걸음을 Rust CPU로). 남은 것과 다음 후보: (a) 시험 15(떨어지는 북)의 떨림은 `mesh_view` 0.1.8에서 고쳤다(표면 속도, 쉬는 속도, 걸음 사이 신호 선형). 마찰은 0.1.9. 남은 것: 점끼리의 충돌, 사람이 보고 듣기. (b) 오디오 속도 노드의 시간 구간 램프는 제어 표본마다 계단이다(시험 14: `to_audio`나 `glide_s`로 우회). 커널이 값 사이를 표본마다 잇는 방식은 커널 계약이 바뀌므로 신중히. (c) 공간: 방의 첫 반사는 `place` 0.1.1에 들어갔다. 머리 모델(그늘·머리 둘레 시간)은 0.1.2. 확산 잔향(Sabine 시간)은 0.1.3. 남은 것: 앞뒤·높이(귓바퀴), 사람이 헤드폰으로 듣기. (d) 센서: MIDI, 녹음 자르기, PC 실제 장치. (e) 점끼리의 충돌·마찰.
   - 인간 파일럿 E3/R3(ACS-001·AQB)은 사람이 필요하다.
   - ACS: S1 최소 수직 경로(값 탐색: 후보 렌더·특징·듣기·채택·기록 재현)와 S2 일부(영향 보기 = 민감도, 두 값 격자 = 상호작용)가 있다. 남은 것: 여러 값을 묶는 의미 축(문서 형식과 함께 바꿀 일이라 실제 작품에서 필요가 보일 때), 구조 분기 비교(버전 비교가 일부 대신함), 시각 매체의 지각적 특징(지금은 정점·크기·넓이 같은 기하 수치만).
   - 시간에 따른 연출(자동화): 시험 10 뒤 시간 구간에 **램프**를 더했다([V2-IMPL-07](docs/DECISIONS.md)). 같은 곡이 노드 20 → 15개가 됐고, 꺾임 3개 곡선은 노드 11개 → 명령 1개, 오차는 0이 됐다. 화면에서 끌어 편집하는 곡선(검사기)도 들어왔다. 램프 모양(exp·smooth)도 들어왔다. 남은 것: 신호 줄(시간선) 위에서 바로 편집, 여러 점 곡선을 한 번에 그리기.
   - 소리 품질은 아무도 듣지 않았다. 사용자 청취가 필요하다.
   - "보류된 변경 반영": 같은 worklet 메시지(`hold`·`fire`)는 PC 장치에서 언더런 없이 돈다(run9). 화면 버튼을 PC에서 누르는 확인은 남았다(PC에 브라우저 자동화를 들이지 않음).
   - 건너뛰기 도착: 오디오 스레드 밖 계산 + 5초마다 체크포인트 + 긴 곡은 배경에서 끝까지 채움(run11: 16보이스 0.17 s, 64보이스 0.43 s, 배경 채우기 중 언더런 0). 남은 것: 채우기가 닿기 전 긴 무거운 곡의 먼 곳으로 처음 건너뛰면 느리다(64보이스 120초 곡의 100초 20.6 s). 줄이려면 호스트(Node, 여러 코어)가 작품을 저장할 때 체크포인트를 미리 만들어 두는 방법이 있다. 실제 긴 작품에서 필요가 보이면 한다.
   - 실시간 용량(측정만, 바꾸지 않음): 일반 64보이스 부하(노드 384개)에서 처리 시간의 64 %가 `filter`(Biquad)다. 변조 입력이 있으면 표본마다 cos·sin·pow로 계수를 다시 계산하기 때문이다(같은 계산을 정리만 하면 9 %만 빨라진다). 계수를 몇 표본마다 갱신하면 크게 줄지만 소리가 바뀌므로 새 커널 버전(보관 후 0.1.1)이 필요하다. 256보이스(PC 138 %)가 실제 작품에 필요해지면 한다.
   - 시험 6(뜯는 현)의 남은 판단: 고리 안 필터 때문에 음이 낮다(880 Hz에서 반음). 조율 도우미로 정수 지연 한도 안에서는 맞출 수 있다(440 Hz: −45 → +3 cent). 그보다 정확한 조율이 필요하면 분수 연결 지연(공유 계약 변경, RENAT AI와 함께)과 조율 보정이 있는 현 primitive 중 무엇이 나은지 다른 작품 시험으로 정한다. 큰 그래프의 1표본 고리 비용(`scripts/rt-loop-bench.ts`)은 PC에서 다시 잰다.
4-1. **보호 범위에서 확인한 점 (2026-12-10, 직접 조사)**: 에이전트로 보호 값이 있는 노드에 명령 10종을 넣어 봤다. 삭제·모듈 교체·override·구간·보호 해제는 대기 후보가 된다. 씨앗(seed) 바꾸기, 붙잡은 상태 지우기(`clearState`), 이름, 출력 연결 끊기는 바로 적용된다. 지금 설계(보호는 값 단위 + 노드 고정)대로의 동작이다. 다만 사람이 붙잡아 둔 상태(Capture)는 보호할 방법이 노드 고정뿐이다. 그리고 에이전트의 seed 변경이 그 상태를 말없이 지운다. "붙잡은 상태도 보호 목록에 넣을 수 있게" 할지는 사용자 결정으로 남긴다.
5. **사용자 결정 사항**: 구현의 main 병합. 기본 라이브러리 위치(`~/.renat-table/library`) 확인.

## 실행 환경
- 창작 시험 전부가 도는지: `npm run trials`(2026-12-10: 11/11).
- 실제 브라우저 작업 공간 점검 전부: `npm run verify:ui`(Chrome·playwright 필요, 약 5분, 화면 점검 23개 + 제품 worklet = Node 표본 비교 1개; `verify-gpu-view-ui.py`는 소프트웨어 WebGPU로 작업 공간의 GPU 경로를 연다).
- 클라우드 컨테이너: Node 22.23, Python 3.13 + numpy/jsonschema/pytest, Chrome 158 + python playwright, GPU·오디오 장치 없음.
- PC 실측 실행: 스크립트를 `Documents\Codex\2026-12-05\referenced-chatgpt-conversation-this-is-an-2\outputs\claude-transfer\win\`에 두고 `wscript …\run-hidden.vbs gpu-bench.ps1`(인자는 파일 이름만). 결과 `gpu-bench-window.json`(+`.partial`), `gpu-bench-samples.csv`, `gpu-bench.log`. Chrome 159, NVIDIA 드라이버 610.88, nvidia-smi 있음.
- 사용자 PC: Windows 11, Node 24.22, git, WSL2 Ubuntu 26.04(사용자 `userronarkim`, Python 3.14). Table 전용 venv `~/.renat-table/py`(WSL, `scripts/setup-wsl-python.sh`로 생성; 지우면 원복). 시험용 클론 `%USERPROFILE%\Documents\Codex\renat-table-v2-wsltest`(버리는 클론, CRLF 차이만 있음). 원격 실행 방법: agent-desktop MCP로 `wscript scripts\windows\run-hidden.vbs <script.ps1>` → 결과 파일을 연결된 폴더에서 읽음([scripts/windows](scripts/windows/README.md)).
- 사용자 PC의 다른 에이전트 로컬 작업(건드리지 말 것): `Documents\Codex\2026-12-05\...-2\work\Renat-table-v2` `codex/v2-native-lce-slice` 51ecfa5(미푸시, 이 브랜치에 c222bfa로 내용 반영), `...\work\RENAT-AI` `codex/genesis-lce-native-slice` c140b1b(미푸시; Table의 대체된 `lce-preview` 대상이라 옮기지 않음).

## 다른 RENAT 프로젝트와의 의존
- **RENAT AI** (`ronarkim-max/RENAT-AI`): 브랜치 `claude/lce-01-draft2`(2fdf2f8) — 계약 사본(UPSTREAM 고정), `genesis/table_link.py`(에이전트 주체만), Table과의 종단 실행 기록. `genesis/lce-01`(7ecfbeb, 2026-12-09 21:07 다른 Genesis 에이전트가 실측 원본 보존 커밋 추가 — 진행 중일 수 있음) — L2 합성 루프·LCE-001 holdout 부분 실측(Windows 격리 부재로 PC GPU 경로 미사용 기록 → Table의 WSL2 격리를 재사용할 수 있음, 중복 구현 금지). 모델·학습·합성 지능은 RENAT AI 책임.
- RENAT AI 쪽 인수인계: `claude/handoff-2026-12-09`(01b0a2d, 다른 Genesis 세션)의 `HANDOFF.md` — 두 갈래(genesis/lce-01 vs claude/lce-01-draft2) 통합을 첫 작업으로 둔다. 이 문서의 1번 작업과 같은 일이므로 한쪽에서만 진행·조율한다. (그 문서가 적은 `claude/lce-01-draft2` 8782362 이후 2fdf2f8까지는 기록 추가만 있음.)
- **V1** (`ronarkim-max/creative-workstation`): 수정 금지. 단위 표만 ADAPT.
- 공개 이슈: Table #1(지능 계획, 대기), #2(렌더 엔진 백로그). 열린 PR: #3(UCE 개정), #5(LCE draft.1).

## 지켜야 할 경계
원본·V1·다른 에이전트 브랜치 보존, force push/reset 금지, main 병합·유료 자원·새 권한·외부 전송은 승인 필요. 사용자의 기존 Chrome 프로필·로그인 변경 금지. 실기/실행/시험/코드만/미측정을 구분해 기록. Obsidian은 선행 조건이 아니며 접근이 거부되면 GitHub 문서가 정본.
