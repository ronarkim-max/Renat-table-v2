/**
 * The start page's script (V2-IMPL-115). Lists works from /api/works, opens one (/api/open → the work host's
 * one-time launch link) or makes one (/api/new). Each example gets a small drawing of what it is made of, drawn
 * here from its kind, not a picture of its result: the start page renders nothing heavy.
 */
interface Entry { folder: string; rel: string; title: string; example: boolean; kind?: { ko: string; en: string }; about?: { ko: string; en: string }; nodes: number; changed: number; open: boolean }

const q = new URLSearchParams(location.search).get('lang')
let lang: 'ko' | 'en' = q === 'en' || q === 'ko' ? q : (() => { try { return localStorage.getItem('renat.lang') === 'en' ? 'en' : 'ko' } catch { return 'ko' } })()
const T = {
  ko: { new: '새 작품', ph: '이름을 적고 Enter', make: '만들기', mine: '내 작품', mineSub: '최근에 바꾼 것부터', ex: '예제', exSub: '열어서 듣고, 보고, 고쳐 보세요. 바꾼 내용은 그 예제에 저장됩니다.', nodes: (n: number) => `노드 ${n}개`, open: '열려 있음', opening: '여는 중…', making: '만드는 중…', where: '작품 폴더', other: 'English', none: '아직 만든 작품이 없습니다. 위에 이름을 적어 새로 시작하거나, 예제를 열어 고쳐 보세요.', ago: ago_ko },
  en: { new: 'New project', ph: 'Project name', make: 'Create', mine: 'Your projects', mineSub: 'Recently edited', ex: 'Examples', exSub: 'Explore an example. Edits are saved directly to it.', nodes: (n: number) => n === 1 ? "1 node" : `${n} nodes`, open: 'Open', opening: 'Opening…', making: 'Creating…', where: 'Project folder', other: '한국어', none: 'Name your first project above or open an example to get started.', ago: ago_en },
}
function ago_ko(ms: number) { const s = (Date.now() - ms) / 1000; return s < 60 ? '방금' : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : s < 86400 * 30 ? `${Math.floor(s / 86400)}일 전` : new Date(ms).toLocaleDateString('ko-KR') }
function ago_en(ms: number) { const s = (Date.now() - ms) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 86400 * 30 ? `${Math.floor(s / 86400)} d ago` : new Date(ms).toLocaleDateString('en') }

const $ = (id: string) => document.getElementById(id)!

