"""Zooming the signal lanes (real Chrome, no AI).

    python scripts/verify-zoom-ui.py [--chrome PATH] [--out evidence.json] [--shot out.png]

A 2 s saw at 110 Hz. Ctrl + wheel on a lane zooms around the pointer: the page says by how much and which
seconds it shows, and asks the host for that window in detail (/api/lane); a click in the zoomed lane puts
the playhead at the time under the pointer; double-click shows the whole piece again.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, shot = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--shot")
work = Path(tempfile.mkdtemp(prefix="renat-zoom-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'zm', 'Zoom'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'setClock', rate_hz: 100, duration_s: 2, audio_hz: 48000 }},
  {{ op: 'addNode', node: {{ id: 'saw', module: H('oscillator'), label: 'saw', params: {{ freq: 110, shape: 'saw', amp: 0.5 }}, seed: 0, protected: [], state: null, at: {{ x: 40, y: 60 }}, domain: 'audio' }} }},
  {{ op: 'addNode', node: {{ id: 'spk', module: H('audio_out'), label: 'spk', params: {{ gain: 0.3 }}, seed: 0, protected: [], state: null, at: {{ x: 300, y: 60 }} }} }},
  {{ op: 'connect', edge: {{ id: 'e1', from: {{ node: 'saw', port: 'out' }}, to: {{ node: 'spk', port: 'left' }} }} }}] }}); s.close()""", str(work)], check=True)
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
        lanes = []; pg.on("request", lambda r: lanes.append(r.url) if "/api/lane?" in r.url else None)
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector(".lane canvas", timeout=10000); pg.wait_for_timeout(800)
        cv = pg.locator('.lane[data-key="saw:out"] canvas'); bb = cv.bounding_box()
        pg.mouse.move(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] / 2)
        for _ in range(12): pg.keyboard.down("Control"); pg.mouse.wheel(0, -100); pg.keyboard.up("Control"); pg.wait_for_timeout(60)
        pg.wait_for_timeout(800)
        info = pg.locator("#zoom-info")
        txt = info.text_content() or ""
        m = re.search(r"([\d.]+)–([\d.]+) s", txt)
        a, z = (float(m.group(1)), float(m.group(2))) if m else (0, 2)
        check("Ctrl + wheel zooms around the pointer (the page says the window)", info.is_visible() and "확대" in txt and a < 1 < z and (z - a) < 0.05, txt)
        check("the host was asked for that window in detail", any("node=saw" in u and "port=out" in u for u in lanes), lanes[-1:] if lanes else None)
        if shot: pg.screenshot(path=shot)
        pg.mouse.click(bb["x"] + bb["width"] * 0.25, bb["y"] + bb["height"] / 2); pg.wait_for_timeout(300)
        t = float((pg.locator("#clock").text_content() or "0").split("/")[0])
        check("a click in the zoomed lane puts the playhead at the time under it", abs(t - (a + 0.25 * (z - a))) < 0.01, {"clock": t, "expected": a + 0.25 * (z - a)})
        pg.mouse.dblclick(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] / 2); pg.wait_for_timeout(400)
        check("double-click shows the whole piece again", not info.is_visible())
        # keyboard: + zooms around the playhead, 0 shows all
        pg.locator("body").evaluate("b => document.activeElement && document.activeElement.blur()")
        for _ in range(4): pg.keyboard.press("+")
        pg.wait_for_timeout(300)
        k_on = info.is_visible() and "확대" in (info.text_content() or "")
        pg.keyboard.press("0"); pg.wait_for_timeout(300)
        check("keyboard: + zooms, 0 shows the whole piece", k_on and not info.is_visible())
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
