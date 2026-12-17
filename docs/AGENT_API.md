# 에이전트가 Table을 쓰는 방법 (HTTP, 2026-12-11 코드 기준)

RENAT AI 같은 에이전트가 작품을 읽고, 실험하고, 고치는 길이다. 소리·화면·물리·공간·센서 계산은 Table이 하고, 에이전트는 이 API로 그 능력을 쓴다. 같은 엔진을 따로 만들지 않는다. 계약 파일과 버전은 `contracts/lce-01`과 `GET /api/about`이 정본이다. 이 문서는 그 위의 호스트 API 사용 안내다(코드: `src/host/server.ts`).

## 접속과 주체

- 호스트: `node src/host/server.ts <작품 폴더>`. 기본 주소는 `127.0.0.1`뿐이다.
- 에이전트는 작품 폴더의 `.table-session.json` 안 `token`을 `x-renat-token` 헤더로 보낸다. 사람은 실행 링크로 연 화면만 쓴다(일회용 링크, 하루 미사용 시 만료).
- 에이전트의 모든 쓰기는 `origin`에 `ai:<이름>` 또는 `tool:<이름>`을 적는다. 사람(`human`)으로 쓸 수는 없다(403).

## 찾기

| 요청 | 주는 것 |
|---|---|
| `GET /api/about` | 이 호스트가 말하는 버전(작품 형식, LCE-01 계약, 엔진 프로토콜), Rust 엔진 사용 여부, 저장소 종류 |
| `GET /api/work` | 머리(revision·hash), 작품 내용, 노드별 조작 표면, 쓸 수 있는 모듈 목록(`palette`: hash·id·version·capabilities), 문제, 기록, 대기 후보 |
| `GET /api/module/<hash>` | 모듈 매니페스트 전체(포트·값·단위·범위·갱신 방식)와 소스 |

모듈은 능력(`capabilities`)으로 찾는다. 예: `signal.space`(`place`, 3D 위치·방·머리), `signal.asset`(`take`, 녹음·실시간 입력), `motion.collisions`·`motion.rev2`(`points_motion` 0.1.1, 뷰 없는 움직임·충돌·관측; 0.1.0은 `motion.rev1`; `mesh_view`는 `view.mesh`로 화면과 함께), `signal.filter`, `signal.envelope`.

## 실행하고 관측하기 (작품을 바꾸지 않음)

| 요청 | 하는 일 |
|---|---|
| `GET /api/render` | 지금 머리의 배치 렌더(노드별 출력 요약, 실패 위치) |
| `GET /api/lane?node=&port=&points=` | 한 출력의 시간선(최소·최대) |
| `GET /api/pitch`, `GET /api/motion-signals`, `GET /api/field`, `GET /api/field-mesh` | 음높이 분석, 움직임 입력 신호, 형상 식의 컴파일(틀린 곳), 거리 식에서 만든 메시 |
| `POST /api/preview` | 명령을 적용하면 무엇이 바뀌는지(커밋하지 않음) |
| `POST /api/sweep`, `POST /api/sensitivity` | 값 하나(또는 둘의 격자)를 바꿔 가며 렌더하고 특징을 잰다(커밋하지 않음) |
| `GET /api/pad`, `POST /api/pad` | 의도 패드(V2-IMPL-131): 도달 결과를 사람의 패드에 올린다(`{add: {id, label}}`, `{move: {id, site}}`, `{remove}`, `{clear}`; 넷까지, 같은 버전에서 찾은 것만). 에이전트가 올린 것은 "AI 제안"으로 표시되고, 섞고 듣고 적용하는 것은 사람이다. `GET /api/reach-blend?ids=&w=`로 섞은 결과를 잴 수 있다(커밋하지 않음) |
| `POST /api/reach`, `POST /api/reach/stop` | 출력 하나가 시간에 따라 따라야 할 목표(`goal: [[t_s, v], …]`, `feature`: value·level dB·pitch·brightness 반음)를 주면, 보호되지 않은 값과 시간 곡선을 CMA-ES로 찾아 후보 하나를 스윕으로 남긴다(커밋하지 않음; 한 번에 하나, 진행은 SSE `reach`). 적용은 보통의 커밋이다(V2-IMPL-121/124) |
| `GET /api/export.wav` | 스피커 출력 WAV |
| `GET /api/loudness?target=-16` | 스피커 출력의 BS.1770 음량(LUFS), 표본 사이 최댓값(dBTP), 좌우 상관, 목표 음량으로 가는 출력 이득 제안(최댓값 −1 dBTP 안) |
| `GET /api/world-events?node=&from=&to=&min_speed=&kind=strike\|slide&thing=&limit=` | 물체로 움직이는 세계(`mesh_view`의 `with1..4`, `bodies`)의 접촉 하나하나: 시각(초, 움직임 시계), 두 물체(세계의 부분 번호: 0 = 그 보기의 형상, 이어서 붙은 것 순서, −1 = 바닥·고정 고체), 부딪힘/미끄러짐, 속력(m/s), 위치(m), 물체별 움직임 방식·재질(`sound`). 같은 단계가 그려지고 울린다. 요청한 것만 돌려준다(시간·속력·종류·물체; `limit`을 넘으면 가장 센 것부터, 시간순). `raw`는 합치기 전 수, `total`은 거른 뒤 수. 응답의 `hash`·`revision`에 귀속(V2-IMPL-46). |

