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
  // transport and groups
  '재생': 'Play', '소리 켜기': 'Sound on', '입력': 'Input', '녹음': 'Record', '카메라': 'Camera', '말로': 'Talk',
  '실시간 입력': 'Live input', '듣기': 'Listen', '구간 반복': 'Loop', '남기기': 'Keep', '붙잡기': 'Catch', '음량': 'Loudness',
  '재생 중 편집': 'Editing while playing', '반영': 'Apply', '즉시': 'At once', '다음 1초 경계': 'At the next second',
  '보류 (직접 반영)': 'Hold (apply by hand)', '보류된 변경 반영': 'Apply held changes', 'AI 멈춤': 'Stop AI',
  '보내기': 'Send', '찾기': 'Find', '되돌리기': 'Undo', '다시 실행': 'Redo', '듣는 중': 'Listening',
  '되돌리기 (Ctrl+Z)': 'Undo (Ctrl+Z)', '다시 실행 (Ctrl+Shift+Z)': 'Redo (Ctrl+Shift+Z)',
  '반복 시작': 'Loop start', '반복 시작(초)': 'Loop start (s)', '반복 끝(초)': 'Loop end (s)',
  // regions
  '구조': 'Structure', '노드 추가': 'Add node', '모듈 추가': 'Add module', '자동 배치': 'Arrange', '노드 그래프': 'Node graph',
  '흐름': 'Flow', '시간': 'Time', '결과': 'Result', '편집': 'Edit', '시간선의 흐름': 'Timeline flow',
  '글로 보기': 'As text', '작품 전체': 'Whole work', '작품의 글 표기': 'The work as text', '다시 읽기': 'Read again',
  '글대로 바꾸기': 'Apply text', '창작 의도': 'Intent', '새 기능 제안': 'Proposals', '아직 제안이 없습니다.': 'No proposals yet.',
  '버전': 'Versions', '지금 상태를 버전으로 저장': 'Save this state as a version', '도구': 'Tools', '붙잡은 순간': 'Caught moments',
  '조각': 'Fragments', '고른 노드를 조각으로 저장': 'Save picked nodes as a fragment', '기록': 'History', '제안과 기록': 'Proposals and history',
  '충돌 대기 · 후보': 'Waiting · candidates', '재생 막대 위치에서': 'At the playhead',
  // inspector words
  '보호': 'Protect', '보호됨': 'Protected', '비율': 'Ratio', '구간': 'Ranges', '곡선': 'Curve', '노드 고정': 'Pin node',
  '고정': 'Pin', '관계 고정': 'Relations', '상태': 'State', '포트': 'Ports', '보기 · 듣기': 'View · listen',
  '출처와 실행': 'Source and run', '재생 위치의 상태 고정': 'Pin the state at the playhead', '처음 상태에서 시작': 'Starts from its first state',
  '스튜디오': 'Studio', '영상': 'Film', '여기부터 도구로': 'Tool from here', '값 탐색 · 영향 보기': 'Explore values · effects',
  // hints and empty states
  '재생 중 구조 편집의 반영 시점': 'When structure edits reach the sound while playing',
  '보류해 둔 구조 변경을 지금 소리에 반영합니다': 'Applies the held structure edits to the sound now',
  '재생 중 "붙잡기"를 누르면 앞 8초가 여기 남습니다.': 'Press "Catch" while playing to keep the last 8 seconds here.',
  '녹음이 아닙니다. 소리는 남겨 둔 버전으로 다시 계산합니다': 'Not a recording: the sound is computed again from the kept version',
  '지금 상태에 이름을 붙여 둡니다. 작업은 그대로 이어집니다.': 'Names the current state. Work goes on as it is.',
  '지금 작품의 소리 전체를 WAV(32비트 float)로 받습니다': 'Downloads the whole sound of the work as WAV (32-bit float)',
  '할 수 있는 모든 것을 이름으로 찾아 실행합니다 (Ctrl+K)': 'Find anything you can do, by name, and do it (Ctrl+K)',
  '글이 말하는 대로 바꿉니다. 한 번의 되돌리기로 취소할 수 있습니다': 'Changes the work to what the text says. One undo takes it back',
  '실시간 오디오 실행 (AudioWorklet) · 단축키 Space': 'Real-time audio (AudioWorklet) · Space',
  '출력 포트에서 입력 포트로 끌어 연결 · 선택 후 Delete로 삭제': 'Drag from an output to an input to connect · Delete removes the selection',
  '지금 작품(선택한 노드가 있으면 그 노드와 이웃)을 글로 다시 읽습니다': 'Reads the work as text again (the selected node and its neighbours, if any)',
  '재생 중 구조를 바꿀 때 소리에 반영되는 시점. 기록은 즉시 저장됩니다.': 'When a structure change made while playing reaches the sound. History is saved at once.',
  '시간 구간이 있는 값 전부. 줄을 누르면 그 위치로 가고 그 곡선을 엽니다': 'Every value with time ranges. A row takes you there and opens its curve',
  '만들고 싶은 것을 말하세요 — RENAT AI가 연구해 새 기능으로 제안합니다': 'Say what you want to make. RENAT AI studies it and proposes a new feature',
  '스피커로 가는 소리의 최대 크기(직전 0.1초). 0 dBFS를 넘으면 잘립니다': 'Peak level going to the speakers (last 0.1 s). Above 0 dBFS it clips',
  '기록의 "여기부터 도구로"를 누르면 그 뒤 편집을 다른 노드에도 쓸 수 있습니다.': 'Press "Tool from here" in the history to reuse the edits after it on other nodes.',
  '저장한 버전을 듣는 중입니다. 누르면 지금 작품의 소리로 같은 위치에서 돌아갑니다': 'Listening to a saved version. Press to return to the current work at the same point',
  'Shift를 누른 채 노드를 여러 개 고르고 저장하면 다른 작품에도 넣을 수 있습니다.': 'Shift-click to pick several nodes, then save them to use in other works.',
  '한 노드만 듣는 중입니다. 누르면 작품의 스피커 출력으로 돌아갑니다(작품은 바뀌지 않음)': 'Listening to one node. Press to return to the speakers (the work is not changed)',
  '지금 작품의 소리가 얼마나 큰지 잽니다(BS.1770 음량, 표본 사이 최댓값). 바꾸지는 않습니다.': 'Measures how loud the work is (BS.1770 loudness, true peak). Changes nothing.',
  '재생 위치 앞 8초(이 revision)를 붙잡아 둡니다. 나중에 다시 듣거나 WAV로 받을 수 있습니다.': 'Keeps the 8 seconds before the playhead (this revision), to hear again or download as WAV.',
  'AI가 하던 일을 멈춥니다. 그 전에 준비한 변경은 적용되지 않고, AI는 지금 작품을 다시 읽고 이어갑니다': 'Stops what the AI is doing. Changes it prepared are not applied; it reads the work again and goes on',
  '신호 흐름대로 왼쪽에서 오른쪽으로 배치합니다. Shift로 고른 노드가 있으면 그것만. 되돌리기 한 번으로 취소.': 'Lays the nodes out left to right along the signal (only the Shift-picked ones, if any). One undo takes it back.',
  "마이크를 녹음해 작품에 넣습니다. 다시 누르면 멈추고, 녹음은 작품 폴더(assets)에 저장되어 '녹음' 노드가 됩니다": 'Records the microphone into the work. Press again to stop; the take is saved in the work folder (assets) as a recording node',
  "재생하는 동안 마이크(관객, 방)를 '실시간'으로 표시한 녹음 노드 대신 들려줍니다. 렌더와 내보내기는 녹음을 그대로 씁니다": 'While playing, the microphone (audience, room) replaces recording nodes marked live. Renders and exports keep the recording',
  '카메라의 밝기와 움직임을 초당 60번 기록해 작품에 넣습니다(영상은 저장하지 않음). 다시 누르면 멈추고, 제어 신호 노드 두 개가 됩니다': 'Records the camera\'s brightness and movement 60 times a second into the work (no video is kept). Press again to stop; it becomes control signal nodes',
  '아직 적용하지 않은 변경입니다(AI 변경이 보호된 값·최신 편집과 겹쳤거나, 버전을 되가져오려는 경우). 고른 항목만 채택하거나 거절하세요.': 'Changes not applied yet (an AI change met a protected value or a newer edit, or a version is being brought back). Accept or refuse the ones you pick.',
  '이 구간을 반복해 듣습니다. 매번 처음부터 재생했을 때 그 위치의 소리로 시작합니다(작품은 바뀌지 않음). 신호 줄에서 Shift를 누른 채 끌어도 구간을 고릅니다': 'Loops this range. Each pass starts with the sound that place has when played from the start (the work is not changed). Shift-drag on a signal lane also picks a range',
  'AI와 말로 함께 작업합니다. 말과 목소리는 이 컴퓨터 안에서만 처리됩니다(밖으로 보내지 않음). 말을 시작하면 AI는 말과 하던 일을 멈추고 듣습니다. 가리키는 것이 "이것"입니다. 음성 인식: SenseVoice (FunAudioLLM), 음성: Supertonic 3 (Supertone Inc.), 실행: sherpa-onnx (k2-fsa)': 'Work with the AI by voice. Speech stays on this computer (nothing is sent out). When you start talking, the AI stops talking and working and listens. What you point at is "this". Speech recognition: SenseVoice (FunAudioLLM), voice: Supertonic 3 (Supertone Inc.), runtime: sherpa-onnx (k2-fsa)',
  'RENAT AI가 연결되어 있지 않습니다 — 작품은 모두 직접 편집할 수 있습니다': 'RENAT AI is not connected. Everything in the work can be edited by hand',
  '아직 제안이 없습니다. 입력줄에 아이디어를 적으면 RENAT AI가 연구해 새 모듈로 제안합니다.': 'No proposals yet. Write an idea in the input line and RENAT AI studies it and proposes a new module.',
  '재생 위치 ±1초': 'Playhead ±1 s', '× 비율 유지': '× keep ratio', '언어': 'Language', '영어로 보기': 'Show in English',
  '화살표로 노드를 옮겨 고릅니다. Enter는 검사기로, Delete는 삭제. 연결은 Ctrl K에서 잇기로 찾습니다.': 'Arrows move the selection between nodes. Enter goes to the inspector, Delete removes. Find connections under Connect in Ctrl K.',
  '잇기': 'Connect', '결과와 구조의 경계': 'Boundary between result and structure',
  '끌어서 결과와 구조의 크기를 나눕니다. 두 번 누르면 처음대로': 'Drag to share the space between result and structure. Double-click to reset',
  // palette
  '명령 찾기': 'Find a command', '무엇을 할까요? (예: 녹음, ㄴㅇ, wav, 노드 추가 필터)': 'What do you want to do? (e.g. record, wav, add node filter)',
  '↑↓ 고르기 · Enter 실행 · Esc 닫기': '↑↓ choose · Enter run · Esc close', '맞는 것이 없습니다. 다른 말로 찾아보세요.': 'Nothing matches. Try other words.',
  '노드 고르기': 'Select node', '보기': 'Go to',
}

