"""Speaker protection in the real workspace (real Chrome, real AudioWorklet, no AI).

    python scripts/verify-guard-ui.py [--chrome PATH] [--out evidence.json] [--delay N]   (loop delay, default 128; 1 runs the loop as a 1-sample cluster)

saw → sum → gain(×1.2) → back to sum with a 128-sample delay → speaker: a runaway loop. Turn the sound on →
the audio thread silences the output and the page says why and turns the sound off; the work is unchanged
(same head). Lower the gain to 0.5 → sound on → it plays (time moves) and nothing trips.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, loop_delay = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), int(arg("--delay", "128"))
work = Path(tempfile.mkdtemp(prefix="renat-guard-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'guard', 'Guard'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
const n = (id, m, params, x, audio) => ({{ op: 'addNode', node: {{ id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: {{ x, y: 60 }}, ...(audio ? {{ domain: 'audio' }} : {{}}) }} }})
const e = (id, a, b, bp, delay) => ({{ op: 'connect', edge: {{ id, from: {{ node: a, port: 'out' }}, to: {{ node: b, port: bp }}, ...(delay ? {{ delay }} : {{}}) }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'math', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  n('saw', 'oscillator', {{ freq: 110, shape: 'saw' }}, 40, true), n('sum', 'math', {{ op: 'add' }}, 260, true), n('gain', 'math', {{ op: 'mul', b: 1.2 }}, 480, true), n('spk', 'audio_out', {{ gain: 0 }}, 700),
  e('e1', 'saw', 'sum', 'a'), e('e2', 'sum', 'gain', 'a'), e('e3', 'gain', 'sum', 'b', {loop_delay}), e('e4', 'sum', 'spk', 'left')] }}); s.close()""", str(work)], check=True)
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
        # the work starts with the speaker at gain 0 (nothing loud before the guard is in the path); a human sets it to 1
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(500)
        # speaker gain to 1 by a human edit in the inspector
        pg.locator('#graph g.gnode').filter(has_text="spk").first.click(); pg.wait_for_timeout(300)
        f = pg.locator('#inspector input[type=number]').first; f.fill("1"); f.press("Enter"); pg.wait_for_timeout(800)
        head = api()["head"]
        pg.click("#sound"); pg.wait_for_timeout(2500)
        toast = pg.locator("#toast").text_content() or ""
        check("runaway loop: the page says the speakers were protected", "스피커 보호" in toast and "폭주" in toast, toast)
        check("…and the sound is off (the person turns it on again)", pg.locator("#sound").text_content() == "소리 켜기")
        check("the work is unchanged", api()["head"] == head)
        g = pg.locator('#graph g.gnode').filter(has_text="gain").first; g.click(); pg.wait_for_timeout(300)
        vals = [pg.locator('#inspector input[type=number]').nth(i).input_value() for i in range(pg.locator('#inspector input[type=number]').count())]
        target = next(i for i, v in enumerate(vals) if v == "1.2")
        f = pg.locator('#inspector input[type=number]').nth(target); f.fill("0.5"); f.press("Enter"); pg.wait_for_timeout(800)
        pg.evaluate("document.getElementById('toast').textContent = ''")
        pg.click("#sound"); pg.wait_for_timeout(3000)
        toast2 = pg.locator("#toast").text_content() or ""
        lv = pg.locator("#level")
        check("the level meter shows the output peak in dBFS (over 0: red)", lv.is_visible() and "dBFS" in (lv.text_content() or ""), {"text": lv.text_content(), "over": "over" in (lv.get_attribute("class") or "")})
        check("gain 0.5: plays, nothing trips", pg.locator("#sound").text_content() == "소리 끄기" and "스피커 보호" not in toast2, toast2)
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
