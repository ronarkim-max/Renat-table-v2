"""Exploring one value (ACS S1) in the real workspace (real Chrome, no AI).

    python scripts/verify-sweep-ui.py [--chrome PATH] [--out evidence.json] [--shot out.png]

saw (220 Hz) → low-pass → speaker. Select the saw, "값 탐색": Freq 110–880 × 4 (log spaced: 110, 220, 440,
880), measured on the saw's own output → four candidates with a picture and measured pitch each; the work
is unchanged. "이 값으로" on 440 → one revision with freq 440; Ctrl+Z → 220. Then the same sweep measured on
the filter's output: the level falls as the saw moves past the cutoff.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, shot = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--shot")
work = Path(tempfile.mkdtemp(prefix="renat-sweep-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'swp', 'Sweep'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'filter', 'audio_out', 'sweep_tube'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'addNode', node: {{ id: 'tube', module: H('sweep_tube'), label: 'tube', params: {{ segments: 40, sides: 8 }}, seed: 0, protected: [], state: null, at: {{ x: 40, y: 200 }} }} }},
  {{ op: 'setClock', rate_hz: 100, duration_s: 1, audio_hz: 16000 }},
  {{ op: 'addNode', node: {{ id: 'saw', module: H('oscillator'), label: 'saw', params: {{ freq: 220, shape: 'saw', amp: 0.5 }}, seed: 0, protected: [], state: null, at: {{ x: 40, y: 60 }}, domain: 'audio' }} }},
  {{ op: 'addNode', node: {{ id: 'lp', module: H('filter'), label: 'lp', params: {{ freq: 400 }}, seed: 0, protected: [], state: null, at: {{ x: 260, y: 60 }}, domain: 'audio' }} }},
  {{ op: 'addNode', node: {{ id: 'spk', module: H('audio_out'), label: 'spk', params: {{ gain: 0.3 }}, seed: 0, protected: [], state: null, at: {{ x: 480, y: 60 }} }} }},
  {{ op: 'connect', edge: {{ id: 'e1', from: {{ node: 'saw', port: 'out' }}, to: {{ node: 'lp', port: 'in' }} }} }},
  {{ op: 'connect', edge: {{ id: 'e2', from: {{ node: 'lp', port: 'out' }}, to: {{ node: 'spk', port: 'left' }} }} }}] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.add_init_script("""(() => { window.__out = []; const o = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && m.type === 'seek') window.__out.push((m.plan.nodes.find(n => n.id === 'saw') || {}).params?.freq) } catch {} ; return o.call(this, m, ...r) } })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=10000); pg.wait_for_timeout(600)
        pick = lambda name: pg.locator("#graph g.gnode").filter(has=pg.locator("text", has_text=re.compile(f"^{name}$"))).first.locator("rect").first.click(position={"x": 60, "y": 15})
        pick("saw"); pg.wait_for_timeout(300)
        pg.locator("#inspector details.sweep > summary").click()  # folded by default; stays open from here on
        head = api()["head"]
        pg.select_option("#inspector .sweep-param", label="Freq")
        pg.fill("#inspector .sweep-lo", "110"); pg.fill("#inspector .sweep-hi", "880"); pg.fill("#inspector .sweep-count", "4")
        pg.locator("#inspector .sweep button").first.click()
        pg.wait_for_selector("#inspector .sweep-card", timeout=20000); pg.wait_for_timeout(300)
        cards = pg.locator("#inspector .sweep-card")
        texts = [cards.nth(i).text_content() or "" for i in range(cards.count())]
        feats = [cards.nth(i).locator(".sweep-f").text_content() or "" for i in range(cards.count())]
        hz = [float(m.group(1)) if (m := re.search(r"([\d.]+) Hz", t)) else None for t in feats]  # the measured pitch (features line), not the value label
        check("four candidates, each with its measured pitch (110, 220, 440, 880 Hz)", len(texts) == 4 and all(h and abs(h - w) / w < 0.01 for h, w in zip(hz, [110, 220, 440, 880])), texts)
        check("the current value is marked; the work is unchanged", "(지금)" in texts[1] and api()["head"] == head, texts[1])
        if shot: pg.locator("#inspector .sweep").scroll_into_view_if_needed(); pg.locator("#inspector .sweep").screenshot(path=shot)
        cards.nth(2).locator("button.sweep-adopt").click(); pg.wait_for_timeout(1000)
        w = api()
        check("adopt 440: one revision, freq 440", w["content"]["nodes"]["saw"]["params"]["freq"] == 440 and w["head"]["revision"] == head["revision"] + 1, w["content"]["nodes"]["saw"]["params"]["freq"])
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); pg.keyboard.press("Control+z"); pg.wait_for_timeout(1000)
        check("Ctrl+Z → 220", api()["content"]["nodes"]["saw"]["params"]["freq"] == 220)
        # measured on the filter instead
        pick("saw"); pg.wait_for_timeout(300)
        pg.select_option("#inspector .sweep-param", label="Freq"); pg.fill("#inspector .sweep-lo", "110"); pg.fill("#inspector .sweep-hi", "880"); pg.fill("#inspector .sweep-count", "4")
        pg.select_option("#inspector .sweep-out", label="lp.out")
        pg.locator("#inspector .sweep button").first.click()
        pg.wait_for_function("() => document.querySelectorAll('#inspector .sweep-card').length === 4 && document.querySelector('#inspector .sweep-note').textContent.includes('lp')", timeout=20000)
        cards = pg.locator("#inspector .sweep-card")
        db = [float(m.group(1)) for i in range(4) if (m := re.search(r"(-?[\d.]+) dB", cards.nth(i).locator(".sweep-f").text_content() or ""))]
        check("measured on the filter: the level falls as the saw passes the cutoff", len(db) == 4 and db[0] > db[1] > db[2] > db[3], db)
        # which values move the output: freq first (pitch ±~85 cent), shape and bandlimit not listed
        pg.locator("#inspector button.sens").click()
        pg.wait_for_function("() => document.querySelectorAll('#inspector .sens-list li[data-param]').length >= 4", timeout=20000)
        items = pg.locator("#inspector .sens-list li[data-param]").all_text_contents()
        check("영향 보기: Freq first with its pitch change; only numeric values", items[0].startswith("Freq") and "cent" in items[0] and not any(i.startswith(("Shape", "Bandlimit")) for i in items), items)  # (smooth_s, a number, joined in oscillator 0.1.3)
        pg.locator('#inspector .sens-list li[data-param="amp"]').click()
        check("clicking a value makes it the sweep target", pg.input_value("#inspector .sweep-param") == "amp")
        # a grid: the filter's cutoff × resonance, measured on its output
        pick("lp"); pg.wait_for_timeout(300)
        pg.select_option("#inspector .sweep-param", label="Freq"); pg.fill("#inspector .sweep-lo", "300"); pg.fill("#inspector .sweep-hi", "3000"); pg.fill("#inspector .sweep-count", "2")
        pg.select_option("#inspector .sweep-param2", label="함께: Q"); pg.fill("#inspector .sweep-lo2", "0.5"); pg.fill("#inspector .sweep-hi2", "8"); pg.fill("#inspector .sweep-count2", "2")
        pg.select_option("#inspector .sweep-out", label="lp.out")
        pg.locator("#inspector .sweep button").first.click()
        pg.wait_for_selector("#inspector .sweep-table", timeout=20000)
        cells = pg.locator("#inspector .sweep-table td").all_text_contents()
        nt = pg.locator("#inspector .sweep-note").text_content() or ""
        check("grid: four pairs in a table, the interaction stated", len(cells) == 4 and all("dB" in x for x in cells) and "상호작용 최대" in nt, {"cells": cells, "note": nt})
        rev0 = api()["head"]["revision"]
        pg.locator("#inspector .sweep-table td").nth(3).locator("button.sweep-adopt").click(); pg.wait_for_timeout(1000)
        w = api()
        check("adopt a pair: both values in one revision", w["content"]["nodes"]["lp"]["params"]["freq"] == 3000 and w["content"]["nodes"]["lp"]["params"]["q"] == 8 and w["head"]["revision"] == rev0 + 1, w["content"]["nodes"]["lp"]["params"])
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); pg.keyboard.press("Control+z"); pg.wait_for_timeout(800)
        # across nodes: the saw's pitch × the filter's cutoff
        pick("saw"); pg.wait_for_timeout(300)
        pg.select_option("#inspector .sweep-param", label="Freq"); pg.fill("#inspector .sweep-lo", "110"); pg.fill("#inspector .sweep-hi", "880"); pg.fill("#inspector .sweep-count", "2")
        pg.select_option("#inspector .sweep-param2", label="함께: lp.Freq"); pg.fill("#inspector .sweep-lo2", "300"); pg.fill("#inspector .sweep-hi2", "3000"); pg.fill("#inspector .sweep-count2", "2")
        pg.select_option("#inspector .sweep-out", label="lp.out")
        pg.locator("#inspector .sweep button").first.click()
        pg.wait_for_function("() => document.querySelector('#inspector .sweep-note')?.textContent.includes('lp.Freq')", timeout=20000)
        check("a grid across two nodes (saw.Freq × lp.Freq)", pg.locator("#inspector .sweep-table td").count() == 4, pg.locator("#inspector .sweep-note").text_content())
        pg.select_option("#inspector .sweep-param2", "")
        pg.select_option("#inspector .sweep-param", label="Freq"); pg.fill("#inspector .sweep-lo", "110"); pg.fill("#inspector .sweep-hi", "880"); pg.fill("#inspector .sweep-count", "4")
        pg.locator("#inspector .sweep button").first.click(); pg.wait_for_selector("#inspector .sweep-card button.sweep-listen", timeout=20000)
        cards = pg.locator("#inspector .sweep-card")
        # listen to a candidate (sound on): a seek with that candidate's plan; the toolbar says what is heard
        pg.click("#sound"); pg.wait_for_timeout(1200)
        cards.nth(3).locator("button.sweep-listen").click(); pg.wait_for_timeout(1500)
        vb = pg.locator("#version-off")
        check("listen to the 880 Hz candidate: the audio jumps to its plan; the toolbar says so", pg.evaluate("window.__out")[-1:] == [880] and vb.is_visible() and "880" in (vb.text_content() or ""), {"seeks": pg.evaluate("window.__out"), "bar": vb.text_content()})
        vb.click(); pg.wait_for_timeout(1200)
        check("back to the work (220 Hz)", pg.evaluate("window.__out")[-1:] == [220] and not vb.is_visible(), pg.evaluate("window.__out"))
        # the visual side: a tube's radius, measured on its mesh
        pick("tube"); pg.wait_for_timeout(300)
        pg.select_option("#inspector .sweep-param", label="Radius"); pg.fill("#inspector .sweep-lo", "0.5"); pg.fill("#inspector .sweep-hi", "2"); pg.fill("#inspector .sweep-count", "3")
        pg.select_option("#inspector .sweep-out", label="tube.mesh")
        pg.locator("#inspector .sweep button").first.click()
        pg.wait_for_function("() => document.querySelectorAll('#inspector .sweep-card').length === 3 && /정점/.test(document.querySelector('#inspector .sweep-card .sweep-f').textContent)", timeout=20000)
        mf = pg.locator("#inspector .sweep-card .sweep-f").all_text_contents()
        w = [float(re.search(r"크기 ([\d.]+)×", t).group(1)) for t in mf]
        check("a mesh sweep: each candidate's vertices, size and area; wider with the radius", w[0] < w[1] < w[2], mf)
        pg.locator("#inspector button.sens").click()
        pg.wait_for_function("() => document.querySelectorAll('#inspector .sens-list li[data-param]').length >= 5", timeout=20000)
        items = pg.locator("#inspector .sens-list li[data-param]").all_text_contents()
        check("영향 보기 on a mesh: area and size changes per value", any(t.startswith("Radius") and "넓이" in t for t in items), items)
        # replay a past run from its record: same revision → the same numbers
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); pg.wait_for_timeout(200)
        pick("saw"); pg.wait_for_selector("#inspector .sweep-past:not([hidden])", timeout=10000)
        opts = pg.locator("#inspector .sweep-past option").all_text_contents()
        pg.select_option("#inspector .sweep-past", "0")
        pg.wait_for_function("() => /기록과/.test(document.querySelector('#inspector .sweep-note')?.textContent || '')", timeout=20000)
        nt = pg.locator("#inspector .sweep-note").text_content() or ""
        check("a past run replays from its record with the same numbers", "기록과 같은 결과" in nt, {"options": opts[:3], "note": nt})
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