## 세계의 소리와 접촉 (`mesh_view` 0.1.41)

- 물체마다 `sound`(무엇으로 만들어졌나: glass, metal/brass, ceramic/porcelain, stone/marble/slate, wood, fabric/silk, leather, plastic, foam, rubber, paper, cardboard; 비면 소리 없음), `resonance`(울림 길이 배수), `sound_gain`. 세계의 보기에 `ground_sound`(바닥·고정 물체).
- 출력 `sounds` → `world_sound`(left, right): 모든 부딪힘과 미끄러짐이 그 재질의 측정된 모드(ThreeDWorld PyImpact, BSD-2)로 울린다. 같은 접촉은 위의 `/api/world-events`로 관측한다.

## 고치기

- `POST /api/commit` `{ commandId, expectedRevision, expectedHash, origin, label, ops }`. 같은 `commandId`의 재전송은 한 번만 적용된다. 호스트가 쓰는 접두어(`adopt- revert- frag- tool- layout- capture- apply- version-`)는 쓸 수 없다(400). 형상 식이 컴파일되지 않으면 422.
- 사람의 결정과 부딪치는 명령은 거절되지 않고 **대기 후보**가 된다(409 `conflict-pending`). 사람이 전부·일부를 채택하거나 거절한다(`/api/pending/<id>/adopt|reject`는 사람만). 부딪치는 경우:
  - 보호된 값(`protected`), 사람이 붙잡고 보호한 상태(`@state`)를 지우게 되는 명령(씨앗·모듈 교체·영역·시계·rebuild 값·상태 지우기·다시 붙잡기);
  - 고정된 노드(`pinned`)와 그 연결. 시계 변경은 상태를 가진 모든 노드를 건드리는 것으로 본다;
  - 사람의 조작 표면에 올라간 노드의 삭제·교체, override·시간 구간이 있는 노드의 모듈 교체.
- 에이전트가 할 수 없는 것(403 또는 `forbidden`): 보호 켜고 끄기, 사람의 조작 표면 바꾸기, 녹음(`/api/assets`), 선택적 되돌리기(`/api/revert`; 자기 마지막 단계의 undo는 됨), 제안 모듈의 적용·거절, 실행 링크.
- 그 밖의 쓰기: `/api/undo`·`/api/redo`, `/api/capture`(재생 중 상태 붙잡기), `/api/versions`(버전 저장)·`/api/versions/<id>/offer`(버전을 후보로 제안), `/api/fragments`(조각 저장·넣기; 보호된 상태가 든 조각은 사람만 넣는다), `/api/tools`(기록에서 도구 만들기·실행).

## 실시간 입력과 재현

`take`의 `live` 1은 "재생 중에는 녹음 대신 마이크"다. 배치 렌더·WAV·에이전트가 보는 모든 결과는 녹음을 쓴다. 그래서 에이전트의 실험은 재현된다. 관객의 실시간 소리는 화면의 재생에만 들어가고 호스트로 보내지지 않는다. 다만 그 소리가 움직이는 형상의 충돌은 화면이 움직임의 입력값(소리가 아니라 s1..s4 숫자)을 `POST /api/live-motion`으로 보내 호스트가 계산한다(작품에는 남지 않음). 실시간 입력은 실시간 그래프의 노드와 뷰에 닿는다. 배치에서 미리 계산하는 노드 중 `field_mesh`와 python 모듈은 녹음을 본다.

