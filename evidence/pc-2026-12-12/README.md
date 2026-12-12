# PC 실측과 인수인계 · 2026-12-12

독립 브랜치 `codex/pc-lab-1212`. `ce5afde` 위에 PR #8의 `fe567d7`을 가져왔다. 종료 수정 `47d920a`, FFT `4f85ae6`, 최신 Act 개발분 `e6675ce`와의 통합 `528fdc0`. main과 기존 작업 트리는 변경하지 않았다.

## 음높이 관측

Windows x64, i5-12400F, Node 24.22.1. 동시 PC 작업 중 한 번에 한 시험 파일을 실행했다. 각 행은 별도 실행의 동일 입력 교차 비교다. 시간 단위는 ms이고 48 kHz 필터 톱니파 2초 작품의 캐시된 Session.probe 8구간이다. 3회 준비, 11회 측정이므로 p95는 이 표본의 최댓값이다.

|비교|기준 p50 / p95|후보 p50 / p95|원시 자료|
|---|---:|---:|---|
|직접 합산 → #8 이식|151.46 / 888.83|14.52 / 33.14|[재현](pitch-repro.jsonl)|
|직접 합산 → 압축 FFT|144.74 / 158.32|7.51 / 10.55|[직접 비교](packed-direct.jsonl)|
|#8 → 압축 FFT|13.68 / 18.51|8.32 / 14.02|[이전 FFT 비교](packed-cloud.jsonl)|

각 실행에서 같은 생성 신호 1,024건의 반환값이 일치했다. 음높이 700건, null 324건이다. 작품 응답과 revision도 같았다. 같은 시험을 반복했으므로 3,072개 독립 사례로 세지 않는다. 음높이 자체가 청감상 맞는지, 실시간 장치 레이턴시가 줄었는지는 미측정이다.

