# PC 네이티브 실행 (2026-12-11, 커밋 e35dd49)

사용자 승인(2026-12-10 23:07) "PC Rust 빌드 및 네이티브 재생 시험"에 따른 실행. 시험용 클론 `Documents\Codex\renat-table-v2-wsltest`에서 `scripts/windows/rust-native.ps1`(부트스트랩 `run-branch.ps1`이 브랜치를 받아 실행). 로그는 PC 파일을 그대로 옮기고 줄 끝·인코딩만 바꿨다(TAP 로그는 PowerShell이 UTF-16으로 씀).

기계: i5-12400F(12 논리 코어), GTX 1660 SUPER, Windows 11, rustc 1.100.0 stable-x86_64-pc-windows-msvc, Focusrite USB Audio(WASAPI 44.1 kHz).

| 단계 | 결과 | 구분 |
|---|---|---|
| release 빌드, Rust 시험, wasm32 DSP 빌드, 플레이어 빌드 | 모두 exit 0 | 실행 |
| 네이티브 재생(cpal, 5 s, gain 0.1, 노드 24) | 콜백 498, 평균 0.186 ms, 최악 0.323 ms / 주기 10.02 ms, 절반 예산 초과 0, 스트림 오류 0, 보호 작동 없음, 출력 최대 0.156 | 측정 |
| TS = Rust 동등성(`check:rust`) | 669경우, 실패 0 (노드 448경우 중 215 비트 동일, 나머지 3.3e-14 안) | 시험 |
| TS 시험 전체를 Rust 저장소로(`node --test`) | 220개 중 통과 217, 실패 0, 건너뜀 3(ES6 숫자 파일 미지정, python3·셸 스크립트 엔진이 필요한 2개), 912 s | 시험 |
| 계약 도구 pytest | 실행 못 함: PC의 Windows Python에 pytest가 없다. 사용자 PC에 패키지를 새로 설치하지 않았다. 같은 계약 도구는 컨테이너(Linux)에서 통과, JCS python 교차 시험은 위 `node --test` 안에서 Windows python으로 통과 | 미검증 |

이전 실행(2026-12-10)에서 실패했던 두 시험이 이번에 통과했다: JCS python 시험(Windows 코드 페이지 → `py()`가 UTF-8 강제), primitive 고정 해시(CRLF 체크아웃 → 커널 소스 해시 전에 줄 끝 정규화, `.gitattributes`로 ts/rs/json LF).

들리는 소리의 품질은 사람이 듣지 않았다(측정은 콜백 시간과 출력 크기뿐).

## 다시 실행: 커밋 dadd597 (실시간 입력 수정·무더기 후보 캐시 뒤)

release·Rust 시험·wasm32·플레이어 빌드 모두 exit 0. 네이티브 재생 5 s: 콜백 498, 평균 0.174 ms, 최악 0.369 ms / 10.02 ms, 스트림 오류 0. TS = Rust 동등성 exit 0. `node --test`(Rust 저장소): 220개 중 통과 217, 실패 0, 건너뜀 3, 914 s. pytest는 PC에 없어 실행하지 않음(설치하지 않음). 로그는 이 폴더에 다시 옮기지 않았다(같은 형식, PC의 `scripts/windows/rust-native*.log`).

## 다시 실행: 커밋 a035e10 (2차 검토 수정·뒤에서 채우는 건너뛰기 체크포인트 뒤)

- 빌드·Rust 시험·wasm32·플레이어 모두 exit 0. 네이티브 재생 exit 0.
- `node --test`(Rust 저장소): 225개 중 통과 222, 실패 0, 건너뜀 3(915 s). pytest는 PC에 없음(설치하지 않음).
- 먼 건너뛰기(64보이스, 120초 곡, 100초로): 처음부터 TS 23.8 s, Rust 25.7 s(이 PC에서는 Rust가 0.92배: 결정성을 위한 `libm` 비용이 V8보다 크다. 컨테이너에서는 Rust가 1.3배 빨랐다). 95초 체크포인트에서 102초로 1.77 s. 호스트가 뒤에서 체크포인트를 채우면 첫 먼 건너뛰기도 이 쪽이 된다(곡 전체를 채우는 데 약 26 s).
- 무더기 충돌 걸음(시험 17, 점 2880): 1.36 ms/걸음(컨테이너 1.92).

## 다시 실행: 커밋 c2e6db3 (관객이 움직이는 물리, take 시간 구간 뒤)

`node --test`(Rust 저장소): 227개 중 통과 224, 실패 0, 건너뜀 3. 빌드·Rust 시험·네이티브 재생 exit 0. 먼 건너뛰기: 처음부터 Rust 26.3 s(TS 24.6 s), 95초 체크포인트에서 1.81 s. 무더기 충돌 1.42 ms/걸음.

## 다시 실행: 커밋 534a88a (3차 검토 수정 뒤)

`node --test`(Rust 저장소): 228개 중 통과 225, 실패 0, 건너뜀 3(914 s). 빌드·Rust 시험·네이티브 재생·동등성 exit 0.