## 바뀌면 함께 고칠 것

이 표면이 바뀌면 이 문서와 `src/core/versions.ts`의 버전을 함께 바꾼다. 계약 파일이 바뀌면 `contracts/lce-01/SHA256SUMS`(`npm run versions`)가 바뀌고, RENAT AI의 `UPSTREAM.json`과 비교해 어긋남을 찾는다(LCE-01 변경은 RENAT AI와 함께 정한다).

## 식 언어 문법 (제약 디코딩)

`GET /api/grammar?kind=shape|number|motion` → `{ format: "gbnf", grammar, examples }`. 형상(`mesh_view` `shape`, vec3: `p`, `n`, `t`, `s1..s4`, `pi`), 수(f32), 움직임(`motion`, vec3: `p`, `v`, `r`, `l`, …)의 문법이다. llama.cpp 등에서 이 문법으로 디코딩하면 Table이 그 자리에서 컴파일하는 식만 나온다(타입 포함). 크기 한도(4000자, 1024부분, 깊이 64)는 디코더의 토큰 한도로 두고, Table은 그래도 컴파일 때 확인한다. 읽기 전용이며 에이전트도 쓸 수 있다.

## Act (짧은 글로 읽고 쓰기)

- `GET /api/act/grammar` — 제약 디코딩용 GBNF(모듈별 값 이름·종류까지).
- `GET /api/act/spec` — 문장과 모듈 이름(짧게). `?module=oscillator` — 그 모듈의 입력·출력·값.
- `GET /api/act` — 작품을 Act로(기본값과 다른 값만). `?around=a,b&depth=1` — 그 노드와 이웃만, 바깥 연결 수는 주석.
- `POST /api/act` `{ text, expected: { revision, hash }, origin, commandId?, dry?, replace?, around?, depth? }` — `replace: true`면 글이 작품 전체(또는 `around`/`depth`의 부분)의 모습이 된다(선언형). `probe: ["lp.out"]`를 함께 보내면 적용 뒤(또는 `dry`면 적용했을 때)의 그 출력 요약을 `probes`로 같이 돌려준다(바꾸고 보기를 한 번에). — 한 revision으로 적용, 답은 `{ ok, head, digest }`(예: `+osc ~lp.freq=900 +osc.out->lp.in`). 오류는 `422 { errors: [{ line, message }] }`이고 아무것도 바뀌지 않는다. 보호 충돌은 `/api/commit`과 같이 대기 후보.

시간 구간(사람 몫): `lp.freq @ 4..8 = 900`, `lp.freq @ 8..12 ramp 900..200 exp`, `osc.amp @ 0..2 *= 0.5`, `lp.freq @ none`.

반복(절차적 압축): `for i in 1..8: p{i} = oscillator(freq={110 * i}, amp={1 / i})` — 콜론 뒤가 비면 아래 더 들여쓴 줄들을 반복. `{…}`는 반복 이름의 사칙·나머지 계산. 반복에서 나오는 문장은 4096개까지.

```
osc = oscillator(freq=110, amp=0.6, shape=saw)
lp = filter(freq=800)
spk = audio_out(gain=0.4)
osc -> lp.in
lp.out -> spk.left, spk.right
```

## 한 출력의 요약 (probe)

`GET /api/probe?node=vca[&port=out][&segs=8][&format=json]` → 한 줄: 수준·최고값·음높이·밝기(영교차) 전체와 `segs` 구간별, 대략의 시작점(onset), 오디오면 가장 큰 구간의 부분음 셋(`partials 193 454 846Hz @2`, 비조화 몸체·종·막대에서 음높이 하나보다 많은 걸 말한다). 그 출력이 의존하는 노드만 렌더하고 나머지는 노드별 캐시를 쓴다. 바뀌는 것 없음. 예: `vca.out audio 48000/s 1s | rms -16dB peak 0.73 pitch 221Hz zc 132Hz | rms/4: -16 -16 -16 -16 | pitch/4: 220 220 220 220 | onsets 4 (0 0.25 0.5 0.75)`.

