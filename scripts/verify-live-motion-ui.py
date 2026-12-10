"""The audience moves the physics, and the physics sounds (real Chrome, fake microphone, real AudioWorklet).

    python scripts/verify-live-motion-ui.py [--chrome PATH] [--out evidence.json]

Trial 19's work (scripts/trials/audience-bowl.ts): points rest in a bowl; the room's level lifts them; each new
contact strikes a noise burst. The rehearsal is a quiet room. Sound on → "실시간 입력" on: Chrome's fake
microphone beeps once a second → the workspace steps the motion on the host as the level comes
(/api/live-motion) and sends the collisions to the audio thread (live-ext messages) → the collisions come with
the beeps, and none before the live input. Off: no more steps. Requires the Rust engine (npm run build:rust).
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-live-motion-ui-")); work = tmp / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/audience-bowl.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        # what the page sends the audio thread, and the host calls it makes
        pg.add_init_script("""(() => { window.__ext = []; window.__plan = null; const post = MessagePort.prototype.postMessage;
          MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && m.type === 'live-ext') window.__ext.push({ port: m.port, n: m.values.length, sum: Array.from(m.values).reduce((a, b) => a + b, 0), t: performance.now() }); if (m && m.type === 'plan') window.__plan = m.plan } catch {} ; return post.call(this, m, ...r) };
          window.__calls = 0; window.__sig = 0; const f = window.fetch; window.fetch = function (u, ...r) { if (String(u).includes('/api/live-motion')) { window.__calls++; try { const b = JSON.parse(r[0].body); window.__sig = Math.max(window.__sig, ...b.sig); window.__hi = (window.__hi || 0) + b.sig.filter((x, i) => i % 4 === 0 && x > 6.2).length } catch {} ; return f.call(this, u, ...r).then(res => { res.clone().json().then(j => { window.__rh = (window.__rh || 0) + (j.hits || []).reduce((a, b) => a + b, 0); window.__last = j.at }).catch(() => {}); return res }) } return f.call(this, u, ...r) } })()""")
        pg.goto(launch); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(1500)
        pg.click("#sound"); pg.wait_for_timeout(2500)
        lmp = pg.evaluate("window.__plan && window.__plan.live_motion")
        check("the plan names the motion the audience moves", lmp and lmp[0]["node"] == "pts" and "hits" in lmp[0]["outs"], lmp)
        check("sound on, no live input: no live steps", pg.evaluate("window.__calls") == 0 and not pg.evaluate("window.__ext.length"))
        pg.click("#live-in"); pg.wait_for_timeout(4000)
        ext = pg.evaluate("window.__ext"); calls = pg.evaluate("window.__calls")
        hits = sum(e["sum"] for e in ext if e["port"] == "hits"); samples = sum(e["n"] for e in ext if e["port"] == "hits")
        check("live input on: the motion is stepped on the host as the level comes", calls > 100, {"calls_in_4s": calls})
        check("the collisions go to the audio thread, about one control sample each 5 ms", 400 < samples < 1000, {"control_samples_in_4s": samples})
        check("the beeps lift the points: they collide again", hits > 50, {"hits_in_4s": hits})
        pg.click("#live-in"); pg.wait_for_timeout(500)
        n0 = pg.evaluate("window.__calls"); pg.wait_for_timeout(1000)
        check("live input off: no more live steps", pg.evaluate("window.__calls") == n0)
        check("no error shown", "bad" not in (pg.get_attribute("#toast", "class") or ""), pg.locator("#toast").text_content())
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
