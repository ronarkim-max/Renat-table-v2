"""The studio view of a mesh lane (Three.js, src/ui/studio.ts) in a real browser: it draws, by which backend,
and the work does not change. Saves the plain and studio pictures of the same lane.

    python scripts/verify-studio-ui.py <work-dir> [--chrome PATH] [--plain p.png] [--studio s.png] [--out e.json]
"""
import json, re, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
work, chrome = Path(sys.argv[1]), arg("--chrome", "/usr/bin/google-chrome")
plain_png, studio_png, out = arg("--plain", "studio-plain.png"), arg("--studio", "studio-on.png"), arg("--out")
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def head():
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + "/api/work", headers={"x-renat-token": token})))["head"]["hash"]
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        pg = b.new_page(viewport={"width": 1500, "height": 1100})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector(".lane.mesh", timeout=60000)
        before = head()
        # the work's own view (a mesh_view whose render is studio) comes up in studio by itself; else toggle by hand
        work_studio = "--work-studio" in sys.argv
        lane = pg.locator(".lane.mesh", has=pg.locator(".studio-toggle", has_text="작품")).first if work_studio else pg.locator(".lane.mesh").first
        time.sleep(2)
        if work_studio:
            pg.wait_for_selector(".lane.mesh .studio-toggle:has-text('작품')", timeout=60000)
            check("the work's studio view opens in studio by itself", "studio" in (lane.get_attribute("class") or ""))
        else:
            lane.screenshot(path=plain_png); lane.locator(".studio-toggle").click()
        pg.wait_for_function("[...document.querySelectorAll('.lane.mesh.studio .v')].some(v => v.textContent.includes('스튜디오(Web'))", timeout=120000)
        time.sleep(6)
        lane.screenshot(path=studio_png)
        v = lane.locator(".v").text_content()
        check("the studio view draws (backend named)", re.search(r"스튜디오\((WebGPU|WebGL2)\)", v) is not None, v)
        # the picture has a form on it: many distinct tones (shading), not one flat colour (read from the screenshot:
        # a WebGL canvas does not keep its pixels for drawImage)
        from PIL import Image
        im = Image.open(studio_png).convert("RGB").resize((96, 48))
        tones = len({(r >> 3, g >> 3, b_ >> 3) for r, g, b_ in im.getdata()})
        check("the form is shaded (many tones)", tones > 40, tones)
        if "--grains" in sys.argv:
            path = pg.evaluate("[...document.querySelectorAll('.lane.mesh')].map(c => c.__studioPath).find(Boolean) || ''")
            if "움직임·모양 식은 WebGPU에서" in v:  # no WebGPU here: there is no motion to draw grains from (checked on the PC)
                steps.append({"step": "grains: not checked here (no WebGPU, so no motion)", "passed": None, "detail": path})
            else:
                check("the moving points are drawn as grains (from the motion state)", "grains" in path, path)
        check("no page errors", not errors, errors[:3])
        check("the work did not change (a view setting)", head() == before)
        lane.locator(".studio-toggle").click(); time.sleep(1)
        check("switched by hand for this view: the plain view", "studio" not in (lane.get_attribute("class") or ""))
        if work_studio: lane.screenshot(path=plain_png)
        b.close()
finally:
    srv.terminate()
rep = {"passed": ok, "steps": steps}
print(json.dumps(rep, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
