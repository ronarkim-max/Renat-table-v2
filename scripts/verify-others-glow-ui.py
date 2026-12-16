#!/usr/bin/env python3
"""A change made by someone other than the person (here an AI, through the agent API) shows itself in the graph:
the node it touched glows once and fades; the person's own edit does not; untouched nodes do not.

usage: verify-others-glow-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
ACT = 'title "Glow"\nclock rate=100 duration=2 audio=48000\nosc = oscillator(freq=220)\nlfo = oscillator(freq=1) @control\nspk = audio_out(gain=0.5)\nosc.out -> spk.left\n'
d = Path(tempfile.mkdtemp(prefix="renat-glow-")); (d / "w.act").write_text(ACT); work = d / "w"
subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(work)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", "src/host/server.ts", str(work), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
base, token = launch.split("/?")[0], json.loads((work / ".table-session.json").read_text())["token"]
def call(path, body=None):
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
    return json.load(urllib.request.urlopen(req))
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
GLOW = "() => [...document.querySelectorAll('#graph g.gnode.others')].map(g => g.dataset.node).sort()"
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1000)
        check("nothing glows at first", pg.evaluate(GLOW) == [])
        h = call("/api/work")["head"]
        r = call("/api/commit", {"commandId": "ai-glow", "expectedRevision": h["revision"], "expectedHash": h["hash"], "origin": "ai:renat", "label": "brighter", "ops": [{"op": "setParam", "node": "osc", "param": "freq", "value": 330}]})
        check("the AI's change is accepted", r.get("ok"), r)
        pg.wait_for_function("() => document.querySelector('#graph g.gnode.others')", timeout=5000)
        check("the node the AI changed glows, and only it", pg.evaluate(GLOW) == ["osc"], pg.evaluate(GLOW))
        pg.wait_for_timeout(2200)
        check("the glow is gone after its time", pg.evaluate(GLOW) == [], pg.evaluate(GLOW))
        pg.locator('#graph g.gnode[data-node="lfo"] rect').click(position={"x": 60, "y": 10}); pg.wait_for_timeout(500)
        f = pg.locator("#inspector .ctl", has=pg.locator("label[title^='freq ']")).locator("input[type=number]")
        f.fill("2"); f.press("Enter"); pg.wait_for_timeout(1200)
        check("the person's own edit does not glow", pg.evaluate(GLOW) == [] and call("/api/work")["content"]["nodes"]["lfo"]["params"]["freq"] == 2, pg.evaluate(GLOW))
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
