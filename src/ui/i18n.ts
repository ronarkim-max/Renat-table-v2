/**
 * English for the page, as a layer over the Korean source text (V2-IMPL-108).
 *
 * The page is written in Korean, and Korean stays the default: the checks drive it by its Korean words. English is
 * chosen by the person (`?lang=en`, or "English" in the palette) and remembered in this browser. The layer replaces
 * whole strings it knows (a button's word, a hint, a placeholder) wherever they appear, now or later, and leaves
 * the rest alone: a sentence built with values (a node's name, a count) stays Korean until it gets its own entry.
 * It is one table, so a missing word is one line to add, and the source text is never edited to suit it.
 */

export type Lang = 'ko' | 'en'

const EN: Record<string, string> = {
  "스튜디오 (작품)": "Studio (default)",
  "AI와 자동화가 바꾸지 못하게 보호": "Protect this value from AI and automation",
  "기본값 대비 비율(x1.5), 차이(+100), 또는 고정 매핑(map 0:0, 100:50, 1000:2000)을 겁니다. 기본값이 바뀌어도 유지됩니다": "Set a multiplier (x1.5), offset (+100), or mapping (map 0:0, 100:50, 1000:2000). The rule still applies when the default changes.",
  "시간 구간에서만 값을 바꿉니다: 예) 2-4=2000; 5-6*0.5; 0-8=200~4000 (8초 동안 200에서 4000으로); 0-8=200~4000 exp (같은 비율로); 0-2=0~1 smooth (부드럽게) (초)": "Override a value for a time range in seconds. Examples: 2-4=2000; 5-6*0.5; 0-8=200~4000 (linear ramp); 0-8=200~4000 exp (exponential ramp); 0-2=0~1 smooth (ease in and out).",
  "p = 그대로 · p 위치 · n 법선 · t 시간 · s1..s4 신호": "p preserves the shape. p: position · n: normal · t: time · s1..s4: signals",
  "비우면 색조 · p 위치 · n 법선 · t 시간 · s1..s4 신호": "Leave blank to use the hue. p: position · n: normal · t: time · s1..s4: signals",
  "비우면 멈춤 · p 위치 · v 속도 · r 쉬는 자리 · l 이웃 · t 시간 · s1..s4 신호": "Leave blank for no motion. p: position · v: velocity · r: rest position · l: neighbors · t: time · s1..s4: signals",
  "비우면 고정된 빛 · p 그려진 위치 · n 그려진 법선 · t 시간 · s1..s4 신호 → 빛 쪽 벡터(길이 = 세기)": "Leave blank for fixed lighting. p: rendered position · n: rendered normal · t: time · s1..s4: signals → vector toward the light (length sets intensity)",
  "비우면 부딪칠 것 없음(움직임 식과 함께 씀) · p 위치 · t 시간 · s1..s4 신호 → 표면까지 거리(안쪽은 음수), 예: p.z + 1 = z −1의 바닥": "Leave blank for no collisions. Use with a motion expression. p: position · t: time · s1..s4: signals → signed distance (negative inside). Example: p.z + 1 places the floor at z = −1.",
  "식 맞음 · p 재질 속 위치 · n 법선 · t 시간 · s1..s4 신호 · noise fbm cells → 화소마다 색(선형 rgb)": "Valid expression. p: material coordinates · n: normal · t: time · s1..s4: signals · noise, fbm, cells → pixel color (linear RGB)",
  "비우면 매끈함 · p 재질 속 위치 · n 법선 · t · s1..s4 · noise fbm cells → 높이(m), 기울기가 음영을 바꿈": "Leave blank for a smooth surface. p: material coordinates · n: normal · t: time · s1..s4 · noise, fbm, cells → height (m). Slope affects shading.",
  "비우면 고른 재질 · p 재질 속 위치 · n 법선 · t 시간 · s1..s4 신호 · noise fbm cells → 화소마다 색(선형 rgb)": "Leave blank to use the selected material. p: material coordinates · n: normal · t: time · s1..s4: signals · noise, fbm, cells → pixel color (linear RGB)",
  "비우면 붙잡지 않음 · p 쉬는 자리 → 0보다 크면 그 꼭짓점을 그 자리에 붙잡음, 예: p.y - 0.49 = 한 끝": "Leave blank for no pins. p: rest position → positive values pin the vertex. Example: p.y - 0.49 pins one edge.",
  "비우면 멈춤 · p 바닥 위의 자리(m) · t · s1..s4 · noise fbm cells → 화소마다 색": "Leave blank for no motion. p: floor position (m) · t: time · s1..s4 · noise, fbm, cells → pixel color",
  "비우면 멈춤 · p 바닥 위의 자리(m) · t · s1..s4 → 높이(m)": "Leave blank for no motion. p: floor position (m) · t: time · s1..s4 → height (m)",
  "비우면 멈춤 · p 재질 속 위치 · n 법선 · t 시간 · s1..s4 신호 · noise fbm cells → 표면이 내는 빛(선형 rgb, 1 = 흰 종이 밝기)": "Leave blank for no emission. p: material coordinates · n: normal · t: time · s1..s4: signals · noise, fbm, cells → emitted light (linear RGB, 1 = white paper)",
  "비우면 멈춤 · p 위치 · v 속도 · r 쉬는 자리 · t 시간 · s1..s4 신호 → 이 세계의 모든 것에 더해지는 힘(가속도, m/s²)": "Leave blank for no motion. p: position · v: velocity · r: rest position · t: time · s1..s4: signals → acceleration applied to all objects (m/s²)",
  "탐색 시작값": "Search minimum",
  "탐색 끝값": "Search maximum",
  "후보 수": "Number of candidates",
  '한국어': '한국어', '언어 / Language': 'Language',
  '충돌 시점': 'Impacts', '충돌 시점 확인 중…': 'Loading impacts…',
  '작업': 'Workspace', '노드': 'Node', '전체': 'All',
  '편집 영역': 'Editing sections', '입력 · 반복 · 내보내기': 'Input · Loop · Export', '신호 보기': 'Signals', '속성': 'Properties',
  '작업 화면': 'Workspace mode', '감상': 'Preview', '한 프레임 전': 'Previous frame', '한 프레임 뒤': 'Next frame',
  '재생 위치 입력': 'Go to time', '이동할 시간(초)': 'Jump to seconds', '현재 위치 표시': 'Add marker at playhead',
  // transport and groups
  '재생': 'Play', '소리 켜기': 'Enable audio', '입력': 'Input', '녹음': 'Record', '카메라': 'Camera', '말로': 'Talk',
  '실시간 입력': 'Live input', '듣기': 'Listen', '구간 반복': 'Loop', '남기기': 'Capture & export', '붙잡기': 'Capture', '음량': 'Loudness',
  '재생 중 편집': 'Live editing', '반영': 'Apply', '즉시': 'Immediately', '다음 1초 경계': 'At the next second',
  '보류 (직접 반영)': 'Hold (apply by hand)', '보류된 변경 반영': 'Apply held changes', 'AI 멈춤': 'Stop AI',
  '보내기': 'Send', '찾기': 'Find', '되돌리기': 'Undo', '다시 실행': 'Redo', '듣는 중': 'Listening',
  '되돌리기 (Ctrl+Z)': 'Undo (Ctrl+Z)', '다시 실행 (Ctrl+Shift+Z)': 'Redo (Ctrl+Shift+Z)',
  '반복 시작': 'Loop start', '반복 시작(초)': 'Loop start (s)', '반복 끝(초)': 'Loop end (s)',
  // regions
  '구조': 'Graph', '노드 추가': 'Add node', '모듈 추가': 'Add module', '자동 배치': 'Auto-arrange', '노드 그래프': 'Node graph',
  '흐름': 'Flow', '시간': 'Time', '결과': 'Result', '편집': 'Edit', '시간선의 흐름': 'Timeline flow',
  '글로 보기': 'Source code', '작품 전체': 'Entire project', '작품의 글 표기': 'Project source code', '다시 읽기': 'Reload code',
  '글대로 바꾸기': 'Apply changes', '창작 의도': 'Intent', '새 기능 제안': 'Proposals', '아직 제안이 없습니다.': 'No proposals yet.',
  '버전': 'Versions', '지금 상태를 버전으로 저장': 'Save version', '도구': 'Tools', '붙잡은 순간': 'Captures',
  '조각': 'Fragments', '고른 노드를 조각으로 저장': 'Save selection as fragment', '기록': 'History', '제안과 기록': 'Proposals and history',
  '충돌 대기 · 후보': 'Pending changes', '재생 막대 위치에서': 'At the playhead',
  // inspector words
  '보호': 'Protect', '보호됨': 'Protected', '비율': 'Ratio', '구간': 'Ranges', '곡선': 'Curve', '노드 고정': 'Pin node',
  '고정': 'Pin', '관계 고정': 'Relations', '상태': 'State', '포트': 'Ports', '보기 · 듣기': 'View · listen',
  '출처와 실행': 'Source and runtime', '재생 위치의 상태 고정': 'Pin the state at the playhead', '처음 상태에서 시작': 'Starts from its first state',
  '스튜디오': 'Studio', '영상': 'Export video', '여기부터 도구로': 'Create tool from here', '값 탐색 · 영향 보기': 'Explore values · effects',
  // hints and empty states
  '재생 중 구조 편집의 반영 시점': 'When structure edits reach the sound while playing',
  '보류해 둔 구조 변경을 지금 소리에 반영합니다': 'Applies the held structure edits to the sound now',
  '재생 중 "붙잡기"를 누르면 앞 8초가 여기 남습니다.': 'Press "Capture" while playing to keep the last 8 seconds here.',
  '녹음이 아닙니다. 소리는 남겨 둔 버전으로 다시 계산합니다': 'Not a recording: the sound is computed again from the kept version',
  '지금 상태에 이름을 붙여 둡니다. 작업은 그대로 이어집니다.': 'Save a named version and keep editing.',
  '지금 작품의 소리 전체를 WAV(32비트 float)로 받습니다': 'Export the full mix as a 32-bit float WAV file.',
  '할 수 있는 모든 것을 이름으로 찾아 실행합니다 (Ctrl+K)': 'Find anything you can do, by name, and do it (Ctrl+K)',
  '글이 말하는 대로 바꿉니다. 한 번의 되돌리기로 취소할 수 있습니다': 'Apply the code to your project. Undo reverts the entire edit.',
  '실시간 오디오 실행 (AudioWorklet) · 단축키 Space': 'Real-time audio (AudioWorklet) · Space',
  '출력 포트에서 입력 포트로 끌어 연결 · 선택 후 Delete로 삭제': 'Drag from an output to an input to connect · Delete removes the selection',
  '지금 작품(선택한 노드가 있으면 그 노드와 이웃)을 글로 다시 읽습니다': 'Reload the project code, or just the selected node and its neighbors.',
  '재생 중 구조를 바꿀 때 소리에 반영되는 시점. 기록은 즉시 저장됩니다.': 'When a structure change made while playing reaches the sound. History is saved at once.',
  '시간 구간이 있는 값 전부. 줄을 누르면 그 위치로 가고 그 곡선을 엽니다': 'Every value with time ranges. A row takes you there and opens its curve',
  '만들고 싶은 것을 말하세요 — RENAT AI가 연구해 새 기능으로 제안합니다': 'Say what you want to make. RENAT AI studies it and proposes a new feature',
  '스피커로 가는 소리의 최대 크기(직전 0.1초). 0 dBFS를 넘으면 잘립니다': 'Peak level going to the speakers (last 0.1 s). Above 0 dBFS it clips',
  '기록의 "여기부터 도구로"를 누르면 그 뒤 편집을 다른 노드에도 쓸 수 있습니다.': 'Choose "Create tool from here" in History to reuse the following edits on other nodes.',
  '저장한 버전을 듣는 중입니다. 누르면 지금 작품의 소리로 같은 위치에서 돌아갑니다': 'Listening to a saved version. Press to return to the current work at the same point',
  'Shift를 누른 채 노드를 여러 개 고르고 저장하면 다른 작품에도 넣을 수 있습니다.': 'Shift-click to select multiple nodes, then save them for use in other projects.',
  '한 노드만 듣는 중입니다. 누르면 작품의 스피커 출력으로 돌아갑니다(작품은 바뀌지 않음)': 'Soloing one node. Click to hear the full mix again.',
  '지금 작품의 소리가 얼마나 큰지 잽니다(BS.1770 음량, 표본 사이 최댓값). 바꾸지는 않습니다.': 'Measure loudness and true peak (BS.1770) without changing the mix.',
  '재생 위치 앞 8초(이 revision)를 붙잡아 둡니다. 나중에 다시 듣거나 WAV로 받을 수 있습니다.': 'Save the previous 8 seconds from this revision for playback or WAV export.',
  'AI가 하던 일을 멈춥니다. 그 전에 준비한 변경은 적용되지 않고, AI는 지금 작품을 다시 읽고 이어갑니다': 'Stop the current AI task and discard its pending changes. The AI will read the updated project before continuing.',
  '신호 흐름대로 왼쪽에서 오른쪽으로 배치합니다. Shift로 고른 노드가 있으면 그것만. 되돌리기 한 번으로 취소.': 'Arrange nodes from left to right in signal order. Shift-click to limit this to selected nodes. Undo restores the layout.',
  "마이크를 녹음해 작품에 넣습니다. 다시 누르면 멈추고, 녹음은 작품 폴더(assets)에 저장되어 '녹음' 노드가 됩니다": 'Records the microphone into the work. Press again to stop; the take is saved in the project folder (assets) as a recording node',
  "재생하는 동안 마이크(관객, 방)를 '실시간'으로 표시한 녹음 노드 대신 들려줍니다. 렌더와 내보내기는 녹음을 그대로 씁니다": 'While playing, the microphone (audience, room) replaces recording nodes marked live. Renders and exports keep the recording',
  '카메라의 밝기와 움직임을 초당 60번 기록해 작품에 넣습니다(영상은 저장하지 않음). 다시 누르면 멈추고, 제어 신호 노드 두 개가 됩니다': 'Records the camera\'s brightness and movement 60 times a second into the project (no video is kept). Press again to stop; it becomes control signal nodes',
  '아직 적용하지 않은 변경입니다(AI 변경이 보호된 값·최신 편집과 겹쳤거나, 버전을 되가져오려는 경우). 고른 항목만 채택하거나 거절하세요.': 'Changes not applied yet (an AI change met a protected value or a newer edit, or a version is being brought back). Accept or refuse the ones you pick.',
  '이 구간을 반복해 듣습니다. 매번 처음부터 재생했을 때 그 위치의 소리로 시작합니다(작품은 바뀌지 않음). 신호 줄에서 Shift를 누른 채 끌어도 구간을 고릅니다': 'Loops this range. Each pass starts with the sound that place has when played from the start (your project stays unchanged). Shift-drag on a signal lane also picks a range',
  'AI와 말로 함께 작업합니다. 말과 목소리는 이 컴퓨터 안에서만 처리됩니다(밖으로 보내지 않음). 말을 시작하면 AI는 말과 하던 일을 멈추고 듣습니다. 가리키는 것이 "이것"입니다. 음성 인식: SenseVoice (FunAudioLLM), 음성: Supertonic 3 (Supertone Inc.), 실행: sherpa-onnx (k2-fsa)': 'Work with the AI by voice. Speech stays on this computer (nothing is sent out). When you start talking, the AI stops talking and working and listens. What you point at is "this". Speech recognition: SenseVoice (FunAudioLLM), voice: Supertonic 3 (Supertone Inc.), runtime: sherpa-onnx (k2-fsa)',
  'RENAT AI가 연결되어 있지 않습니다 — 작품은 모두 직접 편집할 수 있습니다': 'RENAT AI is offline. You can still edit the project manually.',
  '아직 제안이 없습니다. 입력줄에 아이디어를 적으면 RENAT AI가 연구해 새 모듈로 제안합니다.': 'No proposals yet. Write an idea in the input line and RENAT AI studies it and proposes a new module.',
  '재생 위치 ±1초': 'Playhead ±1 s', '× 비율 유지': '× keep ratio', '언어': 'Language', '영어로 보기': 'Switch to English',
  '화살표로 노드를 옮겨 고릅니다. Alt와 함께 누르면 연결을 따라갑니다. Enter는 검사기로, Delete는 삭제. 연결은 Ctrl K에서 잇기로 찾습니다.': 'Arrows move the selection between nodes; with Alt they follow the wires. Enter goes to the inspector, Delete removes. Find connections under Connect in Ctrl K.',
  '이어지는 노드가 없습니다': 'Nothing follows this node', '들어오는 연결이 없습니다': 'Nothing comes into this node',
  '잇기': 'Connect', '결과와 구조의 경계': 'Boundary between result and structure',
  '끌어서 결과와 구조의 크기를 나눕니다. 두 번 누르면 처음대로': 'Drag to share the space between result and structure. Double-click to reset',
  // messages (toasts)
  'AI를 멈췄습니다. 준비하던 변경은 적용되지 않습니다': 'Stopped the AI. The changes it was preparing are not applied',
  'Audio out 노드를 연결하면 소리가 납니다': 'Connect an Audio out node to hear sound',
  'RENAT AI가 연구를 시작했습니다. 제안이 오면 오른쪽에 표시됩니다.': 'RENAT AI has started on it. Its proposal will appear on the right.',
  'map 입력:출력, 입력:출력 … 처럼 적어 주세요': 'Write it as map in:out, in:out …',
  'x1.5 · +100 · map 0:0, 100:50 처럼 적어 주세요': 'Write it as x1.5 · +100 · map 0:0, 100:50',
  '구간 반복을 시작하지 못했습니다': 'Could not start the loop',
  '구조 변경은 기록되었고, 소리는 "보류된 변경 반영"을 누를 때까지 그대로입니다.': 'The structure change is saved; the sound stays as it is until you press "Apply held changes".',
  '녹음된 소리가 없습니다': 'Nothing was recorded',
  '되돌리지 않았습니다': 'Not undone',
  '듣던 노드가 없어져 스피커 출력으로 돌아갔습니다': 'The node you were listening to is gone; back to the speakers',
  '들을 항목을 하나 이상 고르세요': 'Pick at least one item to listen to',
  '먼저 "소리 켜기"를 누르세요': 'Press "Sound on" first',
  '먼저 노드를 고르세요 (Shift를 누른 채 누르면 여러 개).': 'Select a node first (Shift-click for several).',
  '먼저 재생을 시작하세요': 'Start playing first',
  '반복 구간이 비었습니다(끝이 시작보다 커야 합니다)': 'The loop is empty (the end must come after the start)',
  '새 기능을 작품에 적용했습니다. 되돌리기로 취소할 수 있습니다.': 'Applied the new feature to the work. Undo takes it back.',
  '소리가 거의 없습니다(−70 LUFS 아래)': 'Almost silent (below −70 LUFS)',
  '소리를 켜면 이 구간을 반복합니다': 'Turn the sound on to loop this range',
  '손 모델을 쓸 수 없어 몸 전체 움직임만 기록합니다': 'The hand model is not available; recording whole-body movement only',
  '이 노드는 들을 수 없습니다(오디오 속도로 실시간 실행되는 출력만 들을 수 있습니다)': 'This node cannot be heard (only outputs running in real time at audio rate can)',
  '이 버전은 오디오 표본률이 달라 바로 바꿔 들을 수 없습니다': 'This version has a different sample rate and cannot be switched to directly',
  '잴 항목을 하나 이상 고르세요': 'Pick at least one item to measure',
  '지금 값으로는 비율을 정할 수 없습니다(0으로 나눔)': 'No ratio from the current value (division by zero)',
  '채택할 항목을 하나 이상 고르세요': 'Pick at least one item to accept',
  '채택했습니다. 되돌리기로 취소할 수 있습니다.': 'Accepted. Undo takes it back.',
  '카메라 영상을 받지 못했습니다': 'No picture from the camera',
  '호스트에 다시 연결되었습니다.': 'Connected to the host again.',
  '해에 시간 구간이 있어 끌어서 바꾸지 않습니다. 검사기에서 구간을 고치세요': 'The sun has time ranges, so dragging does not change it. Edit the ranges in the inspector',
  '하늘(environment = sky)일 때 Alt+끌기로 해를 옮길 수 있습니다': 'With a sky (environment = sky), Alt-drag moves the sun',
  '연결은 출력(오른쪽 점)에서 입력(왼쪽 점)으로 끕니다': 'Wires run from an output (right dot) to an input (left dot)',
  '사람이 멈춰서 AI의 이 작업은 적용하지 않았습니다': 'You stopped the AI before it applied this change.',
  // refusals (REFUSAL in main.ts)
  '지연 없는 순환이 생기는 연결입니다. 되먹임에는 연결 지연이 필요합니다': 'This wire makes a loop with no delay. Feedback needs a delay on the wire',
  '연결 지연은 1 이상의 정수 표본이고, 60초를 넘을 수 없습니다': 'A wire delay is a whole number of samples, 1 or more, and at most 60 seconds',
  '새 버전에는 이 연결이 쓰는 포트가 없습니다. 그 연결을 먼저 지우세요': 'The new version has no port this wire uses. Remove the wire first',
  '시계 설정(속도·길이)이 허용 범위를 벗어났습니다': 'The clock settings (rate, length) are out of range',
  '이 노드는 실행 영역(제어/오디오)을 고를 수 없습니다': 'This node cannot choose where it runs (control or audio)',
  '쓸 수 없는 ID입니다(영문자로 시작, 영문·숫자·_·-, 64자까지)': 'Not a usable ID (starts with a letter; letters, digits, _ and -; up to 64)',
  '이름이 너무 깁니다(120자까지)': 'The name is too long (up to 120 characters)',
  '제목이 너무 깁니다(200자까지)': 'The title is too long (up to 200 characters)',
  '노드 위치가 잘못됐습니다': 'The node position is not valid',
  '시드는 정수여야 합니다': 'The seed must be a whole number',
  '고정할 상태 값이 잘못됐습니다': 'The state to pin is not valid',
  '고정할 상태가 너무 큽니다': 'The state to pin is too large',
  '이 상태는 지금 모듈 버전의 것이 아닙니다': "This state is not from the module's current version",
  '이 노드에는 고정할 상태가 없습니다': 'This node has no state to pin',
  '등록된 모듈 정보가 맞지 않습니다': 'The registered module details do not match',
  '이 모듈을 찾을 수 없습니다': 'This module cannot be found',
  '그런 값이 없습니다': 'No such value',
  '그 관계 고정이 이제 없습니다': 'That relation is gone',
  '알 수 없는 변경입니다': 'Unknown change',
  '그 화면 요소가 없습니다': 'That control is gone',
  '화면 요소를 그 값에 묶을 수 없습니다': 'That control cannot be bound to that value',
  '화면 요소 목록에 없는 종류입니다': 'That kind of control is not in the list',
  '허용 범위나 형식을 벗어난 값입니다': 'The value is out of range or in the wrong form',
  '보호된 값입니다. 먼저 보호를 풀어야 바뀝니다': 'This value is protected. Unprotect it first to change it',
  '고정된 노드입니다': 'This node is pinned',
  '이 주체에게 허용되지 않은 변경입니다': 'This change is not allowed for whoever made it',
  '고정한 관계를 깨는 변경입니다': 'This change breaks a relation you fixed',
  '그 입력에는 이미 연결이 있습니다': 'That input already has a wire',
  '이 모듈을 쓰는 노드가 있습니다': 'Nodes use this module',
  '그 노드가 이제 없습니다(다른 곳에서 바뀌었을 수 있습니다)': 'That node is gone (it may have changed elsewhere)',
  '그 연결이 이제 없습니다': 'That wire is gone',
  '그런 포트가 없습니다': 'No such port',
  '같은 ID의 노드가 이미 있습니다': 'A node with this ID exists',
  '같은 ID의 연결이 이미 있습니다': 'A wire with this ID exists',
  '이 작품에 등록되지 않은 모듈입니다': 'This module is not registered in this project',
  '그 사이 작품이 바뀌었습니다. 다시 불러왔습니다': 'The project changed. The latest version has been loaded.',
  '명령을 읽을 수 없습니다': 'The command cannot be read',
  '잘못된 변경입니다': 'Not a valid change',
  '이 단계는 따로 되돌릴 수 없습니다': 'This step cannot be undone on its own',
  '되돌릴 것이 없습니다': 'Nothing to undo',
  '이 작품에 넣을 수 없습니다': 'Cannot add this item to the project.',
  '역할에 맞지 않는 노드입니다': 'This node does not fit the role',
  '등록되지 않은 도구입니다': 'Not a registered tool',
  '사람이 결정해야 하는 일입니다': 'This is for a person to decide',
  '바로 적용하지 않고 사람의 결정을 기다리는 후보로 두었습니다': 'Kept as a candidate for a person to decide, not applied',
  '종류가 다른 것끼리입니다(예: 소리와 영상). 사이에 바꾸는 노드를 넣어 이으세요': 'Different kinds (e.g. sound and picture). Put a converting node between them',
  '빠르기가 다른 신호입니다(소리와 제어). 받는 노드를 소리 빠르기로 바꾸거나, 사이에 바꾸는 노드를 넣으세요': 'Signals at different rates (sound and control). Switch the receiving node to audio rate, or put a converting node between them',
  '단위가 맞지 않습니다(예: Hz와 초). 맞는 입력을 고르거나 사이에 바꾸는 노드를 넣으세요': 'The units do not match (e.g. Hz and seconds). Pick a fitting input or put a converting node between them',
  '단위를 바꿔야 이어집니다. 사이에 배율 노드를 넣으세요': 'The units need converting to connect. Put a scaling node between them',
  '이 작품에 필요한 모듈이 없습니다': 'A module this project needs is missing',
  '계산하지 못했습니다': 'Could not compute',
  '앞선 노드가 계산되지 않아 이 노드도 계산하지 못했습니다': 'An earlier node did not compute, so this one could not either',
  '바꿀 것이 없습니다': 'Nothing to change',
  'AI가 만든 모듈': 'AI-written module', '외부 모듈': 'Outside module',
  '작품': 'Projects', '작품 목록으로 (이 작품은 저장되어 있습니다)': 'Back to projects (changes saved)',
  // starters of an empty work
  '소리 하나': 'A sound',
  '오실레이터를 스피커에 잇습니다': 'An oscillator into the speakers',
  '형태 하나': 'A form',
  '수식으로 정한 형태를 빛 아래 놓습니다': 'A form defined by a formula, under light',
  '소리가 형태를 움직이게': 'Sound that moves a form',
  '느린 떨림 하나가 소리의 크기와 형태의 부풂을 함께 움직입니다': 'One slow swing moves both the loudness of a sound and the swell of a form',
  '녹음으로': 'From a recording',
  '마이크로 소리를 받아 첫 노드로 둡니다': 'Takes sound from the microphone as the first node',
  '글로 쓰기': 'By writing',
  '오른쪽 글 보기에 직접 적습니다': 'Write it yourself in the text view on the right',
  '빈 작품입니다. 무엇부터 시작할까요?': 'An empty work. Where do you want to start?',
  '무엇으로 시작해도 글과 노드로 그대로 고칠 수 있고, 되돌리기 한 번으로 취소됩니다.': 'Whatever you start with stays editable as text and as nodes, and one undo takes it back.',
  '이 작품': 'Project settings',
  // the project inspector and focus
  '이름': 'Name',
  '길이': 'Duration',
  '제어 표본률': 'Control rate',
  '오디오 표본률': 'Sample rate',
  '노드나 결과를 고르면 그 조작 도구가 여기에 나옵니다.': 'Select a node or a result to see its controls here.',
  '작품의 이름. 시작 화면과 창 제목에 씁니다': 'The name of the work, shown on the start page and the window',
  '작품 전체의 길이(초)': 'The length of the whole work (seconds)',
  '제어 신호를 계산하는 빠르기(초당 횟수)': 'How often control signals are computed (per second)',
  '소리를 계산하는 빠르기. 보통 48000': 'How often sound is computed. Usually 48000',
  '옆 패널 펴기': 'Show side panels',
  '집중 보기 (옆 패널 접기)': 'Focus (fold side panels)',
  '\\ 키': '\\ key',
  '집중 보기: 옆 패널을 접었습니다(\\ 로 다시 폅니다)': 'Focus: side panels folded (\\ shows them again)',
  '옆 패널을 다시 폈습니다': 'Side panels shown again',
  '펼치기': 'Open',
  '접기': 'Fold',
  '이 형태는 아래 보기에 쓰입니다. 원래 형태를 따로 볼 때 펼칩니다': 'This form is used by a view below. Open it to see the form on its own',
  'RENAT AI 연결 안 됨': 'RENAT AI not connected', 'RENAT AI가 연결되어 있지 않습니다. 작품은 모두 직접 편집할 수 있습니다': 'RENAT AI is offline. You can still edit the project manually.',
  '종류': 'Kind',
  '단위': 'Unit',
  '빠르기': 'Rate',
  '연결': 'Connection',
  '선택': 'optional',
  '노드 삭제': 'Delete node',
  '소스 보기': 'Show source',
  '쓰이지 않는 출력입니다. 볼 때 펼칩니다': 'An output nothing uses. Open it to see it',
  '바뀐 것 없음': 'Nothing changed',
  '적용하지 않았습니다. 편집한 글을 유지합니다.': 'Not applied. Your edited text is kept.',
  '그 사이 작품이 바뀌어 적용하지 않았습니다. 편집한 글은 남아 있습니다. 필요한 부분을 복사한 뒤 다시 읽어 주세요.': 'The project changed. Your edits are still here. Copy them before reloading the code.',
  '바꾸지 못했습니다': 'Could not change it',
  // inspector and side panels (12-17)
  '영상 보기': 'Preview video',
  '(연결 안 함)': '(not connected)',
  'AI와 자동화가 이 관계를 깨는 변경을 하면 적용하지 않고 충돌 대기로 둡니다. 지금 값으로 비율·차이를 정합니다': 'A change by the AI or automation that breaks this relation is not applied but kept waiting. The ratio or difference is taken from the current values',
  'AI와 자동화가 이 노드의 값·연결·모듈을 바꾸거나 지우지 못하게 합니다(제안은 충돌 대기로 남습니다)': "Stops the AI and automation from changing or removing this node's values, wires or module (their proposals wait)",
  'MP4와 함께 PNG 프레임을 남깁니다(후반 작업용). 끄면 MP4가 모든 프레임을 담았는지 확인한 뒤 지웁니다': 'Keeps PNG frames with the MP4 (for post-production). Off: they are removed once the MP4 is checked to hold every frame',
  '같은 값과 연결로 새 버전 모듈로 바꿉니다. 실행 상태(위상 등)는 처음부터 시작합니다. Undo로 되돌릴 수 있습니다': 'Switches to the new module version with the same values and wires. Running state (phase etc.) starts over. Undo takes it back',
  '같은 값을 두 번 고를 수 없습니다': 'This value is already selected.',
  '거절': 'Refuse',
  '고른 항목 듣기': 'Audition selection',
  '고른 항목 재기': 'Measure selection',
  '고른 항목 채택': 'Apply selection',
  '끌기: 램프 끝점·막대 높이·구간 가장자리 · Shift: 값만 · 빈 곳 더블클릭: 램프 추가 · 램프 더블클릭: 직선→같은 비율(exp)→부드럽게 · Alt+클릭: 구간 지우기': 'Drag: ramp ends, bar heights, range edges · Shift: value only · double-click empty: add a ramp · double-click a ramp: linear → exponential → smooth · Alt-click: remove a range',
  '녹음 멈춤': 'Stop recording',
  '다른 작품과 공유': 'Share across projects',
  '두 상태를 다시 렌더링해 비교하는 중…': 'Rendering both states again to compare…',
  '등록': 'Register',
  '물리 기반 재질·환경광·부드러운 그림자·차폐(Three.js)로 그립니다. 작품은 바뀌지 않습니다': 'Draws with physically based materials, environment light, soft shadows and occlusion (Three.js). Your project stays unchanged',
  '소리 끄기': 'Disable audio',
  '소리를 켠 채 이 후보를 지금 위치부터 듣습니다(작품은 바뀌지 않음)': 'Audition this variation from the playhead without changing your project.',
  '소리를 켠 채, 고른 항목을 적용했을 때의 소리를 지금 위치부터 듣습니다(작품은 바뀌지 않음)': 'Audition the selection from the playhead without changing your project.',
  '스튜디오 (재질·알갱이·하늘·렌즈)': 'Studio (material, grain, sky, lens)',
  '스튜디오 보기를 프레임마다 그려 영상으로 내보냅니다(작품의 소리 포함). 찍는 중에 누르면 멈춥니다': "Render the studio view frame by frame and export a video with audio. Click again to stop.",
  '시작값과 끝값을 다르게 적으세요': 'Make the start and end values different',
  '실행': 'Run',
  '어느 출력을 재서 비교할지': 'Which output to measure and compare',
  '연결 삭제': 'Remove wire',
  '연결이 들어가는 노드의 출력을 재생 위치에서 재고, 가장 가까운 음에 맞추는 지연을 제안합니다(배치 렌더 기준)': "Measures the receiving node's output at the playhead and proposes the delay that tunes it to the nearest note (from the batch render)",
  '영상 내보내기를 멈췄습니다': 'Video export stopped',
  '영향 보기': 'See effects',
  '움직임 보기': 'View motion',
  '원래 크기로 보기': 'Actual size',
  '음높이 재기': 'Measure pitch',
  '이 값으로': 'Use this value',
  '이 값을 바꾼 후보를 호스트에서 렌더해 비교합니다(작품은 바뀌지 않음)': 'Renders candidates with this value changed, on the host, to compare (your project stays unchanged)',
  '이 값을 시간에 따라 바꾸는 곡선을 화면에서 그립니다': 'Draw a curve that changes this value over time',
  '이 값을 탐색 대상으로': 'Explore this value',
  '이 노드에는 잴 출력이 없습니다': 'This node has no output to measure',
  '이 노드의 소리만 스피커로 보냅니다. 작품은 바뀌지 않습니다': "Sends only this node's sound to the speakers. Your project stays unchanged",
  '이 노드의 숫자 값마다 ±5 % 바꿔 렌더해, 잰 출력의 크기·음높이가 얼마나 움직이는지 봅니다(작품은 바뀌지 않음)': 'Renders each number of this node at ±5 % to see how much the measured loudness and pitch move (your project stays unchanged)',
  '이 노드의 출력을 재생 위치에서 잽니다(배치 렌더 기준)': "Measures this node's output at the playhead (from the batch render)",
  '이 단계부터 마지막 단계까지의 편집을 다른 노드에도 쓸 수 있는 도구로 만듭니다': 'Makes the edits from this step to the last into a tool for other nodes',
  '이 시점의 내부 상태를 작품에 저장해, 다음 실행과 재열기에서 여기서부터 이어갑니다': 'Saves the internal state at this point in the work, so the next run and reopening go on from here',
  '이 쌍으로': 'Use this pair',
  '이 작품에 넣기': 'Add to project',
  '이 작품으로 가져오기': 'Import into project',
  '이 조작 화면은 자기 틀 밖으로 나가려 해서 멈췄습니다(이 작업 동안). 모듈의 값은 그대로입니다.': "This view tried to leave its frame and was stopped (for this session). The module's values are unchanged.",
  '이 출력의 파형과 스펙트로그램(소리면 듣기도). 작품은 바뀌지 않습니다': "Inspect the waveform and spectrogram. Audio outputs can also be auditioned.",
  '이 패널을 작품에 넣어 언제나 보이게 합니다. 이후 이름을 바꾸거나 다른 노드의 값을 더하거나 닫을 수 있습니다': "Keep this panel visible. You can rename it, add controls from other nodes, or close it later.",
  '이것만 되돌리기': 'Revert only this',
  '이후의 다른 변경은 그대로 두고 이 변경만 되돌립니다': 'Reverts only this change, keeping every later one',
  '작품 패널로 두기': 'Pin to project',
  '작품에 적용': 'Apply to project',
  '재는 중…': 'Measuring…',
  '적용 전에 듣기': 'Listen before applying',
  '적용 전에 재기': 'Measure before applying',
  '점들을 몇 시점에서 앞·위에서 본 그림(속도로 색칠)': 'The points seen from the front and above at a few moments (coloured by speed)',
  '정지': 'Pause',
  '지금 작품과 후보를 렌더하는 중…': 'Rendering the original and the variation…',
  '지연(표본)': 'Delay (samples)',
  '지연만으로 정해지는 고리 주기입니다. 고리 안 필터 등이 더하는 지연 때문에 실제 음높이는 조금 낮습니다': 'The loop period set by the delay alone. Filters in the loop add delay, so the real pitch is a little lower',
  '찍기': 'Export video',
  '처음 상태로': 'Back to the first state',
  '카메라 멈춤': 'Stop camera',
  '패널 닫기': 'Close panel',
  '함께 바꿀 값: 없음': 'Values that change with it: none',
  '호스트에 닿지 않음': 'Host not reachable',
  '후보 렌더': 'Render candidates',
  '이 노드만 듣기': 'Listen to this node only',
  '노드 고정됨 · 해제': 'Pinned · unpin',
  '상태 보호': 'Protect state',
  '상태 보호됨': 'State protected',
  '해제': 'Release',
  // reaching a goal (V2-IMPL-121)
  '의도 패드': 'Intention pad',
  '담아 둔 목표들을 섞습니다. 고리를 끌면 가까운 목표 쪽으로 섞이고, 점(A·B…)을 끌면 자리를 옮깁니다': 'Blends the kept goals. Drag the ring toward a goal to blend it in; drag a point (A, B…) to move it',
  '지금': 'Now',
  '의도 패드의 섞음을 보는 중 · 지금 작품으로 돌아가면 원래대로': 'Previewing pad blend · Return to project to restore the original',
  '담지 못했습니다': 'Could not keep it',
  '두 목표 사이의 자리': 'Where between the two goals',
  '비우기': 'Empty',
  '패드에 담기': 'Keep on the pad',
  '이 결과를 의도 패드에 담습니다. 둘 이상 담으면 그 사이를 끌어 섞을 수 있습니다': 'Keep this result on the intention pad. With two or more, drag between them to blend',
  '이미 담겨 있습니다': 'Already kept',
  '다른 버전에서 찾은 결과와는 섞을 수 없습니다. 패드를 비우고 다시 담으세요': 'Results found from another version cannot be blended. Empty the pad and keep again',
  '패드에는 넷까지 담깁니다': 'The pad holds up to four',
  '섞지 못했습니다': 'Could not blend',
  '목표 쪽으로 ': 'Toward the goal ',
  '목표를 어디서': 'Where the goal comes from',
  '그려서': 'Drawn',
  '고른 줄을 따라가도록 찾기를 누르세요': 'Press Find to follow the chosen lane',
  '목표 쪽으로 얼마나': 'How far toward the goal',
  '목표': 'Goal',
  '이 출력이 시간에 따라 어떻게 되면 좋을지 그리면, 작품의 값을 찾아 그렇게 만듭니다(적용 전에 듣고 고를 수 있음)': 'Draw a target curve. Table searches for settings that follow it. Preview the result before applying.',
  '무엇의 목표인지': 'What the goal is of',
  '시간에 따른 변화': 'Change over time',
  '값만 (시간에 따라 바꾸지 않음)': 'Values only (no change over time)',
  '시간에 따라 한 번 바뀜': 'One change over time',
  '두 구간': 'Two segments',
  '네 구간': 'Four segments',
  '지우기': 'Clear',
  '닫기': 'Close',
  '멈춤': 'Stop',
  '이 줄 위에 원하는 모양을 그리세요': 'Draw the shape you want on this lane',
  '먼저 줄 위에 목표를 그리세요': 'Draw a goal on the lane first',
  '목표를 찾지 못했습니다': 'Could not reach the goal',
  '목표에 맞춘 후보': 'Candidate for the goal',
  '적용': 'Apply',
  '값': 'Value',
  '크기': 'Level',
  '음높이': 'Pitch',
  '밝기': 'Brightness',
  '찾는 중…': 'Searching…',
  // palette
  '명령 찾기': 'Find a command', '무엇을 할까요? (예: 녹음, ㄴㅇ, wav, 노드 추가 필터)': 'Search commands or nodes…',
  '↑↓ 고르기 · Enter 실행 · Esc 닫기': '↑↓ Navigate · Enter Run · Esc Close', '맞는 것이 없습니다. 다른 말로 찾아보세요.': 'No matches. Try a different search.',
  '노드 고르기': 'Select node', '보기': 'Go to',
}

