"""Workspace check for conflict-pending (Override & Pin) in a real browser.

    python scripts/verify-pending-ui.py [--chrome PATH] [--shot out.png]

Creates a throwaway work (oscillator with protected freq), sends a conflicting command as the agent,
opens the workspace through the launch link, unchecks the protected op, adopts the rest, and checks the
result: protected value and protection unchanged, the other op applied as a human revision with provenance.
"""
import json, re, subprocess, sys, tempfile, urllib.error, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
shot = sys.argv[sys.argv.index("--shot") + 1] if "--shot" in sys.argv else None
work = Path(tempfile.mkdtemp(prefix="renat-pending-ui-")) / "w"
mk = """import { WorkStore } from '%s/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'uiv', 'pending UI check')
const h = s.registry.native('renat.prim.oscillator').manifest.module.hash, hd = s.current.head
const r = s.commit({ commandId: 'b', expectedRevision: hd.revision, expectedHash: hd.hash, origin: 'human', label: 'build', ops: [
  { op: 'pinModule', pin: s.registry.pinOf(h) }, { op: 'setClock', rate_hz: 100, duration_s: 4 },
  { op: 'addNode', node: { id: 'o', module: h, label: 'Wobble', params: { freq: 0.5, amp: 1 }, seed: 0, protected: [], state: null, at: { x: 40, y: 40 } } },
  { op: 'setProtected', node: 'o', params: ['freq'] }] })
if (!r.ok) throw new Error(r.message); s.close()""" % ROOT.as_posix()
subprocess.run(["node", "--input-type=module", "-e", mk, str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
try:
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    base = launch.split("/?")[0]
    token = json.loads((work / ".table-session.json").read_text())["token"]
    def call(path, body=None):
        req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
        try: return json.load(urllib.request.urlopen(req))
        except urllib.error.HTTPError as e: return json.load(e)
    head = call("/api/work")["head"]
    r = call("/api/commit", {"commandId": "ai-ui", "expectedRevision": head["revision"], "expectedHash": head["hash"], "origin": "ai:renat", "label": "faster and quieter",
        "ops": [{"op": "setParam", "node": "o", "param": "freq", "value": 4}, {"op": "setParam", "node": "o", "param": "amp", "value": 0.3}]})
    assert r["code"] == "conflict-pending", r
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#pending .prop", timeout=10000)
        if shot: pg.screenshot(path=shot)
        pg.locator('#pending input[data-op="0"]').uncheck()
        pg.click("#pending [data-adopt]")
        pg.wait_for_function("document.getElementById('pending-wrap').hidden === true", timeout=10000)
        b.close()
    w = call("/api/work"); n = w["content"]["nodes"]["o"]; last = w["history"]["journal"][-1]
    res = {"freq": n["params"]["freq"], "amp": n["params"]["amp"], "protected": n["protected"], "pending": len(w["pending"]), "origin": last["origin"], "adopts": last.get("adopts")}
    ok = res["freq"] == 0.5 and res["amp"] == 0.3 and res["protected"] == ["freq"] and res["pending"] == 0 and res["origin"] == "human" and res["adopts"]["ops"] == [1]
    print(json.dumps({"passed": ok, **res}))
    sys.exit(0 if ok else 1)
finally:
    srv.terminate()
