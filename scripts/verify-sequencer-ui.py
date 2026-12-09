"""Mixer and step sequencer in the real workspace (real Chrome, no AI).

    python scripts/verify-sequencer-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

A throwaway work (scripts/trials/make-mixer-work.ts) → the mixer shows its eight inputs by name and the
wires land on in1/in4/in8 → the sequencer names its two outputs → select it, type a new line of values
in the inspector, Enter → read back through the host API → Ctrl+Z restores the old line.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-seq-ui-")) / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/make-mixer-work.ts"), str(work)], check=True)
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
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector('#graph circle.port.in[data-node="seq"]', timeout=10000); pg.wait_for_timeout(700)
        nodes = pg.locator("#graph g.gnode")
        label = lambda i: nodes.nth(i).locator("text").first.text_content()
        mix = next(i for i in range(nodes.count()) if label(i) == "m"); seq = next(i for i in range(nodes.count()) if label(i) == "seq")
        names = nodes.nth(mix).locator("text.pname").all_text_contents()
        check("mixer names its eight inputs", names == [f"in{k}" for k in range(1, 9)], names)
        ins = pg.locator('#graph circle.port.in[data-node="m"]'); ys = [ins.nth(i).bounding_box()["y"] for i in range(ins.count())]
        check("inputs do not overlap", min(ys[i + 1] - ys[i] for i in range(7)) >= 10, round(min(ys[i + 1] - ys[i] for i in range(7)), 1))
        edges = sorted(e["to"]["port"] for e in api()["content"]["edges"].values())
        check("wires on in1, in4, in8", edges == ["in1", "in4", "in8"] and pg.locator("#graph path.gedge:not(.hit)").count() == 3, edges)
        check("sequencer names value and gate", nodes.nth(seq).locator("text.pname").all_text_contents() == ["value", "gate"])
        box = nodes.nth(seq).locator("rect").bounding_box(); pg.mouse.click(box["x"] + 60, box["y"] + 30); pg.wait_for_timeout(600)
        f = pg.locator("input[type=text].wide").first
        check("the line of values has a wide field", f.bounding_box()["width"] >= 150, round(f.bounding_box()["width"]))
        f.fill("55 82.41 - 61.74 49"); f.press("Enter"); pg.wait_for_timeout(900)
        w = api(); check("typed line saved as a revision", w["content"]["nodes"]["seq"]["params"]["values"] == "55 82.41 - 61.74 49" and w["head"]["revision"] == 2, w["head"]["revision"])
        pg.keyboard.press("Control+z"); pg.wait_for_timeout(900)
        check("Ctrl+Z restores the old line", api()["content"]["nodes"]["seq"]["params"]["values"] == "55 - 73")
        if shot: pg.screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