/** Sentences built with values: the few the page shows all the time, by their shape. */
const PATTERNS: [RegExp, string][] = [
  [/^충돌 (\d+) \/ (\d+)$/, 'Impacts $1 of $2'],
  [/^(\S+) · 실시간 반영 · 모듈레이션 가능$/, '$1 · Live · Supports modulation'],
  [/^(\S+) · 실시간 반영$/, '$1 · Live'],
  [/^(\S+) · 재시작 필요 · 모듈레이션 가능$/, '$1 · Restart required · Supports modulation'],
  [/^(\S+) · 재시작 필요$/, '$1 · Restart required'],
  [/^(.+) 실행: (.+), 격리 (.+)$/, '$1 Status: $2 · Isolation: $3'],
  [/^(\d+) 정점 · GPU · 재생 위치 기준 · 회전 (\S+) · 크기 (\S+) · 부풀림 (\S+)$/, '$1 vertices · GPU · At playhead · Rotation $2 · Scale $3 · Swell $4'],
  [/^(\d+) 정점 · GPU · 실시간 입력 · 회전 (\S+) · 크기 (\S+) · 부풀림 (\S+)$/, '$1 vertices · GPU · Live input · Rotation $2 · Scale $3 · Swell $4'],
  [/^구성 · 노드 1개$/, 'Graph · 1 node'],
  [/^1개 노드 · (.+)$/, '1 node · $1'],
  [/^(\d+)개 노드 · (.+)$/, '$1 nodes · $2'],
  [/^구성 · 노드 (\d+)개$/, 'Graph · $1 nodes'],
  [/^"(.+)"을\(를\) 되돌렸습니다\. 되돌리기로 취소할 수 있습니다\.$/, 'Reverted "$1". Undo takes it back.'],
  [/^"(.+)"을\(를\) 넣었습니다\. 되돌리기 한 번으로 취소할 수 있습니다\.$/, 'Put in "$1". One undo takes it back.'],
  [/^"(.+)"을\(를\) 실행했습니다\. 되돌리기 한 번으로 취소할 수 있습니다\.$/, 'Ran "$1". One undo takes it back.'],
  [/^([\d.]+) s 상태를 고정했습니다$/, 'Pinned the state at $1 s'],
  [/^([\d.]+) s로 가는 중…$/, 'Going to $1 s…'],
  [/^([\d.]+)–([\d.]+) s를 반복합니다$/, 'Looping $1–$2 s'],
  [/^구조 변경은 ([\d.]+) s에 소리에 반영됩니다 \(기록은 이미 저장됨\)$/, 'The structure change reaches the sound at $1 s (already saved)'],
  [/^녹음하지 못했습니다: (.*)$/s, 'Could not record: $1'],
  [/^녹음을 저장하지 못했습니다: (.*)$/s, 'Could not save the recording: $1'],
  [/^카메라를 쓰지 못했습니다: (.*)$/s, 'Could not use the camera: $1'],
  [/^마이크를 열지 못했습니다: (.*)$/s, 'Could not open the microphone: $1'],
  [/^오디오를 시작하지 못했습니다: (.*)$/s, 'Could not start audio: $1'],
  [/^소리가 나지 않는 곳이 있습니다 — (.*)$/s, 'Some parts make no sound — $1'],
  [/^음량 (\S+) LUFS · 표본 사이 최댓값 (\S+) dBTP(.*)$/s, 'Loudness $1 LUFS · true peak $2 dBTP$3'],
  [/^바뀜: (.*)$/s, 'Changed: $1'],
  [/^점 (\d+)개 · 찾기를 누르세요$/, '$1 points · press Find'],
  [/^(.+) 따라가기$/, 'Follow $1'],
  [/^차이 ([\d.]+)(.*)$/, 'off by $1$2'],
  [/^(.+) 쪽으로$/, 'Toward $1'],
  [/^의도 패드: (.+)$/, 'Intention pad: $1'],
  [/^([A-D]) (.+) · AI 제안$/, '$1 $2 · proposed by AI'],
  [/^함께 찾음: 목표와의 차이 (.+) · 듣기와 적용은 (.+) 줄에서$/, 'Found together: off by $1 · listen and apply on the $2 lane'],
  [/^목표 쪽으로 (\d+)% 듣는 중 · 지금 작품으로$/, 'Auditioning $1% toward the target · Return to project'],
  [/^찾는 중 · 시도 (\d+)번 · 차이 (.+)$/, 'Searching · $1 tries · off by $2'],
  [/^(\d+)행: (.*)$/s, 'Line $1: $2'],
  [/^작품: (.+)$/, 'Project: $1'],
  [/^작품 전체 · (r\d+)$/, 'Entire project · $1'],
  [/^입력 (\S+): (.+?) \(선택\)$/, 'in $1: $2 (optional)'],
  [/^입력 (\S+): (.+)$/, 'in $1: $2'],
  [/^출력 (\S+): (.+)$/, 'out $1: $2'],
  [/^(\S+) 보기$/, 'View $1'],
  [/^이 조작 화면에서 오류가 났습니다: (.+?)(?: 외 (\d+)개)?\. 기록되어 화면을 만든 쪽\(사람이나 AI\)이 볼 수 있습니다\.$/s, 'This view threw an error: $1. It is recorded for whoever made the view (a person or an AI).'],
  [/^입력 (\d+) · 출력 (\d+)$/, '$1 in · $2 out'],
  [/^(\d+) 정점 · (\d+) 면(.*)$/, '$1 vertices · $2 faces$3'],
]
function en(k: string): string | undefined {
  if (Object.hasOwn(EN, k)) return EN[k]
  for (const [re, to] of PATTERNS) if (re.test(k)) return k.replace(re, to).replace(' · 끌어서 회전', ' · drag to rotate')
  // a refusal: "<Korean sentence>. (<the engine's own words>)"
  const m = /^(.+?)\. \((.*)\)$/s.exec(k)
  if (m && EN[m[1]!]) return `${EN[m[1]!]}. (${m[2]})`
  return undefined
}