/** A drawing per example, of what the piece is made of (sound, light, contact, wind, listening, a law). */
function art(folder: string): string {
  const S = 'var(--color-signal)', H = 'var(--color-human)', A = 'var(--color-ai)', D = 'var(--color-text-tertiary)'
  const W = 320, Hh = 112
  let g = ''
  switch (folder) {
    case 'Pulse Lattice': { // a lattice of pulses: kick on the beat, hats between, the bass's filter opening
      for (let i = 0; i < 32; i++) {
        const x = 16 + i * 9, beat = i % 8 === 0, hat = i % 2 === 1
        const h = beat ? 64 : hat ? 18 + (i % 4 === 3 ? 10 : 0) : 8 + 26 * (i / 31) ** 2
        g += `<rect x="${x}" y="${(Hh - h) / 2}" width="${beat ? 4 : 3}" height="${h}" rx="1.5" fill="${beat ? S : hat ? D : H}" opacity="${beat ? 1 : 0.85}"/>`
      }
      break
    }
    case 'Lumen Drift': // a glass body under a passing sun
      g = `<defs><radialGradient id="ld" cx="45%" cy="40%" r="60%"><stop offset="0" stop-color="${S}" stop-opacity="0.9"/><stop offset="0.6" stop-color="${S}" stop-opacity="0.15"/><stop offset="1" stop-color="${S}" stop-opacity="0"/></radialGradient></defs>
        <path d="M70 92 Q160 -4 250 92" fill="none" stroke="${D}" stroke-dasharray="2 5"/><circle cx="214" cy="40" r="6" fill="${H}"/>
        <circle cx="160" cy="62" r="34" fill="url(#ld)"/><circle cx="160" cy="62" r="30" fill="none" stroke="${S}" stroke-opacity="0.6"/>`
      break
    case 'Struck Pile': { // a pile that falls; each contact a strike
      let seed = 7; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647
      for (let i = 0; i < 46; i++) { const x = 70 + r() * 180, y = 94 - (r() ** 2) * 60 * (1 - Math.abs(x - 160) / 110); g += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="${i % 9 === 0 ? H : D}"/>` }
      for (let i = 0; i < 4; i++) g += `<path d="M${120 + i * 24} 100 l0 6" stroke="${S}" stroke-width="2"/>`
      g += `<line x1="40" y1="100" x2="280" y2="100" stroke="${D}"/>`
      break
    }
    case 'Murmur': { // pebbles pushed out by the wind, over a drone
      let seed = 3; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647
      for (let i = 0; i < 20; i++) { const a = r() * Math.PI * 2, d = 14 + r() * 34; g += `<ellipse cx="${(160 + Math.cos(a) * d * 2).toFixed(1)}" cy="${(52 + Math.sin(a) * d * 0.7).toFixed(1)}" rx="4.5" ry="3.2" fill="${D}"/>` }
      let p = 'M20 96'; for (let x = 20; x <= 300; x += 4) p += ` L${x} ${(96 + 3 * Math.sin(x / 9) + 2 * Math.sin(x / 3.1)).toFixed(1)}`
      g += `<path d="${p}" fill="none" stroke="${S}" stroke-width="1.5"/>`
      break
    }
    case 'Listening Glass': // the room's sound reaches the glass
      for (let i = 0; i < 5; i++) g += `<circle cx="160" cy="56" r="${10 + i * 10}" fill="none" stroke="${i ? D : S}" stroke-opacity="${1 - i * 0.17}"/>`
      g += `<circle cx="160" cy="56" r="10" fill="${S}" fill-opacity="0.35"/><path d="M262 48 q8 8 0 16 M270 42 q14 14 0 28" fill="none" stroke="${H}" stroke-width="1.5"/>`
      break
    case 'Shown Material': { // a swing that stiffens: faster as it is pulled further (the learned law)
      let p = 'M20 56'
      for (let x = 0; x <= 280; x += 2) { const t = x / 280, amp = 40 * Math.exp(-2.2 * t), ph = 18 * t + 7 * (1 - Math.exp(-3 * t)); p += ` L${20 + x} ${(56 - amp * Math.cos(ph * 2.2)).toFixed(1)}` }
      g = `<path d="${p}" fill="none" stroke="${A}" stroke-width="1.6"/><line x1="20" y1="56" x2="300" y2="56" stroke="${D}" stroke-dasharray="2 5"/>`
      break
    }
    case 'Shaped by Goals': { // a drawn goal (dashed) and the line that reached it, beside three points on a pad
      let goal = 'M20 86', got = 'M20 92'
      for (let x = 0; x <= 200; x += 4) { const t = x / 200; goal += ` L${20 + x} ${(86 - 56 * t * t).toFixed(1)}`; got += ` L${20 + x} ${(90 - 56 * t * t + 5 * Math.sin(t * 9) * (1 - t)).toFixed(1)}` }
      g = `<path d="${goal}" fill="none" stroke="${H}" stroke-width="1.6" stroke-dasharray="5 4"/><path d="${got}" fill="none" stroke="${S}" stroke-width="1.6"/>
        <rect x="236" y="20" width="72" height="72" rx="4" fill="none" stroke="${D}"/><circle cx="246" cy="82" r="3.5" fill="${D}"/><circle cx="298" cy="82" r="3.5" fill="${S}"/><circle cx="246" cy="30" r="3.5" fill="${S}"/><circle cx="298" cy="30" r="3.5" fill="${A}"/><circle cx="276" cy="50" r="6" fill="none" stroke="${H}" stroke-width="1.6"/>`
      break
    }
    default:
      g = `<circle cx="160" cy="56" r="18" fill="none" stroke="${D}"/>`
  }
  return `<svg viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${g}</svg>`
}

async function api(path: string, body?: unknown) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify(body) })
  return r.json()
}

function busy(on: boolean, text = T[lang].opening) { $('busy').classList.toggle('on', on); $('busy-t').textContent = text }

async function open(rel: string) {
  busy(true)
  const r = await api('/api/open', { rel }).catch(e => ({ ok: false, message: String(e) }))
  if (r.ok) location.href = launch(r.launch)
  else { busy(false); $('err').textContent = r.message ?? '' }
}

function launch(link: string) {
  const url = new URL(link, location.href)
  url.searchParams.set('lang', lang)
  return url.href
}

function text() {
  const t = T[lang]
  document.documentElement.lang = lang
  $('new-label').textContent = t.new; ($('name') as HTMLInputElement).placeholder = t.ph; $('make').textContent = t.make
  $('mine-h').textContent = t.mine; $('mine-sub').textContent = t.mineSub; $('ex-h').textContent = t.ex; $('ex-sub').textContent = t.exSub
  ;($('lang') as HTMLSelectElement).value = lang
}

const search = $('search') as HTMLInputElement
function filterWorks() {
  const term = search.value.trim().toLocaleLowerCase()
  let n = 0
  for (const r of document.querySelectorAll<HTMLElement>('.card, .row')) {
    r.hidden = !(r.textContent ?? '').toLocaleLowerCase().includes(term)
    if (!r.hidden) n++
  }
  $('no-results').hidden = !term || n > 0
  $('no-results').textContent = lang === 'ko' ? '일치하는 작품이 없습니다.' : 'No matching projects.'
  for (const id of ['mine-sec', 'ex-sec']) {
    const el = $(id)
    el.hidden = (!!term || id === 'ex-sec') && !el.querySelector('.row:not([hidden]),.card:not([hidden])')
  }
}
search.oninput = filterWorks
search.onkeydown = e => {
  if (e.isComposing || e.key !== 'Enter' || !search.value.trim()) return
  const hits = document.querySelectorAll<HTMLButtonElement>('button.row:not([hidden]),button.card:not([hidden])')
  if (hits.length === 1) hits[0]!.click()
  else hits[0]?.focus()
}
async function draw() {
  search.placeholder = lang === 'ko' ? '작품 검색' : 'Search projects'
  search.setAttribute('aria-label', search.placeholder)
  text()
  const { root, works, making } = await api('/api/works') as { root: string; works: Entry[]; making?: { folder: string; kind?: { ko: string; en: string } }[] }
  const t = T[lang]
  $('where').textContent = t.where; $('where').title = root
  const ex = $('ex'), mine = $('mine')
  ex.replaceChildren(); mine.replaceChildren()
  for (const w of works.filter(x => x.example)) {
    const c = document.createElement('button'); c.className = 'card'; c.type = 'button'
    c.innerHTML = `<span class="art">${art(w.folder)}</span><span class="body"><span class="kind"></span><span class="title"></span><span class="about"></span><span class="meta"><span class="n"></span>${w.open ? `<span class="on">${t.open}</span>` : ''}</span></span>`
    c.querySelector('.kind')!.textContent = w.kind?.[lang] ?? ''
    c.querySelector('.title')!.textContent = w.title
    c.querySelector('.about')!.textContent = w.about?.[lang] ?? ''
    c.querySelector('.n')!.textContent = t.nodes(w.nodes)
    if (w.folder === 'Lumen Drift') {
      c.classList.add('feature')
      c.querySelector('.art')!.replaceChildren()
    }
    c.title = w.about?.[lang] ?? ''
    c.onclick = () => void open(w.rel)
    ex.append(c)
  }
  // an example still being made: a quiet card, and the list is asked again until it is there
  for (const m of making ?? []) {
    const c = document.createElement('div'); c.className = 'card making'; c.setAttribute('aria-busy', 'true')
    c.innerHTML = `<span class="art">${art(m.folder)}</span><span class="body"><span class="kind"></span><span class="title"></span><span class="about"></span></span>`
    c.querySelector('.kind')!.textContent = m.kind?.[lang] ?? ''
    c.querySelector('.title')!.textContent = m.folder
    c.querySelector('.about')!.textContent = lang === 'ko' ? '만드는 중입니다. 준비되면 여기서 열 수 있습니다.' : 'Preparing example…'
    ex.append(c)
  }
  if (making?.length) { clearTimeout((draw as any).again); (draw as any).again = setTimeout(() => void draw(), 3000) }
  const own = works.filter(x => !x.example)
  const sec = $('mine-sec'); sec.hidden = false
  if (!own.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = t.none; mine.append(e); mine.className = '' }
  else {
    mine.className = 'rows'
    for (const w of own) {
      const r = document.createElement('button'); r.className = 'row'; r.type = 'button'
      r.innerHTML = `<span class="title"></span><span class="n"></span><span class="when"></span>`
      r.querySelector('.title')!.textContent = w.title
      r.querySelector('.n')!.textContent = t.nodes(w.nodes) + (w.open ? ` · ${t.open}` : '')
      r.querySelector('.when')!.textContent = t.ago(w.changed)
      r.onclick = () => void open(w.rel)
      mine.append(r)
    }
  }
  // what you made comes first once you have made something; before that, the examples lead
  const wrap = sec.parentElement!
  if (own.length) wrap.insertBefore(sec, $('ex-sec')); else wrap.append(sec)
  filterWorks()
}

$('new').addEventListener('submit', async e => {
  e.preventDefault()
  const name = ($('name') as HTMLInputElement).value.trim()
  if (!name) { ($('name') as HTMLInputElement).focus(); return }
  busy(true, T[lang].making)
  const r = await api('/api/new', { name }).catch(err => ({ ok: false, message: String(err) }))
  if (r.ok) location.href = launch(r.launch)
  else { busy(false); $('err').textContent = r.message ?? '' }
})
function remember() {
  try { localStorage.setItem('renat.lang', lang) } catch { /* this visit */ }
  const url = new URL(location.href)
  url.searchParams.set('lang', lang)
  history.replaceState(history.state, '', url)
}
if (q === 'en' || q === 'ko') remember()
$('lang').onchange = () => {
  lang = ($('lang') as HTMLSelectElement).value === 'en' ? 'en' : 'ko'
  remember()
  void draw()
}
addEventListener('pageshow', () => { busy(false); void draw() })   // (coming back from a work: fresh list, no spinner)
