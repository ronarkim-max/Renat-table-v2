"""Tuning a hand-built plucked string by number (real Chrome, no AI).

    python scripts/verify-tune-ui.py [--chrome PATH] [--out evidence.json]

noise burst → sum → low-pass → ×0.995 → back to sum through 109 samples (48 kHz / 109 = 440 Hz, but the
filter adds delay, so it rings lower: trial 6). Select the delayed connection, put the playhead at 0.1 s,
"음높이 재기": the page shows the pitch (≈ 430 Hz, A4 − ~40 cent) and the delay that would give A4. Type it
in (rounded) → measure again → within 10 cent of A4.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-tune-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'tune', 'Tune'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
let x = 0
const n = (id, m, params, audio) => ({{ op: 'addNode', node: {{ id, module: H(m), label: id, params, seed: 5, protected: [], state: null, at: {{ x: 40 + 200 * (x % 4), y: 40 + 90 * Math.floor(x++ / 4) }}, ...(audio ? {{ domain: 'audio' }} : {{}}) }} }})
const e = (id, a, ap, b, bp, delay) => ({{ op: 'connect', edge: {{ id, from: {{ node: a, port: ap }}, to: {{ node: b, port: bp }}, ...(delay ? {{ delay }} : {{}}) }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'noise', 'math', 'filter', 'envelope', 'to_audio', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'setClock', rate_hz: 1000, duration_s: 1, audio_hz: 48000 }},
  n('clk', 'oscillator', {{ freq: 1, shape: 'square', amp: 0.5, offset: 0.5 }}), n('env', 'envelope', {{ attack_s: 0, decay_s: 0.004, sustain: 0, release_s: 0.001 }}), e('a', 'clk', 'out', 'env', 'gate'),
  n('envA', 'to_audio', {{}}), e('b', 'env', 'out', 'envA', 'in'), n('nz', 'noise', {{ kind: 'white', amp: 1 }}, true), n('exc', 'math', {{ op: 'mul' }}, true), e('c', 'nz', 'out', 'exc', 'a'), e('d', 'envA', 'out', 'exc', 'b'),
  n('sum', 'math', {{ op: 'add' }}, true), n('lp', 'filter', {{ type: 'lowpass', freq: 5000, q: 0.5 }}, true), n('g', 'math', {{ op: 'mul', b: 0.995 }}, true),
  e('f', 'exc', 'out', 'sum', 'a'), e('h', 'sum', 'out', 'lp', 'in'), e('i', 'lp', 'out', 'g', 'a'), e('loop', 'g', 'out', 'sum', 'b', 109),
  n('spk', 'audio_out', {{ gain: 0.3 }}), e('o', 'sum', 'out', 'spk', 'left')] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#graph text.edelay", timeout=10000); pg.wait_for_timeout(800)
        pg.evaluate("() => { const t = document.getElementById('time'); t.value = '100'; t.dispatchEvent(new Event('input', { bubbles: true })) }")
        def measure():
            pg.locator('#graph g.gnode').filter(has=pg.locator("text", has_text=re.compile("^sum$"))).first.locator("rect").first.click(position={"x": 60, "y": 15}); pg.wait_for_timeout(300)
            pg.locator("#inspector button.edge-pick").filter(has_text="지연").first.click(); pg.wait_for_timeout(300)
            pg.locator("#inspector .pitch button").click()
            pg.wait_for_function("() => { const r = document.querySelector('#inspector .pitch-result'); return r && r.dataset.hz }", timeout=20000)
            return pg.locator("#inspector .pitch-result").text_content() or ""
        t1 = measure()
        hz1 = float(re.search(r"([\d.]+) Hz", t1).group(1)); m = re.search(r"지연 약 ([\d.]+)표본", t1)
        check("the loop rings low (filter delay): about 430 Hz, A4 minus some cents; a delay for A4 is suggested", 420 < hz1 < 438 and "A4" in t1 and m is not None, t1)
        want = round(float(m.group(1)))
        f = pg.locator("#inspector input[data-edge-delay]"); f.fill(str(want)); f.press("Enter"); pg.wait_for_timeout(1500)
        t2 = measure()
        cents = float(re.search(r"A4 ([+−])(\d+) cent", t2).group(2)) if re.search(r"A4 ([+−])(\d+) cent", t2) else 999
        check(f"with the suggested delay ({want}) it rings at A4 within 10 cent", "A4" in t2 and cents <= 10, t2)
        # the same measurement from a node's own inspector
        pg.locator('#graph g.gnode').filter(has=pg.locator("text", has_text=re.compile("^sum$"))).first.locator("rect").first.click(position={"x": 60, "y": 15}); pg.wait_for_timeout(300)
        pg.locator("#inspector button.pitch-node").click()
        pg.wait_for_function("() => { const r = document.querySelector('#inspector .pitch-result'); return r && r.dataset.hz }", timeout=20000)
        t3 = pg.locator("#inspector .pitch-result").text_content() or ""
        check("a node's inspector measures its pitch too", "A4" in t3 and "Hz" in t3, t3)
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
