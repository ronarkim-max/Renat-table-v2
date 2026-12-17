/**
 * The command palette (Ctrl/⌘ + K): every action the workspace has, found by typing what you want — in Korean or
 * English, by its words, or by the first consonants of Korean words (ㄴㅇ → 녹음). Nothing is hidden by it: the same
 * buttons stay where they are, and the palette presses them (so their rules, guards and undo are the buttons' own).
 * Progressive disclosure without removing anything: the screen can stay quiet while nothing is out of reach.
 */
export interface PaletteItem { id: string; label: string; hint?: string; group: string; keys?: string; run: () => void; enabled?: () => boolean }

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'
/** the first consonants of Korean syllables (가 → ㄱ); other characters as they are, lower-cased */
/** the words a person may type for a thing, in the other language (search only; labels are not changed) */
export const ALSO: Record<string, string> = {
  oscillator: '발진기 오실레이터 소리 톤', noise: '잡음 노이즈', filter: '필터 거르개 음색', delay: '지연 딜레이 에코 메아리', mix: '믹서 섞기',
  envelope: '엔벨로프 포락선 어택 릴리스', shaper: '왜곡 디스토션 쉐이퍼', slew: '부드럽게 글라이드 슬루', pan: '팬 좌우', place: '공간 배치 위치 잔향 방',
  convolve: '잔향 컨볼루션 리버브 임펄스', spectral: '스펙트럼 주파수', time_lens: '시간 렌즈 늘이기 스트레치', faust: '파우스트 코드 DSP',
  law: '법칙 수식 규칙', take: '녹음 테이크 샘플', audio_out: '스피커 출력', field_mesh: '형상 모양 메시 3D', mesh_view: '보기 3D 렌더 화면',
  points_motion: '점 움직임 물리 무리 입자', world_sound: '월드 소리 충돌음 부딪힘', sheet: '면 천', sweep_tube: '튜브 관', integrator: '적분 누적',
  map_range: '범위 변환 매핑', math: '수식 계산', to_audio: '신호 변환 오디오', to_control: '신호 변환 제어 레벨', resonator: '공진 공명 울림',
  steps: '시퀀서 스텝 패턴 리듬', chance: '확률 무작위 랜덤', macro_voice: '목소리 보이스 악기', record: 'record rec', camera: 'camera webcam',
  play: 'play 재생', sound: 'sound audio on', undo: 'undo 취소', redo: 'redo', wav: 'export 내보내기 저장 파일',
}
/** the search text of an item: its hint, its group, and the other language's words for any key word in it */
export function alsoFor(text: string): string {
  const t = text.toLowerCase()
  return Object.entries(ALSO).filter(([k]) => t.includes(k.replace('_', ' ')) || t.includes(k)).map(([, v]) => v).join(' ')
}
export function initials(s: string): string {
  let o = ''
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    o += c >= 0xac00 && c <= 0xd7a3 ? CHO[Math.floor((c - 0xac00) / 588)] : ch.toLowerCase()
  }
  return o
}
/** how well a query fits a label: 0 = not at all; higher is better (whole-word start > start > inside > initials) */
export function score(query: string, label: string, hint = ''): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const l = label.toLowerCase(), h = hint.toLowerCase()
  if (l.startsWith(q)) return 100 - l.length / 100
  if (l.split(/[\s·:/()]+/).some(w => w.startsWith(q))) return 80 - l.length / 100
  if (l.includes(q)) return 60 - l.indexOf(q)
  const qi = initials(q), li = initials(label).replace(/\s+/g, '')
  if (/^[ㄱ-ㅎ]+$/.test(qi) && li.includes(qi)) return 40 - li.indexOf(qi)
  if (h.includes(q)) return 20
  // all query words somewhere in label or hint
  const words = q.split(/\s+/).filter(Boolean)
  if (words.length > 1 && words.every(w => l.includes(w) || h.includes(w) || initials(label).includes(initials(w)))) return 10
  return 0
}

