# Faust 네이티브 실행 성능 (2026-12-12)

사용자 지시(13:13): "Faust의 실행 성능 병목은 기존 기술과 검증된 외부 구현을 비교하여 가장 효율적인 해결책을 연구하라."

## 측정 (컨테이너 2코어, 1 오디오초를 내는 데 걸린 ms)

TS는 V8의 wasm, Rust는 wasmi 2.0.6과 renat-engine IPC다. 측정 스크립트는 저장소 밖에서 돌렸다. 아래 표는 그 결과다.

| 조건 | 빈 프로그램 | ks | 모달 4 | marimba | zita 리버브 |
|---|---|---|---|---|---|
| 기본(32샘플 격자, `-ftz 2`) | TS 3.8 · Rust 8.5 | 4.1 · 15.0 | 2.5 · 14.3 | 9.7 · 89.3 | 3.5 · 48.9 |
| Rust 격자 128샘플 | · 8.3 | · 14.5 | · 12.9 | · 84.2 | · 49.2 |
| `-ftz 0` | | | | 41.4 · 110.9 | 3.1 · 42.7 |
| `-ftz 1` | | | | 9.8 · 89.7 | 3.8 · 52.2 |
| `-ftz 2 -mapp` | | | | 9.9 · 88.1 | 3.3 · 48.9 |
| `-ftz 2 -ct 0` | | | | 9.0 · 87.1 | 3.9 · 49.8 |

- 빈 프로그램을 뺀 순수 비용: marimba는 V8 약 6 ms, wasmi 약 81 ms로 약 13배다.
- 호출 단위(격자 32 → 128)는 거의 영향이 없다. 블록마다 하는 계수 계산이 아니라 샘플마다의 연산이 비용이다.
- 컴파일 옵션도 거의 영향이 없다. `-ftz 0`은 denormal 때문에 V8에서 4배 느려지므로, `-ftz 2`가 맞다.
- 결론: 병목은 인터프리터 자체다. 제어 격자나 컴파일 옵션으로는 줄지 않는다.

## 외부 구현 비교 (조사)

| 방법 | 사례 | 장점 | 비용·위험 |
|---|---|---|---|
| wasmtime(Cranelift JIT) | Audio Anywhere(Faust→wasm을 Rust 호스트에서 데스크톱 거의 네이티브 속도로), mimium(음악 언어, Rust, wasmtime 실행기) | 같은 wasm 바이트를 그대로 쓴다(TS = Rust 유지, 부동소수 결정적, NaN 정규화 옵션). 인터프리터보다 5~20배 빠르다는 보고 | 큰 의존성(빌드 시간·바이너리 크기). 컴파일은 계획 적재 때(콜백 밖) |
| wasmtime Winch(기준선 JIT) | wasmtime 내장 | 컴파일이 빠르다 | Cranelift보다 느린 코드, 같은 의존성 |
| wasm3 / Pulley(인터프리터) | | 작다 | wasmi와 같은 등급(벤치마크에서 wasmi 2.0이 wasm3보다 약간 빠름) |
| libfaust + LLVM JIT | nih-faust-jit, cyfaust-llvm, Amati++ | 최적 코드 | LLVM·libfaust DLL(수십 MB), Faust 라이브러리 경로. 브라우저 쪽과 다른 바이트라 TS = Rust 비트 동일이 깨진다 |
| Faust Rust 백엔드(정적 컴파일) | faust `-lang rust` | 네이티브 | 실행 중 작성한 프로그램은 Rust 컴파일러 없이 못 돈다(Table의 실시간 작성과 맞지 않음) |

**권고:** 네이티브 플레이어(`renat-play`)와 Rust 렌더에서 wasmi 자리에 wasmtime(Cranelift)을 선택 기능으로 둔다. 같은 wasm 바이트와 같은 fmath 모듈을 쓰고, 시험은 TS = wasmi = wasmtime 비트 동일로 한다. wasmi는 작은 빌드와 wasm32용으로 남긴다. 새 의존성 설치이므로 사용자 승인이 필요하다(faustwasm과 같은 경계). 승인 전에는 측정하지 않았다.

출처: wasmi-labs/wasmi-benchmarks(런타임 비교 모음), wasmi 이슈 #759("보통 wasm3는 wasmtime보다 5~20배 느리다"), Audio Anywhere 논문(UWE), mimium-lang `runtime/wasm.rs`(wasmtime), nih-faust-jit, cyfaust, faustdoc 옵션 페이지.

## 흡수 결과: wasmtime (2026-12-12 15:4x)

사용자 지시(14:46)와 main 정책 표(Faust 네이티브 비용 → Wasmtime)에 따라 흡수했다. `wasmtime =51.0.1`(Apache-2.0 WITH LLVM-exception)을 `renat-dsp`의 선택 기능 `jit`으로 넣었다. 네이티브 플레이어(`play`)는 이 기능을 켠다. 같은 Faust 바이트, 같은 fmath 모듈을 쓰고, 프로그램 컴파일은 프로그램마다 한 번(모듈 캐시)이며 그래프를 만들 때 한다. 오디오 콜백 안에서는 하지 않는다.

| 1 오디오초(ms, Rust 엔진, IPC·첫 컴파일 포함) | wasmi | wasmtime |
|---|---|---|
| 빈 프로그램 | 7.8 | 13.3 (컴파일 비용) |
| ks | 13.8 | 7.9 |
| 모달 4 | 11.9 | 9.3 |
| marimba | 87.2 | **21.8** |
| zita 리버브 | 49.4 | **13.0** |

- 빈 프로그램 기준(약 8 ms)을 빼면 marimba는 79 → 14 ms(약 5.6배), zita는 41 → 5 ms(약 8배)다.
- **TS = wasmtime 비트 동일:** `test/faust.test.ts`(marimba + 필터 + 압축기 + 리버브 포함)와 `test/silent-failures.test.ts`를 `RENAT_ENGINE`로 JIT 엔진에 돌려 12/12다.
- 비용: 엔진 바이너리 4.1 → 14.8 MB, 의존 crate 154 → 215. 그래서 기본 빌드(CI, wasm32)는 wasmi로 두고, 속도가 필요한 네이티브 플레이어와 선택적 호스트 엔진만 JIT를 쓴다.
- PC 단계: `rust-native.ps1`이 JIT 엔진을 `target\jit`에 빌드하고, 그 엔진으로 Faust 시험을 돌린다.
