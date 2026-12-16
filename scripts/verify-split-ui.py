#!/usr/bin/env python3
"""The boundary between the result and the structure is the person's: drag it, move it with the arrows, it is
remembered on the next visit, and a double-click puts it back.

usage: verify-split-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
d = Path(tempfile.mkdtemp(prefix="renat-split-")) / "w"
subprocess.run(["node", "scripts/act-to-work.ts", str(repo / "scripts/pieces/murmur.act"), str(d)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950}); pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1200)
        h = lambda: round(pg.locator(".structure").bounding_box()["height"])
        h0 = h(); bb = pg.locator("#split").bounding_box()
        pg.mouse.move(bb["x"] + 300, bb["y"] + 4); pg.mouse.down(); pg.mouse.move(bb["x"] + 300, bb["y"] - 200, steps=8); pg.mouse.up(); pg.wait_for_timeout(300)
        h1 = h(); check("dragging up gives the structure 200 px more", abs(h1 - h0 - 200) <= 8, [h0, h1])
        pg.focus("#split"); pg.keyboard.press("ArrowDown"); pg.wait_for_timeout(100); h2 = h()
        check("↓ gives 24 px back to the result", h1 - h2 == 24, [h1, h2])
        pg.reload(); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(800)
        check("kept on the next visit", h() == h2, [h(), h2])
        pg.dblclick("#split"); pg.wait_for_timeout(200)
        check("double-click puts it back", h() == h0, [h(), h0])
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