[KissFFT의 실수 입력 최적화](https://github.com/mborgerding/kissfft/blob/master/README.md)와 [fft.js의 실수 변환](https://github.com/indutny/fft.js)을 참고했다. 외부 코드·패키지를 추가하지 않았다. 짝수·홀수 신호 A, B를 복소 입력 하나로 묶는다. 짝수 시차는 두 전력의 합, 홀수 시차는 한 쌍 이동한 교차항까지 더한 값으로 계산한다. FFT는 후보만 찾는다. 보간은 기존 순서의 직접 합산을 유지한다. 첫 시차만 확실한 최대이고 이후 어떤 피크도 조건을 만족할 가능성이 없을 때만 즉시 null을 반환한다. 동률과 수치 경계는 직접 계산으로 돌아간다.

[메모리 로그](memory.jsonl)에서 48 kHz 7,200샘플 관측의 동기 호출 전후 ArrayBuffer 중앙 차이는 393,216→196,608바이트, 긴 창은 6→3 MiB였다. FFT 두 번의 radix-2 버터플라이 수는 229,376→106,496이다. 재조합과 직접 합산은 이 연산 수에 포함하지 않는다. 초기 GC 직후 즉시 측정은 이전 버퍼 회수와 겹쳐 과소 집계됐다. 재측정은 GC 후 5ms를 두었다. 프로세스 전체 최고 RSS가 아니다. 경사 신호의 중앙값은 28.06→1.05ms였다.

## 저장소 종료 지연

열린 작업을 명시적으로 닫은 후 정리 루틴이 다시 닫으면 종료된 워커에 요청하고 120초를 기다린 다음 불필요한 복구를 시도했다. 종료를 최종 상태로 만들고 종료 중에는 재시작 경로를 건너뛰었다. 정상 사용 중의 장애 복구는 그대로 시험한다. Windows에서 동일 시험 1회씩 관측한 값이다.

|시험|이전|수정 후|
|---|---:|---:|
|fragments의 다른 작품으로 이동·재열기|125,298 ms|336 ms|
|rust-store-patch의 스냅샷·키 순서 일치|127,831 ms|2,559 ms|

새 회귀는 첫 저장소를 닫아 후속 저장소가 열린 후에도 재종료가 후속 저장소를 방해하지 않는지 확인한다. fragments, rust-store-patch, rust-store-restart 묶음 9/9. 장애 후 다시 열린 엔진의 상태와 네 번째 장애 거절 포함.

## 재현

외부에 준비한 f298700과 fe567d7의 깨끗한 체크아웃 경로를 아래에 전달한다. 이 브랜치만 변경한다. Windows는 기존 WSL2 Table Python과 NumPy 및 jsonschema가 있는 Windows Python을 RENAT_PYTHON으로 지정했다. 기본 Python에는 NumPy가 없어 첫 proposal-trial 실행이 실패했다. WSL 격리 완화 없이 재실행했다.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build:ui
cargo build --release --locked --offline -j 1 --manifest-path rust/Cargo.toml
node scripts/pitch-bench.ts ../direct 1024
node scripts/pitch-bench.ts ../pr8 1024
node --expose-gc scripts/pitch-memory.ts ../pr8
node --test --test-concurrency=1 "test/**/*.test.ts"
npm run versions
npm run conformance
python -m pytest -q contracts/lce-01/tools
node scripts/rust-check.ts
```

## 검증 범위와 다음 결정

TypeScript와 UI 번들 빌드 통과. 음높이·Faust·proposal-trial 12/12 통과. Rust wasmi와 TypeScript의 출력·상태 재개 포함. 공통 계약 34파일 문제 없음. WSL2 격리에서 Table 적합성·다이제스트 일치. Python 계약 8통과, 별도 숫자 벡터 미지정 1건 생략. 전체 결과는 아래 참조.

실시간 콜백·공통 ABI·작품 포맷은 바꾸지 않았다. 독립 검토 후 필요한 커밋만 선택한다. #8이 반영된 가지에서는 이식 커밋을 다시 적용하지 않는다. 복구 시 FFT와 종료 수정을 독립적으로 되돌릴 수 있다. 기존 경계 근처의 수치 오차와 극단적 동률에서는 추가 직접 연산이 여전히 가능하다.


최종 528fdc0 전체 Node 265건에서 262통과·0실패·3건 생략(공식 숫자 벡터, POSIX 프로세스 종료 시험, 셸 기반 엔진 대역). 두 종료 사례는 재검사에서도 307ms, 2,530ms였다.

후속 Rust 검사에서 단위·통합 시험 47통과·0실패·4무시. [기준 출력 비교](rust-golden.json) 669건 모두 허용오차 이내였다. device 116건, live 42건, state 63건은 비트 단위로 같았다. node 448건 중 215건만 비트 단위로 같고 최대 오차는 약 3.29e-14였다.

## 개발 브랜치의 PR #8 반영 후 재검증

개발 브랜치 1bf56ad에는 #8을 받은 eea982a가 들어 있다. 독립 브랜치와 겹친 features.ts, pitch-correlation.ts, pitch-correlation.test.ts의 상류 내용이 세 파일 모두 fe567d7과 같음을 확인했다. 36464ea에 기존 PC용 압축 FFT와 시험을 유지하고, 상류의 Faust 제한 및 문서와 시험 네 파일을 그대로 통합했다. 1bf56ad 기준 차이에는 Faust·Act·공통 계약 수정이 없다.

TypeScript 검사 통과 후 Node 단일 동시성 전체 266건을 220.77초에 실행했다. 263통과, 0실패, 3생략이다. 생략은 외부 ES6 숫자 벡터, Rust 저장소 종료 시험에 필요한 python3, 셸 기반 엔진 대역이다. 이 작업에서 main이나 상류 개발 브랜치는 변경하지 않았다.

## 실제 화면과 음향 관측

[같은 버전에서 픽셀과 스테레오를 읽는 개발용 경로와 비용 비교](observation.md)에서 짧은 시각 변화의 누락과 회복, 렌더 및 피크 검사를 확인했다.