/** Sentences built with values: the few the page shows all the time, by their shape. */
const PATTERNS: [RegExp, string][] = [
  [/^(\d+)개 노드 · (.+)$/, '$1 nodes · $2'],
  [/^작품 전체 · (r\d+)$/, 'Whole work · $1'],
  [/^입력 (\S+): (.+?) \(선택\)$/, 'in $1: $2 (optional)'],
  [/^입력 (\S+): (.+)$/, 'in $1: $2'],
  [/^출력 (\S+): (.+)$/, 'out $1: $2'],
  [/^(\S+) 보기$/, 'View $1'],
  [/^(\d+) 정점 · (\d+) 면(.*)$/, '$1 vertices · $2 faces$3'],
]
function en(k: string): string | undefined {
  const e = EN[k]; if (e) return e
  for (const [re, to] of PATTERNS) if (re.test(k)) return k.replace(re, to).replace(' · 끌어서 회전', ' · drag to rotate')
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

export function setLang(l: Lang) {
  try { localStorage.setItem('renat.lang', l) } catch { /* private window: this visit only */ }
  const u = new URL(location.href); u.searchParams.delete('lang'); location.replace(u)
}

/** One string in the page's language (for code that builds text itself). */
export function tr(ko: string, lang: Lang = current): string { return lang === 'en' ? en(ko) ?? ko : ko }

let current: Lang = 'ko'

function swapNode(n: Node) {
  if (n.nodeType === Node.TEXT_NODE) {
    const t = n.nodeValue ?? '', k = t.trim()
    const e = k && /[가-힣]/.test(k) ? en(k) : undefined
    if (e) n.nodeValue = t.replace(k, e)
    return
  }
  if (n.nodeType !== Node.ELEMENT_NODE) return
  const el = n as Element
  if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'TEXTAREA') return  // never the work's own text
  for (const a of ATTRS) { const v = el.getAttribute(a)?.trim(); const e = v && /[가-힣]/.test(v) ? en(v) : undefined; if (e) el.setAttribute(a, e) }
  for (const c of el.childNodes) swapNode(c)
}

/** Put the page in its language, now and for everything drawn later. Korean costs nothing (no observer). */
export function startLang(): Lang {
  current = pageLang()
  document.documentElement.lang = current
  if (current === 'ko') return current
  swapNode(document.body)
  new MutationObserver(list => {
    for (const m of list) {
      if (m.type === 'characterData') swapNode(m.target)
      else if (m.type === 'attributes') swapNode(m.target)
      else m.addedNodes.forEach(swapNode)
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] })
  return current
}

/** For the test: the table itself, and the lookup with its patterns. */
export const EN_TABLE = EN
export const enOf = en
