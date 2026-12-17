#!/usr/bin/env python3
"""What is heard is what is seen, for views too (V2-IMPL-145): while a pad blend is heard, a mesh view draws with
the blend's values (its own controls, motion, shape), and the work's again after.

Real Chrome. The work: a glassy form shown by a mesh_view (constant turn 0.1) and a tone. Two goals are reached on
the view's own `turn_now` (0.9 and 0.5: "turned far", "turned half"), kept on the pad; hearing the blend near the
first, the view's line says it is turned about 0.9; back to the work, 0.10 again.

usage: verify-preview-views-ui.py [checkout] [--chrome PATH]
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
ACT = '''title "Turned"
clock rate=60 duration=4 audio=16000
formm = field_mesh(field="length(p) - 0.33", size=0.5, res=24)
form = mesh_view(turn=0.1)
formm -> form.mesh
tone = oscillator(freq=220, amp=0.2) @audio
spk = audio_out(gain=0.5)
tone.out -> spk.left; tone.out -> spk.right
'''
d = Path(tempfile.mkdtemp(prefix="renat-pv-")); (d / "w.act").write_text(ACT)
made = subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(d / "w")], cwd=repo, capture_output=True, text=True)
if made.returncode: print(made.stdout, made.stderr); sys.exit(1)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d / "w"), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
base = url.split("/?")[0]
token = None
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--enable-unsafe-webgpu"])
        pg = b.new_page(viewport={"width": 1500, "height": 1000}); pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(2500)
        def reach(v):
            return pg.evaluate("async v => (await (await fetch('/api/reach', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify({ output: { node: 'form', port: 'turn_now' }, feature: 'value', goal: [[0.5, v], [3.5, v]], params: [{ node: 'form', param: 'turn' }], budget: 30 }) })).json())", v)
        a, h = reach(0.9), reach(0.5)
        for r in (a, h): pg.evaluate("async id => fetch('/api/pad', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify({ add: { id, label: 'turn' } }) })", r["sweep"]["id"])
        pg.wait_for_timeout(2000)
        turn = lambda: float(re.search(r"회전 ([\d.-]+)", pg.locator('#lanes .lane[data-key="form:mesh"] .v, #lanes .lane.mesh .v').first.inner_text()).group(1))
        before = turn()
        pad = pg.locator("#blend .blend-pad").bounding_box()
        pg.click("#sound"); pg.wait_for_timeout(1500)
        pg.mouse.click(pad["x"] + pad["width"] * 0.78, pad["y"] + pad["height"] * (1 - 0.22)); pg.wait_for_timeout(1200)
        pg.locator("#blend .blend-hear").click(); pg.wait_for_timeout(3500)
        during = turn()
        ws = [int(re.search(r"(\d+)%", t).group(1)) / 100 for t in pg.locator("#blend .blend-row").all_inner_texts()]
        q = f"ids={a['sweep']['id']},{h['sweep']['id']}&w={ws[0]},{ws[1]}"
        ops = pg.evaluate("async q => (await (await fetch('/api/reach-blend?' + q)).json()).ops", q)
        want = next(o["value"] for o in ops if o["node"] == "form" and o["param"] == "turn")
        check("while the blend is heard, the view draws with the blend's values", abs(before - 0.1) < 0.02 and abs(during - want) < 0.02 and during > 0.5, {"before": before, "during": during, "blend": want, "weights": ws})
        pg.click("#version-off"); pg.wait_for_timeout(3000)
        after = turn()
        check("back to the work, the view draws with the work's values", abs(after - 0.1) < 0.02, after)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
