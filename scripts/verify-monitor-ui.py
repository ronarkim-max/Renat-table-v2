"""Listening to one node (monitor) in the real workspace (real Chrome, real AudioWorklet, no AI).

    python scripts/verify-monitor-ui.py [--chrome PATH] [--out evidence.json]

saw → low-pass → speaker, plus a control LFO. Sound on → select the low-pass → "이 노드만 듣기" → the audio
thread confirms, the toolbar says what is heard; the work's head is unchanged. The LFO (control rate) offers
no listen button. Delete the low-pass while listening → the sound goes back to the speakers and the page
says so. Messages from the worklet are read in the page (the sound itself: test/monitor.test.ts).
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-mon-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'mon', 'Monitor'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
const n = (id, m, params, x, audio) => ({{ op: 'addNode', node: {{ id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: {{ x, y: 60 }}, ...(audio ? {{ domain: 'audio' }} : {{}}) }} }})
const e = (id, a, b, bp) => ({{ op: 'connect', edge: {{ id, from: {{ node: a, port: 'out' }}, to: {{ node: b, port: bp }} }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'filter', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  n('saw', 'oscillator', {{ freq: 110, shape: 'saw', amp: 0.3 }}, 40, true), n('lp', 'filter', {{ freq: 600 }}, 260, true), n('lfo', 'oscillator', {{ freq: 1 }}, 700, false), n('spk', 'audio_out', {{ gain: 0.2 }}, 480),
  e('e1', 'saw', 'lp', 'in'), e('e2', 'lp', 'spk', 'left')] }}); s.close()""", str(work)], check=True)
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
        # record what the worklet answers (messages arriving on a port)
        pg.add_init_script("""(() => { window.__in = []; const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
          Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { d.set.call(this, e => { try { if (e.data && e.data.type && e.data.type !== 'time') window.__in.push(e.data) } catch {} ; return f(e) }) }, get() { return d.get.call(this) } }) })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(600)
        head = api()["head"]
        # by the node's label text exactly (has_text alone also matches port tooltips: "contro|lp|hase_mod")
        pick = lambda name: pg.locator("#graph g.gnode").filter(has=pg.locator("text", has_text=re.compile(f"^{name}$"))).first.locator("rect").first.click(position={"x": 60, "y": 15})
        pick("lfo"); pg.wait_for_timeout(300)
        check("a control-rate node offers no listen button", pg.locator("#inspector button.listen").count() == 0)
        pick("lp"); pg.wait_for_timeout(300)
        check("an audio-rate node offers it", pg.locator("#inspector button.listen").count() == 1)
        pg.click("#sound"); pg.wait_for_timeout(1500)
        pg.locator("#inspector button.listen").click(); pg.wait_for_timeout(800)
        mon = [m for m in pg.evaluate("window.__in") if m.get("type") == "monitor"]
        check("the audio thread confirms listening to lp", bool(mon) and mon[-1].get("ok") and mon[-1].get("node") == "lp", mon)
        bar = pg.locator("#monitor-off")
        check("the toolbar says what is heard", bar.is_visible() and "lp" in (bar.text_content() or ""), bar.text_content())
        check("the inspector button shows it", "듣는 중" in (pg.locator("#inspector button.listen").text_content() or ""))
        check("the work is unchanged", api()["head"] == head)
        # delete the listened node (a structural edit while playing) → back to the speakers
        pick("lp"); pg.wait_for_timeout(200)
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))")
        pick("lp"); pg.wait_for_timeout(300)
        pg.keyboard.press("Delete"); pg.wait_for_timeout(2500)
        gone = "lp" not in api()["content"]["nodes"]
        check("lp deleted → back to the speakers, the page says so", gone and not bar.is_visible() and "스피커" in (pg.locator("#toast").text_content() or ""), {"deleted": gone, "toast": pg.locator("#toast").text_content(), "bar": bar.is_visible()})
        # listen to saw, then press the toolbar button to go back
        pick("saw"); pg.wait_for_timeout(300); pg.locator("#inspector button.listen").click(); pg.wait_for_timeout(800)
        on = bar.is_visible()
        bar.click(); pg.wait_for_timeout(800)
        mon = [m for m in pg.evaluate("window.__in") if m.get("type") == "monitor"]
        check("toolbar button → back to the speakers", on and not bar.is_visible() and mon[-1].get("node") is None, mon[-2:])
        # Space toggles the sound (focus on the page, not a button)
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); pg.evaluate("document.activeElement && document.activeElement.blur()")
        before = pg.locator("#sound").text_content()
        pg.keyboard.press("Space"); pg.wait_for_timeout(1200)
        after = pg.locator("#sound").text_content()
        check("Space turns the sound off (on a page without focus on a button)", before == "소리 끄기" and after == "소리 켜기", {"before": before, "after": after})
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
