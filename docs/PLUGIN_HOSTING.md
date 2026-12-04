# VST / Max for Live 호환 및 다매체 플러그인 인프라
2026-11-27 · 사용자 요청에 따라 V2 기획에 편입. 기능 방향은 채택, 구현 세부사항은 연구·검증 대상. 구현·시험 완료 아님.

## 1. 목표와 범위
Renat Table에서 사용자가 보유한 VST3 가상악기·이펙터 및 호환 가능한 Max for Live(.amxd)를 사용한다. 기존 음악 제작 생태계를 활용하면서 공통 창작 그래프에서 음악·영상·3D·센서·시뮬레이션·AI의 연결을 지원한다. 기본 제품은 Ableton Live/Max/TD 없이 동작해야 한다. Ableton과의 실시간 연동을 필수로 하지 않으며, Max는 선택적 호환 실행기다. Pure Data/libpd 등 오픈소스 네이티브 DSP 우선 원칙은 유지한다. 자체 또는 제3자 VST 개발·배포와 호스팅은 별개의 책임이다.

## 2. VST3 네이티브 Host (우선 연구)
- 후보: Steinberg VST3 SDK 직접 호스팅 또는 JUCE 호스팅 계층 + Rust/C++ ABI. 실제 채택 커밋, SDK/상표, JUCE 라이선스 및 플러그인별 약관을 확인하고 결정한다. VST3 SDK MIT 버전 기준 검토. VST2는 구형 SDK 및 배포 제약 때문에 후순위이며 지원을 보장하지 않는다.
- 설치 경로 탐색·스캔·캐시·클래스 ID/버전 식별·중복 방지·실패 목록·재스캔. 스캔은 격리된 워커에서 수행. 임의 다운로드·설치·라이선스 우회 금지.
- 가상악기 note/event 입력, 이펙터 audio bus, sidechain, 다중 출력, transport/tempo/time signature, sample rate/block size 변경, bypass, tail, offline rendering, automation, editor GUI 및 DPI/수명주기.
- 플러그인이 제공한 파라미터 ID, 단위, 범위, 기본값, stepped/continuous/automatable/read-only 여부, normalized↔plain 변환, 텍스트 표시를 레지스트리에 기록. 실제 지원하는 이벤트와 제어 속도만 노출한다.
- 프로젝트에는 원본 플러그인 ID/버전, 상태 blob, 공개 파라미터, 라우팅, 자동화, 의존성 및 지연을 보존. 미설치·버전 불일치 시 placeholder 및 복구 경로 유지. 라이선스된 바이너리를 프로젝트에 임의 복제하지 않는다.

## 3. Max for Live / Ableton DSP (선택적)
- Max standalone의 amxd~ 오브젝트를 이용해 호환 가능한 .amxd를 실행하는 경로를 먼저 검증. Max 설치/라이선스 및 디바이스 의존 외부 객체/패키지/자산을 확인. 정식 Max에서의 지원 범위는 실제 버전·디바이스별 시험으로 확정한다.
- DSP audio/MIDI 경로, tempo/transport, 공개 파라미터, GUI, 상태/스냅샷을 공통 호스트 계약으로 매핑. Ableton Live Object Model에 의존하는 트랙·클립·다른 디바이스 제어는 일반 독립 실행과 구분한다. 지원하지 않는 Live API는 명시적으로 오류/제한 표시하며 완전 호환을 약속하지 않는다.
- 일부 Ableton DSP Max 패키지 오브젝트(예: abl.device.utility~, abl.dsp.shimmer~, abl.dsp.ramp~, abl.dsp.harmonicfm~)는 후보. 지원 버전 및 정확한 동작과 라이선스 확인 후 채택. Ableton 내장 이펙터 전체를 추출하거나 폐쇄 소스 알고리즘을 복제하는 방향은 아님.
- RNBO export는 원본 패치와 허용된 export 권한, 호환 객체, 배포 라이선스가 있는 경우의 별도 독립 DSP 후보. 기존 .amxd 전부의 자동 변환 기능으로 간주하지 않는다. Pd는 .amxd 네이티브 실행기가 아니다.

## 4. 공통 융합 및 AI 계약
Signal/Event graph → PluginInstance → audio/event output. PluginCapability에는 안정 ID, 포트 타입/채널, parameter descriptors, 시간영역, 지연·tail·상태 복원 범위, permissions, provenance를 포함한다. UI/AI/MCP/CLI/Code Mode가 동일한 typed action/transaction을 사용한다. 예시 API(가설): scan_plugins, instantiate_plugin, inspect_parameters, map_modulation, schedule_parameter, capture_plugin_state, restore_plugin_state, render_plugin_branch, replace_plugin, bypass_plugin.
- Blender 입자 속도→Serum Wavetable Position, 영상 특징→Granular Grain Size, Pd 신호→EQ cutoff, fractal 상태→M4L feedback 등 자유 연결. 단위·범위·보간·샘플/프레임 타임스탬프·feedback 지연을 명시한다. VST 자동화는 플러그인별 처리 해상도에 제한되며 모든 VST에 오디오레이트 모듈레이션을 보장하지 않는다.
- 사용자 직접 조작, 원본 GUI와 공통 inspector, AI 제안, preview/branch/adopt/Undo/Redo, 실험과 지식 등록을 동일 계약에 연결한다. 플러그인 체인/파라미터 매핑을 재사용 가능한 능력으로 등록하고 개인화·개방형 진화의 탐색 재료로 사용한다.
- 제3자 플러그인은 opaque island일 수 있다. 공개 파라미터·입출력·실험 관측과 내부 알고리즘을 구분한다. AI가 내부 원리/소스에 접근하거나 자기개선으로 바이너리를 수정할 수 있다고 주장하지 않는다. 실험은 상태 복원 가능성 및 라이선스/복제 허용 수를 확인한다.

