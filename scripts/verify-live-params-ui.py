"""What the workspace sends the audio thread after an edit (real Chrome, sound on, no AI).

    python scripts/verify-live-params-ui.py [--chrome PATH] [--out evidence.json]

The pulse trial work, sound on, auto layout (the graph scrolls inside its panel: nodes laid out past its
edge are reachable) → a live value (bass filter frequency) typed in the inspector → the page sends one
param message and no new plan (rebuilding a graph runs on the audio thread: 64 voices 1.6 ms median,
4 ms max) → undo → again one param message → a rebuild-class value (the bass sequencer's list) → a new
plan. Messages are read by wrapping MessagePort.postMessage before the page loads. Also: the page's frame rate
while sound plays (each frame used to redraw every lane's waveform).
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-live-ui-")) / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/pulse-piece.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
def settle(pg, until, ms=8000):
    # wait until the page has asked for the realtime plan after this edit (the page can be slow without a GPU)
    pg.wait_for_function(until, timeout=ms); pg.wait_for_timeout(300)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.add_init_script("""(() => { window.__msgs = []; window.__plans = 0; const of = window.fetch; window.fetch = function (u, ...r) { const p = of.call(this, u, ...r); if (String(u).includes('/api/realtime-plan')) p.then(() => setTimeout(() => window.__plans++, 0)); return p };
          const o = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && m.type) window.__msgs.push(m.type === 'param' ? `param:${m.node}.${m.id}=${m.value}` : m.type) } catch {} ; return o.call(this, m, ...r) } })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(1200)
        pg.click("#sound"); pg.wait_for_function("window.__msgs.includes('plan')", timeout=10000)
        fps = pg.evaluate("""() => new Promise(res => { let n = 0, worst = 0, last = performance.now(); const t0 = last; function f(t) { n++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 3000) requestAnimationFrame(f); else res({ fps: Math.round(n / ((t - t0) / 1000)), worst_frame_ms: Math.round(worst) }) } requestAnimationFrame(f) })""")
        check("while sound plays the page keeps at least 25 frames/s (no GPU: 2D fallback; it was 4 before the lane cache)", fps["fps"] >= 25, fps)
        pg.click("#layout"); pg.wait_for_timeout(2500)
        nodes = pg.locator("#graph g.gnode")
        pick = lambda name: next(nodes.nth(i) for i in range(nodes.count()) if nodes.nth(i).locator("text").first.text_content() == name)
        pick("bLp").locator("rect").click(position={"x": 60, "y": 15}); pg.wait_for_timeout(600)
        check("a node laid out past the panel edge is reachable (the graph scrolls)", pg.locator("#inspector").text_content().startswith("bLp"))
        def edit(do):
            pg.evaluate("window.__msgs = []; window.__p0 = window.__plans"); do(); settle(pg, "window.__plans > window.__p0"); return pg.evaluate("window.__msgs")
        f = pg.locator("#inspector .ctl input[type=number]").first
        m1 = edit(lambda: (f.fill("800"), f.press("Enter")))
        check("live value: one param message, no new plan", m1 == ["param:bLp.freq=800"] and api()["content"]["nodes"]["bLp"]["params"]["freq"] == 800, m1)
        m2 = edit(lambda: pg.locator("#undo").click())
        check("undo of it: one param message back, no new plan", m2 == ["param:bLp.freq=600"], m2)
        pick("bSeq").locator("rect").click(position={"x": 60, "y": 15}); pg.wait_for_timeout(600)
        t = pg.locator("input[type=text].wide").first
        m3 = edit(lambda: (t.fill("55 60 70 49"), t.press("Enter")))
        check("rebuild-class value (sequencer list): a new plan", m3 == ["plan"], m3)
        check("no page errors", not errs, errs[:3])
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
