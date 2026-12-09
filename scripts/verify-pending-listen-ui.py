"""Hearing a waiting AI candidate before deciding (real Chrome, real AudioWorklet).

    python scripts/verify-pending-listen-ui.py [--chrome PATH] [--out evidence.json]

The saw's frequency is protected (220 Hz). An agent proposes 330 Hz → it waits as a conflict-pending
candidate. Sound on → "고른 항목 듣기" → the audio jumps to a plan with 330 Hz (protection lifted only in that
copy); the toolbar says a candidate is heard; the work and the candidate are unchanged. "지금 작품으로" → 220.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-plisten-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'pl', 'Pending listen'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'setClock', rate_hz: 100, duration_s: 10, audio_hz: 48000 }},
  {{ op: 'addNode', node: {{ id: 'saw', module: H('oscillator'), label: 'saw', params: {{ freq: 220, shape: 'saw', amp: 0.2 }}, seed: 0, protected: ['freq'], state: null, at: {{ x: 40, y: 60 }}, domain: 'audio' }} }},
  {{ op: 'addNode', node: {{ id: 'spk', module: H('audio_out'), label: 'spk', params: {{ gain: 0.3 }}, seed: 0, protected: [], state: null, at: {{ x: 300, y: 60 }} }} }},
  {{ op: 'connect', edge: {{ id: 'e1', from: {{ node: 'saw', port: 'out' }}, to: {{ node: 'spk', port: 'left' }} }} }}] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work", body=None):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    rq = urllib.request.Request(launch.split("/?")[0] + path, data=None if body is None else json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
    try: return json.load(urllib.request.urlopen(rq))
    except urllib.error.HTTPError as e: return json.load(e)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    w = api()
    r = api("/api/commit", {"commandId": "ai-330", "expectedRevision": w["head"]["revision"], "expectedHash": w["head"]["hash"], "origin": "ai:renat", "label": "음 올리기", "ops": [{"op": "setParam", "node": "saw", "param": "freq", "value": 330}]})
    check("the agent's change waits (protected value)", r.get("code") == "conflict-pending", r)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.add_init_script("""(() => { window.__out = []; const o = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && m.type === 'seek') window.__out.push((m.plan.nodes.find(n => n.id === 'saw') || {}).params?.freq) } catch {} ; return o.call(this, m, ...r) } })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#pending button.pending-listen", timeout=10000); pg.wait_for_timeout(500)
        pg.click("#sound"); pg.wait_for_timeout(1200)
        head = api()["head"]
        pg.locator("#pending button.pending-listen").first.click(); pg.wait_for_timeout(1500)
        vb = pg.locator("#version-off")
        check("hearing the candidate: the audio jumps to a plan with 330 Hz; the toolbar says so", pg.evaluate("window.__out") == [330] and vb.is_visible() and "후보" in (vb.text_content() or ""), {"seeks": pg.evaluate("window.__out"), "bar": vb.text_content()})
        pend = api("/api/pending")
        check("the work and the candidate are unchanged", api()["head"] == head and len(pend) == 1 and pend[0]["status"] == "pending", {"pending": len(pend)})
        vb.click(); pg.wait_for_timeout(1200)
        check("back to the work (220 Hz)", pg.evaluate("window.__out")[-1:] == [220], pg.evaluate("window.__out"))
        pg.locator("#pending button.pending-measure").first.click()
        pg.wait_for_function("() => /cent|dB/.test(document.querySelector('#pending .pending-result')?.textContent || '')", timeout=20000)
        mt = pg.locator("#pending .pending-result").first.text_content() or ""
        m = re.search(r"음높이 \+(\d+) cent", mt)
        check("measuring the candidate: +702 cent (220 → 330 Hz) at the speaker, level about the same", m is not None and abs(int(m.group(1)) - 702) <= 3, mt)
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
