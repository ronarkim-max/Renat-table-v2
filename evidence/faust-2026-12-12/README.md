# Faust 프로그램을 Table의 노드로 (2026-12-12, 사용자 승인 09:09 KST)

- 컴파일러: `@grame/faustwasm` 0.23.3(LGPL-2.1, Faust 컴파일러의 WebAssembly판, 설치 없음). 작은 Karplus–Strong 프로그램 135 ms, 결과 4.8 KB(가져오기 없는 WebAssembly).
- 같은 바이트를 세 곳에서 실행: 호스트 일괄 렌더(TypeScript), 실시간 그래프(Node RtGraph와 실제 Chrome의 운영 AudioWorklet), Rust 그래프(`wasmi` 2.0.6 해석기, deterministic 기능).
- 결과: 일괄 = 실시간(TS) 차이 < 1e-6(f32 반올림만), TS = Rust **0**(`test/faust.test.ts`), 실제 Chrome 워크릿 = Node **0**, 2초를 29.5 ms에 렌더(실시간의 1.5%) — `worklet-chrome-linux.json`(`scripts/verify_worklet.py`).
- 제어: k1..k4가 프로그램의 컨트롤(주소 순서)에 붙고, 절대 시간 기준 32샘플 격자에서 읽는다(블록 크기와 무관). 시험 프로그램은 k1(freq)로 220·330 Hz를 정확히 친다.
- 상태: 프로그램 메모리 전체(`size` 바이트)가 스냅숏 — 도중에 떠서 이어도 같은 샘플.
- 컴파일 실패: 노드가 Faust 컴파일러의 메시지로 실패하고 나머지는 렌더된다.