const ATTRS = ['title', 'placeholder', 'aria-label'] as const

function storedLang(): Lang | null {
  try { const v = localStorage.getItem('renat.lang'); return v === 'en' || v === 'ko' ? v : null } catch { return null }
}

/** The page's language: `?lang=` first (and remembered), then this browser's last choice, then Korean. */
export function pageLang(): Lang {
  const q = new URLSearchParams(location.search).get('lang')
  if (q === 'en' || q === 'ko') { try { localStorage.setItem('renat.lang', q) } catch { /* this visit only */ } return q }
  return storedLang() ?? 'ko'
}

/** Each translated value keeps its own source. English labels need not be unique. */
let current: Lang = 'ko'
const originals = new WeakMap<Node, Map<string, [string, string]>>()
const observer = () => new MutationObserver(list => {
  for (const m of list) {
    if (m.type === 'childList') m.addedNodes.forEach(child => swapNode(child))
    else if (m.type === 'attributes') swapNode(m.target, false)
    else swapNode(m.target)
  }
})
let watching: MutationObserver | undefined

function translated(node: Node, key: string, value: string) {
  const pair = originals.get(node)?.get(key)
  if (pair && value === pair[1]) return current === 'ko' ? pair[0] : value
  if (current === 'ko' || !/[가-힣]/.test(value)) return value
  const source = value.trim()
  const english = en(source)
  if (!english || english === source) return value
  const ready = value.replace(source, () => english)
  if (!originals.has(node)) originals.set(node, new Map())
  originals.get(node)!.set(key, [value, ready])
  return ready
}

