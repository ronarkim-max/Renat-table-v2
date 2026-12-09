# Renat Table V1 감사와 V2 이관 매트릭스

2026-12-05 · V2-NATIVE-01 · 읽기 전용 감사. 아래 분류는 V2에서의 취급 방안이다. 코드 채택·배포는 수용시험과 권리 확인을 거친다.

## 기준점과 범위

- V1의 원격 브랜치 251개 중 213개는 통합 작업선 `claude/ui-r5`에 도달하며 38개는 별개다. 12월 2~4일의 RUE·D1–D9와 연계 기능 브랜치는 작업선에 도달한다. 별도의 ICP와 RUE 제안·검토 기록은 보존한다. RUE PoC 측정 도구는 `777e9528`로 통합됐다.
- `main`은 `3c590aef7262964491534cfc94cf50fa68d42e2d`(추적 파일 2,157개), 작업선은 `b522bb05`(3,058개)다. 작업선은 main 이후 754개 커밋, 1,225개 파일 차이. 인계 문서, first-parent 기록과 실제 코드로 대조했다. [main](https://github.com/ronarkim-max/creative-workstation/tree/3c590aef7262964491534cfc94cf50fa68d42e2d) · [작업선 기준](https://github.com/ronarkim-max/creative-workstation/tree/b522bb05) · [인계](https://github.com/ronarkim-max/creative-workstation/blob/b522bb05/docs/working/HANDOFF_20261203.md)
- 별도 감사 CSV에는 모든 원격 브랜치와 두 기준점의 전체 추적 경로·blob ID를 실었다. 파일 단위 분류는 경로·역할 기반이고 아래 표는 소스·의존성·증거를 대조한 기능군 판정이다. 비도달 브랜치의 역사적 blob 전체에 대한 개별 검증 및 작품 전체의 실앱 왕복은 남아 있다.
- V1 두 기준을 격리된 사본에서 읽고 실행했다. 사용자 작업 사본은 이번 감사에 사용하지 않았다. 루트 라이선스 문서를 확인하지 못했다. 공개 상태와 별도로 외부 코드·작품·바이너리의 도입·재배포 권리는 항목마다 확인한다.

## KEEP / ADAPT / REPLACE / DEFER

| 판정·자산 | 소스와 의존성 | 근거와 이관 조건 |
|---|---|---|
| **KEEP** 작품·골든·실패 기록 | `integrations/artworks/{tidewell,interplay,demo-01…05,sound-test}`, `app/e2e/assets`, `docs/working/{REAL_APP_CHECKLIST,DEV_CHECKS}.md` | 원본과 해시, 파라미터, 플러그인/장치 요구를 보존. 파일별 재배포 권리 확인. 복제본에서 신호·프레임·씬/노드 편집·Undo 대조. |
| **KEEP** 관측·비교 신탁 | `app/tools/rue-poc0/`, `engine/rust-particles/tests/fingerprint.rs`, `engine/rust-push/tests/abi.rs`, `desktop/release-evidence.test.cjs` | 기존 fixture 및 하네스의 등급 구분 유지. 가짜 SDK·loopback, 실제 WASM/렌더, 실제 전문 앱 결과를 섞지 않는다. |
| **ADAPT** 모델·시간·거래 | `app/src/model/{types,units,format,timeline,commands,history,session,execution,replay,world-loop}.ts`, `app/src/loop/{world-clock,comp-sched,sched-msg}.ts` | 그래프·포트·시간과 편집 의미를 공통 UCR에 연결. 옛 프로젝트 ID/단위·다중 시계·지연·undo/replay/재열기 시험. |
| **ADAPT** 구조 추출·원본 보존 | `app/src/loop/{capture,closure,shadow,branch,branch-compare,port-contract,port-compare,principle-export}.ts`, `desktop/{autosave-disk,managed-fs}.cjs` | 분기→관측→채택 및 단위 대조. 실제/재구성/추정 표시 유지. V1 D7은 열린 세션 내 기록을 다루며 V2 영속 undo 범위는 따로 검증. |
| **ADAPT** 직접 편집·부분 채택 | `app/src/app/`, `app/src/loop/adopt-candidate.ts`, `desktop/{cm-candidates,cm-adopt-main}.cjs` | 구조·코드·타임라인, 보류 후보 및 보호 영역을 기본 UI와 typed action에 연결. D6 기록의 새로고침 후 후보 유실·외부 부분 실패 확인은 후속 검증. |
| **ADAPT** 내장 Pd·RUE | `engine/puredata-lite/`, `app/src/model/pd-island-{plan,split}.ts`, `app/src/worklets/pd-islands.ts`, `app/src/loop/pd-island-verify.ts` | 64표본 틱·오프라인 차등, Pd 텍스트·WASM/계획 pin·stale→기존 트랙. `sources.sh`의 Pd f009fd8/libpd ba0dc63/Cyclone 397dc79/ELSE d55f1ae와 notices 검토. 큰 섬 기한, 섬 상태 이전, PC 실시간 전환 별도 검증. |
| **ADAPT** AudioWorklet/JS DSP·WebGL·Rust | `app/src/worklets/`, `app/src/model/{expr,expr-glsl,expr-wasm}.ts`, `app/src/app/blend-rt*`, `engine/rust-{particles,push}` | 오프라인/블록·수치 지문 및 WASM trap→JS 경로가 비교 기준. Blender 평가가 필요한 렌더 경로와 순수 연산 분리. 실제 지연·드롭·GPU/오디오 복구 검증. |
| **ADAPT** Blender 호환 | `desktop/{blender-sidecar,blender-checkpoint,blend-store}.cjs`, `integrations/blender-embed/`, `integrations/blender_mesh_edit.py` | bpy/bmesh·GN의 평가, 원본과 체크포인트·직접 편집을 optional adapter로. Blender 번들과 독자 실행을 구분. 메시/렌더 품질, 상태 및 Undo 대조. |
| **ADAPT** TD·Max·Pd·Live·기기 왕복 | `desktop/{connections-td,connections-live-max,td-auth,td-back,max-agent,pd-mcp-server}.cjs`, `integrations/{live-max,pd-mcp,pd-port,device-kit}` | TD Python, Max/Live, OSC·UDP/TCP·MCP와 장치 권한은 선택적 경계. Max→Pd 직접 변환은 순서·PCM·지원 불가 구조 검증. 외부 쓰기는 readback, 중복 실행·부분 실패 기록. |
| **ADAPT** Code Mode 정책·도구 | `desktop/cm-{contract,policy,registry,broker,journal,task-route,sandbox-child,run-tx}.cjs` | 후보 검증/승인·readback 재사용. QuickJS 제한과 Windows OS 격리는 별개다. CM08 소표본의 복합 작업 60–65% 입력 토큰 감소, 단순 강제 경로 40–64% 증가를 대조에 활용. |
| **ADAPT** 빌드·릴리스 | `app/package-lock.json`, `.github/workflows/{check,windows}.yml`, `desktop-package.ps1`, `tools/win-installer` | React/Vite/TS·Vitest/Playwright, 해시 고정 Electron 및 Python/NumPy 검증 경로. 기존 배포 증거/퓨즈/실패 주입용 하네스 재사용. |
| **REPLACE** 핵심 앱별 실행 지휘·상태 복제 | `desktop/{bridge-home,connections-shared,app-runner,download-companion}.cjs` 및 앱별 프로젝트 쓰기 | 핵심 작품 revision·그래프·실행 계획의 권위는 Table. 선택적 호환 어댑터와 기준선은 유지. 이관 철수 전 원본·품질·편집·복구 대조. |
| **REPLACE** 제품 내 모델 라우팅·별도 AI 경로 | `desktop/{ai-models,ai-parallel,plan-prompt,ollama-think}.cjs` | 연구·합성·학습은 Genesis 단일 합성 루프, 제품은 명령 검증·편집·실행 및 관측. 기존 검증된 브로커 책임은 유지. |
| **DEFER** 전면 포팅·권리 미해결 배포 | `engine/{cardinal-lite,rust-form3d}`, `experiments/{sample-sched,rust-anything-trial}` | Cardinal 결합은 GPL-3.0-or-later 배포 판단 필요. Rust form3d의 기존 성능 개선 목표 미달과 이번 컴파일 성공을 구분. |
| **DEFER** 전문 앱 복제·특수 연구 | 인공생명, 뇌 시뮬레이션, EEG, 전체 전문 앱 복제 | 일반 모듈을 활용한 선택 연구. 현장 장치 구동과 신경 데이터는 제품 핵심과 분리하고 기존 안전·권리 정책 적용. |

## 실행·빌드 근거

- **과거 실물 독립 확인.** P82 설치 exe SHA-256 `b92e7ddfd041688f5ce049927c78c772ff1cbf78ea29cf8c77a13a3c39b5747a`, Blender 번들. P85 ZIP SHA-256 `78e5f7ca958c80312ccbdf0a51bab75db2c048b3758e7e82e9b706aba42069ac`, BUILD-INFO의 `0026560`, unsigned, 업데이트 `resources/app + integrations`. 과거 PC 기록에는 TD 검은 화면/색 반응/시간 초과와 P85 개선, Max 패치 구조 확인 및 소리 미측정이 모두 있다. [PC 증거 커밋](https://github.com/ronarkim-max/creative-workstation/commit/b94d3184)
- **이번 독립 Pd WASM 재현.** M2/M7. WASM SHA-256 `d2d03bfb2e9208ad58bb12a5e729c41caa745c2cd5611c904cebbe33a92f1b3f`. 앞방향 0표본, 피드백 64/128표본, 예약 시작 10,000표본, 64/128 비트 동일, 4096 최대 차이 `1.1920928955078125e-7`. 과거 VM의 913상자 빌드 p50 2.889ms는 48kHz/128표본 기한 2.667ms 초과. 실제 장치 기한 별도. [PoC 결과](https://github.com/ronarkim-max/creative-workstation/blob/b522bb05/docs/working/final/RUE_POC0_MEASURE_20261126.md)
- **이번 독립 단위 시험.** Code Mode 브로커·설정 15 통과, 실제 pd-serve 부재 1 건너뜀. Windows 포장 파일·증거 테스트 10 통과. Rust 입자 6, push ABI 1 통과. form3d 컴파일 성공, 테스트는 0건.
- **이번 웹 빌드.** 두 기준점 `tsc -b`와 Vite production build 통과, 공통 번들 크기 경고. 오프라인 설치는 캐시에 `zustand@4.5.7`가 없어 실패했으며 같은 lockfile의 기존 의존성 사본을 재사용했다.
- **작업선 Chrome 종단.** 기존 Playwright smoke, Undo 그룹, 규칙 전이, Pd 섬 검증에서 실행한 23건 모두 개별 통과를 출력했다. 저장·재열기, 보호 범위, 좁은 화면, P3 적용·되돌리기를 포함한다. Windows 서버 정리 단계에서 실행기가 종합 결과를 닫지 않아 중단했다. 화면 캡처에서 실제 Pd 섬 두 개 적용과 검증 수치를 확인했다.
- **main 전체 Vitest.** 2,703개 통과, 3개 실패, 2개 건너뜀 및 별도 로딩 실패 5개. Windows 드라이브가 두 번 붙는 경로 계산, Tidewell 음악 골든의 불일치, 공지 도구의 `npm.cmd` 호출 문제를 확인했다. 공지 시험은 기존 npm에 로컬 명령 별칭을 연결한 후 두 기준점에서 개별 통과했다. fixture, 테스트 또는 V1 원본을 수정하지 않았다.
- **작업선 전체 Vitest.** 3,825개 통과, 17개 실패, 19개 건너뜀, 별도 로딩 실패 7개와 처리되지 않은 subprocess 오류 1개. main에서 본 경로·작품 골든 문제 외에 Linux `flock`/`xvfb-run` 전제, `/tmp` 비교용 worktree 생성 권한, `python3` 실행 제한, Pd·Max 연계 시험 환경이 포함된다. 이 실행으로 실시간 성능이나 실제 Max/TD/Blender 전체를 보증할 수 없다.
- **이번 Python 통합.** 기존 로컬 NumPy 2.5.3·Python 3.12.10으로 기준점별 순차 재실행. main 309건 중 183통과·오류 3·건너뜀 123. ui-r5 412건 중 236통과·실패 1·오류 4·건너뜀 171. Blender/TOE 분석의 `limits` 누락 및 TD fixture의 POSIX 경로 가정이 두 기준점에 남았고, 작업선의 손상 Max 파일 반환 코드 시험은 Windows subprocess 문자 디코딩 오류와 함께 실패했다. 초기 NumPy 없는 실행에서 발생한 추가 오류는 따로 기록했다. Windows CI 설정의 Python 3.13·NumPy 2.2.6 조건과 다르다.
- **원격 CI.** main push의 check 실행 번호 397은 실패로 완료됐다. 연결에서 해당 작업의 하위 단계는 확인되지 않았다. 최신 작업선 tip에서 push 실행 및 커밋 상태는 반환되지 않았다. [원격 check](https://github.com/ronarkim-max/creative-workstation/actions/runs/45090490622)

## 다음 이관 게이트

1. 대표 작품 복제본과 상태가 있는 모듈 하나를 동일 UCR/명령에 연결한다. 원본 해시, 자동 UI, 정밀 편집, 실제 출력, 재열기와 복구를 기록한다.
2. V1 검증 자산의 provenance·라이선스·시간·지연·실측 범위를 매핑한다. 동일 입력에서 Pd/JS/WASM/GPU 기준과 비교하고 PC 오디오 기한 및 섬 상태 이전을 실측한다.
3. 깨끗한 호스트에서 전문 앱 미설치 독자 실행을 검증하고, Windows 패키징·실제 Blender/TD/Max·오디오 장치 비교는 V1 기존 하네스와 작품 복제본으로 확인한다.

2026-12-09 후속: 영역별 재사용 판단과 실제로 옮긴 것(선택적 되돌리기)은 [V1_REUSE_2026-12-09](V1_REUSE_2026-12-09.md).