`GET /api/look?node=bar[&port=out1][&from=2][&to=2.5]` → PNG 800×404(오디오: 파형 + 로그 주파수 스펙트로그램, 초·100 Hz/1 kHz/10 kHz 표시, 기본 −80~0 dBFS 색 척도) 또는 800×194(제어 신호: 파형). `GET /api/listen?…`(같은 인자) → 그 출력 구간의 WAV(32비트 float, 모노). 축 정보는 `x-renat-axes` 헤더(JSON). 바뀌는 것 없음. 움직이는 형상(`points_motion`, 움직임 있는 `mesh_view`)은 `&view=motion[&frames=6]`으로 그 점들을 몇 시점에서 앞(x–z)·위(x–y)에서 본 필름 띠로 받는다(속도로 색칠, 같은 축척). probe 줄은 요약이고, 감각 자체가 필요할 때(비평·비교·"정말 그런가") 이것을 본다/듣는다. 실제로 보거나 듣지 않았으면 그렇다고 적는다.

구간 관측은 요청을 시작한 작품의 `X-Renat-Revision`과 `X-Renat-Hash`를 돌려준다. 작업이 바뀌면 서로 다른 버전의 그림과 소리를 조합하지 않는다. `from` 이상 `to` 미만의 샘플을 읽는다. 범위 초과, 빈 구간, 잘못된 수치, 중복 시간 인자는 409다. `x-renat-axes`를 URL 디코딩한 뒤 JSON으로 읽으면 실제 첫 샘플과 마지막 다음 샘플 시각이 나온다.

그림에서 파형 높이는 자동 조절하며 좌측 상단이 실제 피크다. 음향 스펙트럼은 구간 밖을 0으로 채우는 Hann 창을 쓴다. FFT 빈에 맞는 정현파의 피크가 1일 때 0 dBFS인 척도다. 기본 색 범위는 −80~0 dBFS이다. `&gain_db=40`은 −120~−40 dBFS를 표시하며 허용 범위는 −60~120 dB이다. 표시 이득은 WAV와 원본을 바꾸지 않는다. `top_dbfs`는 가장 밝은 색의 기준이다. 비정렬 주파수, 짧은 구간, 양 끝의 패딩에서는 에너지가 퍼질 수 있다. 이 값은 지각 음량이나 작품 평가가 아니다.

## 스튜디오 보기의 작품 값 (`mesh_view`)

- `render = plain | studio`
- 재질: `roughness`, `metalness`, `clearcoat`, `exposure`
- 알갱이: `grain`(반지름 m, 0이면 표면). 움직이는 점을 그 상태에서 바로 알갱이로 그린다.
- 하늘: `environment = room | sky`, `sun_elevation`, `sun_azimuth`(도, z 위), `clouds`(0–1), `haze`(1–20). 해 하나가 빛·반사·배경·그림자를 정한다.
- 숫자 값은 모두 시간 구간을 받는다. 예: `show.sun_elevation @ 0..6 ramp 30..4`, `show.sun_azimuth @ 0..6 ramp -60..-120`.
- 작품의 빛 식(`light`)과 색 식(`colour`)은 스튜디오에도 그대로 적용된다.
- 사람은 작업 화면에서 Alt+끌기로 해를 옮긴다(사람 리비전). 에이전트는 위 값을 Act나 명령으로 쓴다. 보호된 값이면 대기 후보가 된다.
- 결과를 보려면 사람이 찍은 영상의 프레임을 본다(아래). 에이전트가 GPU 그림을 직접 받는 길은 아직 없다.

## 영상 (읽기만)

- `GET /api/films`: 이 작품의 영상 목록(최신순). 각 항목에는 리비전·해시, `current`(지금 작품과 같은가), 노드, fps, 크기, 프레임 수, MP4 여부가 들어 있다.
- `GET /api/films/<id>/film.mp4|sound.wav|film.json|frame-00042.png`: 그 영상의 파일.
- 영상은 사람이 작업 화면에서 찍는다. 같은 리비전이면 같은 영상이 나온다(PC에서 바이트 단위로 확인). 에이전트는 찍을 수 없다(작품 폴더에 쓰는 일이므로). 에이전트가 할 수 있는 것은 프레임을 보고 소리를 들어 비평하는 것이다.
- 지금 작품과 다른 리비전의 영상(`current: false`)은 옛 작품의 기록이다. 그렇게 알리고 쓴다.

## Faust 프로그램 (`faust` 부품)

