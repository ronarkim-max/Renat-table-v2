"""Listening to a saved version against the work (A/B) in the real workspace (real Chrome, real AudioWorklet).

    python scripts/verify-version-listen-ui.py [--chrome PATH] [--out evidence.json]

Save a version with the saw at 220 Hz, change it to 440 Hz. Sound on → "듣기" on the version → the worklet
gets a seek with the version's plan (220 Hz) at the current position; the toolbar says what is heard; the
work is unchanged. An edit while listening is recorded but not sent to the audio (the page says so). "지금
작품으로" → a seek with the work's newest plan (with that edit). Messages to the worklet are read in the page.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-vlisten-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'vl', 'Version listen'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'setClock', rate_hz: 100, duration_s: 10, audio_hz: 48000 }},
  {{ op: 'addNode', node: {{ id: 'saw', module: H('oscillator'), label: 'saw', params: {{ freq: 220, shape: 'saw', amp: 0.2 }}, seed: 0, protected: [], state: null, at: {{ x: 40, y: 60 }}, domain: 'audio' }} }},
  {{ op: 'addNode', node: {{ id: 'spk', module: H('audio_out'), label: 'spk', params: {{ gain: 0.3 }}, seed: 0, protected: [], state: null, at: {{ x: 300, y: 60 }} }} }},
  {{ op: 'connect', edge: {{ id: 'e1', from: {{ node: 'saw', port: 'out' }}, to: {{ node: 'spk', port: 'left' }} }} }}] }})
s.saveVersion('220 Hz', 'human')
const h = s.current.head
s.commit({{ commandId: 'c', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: '440', ops: [{{ op: 'setParam', node: 'saw', param: 'freq', value: 440 }}] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work", body=None):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    rq = urllib.request.Request(launch.split("/?")[0] + path, data=None if body is None else json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
    return json.load(urllib.request.urlopen(rq))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
freq = lambda plan: next(n["params"]["freq"] for n in plan["nodes"] if n["id"] == "saw")
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.add_init_script("""(() => { window.__out = []; window.__in = []; const o = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && (m.type === 'seek' || m.type === 'plan' || m.type === 'param')) window.__out.push(JSON.parse(JSON.stringify({ type: m.type, freq: m.plan ? (m.plan.nodes.find(n => n.id === 'saw') || {}).params?.freq : m.value }))) } catch {} ; return o.call(this, m, ...r) };
          const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage'); Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { d.set.call(this, e => { try { if (e.data && e.data.type === 'sought') window.__in.push(e.data) } catch {} ; return f(e) }) }, get() { return d.get.call(this) } }) })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#versions li [data-listen]", timeout=10000); pg.wait_for_timeout(500)
        pg.click("#sound"); pg.wait_for_timeout(1200)
        head = api()["head"]
        pg.evaluate("window.__out = []")
        pg.locator("#versions li [data-listen]").first.click()
        pg.wait_for_function("window.__in.length >= 1", timeout=15000)
        o = pg.evaluate("window.__out")
        check("the worklet seeks with the version's plan (220 Hz)", [m["type"] for m in o] == ["seek"] and o[0]["freq"] == 220, o)
        vb = pg.locator("#version-off")
        check("the toolbar says a version is heard", vb.is_visible() and "220 Hz" in (vb.text_content() or ""), vb.text_content())
        check("listening changed nothing in the work", api()["head"] == head)
        # an edit while listening: recorded, not sent to the audio
        pg.evaluate("window.__out = []")
        w = api()
        r = api("/api/commit", {"commandId": "vl-edit", "expectedRevision": w["head"]["revision"], "expectedHash": w["head"]["hash"], "origin": "ai:verify", "label": "550", "ops": [{"op": "setParam", "node": "saw", "param": "freq", "value": 550}]})
        pg.wait_for_timeout(1500)
        o = pg.evaluate("window.__out")
        check("an edit while listening is recorded but not sent to the audio", r.get("ok") and o == [] and "버전을 듣는 중" in (pg.locator("#toast").text_content() or ""), {"sent": o, "toast": pg.locator("#toast").text_content()})
        pg.evaluate("window.__in = []"); vb.click()
        pg.wait_for_function("window.__in.length >= 1", timeout=15000)
        o = pg.evaluate("window.__out")
        check("back to the work: a seek with its newest plan (550 Hz)", [m["type"] for m in o] == ["seek"] and o[0]["freq"] == 550 and not vb.is_visible(), o)
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