## 5. 실시간·격리·정확성
- audio callback에서 LLM, 파일 I/O, 블로킹 IPC, 동적 할당·잠금 금지. 스캔/로딩/상태 직렬화/GUI/실험은 비실시간 경로. 준비→예약→안전한 경계 적용을 공통 스케줄러와 결합. VST3 sample-offset parameter/event 처리 및 플러그인 실제 반응을 분리 검증.
- PDC: 플러그인 신고 latency samples 및 브리지/버퍼 지연을 측정하여 병렬 경로 정렬, 동적 지연 변경은 안전한 재컴파일. 라이브 모니터링과 오프라인 보상의 의미를 분리. 미래 신호를 필요로 하는 지연은 제거할 수 없다.
- 안정성: 스캔/실험 격리, 런타임 프로세스 격리 후보와 인프로세스 저지연 비교, 공유 메모리/고정 큐 등 실측. 인프로세스 플러그인 충돌은 호스트까지 전파될 수 있으며 완전 보호로 표시하지 않는다. 장애 시 bounded fallback/bypass/silence, 상태 보존, 재시작 및 복구, 사용자 명시.
- 원격 AI·영상 렌더·실험 분기가 실시간 오디오를 밀어내지 않도록 우선순위·CPU/GPU/메모리/라이선스 예산 적용. 오프라인 실험 결과와 실제 라이브 실행을 구분.

## 6. 병렬 개발 패키지 및 수용 기준
P0/G0: V1 엔진 및 호스트 여부 감사, 기존 코드와 라이선스 확인. 공통 PluginCapability ABI, Windows x64 실제 VST3 이펙터/악기 최소 수직 경로. SDK/프레임워크 선택은 실측 후 결정.
P1: 스캔·브라우저·GUI·상태 저장/복원·MIDI/오디오 라우팅·sidechain·자동화. 기본 호스팅 기능을 먼저 안정화.
P2: 공통 그래프/AI 제어/모듈레이션/실험 분기 및 PDC·충돌 복구·오프라인 렌더링.
P3: Max amxd~ 호환 실험(일반 DSP, MIDI, Live API 의존 디바이스 비교), Ableton DSP 및 RNBO 선택적 검증. P0 계약 확정 이후 병렬 연구 가능.
P4: Genesis/Fusion 실험에 플러그인 연결·변이·관측·능력 등록·재사용을 포함. 호환성 매트릭스 및 실제 성능 측정.

PLUGIN-001: 실제 설치된 VST3 악기와 이펙터에서 MIDI→악기→이펙터→오디오 출력 실측 및 청취, GUI 조작과 AI 명령의 상태 일치, 시간 정렬(impulse/loopback)과 PDC, 상태 저장/재열기/Undo/branch, 다매체 모듈레이션, 플러그인 누락·스캔 실패·충돌·지연 변경 대응. 독립 앱 없이 기본 DSP 경로 회귀 없음.
AMXD-001: Max 설치/라이선스가 있는 환경에서 실제 .amxd 실행 및 신호·파라미터·저장/복원 확인, Live API 비호환성 명시. Max/Ableton 미설치 환경에서 핵심 제품 독립 실행. 라이선스/지원 범위 미확인 디바이스는 성공으로 집계하지 않는다.
PERF: 실제 Windows 장치에서 버퍼 크기별 end-to-end p50/p95/p99 지연, xrun, CPU, 메모리, 타이밍 오차, 상태 복원 비용 측정. 기준은 사전 baseline/독립 검토로 확정. mock/스크린샷만으로 PASS 금지.

## 7. 공식 확인 대상
- Steinberg VST3 SDK: https://github.com/steinbergmedia/vst3sdk ; https://steinbergmedia.github.io/vst3_dev_portal/
- JUCE: https://github.com/juce-framework/JUCE ; https://juce.com/legal/
- Max amxd~: https://docs.cycling74.com/reference/amxd~/
- RNBO: https://rnbo.cycling74.com/ ; https://support.cycling74.com/hc/en-us/articles/10730637742483-RNBO-Export-Licensing-FAQ
- Ableton DSP 패키지는 실제 Max 설치 버전의 공식 문서 및 라이선스 확인.

기술 선택·구현·실측·라이선스 확정은 미완료. 새로운 구매·설치·권한·V1 수정은 승인하지 않는다.

## 2026-12-04 호환 계층의 역할
[통합 개정 명세](UNIVERSAL_CREATIVE_ENVIRONMENT.md)의 독립 네이티브 실행이 기본이고 VST/Max 호환은 기존 사용자 자산과 전문 능력을 보존하는 선택 경로다. 생성 연산이 플러그인과 같은 역할을 수행할 수 있더라도 기존 호환 기능을 실측·승인 없이 제거하지 않는다. Opaque 플러그인 내부 분해 불가를 표시한다.
