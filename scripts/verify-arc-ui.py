"""The arc of the work (every value with time ranges on one time axis) in the real workspace (real Chrome, no AI).

    python scripts/verify-arc-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

Trial 10's work (build and drop: filter, level and view ramps) → the "흐름" panel lists exactly the values that
have time ranges (checked against the work through the API) → each row's curve is drawn (not blank) → clicking
a row halfway moves the playhead there and selects that node with that value's curve open in the inspector →
a work without time ranges shows no panel.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-arc-ui-")); work = tmp / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/build-drop.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
base = launch.split("/?")[0]
def get(path):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return urllib.request.urlopen(urllib.request.Request(base + path, headers={"x-renat-token": token})).read()
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1400, "height": 1000})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#arc", state="attached", timeout=10000); pg.wait_for_timeout(1500)
        c = json.loads(get("/api/work"))["content"]
        want = sorted(f"{(n.get('label') or k)} · {prm}" for k, n in c["nodes"].items() for prm, r in (n.get("regions") or {}).items() if r)
        got = sorted(pg.locator("#arc .arc-label").all_text_contents())
        check("the panel lists exactly the values that have time ranges", not pg.locator("#arc").is_hidden() and got == want and len(got) >= 2, {"rows": got})
        inked = pg.evaluate("""() => [...document.querySelectorAll('#arc canvas')].map(cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n })""")
        check("every row's course is drawn", inked and all(x > 50 for x in inked), inked)
        row = pg.locator("#arc .arc-row").nth(0)
        name, prm = row.locator(".arc-label").text_content().split(" · ")
        row.scroll_into_view_if_needed(); pg.wait_for_timeout(200)
        bb = row.locator("canvas").bounding_box()
        pg.mouse.click(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] / 2); pg.wait_for_timeout(800)
        t = int(pg.input_value("#time"))
        check("clicking halfway moves the playhead there", abs(t - 500) <= 3, t)
        curve = pg.locator(f'#inspector [data-param="{prm}"] canvas.curve')
        check("that value's curve is open in the inspector", curve.count() == 1 and curve.is_visible(), {"param": prm, "node": name})
        check("no page errors", not errs, errs)
        if shot: pg.screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
# a work without time ranges: no panel
plain = tmp / "plain"
subprocess.run(["node", "-e", f"import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'; WorkStore.create(process.argv[1], 'p', 'Plain').close()", str(plain)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(plain), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(); pg.goto(launch); pg.wait_for_selector("#arc", state="attached", timeout=10000); pg.wait_for_timeout(800)
        check("a work without time ranges shows no panel", pg.locator("#arc").is_hidden())
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
