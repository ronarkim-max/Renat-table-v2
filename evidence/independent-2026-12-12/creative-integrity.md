# 편집 의도와 관측 신뢰성 · 독립 재현 2

2026-12-12. `main@1d1a909`의 [작업 원칙](https://github.com/ronarkim-max/Renat-table-v2/blob/1d1a909/AGENTS.md)·[현재 과제](https://github.com/ronarkim-max/Renat-table-v2/blob/1d1a909/NEXT.md)·[기술 포트폴리오](https://github.com/ronarkim-max/Renat-table-v2/blob/1d1a909/docs/TECHNOLOGY_PORTFOLIO.md)를 GitHub와 대조했다. 개발 구현은 `claude/v2-p0-03`의 `077b3a8`, 이후 `6704f27`까지 감사 브랜치에서 결합했다. 다음 반례와 합성 자료는 개발용이며, 실제 사용자 파일이 손상됐다는 보고가 아니다.

## 소리를 보는 도구에서 무음이 가장 밝았다

`26c14d2`의 새 구간 관측에 48 kHz 1초짜리 신호를 넣고 가운데 0.5초만 요청했다. 선택한 24,000개 샘플은 처음 두 조건 모두 정확히 0이다. 다음 PNG는 화면 효과를 덧붙이지 않은 호스트 출력이다.

| 조건 | 수정 전 | `f2bb400` 이후 |
|---|---|---|
| 완전 무음 | ![모든 주파수가 최대 밝기로 보임](old-blank.png) | ![표시 바닥과 격자만 남음](fixed-blank.png) |
| 구간 **밖**에만 2.4 kHz | ![양 끝의 허위 주파수](old-outside.png) | [완전 무음과 바이트 동일](fixed-blank.png) |
| 구간 안에도 2.4 kHz | 주파수 띠 확인 | ![실제 신호가 있는 대조 조건](fixed-inside.png) |

원인은 바닥값과 정규화 최댓값이 같을 때 전체가 포화되고 FFT 창이 구간 밖의 샘플을 읽는 두 가지였다. 이제 해당 구간만 잘라 0으로 패딩한다. [Audacity의 스펙트로그램 표시 이득과 범위](https://manual.audacityteam.org/man/spectrogram_settings.html)를 참고해 기존 FFT와 PNG 실행 경로를 유지하고 피크 정현파 기준 −80~0 dBFS와 선택적 `gain_db`를 사용했다. 단일 빈에 맞는 정현파 0, −20, −80 dBFS를 두 샘플레이트에서 확인했다. 절단된 정현파의 양 끝에서 퍼지는 에너지는 짧은 분석 창의 한계다. 표시용 이득은 WAV를 바꾸지 않는다.

역순·끝 너머 시작·빈 구간·상한 초과·비수치·음수 6개가 모두 200이었다. 숫자가 아닌 시작값은 축 정보가 null이고 샘플이 없는 44바이트 WAV였다. 수정 후 6개 모두 409다. 0.25~0.250001초는 0.25에 실제 한 샘플이 있어 48바이트로 유지한다. [시작, 끝) 안에 든 샘플과 축 정보를 일치시키고 잘못된 시계 재계산을 없앴다. 관측·음량의 요청 시점 revision/hash를 헤더에 붙였다.

## 전문 편집의 최소 조건

| 수정 | 재현된 실패 | 확인한 결과 |
|---|---|---|
| `01edf41` | 빈 편집창을 적용하면 보호 음원까지 사라짐. 330 Hz 악보를 연 뒤 220 Hz로 되돌리고 다른 매개변수만 고치면 오래된 330 Hz도 복귀. 잘못된 미리보기에도 200과 probe 결과 반환 | 빈 교체와 보호 변경 확인, 읽은 버전에 고정한 초안, 충돌 시 편집문 유지. 무효 미리보기는 비교 자료를 반환하지 않음 |
| `f347ca3` | 9,200 Hz와 위상 0.69를 한 주기 안에 움직이면 주파수가 220에 남음. 다른 편집의 333을 자동 재시도가 12,200으로 덮음. 400에서 즉시 Undo하면 저장값 220, 재생 포트 400 | 버전과 매개변수별 합치기, 충돌 재시도 제거, 재생 포트도 220으로 복원. Chrome 3개 시나리오를 실제 열린 페이지에서 실행. 포트는 시험 대역이며 스피커 출력은 미측정 |
| `a5f9314`·`2475fd0` | 이미 읽은 녹음이 깨진 뒤에도 probe·감도·후보 비교·음량에 성공. 실패한 채널이 있는 작업을 정상 내보내거나 건강한 채널도 들어볼 수 없었음 | 측정한 의존성만 다시 검사. 경고를 동반한 초안 청취는 유지. 누락된 채널이 있는 납품 WAV와 음량 평가는 거부 |
| `2ca38fc`·`252b6df` | 감사용 렌더러가 기존 조명 필드를 거절. 원통·나선과 높이 부호 4조합에서 측면 법선이 각각 0/944개만 바깥을 향함. 한 원통은 양의 팽창에 2,331 → 1,565픽셀로 축소 | 기존 필드 평가를 사용해 변형 후의 표면을 조명. 신규 `sweep_tube@0.1.1`의 면 방향 교정, 3,776개 법선 및 팽창 방향 확인. 이전 커널 `0.1.0`은 작품에 고정된 버전으로 보존 |

[Live의 자동화 편집과 복귀](https://www.ableton.com/en/live-manual/12/automation-and-editing-envelopes/)처럼 사람이 만든 제어와 재생 상태의 일관성을 업무 기준에 포함한다. 아직 대규모 다중 트랙 편집이나 하드웨어 출력까지 상대 성능을 입증하지 않았다.

## 불필요한 계산과 측정 한계

- [Sculta의 목표별 생산자 선택](https://github.com/wrong-nebula/sculta/blob/main/examples/goal-planner/README.md)을 검토했다. 범용 계획기 추가 없이 기존 의존성 경로 뒤에서 PNG와 WAV를 각각 요청할 때만 생성한다. 라이브 상태 갱신은 생략하지 않는다. 원래는 0.5초 WAV만 읽어도 800열 스펙트로그램과 그림을 만들었다.
- 동일한 440 Hz, 48 kHz 단일 신호를 0.25~0.75초에서 2회 예열 후 7회 읽은 `Session.sense(...).wav` 로컬 중앙값이 126.427 → 0.555 ms였다. 호스트 함수 단위 측정이다. 네트워크, 실시간 버퍼, 사용자 체감 전체의 수치로 확대하지 않는다.
- PNG 단독 비교는 CPU 경합이 심한 별도 시행에서 같은 신호와 두 구현을 번갈아 14회씩 실행했다. 중앙값 349.76 → 407.49 ms, 구버전 158~946 ms, 수정판 147~904 ms. 이 실험에서는 PNG 속도 개선을 확인하지 못했다. 등록된 평가 기준으로 쓰지 않는다.
- `a9deea7`·`80cc3a9`의 `render-study`와 `replay-study`는 기존 Act, 편집 기록, 배치 렌더, 오디오 내보내기, CPU 참조 래스터라이저를 조합한다. 이전 버전으로 만든 편집 가능한 4개 작업을 새 호스트의 임시 복사본에서 다시 열어 768² RGB 총 1,440프레임 및 16비트 WAV 해시와 Undo/Redo를 대조했다. 해시 일치는 재현성에만 해당한다. 원본 파일의 서명·저작·예술성을 보증하지 않는다.
- `2475fd0` 시점 Node 299 통과·2 건너뜀, Rust 47 통과·4 무시, WSL2 계약 4개·다이제스트 7개 일치, Python 계약 8 통과·1 건너뜀. **구간 관측 변경 후** 별도 타입 검사 및 구간·probe·충돌/피드백 시험 13개 통과. 시점이 다른 실행의 통과 수를 합치지 않았다.

## 재현

기존 빌드와 검증된 로컬 의존성이 있는 감사 브랜치에서 실행한다. 브라우저 시험은 Playwright 및 `TABLE_CHROME`이 필요하다. 재생 스크립트의 입력은 신뢰한 로컬 합성 작품으로 한정하고 새 디렉터리를 사용한다.

```sh
node --test --test-concurrency=1 test/observation-integrity.test.ts test/partial-output.test.ts test/probe.test.ts test/sense-interval.test.ts test/collisions.test.ts test/lighting.test.ts test/sweep-winding.test.ts test/render-study.test.ts
node scripts/verify-edit-integrity.mjs
node scripts/render-study.ts new-dir score.act edit.act eye 768 768
node scripts/replay-study.ts new-dir
```

모든 그림이 밝거나 복잡하거나 음악과 정확히 일치해야 한다는 전제는 없다. 관측값으로 기술적 의도를 검증하고, 감각적 완성도와 새로운 표현 규칙의 가치는 각각 별도 작품 비교에서 다뤄야 한다.

## 공통 관측기 통합과 마지막 확인

두 개의 래스터 준비 코드가 서로 다르게 동작했다. 감사용 `render-study`는 시변 `field_mesh`의 최초 위치를 끝까지 사용했고, PC 비교용 `referenceView`는 고정 sweep 외의 메시를 거절했다. 시간에 따라 형상이 바뀌는 기능은 이미 엔진에 있었다. 별도 메시 추출기나 물리 엔진을 만드는 대신 `codex/pc-lab-1212`의 [참조 관측기](https://github.com/ronarkim-max/Renat-table-v2/commit/cf56903)·[래스터 할당 절감](https://github.com/ronarkim-max/Renat-table-v2/commit/e49c52a)·[피크 보간 표 재사용](https://github.com/ronarkim-max/Renat-table-v2/commit/621ef3f)을 출처를 보존해 옮겼다. [299cbb6](https://github.com/ronarkim-max/Renat-table-v2/commit/299cbb6)에서 호스트의 기존 `fieldMeshAt`, 시계, 버전 확인, 스테레오 출력, 동일한 필드와 래스터를 공유한다. 시변 지원 전의 모듈 버전은 정지 상태를 유지한다. 사용자가 만든 물리 운동을 시간 0으로 대체하지 않도록 스텝 재생이 필요한 뷰는 현재도 명시적으로 거절한다.

[재현 악보](timed.act)와 [실패를 먼저 확인한 테스트](../../test/reference-dynamics.test.ts)를 참조한다. 0.5초, 24 fps, 144×144에서 첫 프레임은 꼭짓점 1,198개·삼각형 2,392개다. 0.25초에 각각 544개·1,080개다. 수정 전에는 프레임 12장이 모두 동일했고, 수정 후에는 12장이 서로 달랐다. 같은 작품 버전과 악보 원문, WAV를 확인했다. 같은 화면에 카메라만 바꾼 실험이 아니다.

| 0초 | 0.25초 | 11/24초 |
|---|---|---|
| ![두 구체](timed-1.png) | ![작아진 오른쪽 형상](timed-2.png) | ![다시 커지는 형상](timed-3.png) |

- 전체 RGB의 SHA-256은 수정 전 `4d04c92475a72bc5105797c81a73eff229f5c3128241c17bafd6ea67919f80e1`, 수정 후 `55cb316674e8e18b347407f871b79b86488353171d8a1ba68109798eb1134149`였다. WAV는 둘 다 `27476d53741cfd22863c5da81a121c0636795b4ad5ad1c9f417e6e064f56a940`였다.
- 새 관측을 열 때 캐시된 이전 녹음이 실제로 손상돼도 정상 반환되던 반례도 고쳤다. 이제 새 관측을 획득할 때 소스 파일을 검사한다. 정상일 때 이미 획득한 스냅샷을 과거 기록으로 쓰는 것은 허용한다.
- 최종 타입 검사와 아래 21개 시험이 통과했다. 새 시변 작품의 디스크 재생, 중간 편집에 따른 무효화, 누락 녹음 복구를 포함한다. 앞서 4개 고해상도 작품의 전량 재생은 공통 관측기 통합 전 결과다. 통합 후 계획한 10개 고해상도 일괄 재생은 공유 PC 가용 메모리 부족으로 시작하지 않았다. 전 제품 회귀, 물리적인 GPU·스피커, 장기 무대 재생 결과로 해석하지 않는다.

```sh
node --test --test-concurrency=1 test/reference-view.test.ts test/reference-dynamics.test.ts test/render-study.test.ts test/observation-integrity.test.ts test/lighting.test.ts test/sweep-winding.test.ts test/true-peak.test.ts test/meshref.test.ts
node scripts/render-study.ts new-timed evidence/independent-2026-12-12/timed.act - eye 144 144
node scripts/replay-study.ts new-timed
```

### 표현력의 남은 한계

장면 변화의 소실은 관측 결함이었고, 버전별 형상과 각도, 표면 색, 법선 방향에 따른 조명은 기존 엔진에서 조절할 수 있다. 반면 `meshref.ts`와 `gpu.ts`에서 확인한 표면 셰이딩은 색에 일정한 바탕빛과 법선·광원 내적의 절댓값을 반영한다. 이 경로에 시선에 따른 재질 반사·거칠기·투과·투영 그림자가 기본 제공되지는 않는다. [Khronos glTF Sample Renderer](https://github.com/KhronosGroup/glTF-Sample-Renderer)와 [Three.js r180 물리 재질 코드](https://github.com/mrdoob/three.js/blob/r180/src/renderers/shaders/ShaderChunk/lights_physical_pars_fragment.glsl.js), [Filament](https://github.com/google/filament/blob/main/shaders/src/surface_brdf.fs)는 소스 비교까지만 진행했다. 새 런타임·셰이더·외부 모델의 도입 또는 전문 렌더러 대비 우위를 주장하지 않는다.

[UVA의 Our Time](https://www.uva.co.uk/features/our-time)과 [이케다 료지의 test pattern](https://www.ryojiikeda.com/project/testpattern/)은 작가 측 사진·설명만 참조했다. 전자는 여러 진자의 시간 관계와 공간 속 빛, 후자는 제한된 색을 활용하는 공간적 대비가 비교 기준이다. 두 작품을 현장에서 감상하거나 동등한 규모에서 대조하지 않았다. 이 시험에서 두 형상이 다르게 움직인다는 사실은 공간적 구성, 시간적 긴장, 전문 완성도, 변혁적 독창성을 판정해 주지 않는다.