function swapNode(n: Node, descend = true) {
  if (n.nodeType === Node.TEXT_NODE) {
    if (n.parentElement?.closest('[translate=no],textarea,script,style')) return
    const old = n.nodeValue ?? ''
    const next = translated(n, '', old)
    if (old !== next) n.nodeValue = next
    return
  }
  if (n.nodeType !== Node.ELEMENT_NODE) return
  const el = n as Element
  if (el.closest('[translate=no],script,style')) return
  for (const a of ATTRS) {
    const v = el.getAttribute(a)
    if (!v) continue
    const next = translated(n, a, v)
    if (next !== v) el.setAttribute(a, next)
  }
  if (descend && el.tagName !== 'TEXTAREA') el.childNodes.forEach(child => swapNode(child))
}

/** Change UI language in place, preserving playback, inputs and the open revision. */
function renderLang(lang: Lang) {
  watching?.disconnect()
  current = lang
  document.documentElement.lang = lang
  swapNode(document.body)
  if (lang === 'en') {
    watching ??= observer()
    watching.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] })
  }
}

export function setLang(lang: Lang) {
  try { localStorage.setItem('renat.lang', lang) } catch { /* this visit */ }
  const url = new URL(location.href)
  url.searchParams.set('lang', lang)
  history.replaceState(history.state, '', url)
  renderLang(lang)
}

export function tr(ko: string, lang: Lang = current): string { return lang === 'en' ? en(ko) ?? ko : ko }

export function startLang(): Lang {
  const lang = pageLang()
  if (lang === 'en') renderLang(lang)
  return lang
}

/** For the test: the table itself, and the lookup with its patterns. */
export const EN_TABLE = EN
export const enOf = en