export function openPalette(collect: () => PaletteItem[]): void {
  if (document.getElementById('cmdk')) return
  const items = collect()
  const back = document.createElement('dialog'); back.id = 'cmdk'; back.className = 'cmdk-back'
  back.setAttribute('aria-label', '명령 찾기')
  const box = document.createElement('div'); box.className = 'cmdk'
  const input = document.createElement('input'); input.className = 'cmdk-input'; input.placeholder = '무엇을 할까요? (예: 녹음, ㄴㅇ, wav, 노드 추가 필터)'
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', 'cmdk-list'); input.setAttribute('aria-autocomplete', 'list')
  const list = document.createElement('ul'); list.id = 'cmdk-list'; list.className = 'cmdk-list'; list.setAttribute('role', 'listbox')
  const foot = document.createElement('div'); foot.className = 'cmdk-foot'; foot.textContent = '↑↓ 고르기 · Enter 실행 · Esc 닫기'
  input.setAttribute('aria-label', '명령 찾기')
  const filters = document.createElement('div'); filters.className = 'cmdk-filters'
  let scope = ''
  const scopes = [['', '전체'], ['add:', '노드 추가'], ['node:', '노드 고르기'], ['wire:', '잇기']] as const
  for (const [key, label] of scopes) {
    if (key && !items.some(it => it.id.startsWith(key))) continue
    const b = document.createElement('button')
    b.textContent = label
    b.setAttribute('aria-pressed', String(!key))
    b.onclick = () => {
      scope = key
      for (const t of filters.querySelectorAll('[aria-pressed]')) t.setAttribute('aria-pressed', String(t === b))
      at = 0; draw(); input.focus()
    }
    filters.append(b)
  }
  const dismiss = document.createElement('button')
  dismiss.textContent = '닫기'
  dismiss.onclick = () => close()
  filters.append(dismiss)
  box.append(input, filters, list, foot); back.append(box); document.body.append(back)
  const before = document.activeElement as HTMLElement | null
  let shown: PaletteItem[] = [], at = 0
  const close = () => {
    back.close(); back.remove()
    before?.focus?.({ preventScroll: true })
  }
  back.oncancel = e => { e.preventDefault(); close() }
  const run = (it: PaletteItem | undefined) => { if (!it || (it.enabled && !it.enabled())) return; close(); it.run() }
  const draw = () => {
    const q = input.value
    shown = items.filter(it => it.id.startsWith(scope)).map(it => ({ it, s: score(q, it.label, `${it.group} ${it.hint ?? ''} ${alsoFor(it.label + ' ' + it.id)}`) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 60).map(x => x.it)
    at = Math.min(at, Math.max(0, shown.length - 1))
    list.replaceChildren(...shown.map((it, i) => {
      const li = document.createElement('li'); li.id = `cmdk-${i}`; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === at))
      const off = it.enabled && !it.enabled()
      if (off) li.setAttribute('aria-disabled', 'true')
      const g = document.createElement('span'); g.className = 'cmdk-group'; g.textContent = it.group
      const l = document.createElement('span'); l.className = 'cmdk-label'; l.textContent = it.label
      if (it.id.startsWith('node:')) l.translate = false
      li.append(g, l)
      if (it.keys) { const k = document.createElement('kbd'); k.textContent = it.keys; li.append(k) }
      if (it.hint) { const h = document.createElement('span'); h.className = 'cmdk-hint'; h.textContent = it.hint; li.append(h) }
      li.onmousemove = () => { if (at !== i) { at = i; mark() } }
      li.onclick = () => run(it)
      return li
    }))
    if (!shown.length) { const li = document.createElement('li'); li.className = 'cmdk-none'; li.textContent = '맞는 것이 없습니다. 다른 말로 찾아보세요.'; list.append(li) }
    mark()
  }
  const mark = () => {
    list.querySelectorAll('li[role=option]').forEach((li, i) => li.setAttribute('aria-selected', String(i === at)))
    input.setAttribute('aria-activedescendant', shown.length ? `cmdk-${at}` : '')
    list.querySelector(`#cmdk-${at}`)?.scrollIntoView({ block: 'nearest' })
  }
  input.oninput = () => { at = 0; draw() }
  input.onkeydown = e => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(shown.length - 1, at + 1); mark() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); mark() }
    else if (e.key === 'Enter') { e.preventDefault(); run(shown[at]) }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
  }
  back.onmousedown = e => { if (e.target === back) close() }
  back.showModal()
  draw(); input.focus()
}

/** the page's own buttons as palette items: their words, their titles as hints; disabled ones shown as such */
export function buttonsAsItems(root: ParentNode, group: (b: HTMLElement) => string): PaletteItem[] {
  const out: PaletteItem[] = []
  root.querySelectorAll<HTMLElement>('button[id], a.button[id]').forEach(b => {
    const label = (b.getAttribute('aria-label') || b.textContent || '').replace(/\s+/g, ' ').trim()
    if (!label || b.closest('#cmdk')) return
    const title = (b.getAttribute('title') || '').replace(/\s+/g, ' ').trim()
    const keys = /\(([^)]*(Ctrl|Shift|⌘|Space|Delete)[^)]*)\)|단축키 ([^·]+)/.exec(title)
    out.push({ id: b.id, label, hint: title.slice(0, 140), group: group(b), ...(keys ? { keys: (keys[1] || keys[3] || '').trim() } : {}),
      run: () => b.click(), enabled: () => !(b as HTMLButtonElement).disabled && !b.hidden && !b.closest('[hidden]') })
  })
  return out
}
