"""Measures of the workspace's design that a machine can take (not a human usability study), for comparing two builds.

    python scripts/ux-measure.py <repo checkout> <work-dir> [--out m.json] [--chrome PATH]

Runs the checkout's own host and page on the work, in real Chrome at 1500×950, and measures:
- first glance: interactive controls visible without scrolling; distinct font sizes and weights on screen
  (visual-hierarchy proxies: fewer equal-weight controls, a small set of deliberate sizes);
- reach: for a fixed list of 24 intents a person states in their own words (Korean), whether the action's
  control is visible at once, and whether the command palette (if the build has one) puts it in its top 3 for
  those words (keys: Ctrl+K + the words + Enter);
- readability: the WCAG contrast of every visible text against the colour behind it (count under 4.5:1);
- weight: bytes the page loaded (scripts, styles, fonts), time to the first render landing, layout cost.
A human study (time on task, errors, felt load) is separate and not done by this script.
"""
import json, re, subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

repo, work = Path(sys.argv[1]), sys.argv[2]
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
# (intent in a person's words, the control that does it: a css selector)
INTENTS = [("녹음", "#record"), ("소리 켜기", "#sound"), ("재생", "#play"), ("되돌리기", "#undo"), ("wav 내보내기", "#export"),
           ("음량 재기", "#loudness"), ("카메라", "#camera"), ("말로 작업", "#voice"), ("구간 반복", "#loop-toggle"),
           ("붙잡기", "#capture"), ("자동 배치", "#layout"), ("노드 추가", "#add"), ("버전 저장", "#save-version"),
           ("조각 저장", "#save-fragment"), ("글로 바꾸기", "#act-apply"), ("다시 읽기", "#act-load"), ("ai 멈춤", "#stop-agent"),
           ("실시간 입력", "#live-in"), ("다시 실행", "#redo"), ("필터 추가", "#add"), ("딜레이 넣기", "#add"),
           ("녹음 ㄴㅇ", "#record"), ("버전", "#save-version"), ("음량", "#loudness")]
srv = subprocess.Popen(["node", "src/host/server.ts", work, "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
res = {"repo": str(repo)}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        sizes = {"script": 0, "stylesheet": 0, "font": 0, "other": 0}
        def on_resp(r):
            try:
                t = r.request.resource_type
                n = len(r.body()) if r.ok and "/api/" not in r.url else 0
                sizes[t if t in sizes else "other"] += n
            except Exception: pass
        pg.on("response", on_resp)
        t0 = time.time()
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=30000)
        pg.wait_for_function("() => document.querySelectorAll('.lane canvas').length > 0", timeout=60000)
        res["seconds_to_lanes"] = round(time.time() - t0, 2)
        pg.wait_for_timeout(2500)
        res["bytes"] = sizes
        m = pg.evaluate("""() => {
          const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && s.visibility !== 'hidden' && s.display !== 'none' && !el.closest('[hidden]') }
          const ctrls = [...document.querySelectorAll('button, a.button, input, select, textarea')].filter(vis)
          const texts = [...document.querySelectorAll('body *')].filter(el => vis(el) && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()))
          const sizes = new Set(texts.map(el => getComputedStyle(el).fontSize)), weights = new Set(texts.map(el => getComputedStyle(el).fontWeight))
          // contrast of each visible text against the first opaque background up the tree
          const parse = c => { const cv = document.createElement('canvas').getContext('2d'); cv.fillStyle = '#000'; cv.fillStyle = c; cv.fillRect(0,0,1,1); const d = cv.getImageData(0,0,1,1).data; return [d[0], d[1], d[2], d[3]] }
          const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
          const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 200) return c } return parse(getComputedStyle(document.body).backgroundColor) }
          let low = 0, n = 0; const lows = []
          for (const el of texts) { const fg = parse(getComputedStyle(el).color), bg = bgOf(el); const a = lum(fg), b2 = lum(bg); const c = (Math.max(a, b2) + 0.05) / (Math.min(a, b2) + 0.05); n++; if (c < 4.5) { low++; if (lows.length < 8) lows.push((el.textContent || '').trim().slice(0, 30) + ' ' + c.toFixed(2)) } }
          return { controls_visible: ctrls.length, font_sizes: sizes.size, font_weights: weights.size, texts: n, contrast_under_4_5: low, low_examples: lows,
                   layout_ms: performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd | 0 }
        }""")
        res.update(m)
        has_palette = pg.locator("#find").count() > 0
        reach = []
        for words, sel in INTENTS:
            el = pg.locator(sel).first
            seen = el.count() > 0 and pg.evaluate("s => { const el = document.querySelector(s); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && !el.closest('[hidden]') }", sel)
            top3 = None
            if has_palette:
                pg.keyboard.press("Escape"); pg.locator("body").click(position={"x": 5, "y": 400}); pg.keyboard.press("Control+k")
                pg.wait_for_selector("#cmdk"); pg.fill(".cmdk-input", words.split(" ")[0] if "ㄴㅇ" not in words else "ㄴㅇ"); pg.wait_for_timeout(120)
                ids = pg.evaluate("() => [...document.querySelectorAll('#cmdk-list li[role=option]')].slice(0, 3).map(li => li.querySelector('.cmdk-label').textContent)")
                want = pg.evaluate("s => { const el = document.querySelector(s); return el ? (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim() : '' }", sel)
                top3 = want in ids or (sel == "#add" and any("(" in x for x in ids))
                pg.keyboard.press("Escape")
            reach.append({"intent": words, "visible_at_once": bool(seen), "palette_top3": top3})
        res["reach"] = {"visible_at_once": sum(r["visible_at_once"] for r in reach), "palette_top3": sum(1 for r in reach if r["palette_top3"]), "of": len(reach), "items": reach}
        b.close()
finally:
    srv.terminate()
print(json.dumps({k: v for k, v in res.items() if k != "reach"} | {"reach": {k: v for k, v in res["reach"].items() if k != "items"}}, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