Act: `ks = faust(code="import(\"stdfaust.lib\");\nprocess = os.osc(220) * 0.2 <: _, _;")` — 입력 `in1, in2`(오디오), `k1..k4`(프로그램 컨트롤, 주소 순서; 버튼은 0.5 초과면 켬), 출력 `out1, out2`. 컨트롤은 이름으로도 연결한다: `env.out -> ks.freq`는 프로그램의 `freq` 컨트롤이 놓인 k 포트로 내려가고(주소 순서), 읽을 때도 이름으로 보인다. 이름이 없거나 다섯째 이후면 있는 이름과 함께 거부한다. `POST /api/faust/check { code }` → 컴파일만 해 보고 `{ ok, inputs, outputs, controls }` 또는 컴파일러 메시지. 한도: 프로그램 글 65,536자, 프로그램이 요구하는 메모리(지연선 등) 64 MB — 넘으면 이유와 함께 거부한다(편집 계약과 같은 엄격 원칙).

## 편집·미리 보기의 일관성

`GET /api/act`, `/api/probe`, `/api/render`의 `X-Renat-Revision`과 `X-Renat-Hash`는 해당 관측의 버전이다. 그 값으로 `expected`를 만든다. 충돌 후 자동으로 최신 버전에 덮어쓰지 않는다. `dry` 거절은 `409`, `ok: false`와 사유를 주며 거절된 계획의 측정값은 반환하지 않는다. 명령이 없는 경우에도 버전이 다르면 거절된다. `reused: true`의 `head`는 과거 영수증이며 현재 작품을 설명하지 않는다.

빈 글로 범위의 노드를 모두 없애거나 사람이 보호·캡처·개별 설정이 있는 노드를 교체할 때 `409 confirm-change`와 `affected`를 반환할 수 있다. 사용자가 영향을 확인했을 때만 같은 본문과 기대 버전에 `confirmChange: true`를 추가한다. 이 필드는 권한이나 보호 제약을 해제하지 않는다.

## 새 능력 가져오기 (LCE, 2026-12-16 V2-IMPL-91~96)
Table에 없는 창작 기능은 모듈 묶음으로 제안한다(`POST /api/proposals`). Table이 검증하고 사람이 적용한다. 에이전트는 적용할 수 없다.
- **묶음:** `module.json`(LCE-01 draft.2, 공유 도구로 봉인), `module.py`, `fixture.json`(자기 시험)과 선택 파일 `surface.json`.
  - 봉인할 파일은 `source.files`에 모두 적는다.
- **의존성:** `dependencies.lock`에 적은 패키지를 Table이 제안 시점에 받는다.
  - wheel만 받는다(소스뿐인 패키지는 받지 않는다).
  - 각 패키지의 라이선스를 그 패키지의 메타데이터에서 읽는다. copyleft이거나 라이선스를 알 수 없으면 거절하고, 사람이 검토하게 한다.
  - Windows에서는 WSL의 Python으로 받는다.
  - 받은 패키지는 샌드박스의 `/deps`에 읽기 전용으로 붙는다. 호스트가 `-I`로 돌기 때문에 모듈이 `sys.path`에 `/deps`를 직접 넣는다.
  - 작업자 프로세스에는 네트워크가 없다.
