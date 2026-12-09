"""Automatic placement in the real workspace (real Chrome, no AI).

    python scripts/verify-layout-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

The drone trial work (scripts/trials/drone-piece.ts: every node at 0,0, as a script leaves it) →
"자동 배치" → one new revision; on the page no two node boxes overlap and every zero-delay wire runs
left to right (read from the drawn SVG and from the host API) → Ctrl+Z puts the nodes back.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-layout-ui-")) / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/drone-piece.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1600, "height": 1000})
        pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(1200)
        w0 = api()
        check("before: every node at (0, 0)", all(n["at"] == {"x": 0, "y": 0} for n in w0["content"]["nodes"].values()), len(w0["content"]["nodes"]))
        pg.click("#layout"); pg.wait_for_timeout(1200)
        w = api(); c = w["content"]
        check("one new revision", w["head"]["revision"] == w0["head"]["revision"] + 1)
        rects = pg.evaluate("""() => [...document.querySelectorAll('#graph g.gnode')].map(g => { const t = g.transform.baseVal.consolidate().matrix, r = g.querySelector('rect'); return { x: t.e, y: t.f, w: +r.getAttribute('width'), h: +r.getAttribute('height') } })""")
        over = [(i, j) for i in range(len(rects)) for j in range(i + 1, len(rects)) if not (rects[i]["x"] + rects[i]["w"] <= rects[j]["x"] or rects[j]["x"] + rects[j]["w"] <= rects[i]["x"] or rects[i]["y"] + rects[i]["h"] <= rects[j]["y"] or rects[j]["y"] + rects[j]["h"] <= rects[i]["y"])]
        check("on the page no two node boxes overlap", len(rects) == len(c["nodes"]) and not over, {"boxes": len(rects), "overlaps": over[:5]})
        bad = [e["id"] for e in c["edges"].values() if not e.get("delay") and c["nodes"][e["from"]["node"]]["at"]["x"] >= c["nodes"][e["to"]["node"]]["at"]["x"]]
        check("every zero-delay wire runs left to right", not bad, bad)
        if shot: pg.screenshot(path=shot)
        pg.keyboard.press("Control+z"); pg.wait_for_timeout(900)
        check("Ctrl+Z puts the nodes back", all(n["at"] == {"x": 0, "y": 0} for n in api()["content"]["nodes"].values()))
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
