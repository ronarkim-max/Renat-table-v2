"""Alt + drag on a studio lane moves the work's sun (mesh_view 0.1.16): seen while dragging, one human revision on
release, both values changed; with time ranges on the sun the drag is refused and nothing changes.

    python scripts/verify-sun-drag.py <still-sky work> <ramped-sky work> [--chrome PATH] [--out e.json]
"""
import json, re, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
still, ramped, chrome, out = Path(sys.argv[1]), Path(sys.argv[2]), arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)

def run(work, expect_change):
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    base = launch.split("/?")[0]
    def get(path):
        token = json.loads((work / ".table-session.json").read_text())["token"]
        return json.load(urllib.request.urlopen(urllib.request.Request(base + path, headers={"x-renat-token": token})))
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            pg = b.new_page(viewport={"width": 1500, "height": 1100})
            errors = []; pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(launch); pg.wait_for_selector(".lane.mesh.studio", timeout=60000); time.sleep(4)
            before = get("/api/work")["head"]
            cv = pg.locator(".lane.mesh.studio canvas").first
            cv.scroll_into_view_if_needed(); time.sleep(0.5)
            box = cv.bounding_box(); x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            hit = pg.evaluate(f"(document.elementFromPoint({x}, {y}) || {{}}).tagName")
            check("the press lands on the lane's picture", hit == "CANVAS", hit)
            pg.keyboard.down("Alt"); pg.mouse.move(x, y); pg.mouse.down()
            told = pg.locator("#toast").text_content() or ""  # a refusal is said on the press (and fades)
            for i in range(1, 11): pg.mouse.move(x + i * 8, y - i * 4)
            pg.mouse.up(); pg.keyboard.up("Alt"); time.sleep(3)
            after = get("/api/work")["head"]
            if expect_change:
                check("one human revision on release", after["revision"] == before["revision"] + 1, [before["revision"], after["revision"]])
                txt = urllib.request.urlopen(urllib.request.Request(base + "/api/act", headers={"x-renat-token": json.loads((work / ".table-session.json").read_text())["token"]})).read().decode()
                m = re.search(r"sun_elevation=([-\d.]+)", txt), re.search(r"sun_azimuth=([-\d.]+)", txt)
                check("the sun moved: higher (dragged up) and turned (dragged right)", m[0] and m[1] and float(m[0].group(1)) > 35 and float(m[1].group(1)) > -40, [m[0] and m[0].group(1), m[1] and m[1].group(1)])
            else:
                check("with time ranges on the sun: refused, nothing changes", after["revision"] == before["revision"], [before["revision"], after["revision"]])
                check("the person is told why", "시간 구간" in told, told)
            check("no page errors", not errors, errors[:3])
            b.close()
    finally:
        srv.terminate()

run(still, True)
run(ramped, False)
rep = {"passed": ok, "steps": steps}
print(json.dumps(rep, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
