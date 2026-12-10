"""A take played live from the audience (real Chrome with its fake microphone, real AudioWorklet, no AI).

    python scripts/verify-live-input-ui.py [--chrome PATH] [--out evidence.json]

The drone trial work → "녹음" a short take → the person marks it live (`live` 1) and moves its recording out of the
piece (`offset_s` 3600, so the recording is silent) → sound on, listen to the take alone: silence → "실시간 입력"
on: the fake microphone's tone comes out of the take (the worklet's output peak) → off: silence again. The sound
itself is checked sample for sample in test/take.test.ts (TS) and rust/renat-dsp/tests/live_input.rs (Rust).
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-live-ui-")); work = tmp / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/drone-piece.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1); base = launch.split("/?")[0]
def get(path):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return urllib.request.urlopen(urllib.request.Request(base + path, headers={"x-renat-token": token})).read()
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        # the worklet's messages, and the output peaks it reports with the time
        pg.add_init_script("""(() => { window.__in = []; window.__peaks = []; const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
          Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { d.set.call(this, e => { try { if (e.data && e.data.type === 'time') window.__peaks.push(e.data.peak); else if (e.data && e.data.type) window.__in.push(e.data) } catch {} ; return f(e) }) }, get() { return d.get.call(this) } }) })()""")
        pg.goto(launch); pg.wait_for_selector("#record", timeout=10000); pg.wait_for_timeout(1500)
        before = set(json.loads(get("/api/work"))["content"]["nodes"])
        pg.click("#record"); pg.wait_for_timeout(1300); pg.click("#record"); pg.wait_for_timeout(1500)
        w = json.loads(get("/api/work")); new = [k for k in w["content"]["nodes"] if k not in before]
        check("a take was recorded", len(new) == 1, new)
        take = new[0]
        # the person's edit (as the inspector sends it): mark it live, move its recording out of the piece
        r = pg.evaluate("""async ([node, head]) => (await fetch('/api/commit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' },
            body: JSON.stringify({ commandId: 'live-ui-1', expectedRevision: head.revision, expectedHash: head.hash, origin: 'human', label: 'live take',
              ops: [{ op: 'setParam', node, param: 'live', value: 1 }, { op: 'setParam', node, param: 'offset_s', value: 3600 }] }) })).json()""", [take, w["head"]])
        check("the person marks the take live (one command)", r.get("ok") is True, r)
        pg.goto(base + "/"); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(1500)
        pg.click("#sound"); pg.wait_for_timeout(1500)
        pg.locator("#graph g.gnode").filter(has=pg.locator("text", has_text=re.compile(r"^녹음 "))).first.locator("rect").first.click(position={"x": 60, "y": 15}); pg.wait_for_timeout(300)
        pg.locator("#inspector button.listen").click(); pg.wait_for_timeout(1200)
        mon = [m for m in pg.evaluate("window.__in") if m.get("type") == "monitor"]
        check("listening to the take alone", bool(mon) and mon[-1].get("ok") and mon[-1].get("node") == take, mon[-1:])
        def peaks(ms):
            pg.evaluate("window.__peaks = []"); pg.wait_for_timeout(ms); return pg.evaluate("window.__peaks")
        quiet = peaks(1000)
        check("without a live input: the recording, out of the piece: silence", quiet and max(quiet) < 1e-4, {"peak": max(quiet, default=None), "reports": len(quiet)})
        pg.click("#live-in"); pg.wait_for_timeout(800)
        check("the live input shows it is on", pg.get_attribute("#live-in", "aria-pressed") == "true")
        loud = peaks(1200)
        check("with the live input: the microphone's tone comes out of the take", loud and max(loud) > 0.01, {"peak": max(loud, default=None), "reports": len(loud)})
        pg.click("#live-in"); pg.wait_for_timeout(800)
        check("the live input shows it is off", pg.get_attribute("#live-in", "aria-pressed") == "false")
        after = peaks(1000)
        check("off again: silence", after and max(after) < 1e-4, {"peak": max(after, default=None)})
        check("no error shown", "bad" not in (pg.get_attribute("#toast", "class") or ""), pg.locator("#toast").text_content())
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