- **포트:** `signal`(control·audio)이 있다. `geometry.mesh`는 입력과 출력 모두 `{vertices, faces}`로 주고받는다.
- **원본과의 일치:** fixture는 원본 라이브러리를 직접 돌린 답과 비교하는 것이 좋다(방 응답 1e-9, 사슬 1e-9, 부피 1e-6).
- **목적에 맞춘 조작:** `surface.json`의 catalog는 `renat.panels/0.1`이다.
  - 종류: `plane`(평면도: 크기와 점), `xy`, `macro`(손잡이 하나로 여러 값을 각자의 from→to로 움직임).
  - 선언형이며 코드는 실행되지 않는다. 모듈이 선언한 숫자 파라미터에만 연결된다.
  - 사람은 "작품 패널로 두기"로 이 패널을 자기 것으로 가져가고, 다른 노드의 값을 더할 수 있다.
  - 작품 패널(`putSurface`)은 `macro`와 `plane`을 노드에 상관없이 받는다.
  - 목록에 없는 조작은 `widget`이다: `{kind:'widget', title, file:'<sealed .html>', binds:[숫자 파라미터…]}`.
    - 페이지는 출처 없는 샌드박스 iframe(`allow-scripts`만)에서 돌고, CSP가 네트워크·외부 자원을 막는다(64 KB까지).
    - 페이지는 `{type:'ready'}`를 보내면 `{type:'state', params}`(값, 범위, 보호 여부)를 받는다.
    - `reads:[출력 포트…]`를 선언하면 자기 노드의 signal 출력만 읽기 전용으로 받는다: `{type:'outputs', duration_s, outputs:{id:{length,min,max,lo[],hi[],last}}}` (렌더가 올 때마다).
    - 끌기 중에는 `{type:'gesture', active:true}`, 놓으면 `active:false`를 보낸다. 그동안 검사기는 다시 그리지 않는다(최대 10초).
    - 값을 바꾸려면 `{type:'set', values}`를 보낸다. 사람의 손이 틀 안에 있을 때(틀이 포커스를 가질 때)만 읽고, 150 ms마다 한 편집으로 모아 쓴다.
    - MCP Apps(`io.modelcontextprotocol/ui`, 2026-01-26) 방식으로도 말할 수 있다: `ui/initialize` → `ui/notifications/initialized` 후 `tool-input`/`tool-result`를 받고, `tools/call`의 `set_params {values}`로 값을 바꾼다(같은 규칙). 공식 SDK(`@modelcontextprotocol/ext-apps`)로 쓴 화면이 그대로 돈다. 패널에 `sdk: "mcp-apps"`를 쓰면 Table이 가진 SDK가 `window.McpApps`로 먼저 실린다(화면에 SDK를 넣지 않아도 됨). 끌기 붙잡기는 `renat/notifications/gesture {active}`.
    - 틀이 자기 자신을 다른 곳으로 이동시키면 그 자리에서 멈추고 이 작업 동안 다시 열지 않는다. WebRTC는 쓸 수 없다. Table은 선언한 파라미터만, 유한한 숫자만, 범위 안으로 잘라서, 보호되지 않은 것만 사람의 커밋으로 받는다.
- **실시간:** Python은 일괄 렌더로 돈다. 오디오 스레드에서 들려야 하는 것은 두 가지 방법이 있다.
  - Faust나 식 언어 텍스트로 넣는다.
  - 모듈이 데이터를 계산하고 네이티브 노드가 그것을 연주한다. 예: 임펄스 응답 → `convolve.ir` (128샘플 지연, 첫 블록부터 정확).
- **능력 보고:** `GET /api/capabilities/report` — 출처(origin 주장)별 제안·검증·시험·적용 수, 자체 UI 포함 수, 걸린 시간, 실패 원인. 개발 세션(`ai:dev-session`)과 RENAT AI(`ai:renat`…)를 나눠 평가하는 근거.
- **미리보기:** `POST /api/proposals/:id/trial`은 작품을 바꾸지 않고 사본에서 노드 출력과 스피커 소리를 잰다.
  - 효과(오디오 입력과 출력이 있는 모듈)는 사본에서 원래 그 자리에 끼워 넣어 들린다: 입력 원천에서 스피커로 가던 연결이 모듈을 거친다.

## 모듈 보기를 만드는 쪽을 위한 안내와 관측 (2026-12-17, V2-IMPL-118)
- `GET /api/views/guide`: 모듈 보기(MCP Apps 페이지)를 쓰는 쪽이 알아야 할 Table의 규칙을 데이터로 줍니다. 사람, 개발 세션, RENAT AI 누구에게나 같습니다. 내용은 다음과 같습니다.
  - 계약: 값은 `{value, min, max, label, protected}` 기록으로 오고, `set_params`에는 숫자만 보냅니다.
  - 손 규칙, 샌드박스, 크기.
  - 디자인 규칙 10개.
  - 토큰: 표준 이름과 Table 이름.
  - 기본 CSS와 뼈대 페이지.
  - 페이지와 같은 원천(`tokens.ts`, 프레임 호스트)에서 만들어집니다.
- `GET /api/capabilities/report` → `views[]`: 이 호스트가 실행되는 동안 사람이 각 모듈 보기를 어떻게 썼는지 보여 줍니다.
  - 항목: 보임, 핸드셰이크, 손이 들어온 횟수, 호출, 적용, 거절과 그 이유, 페이지가 던진 오류.
  - 한 줄 판정(verdict)이 붙습니다.
  - 페이지가 `POST /api/views/observe`로 보고합니다(사람 페이지만). 크기 제한이 있습니다.
- 모듈 보기 안에는 Table의 글꼴(Table View Sans: Pretendard의 라틴 부분집합, 이름을 바꿈, OFL)이 `data:`로 들어갑니다. `--font-sans`로 씁니다. 바깥 연결은 여전히 없습니다.
