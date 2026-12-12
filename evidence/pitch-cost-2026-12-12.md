# Table의 배치 음높이 관측 비용

2026-12-12 · 비교 기준 `claude/v2-p0-03`의 `f298700`. Node 24.22.3, Linux Cloud CPU. [측정값](pitch-cost-2026-12-12.jsonl).

## 결과

| 입력 | 기존 p50 / p95 ms | 변경 p50 / p95 ms |
|---|---:|---:|
| 220 Hz 사인, 0.15초, 48 kHz | 16.6351 / 19.2195 | 1.3311 / 1.6416 |
| 같은 신호, 96 kHz | 66.0290 / 69.4751 | 2.8348 / 4.9511 |
| 48 kHz 톱니파 → 필터, 2초 작품의 Session.probe 8구간 | 148.3995 / 163.0138 | 13.1681 / 18.3184 |

사인파는 8회 준비 후 31회, 작품은 3회 준비 후 11회 측정했다. 두 버전은 실행 순서를 교대했다. 작품은 기존 캐시를 이용한 반복 관측이며 응답 전체와 revision 불변을 대조했다. 실제 장치의 콜백 지연은 측정하지 않았다.

7개 표본 주파수, 가변 길이·시작점, 사인·겹음·감쇠 스윕·사각파·잡음·임펄스·미소 진폭·램프·잡음 섞인 톤 1,024건에서 기존 반환값과 strict deep equality 1,024건(음높이 700, null 324). 모든 입력에 대한 수학적 동일성 보장은 아니며 기존 판정의 청감 정확도를 시험하지 않았다.

## 방법과 비용

[Pitchy의 FFT 자기상관](https://github.com/ianprime0509/pitchy/blob/main/index.js), [fft.js](https://github.com/indutny/fft.js/blob/master/lib/fft.js), [librosa의 autocorrelate](https://github.com/librosa/librosa/blob/main/librosa/core/audio.py)를 참고했다. 외부 패키지를 추가하지 않고 필요한 실수 입력 경로만 구현했다. 평균 제거와 겹치는 길이로 정규화하는 기존 정의를 유지한다. 최장 시차까지만 필요하므로 길이 n + maxLag 이상의 가장 작은 2의 거듭제곱으로 0을 채운다. 파워 스펙트럼에서 시차 후보를 찾고 최종 보간 세 값은 기존 순서대로 직접 합산한다.

비교 경계가 에너지의 1e−8 이내거나 확실한 후보가 없을 때는 기존 직접 계산으로 돌아간다. 작은 창은 그대로 직접 계산한다. 최악의 경우 FFT와 직접 계산 비용이 모두 든다. 추가 Float64 버퍼 네 개의 합은 FFT 길이 × 24바이트로, 위 48 kHz 사례는 384 KiB, 상한은 6 MiB이다. 버퍼 산식이며 프로세스 메모리 실측은 아니다. 실시간 그래프·커널·ABI·관측 스키마 변경 없음.

## 재현

기준 커밋을 별도의 깨끗한 작업 트리에 두고 그 경로를 전달한다. 아래 예시는 Bash다.

```sh
node scripts/pitch-bench.ts ../table-f298700 1024
node --test --test-isolation=none --test-concurrency=1 test/{pitch-correlation,probe,sweep,rt-sweep,realtime,realtime-continue,loudness,seek,timeline}.test.ts
```

관련 시험 33/33 통과. 로컬 소켓 제한으로 첫 실행의 loudness 시험이 실패하여 소켓이 허용된 환경에서 같은 시험군을 다시 실행했다. 별도 proposal-trial 시험은 기존·변경 버전 모두 1/2 통과했다. OS 격리 미지원으로 외부 모듈 자체 검증이 거부됐다. 격리 완화 없음. 이 환경에 프로젝트 TypeScript 도구와 Faust가 없어 전체 typecheck 및 Faust 회귀는 미검증이다. 설치된 PC 작업 환경에서 먼저 확인할 항목이다.
