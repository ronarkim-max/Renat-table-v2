#!/usr/bin/env python3
"""A node with many ports shows only the ports in use and "+N" until it is selected, opened, or a wire is brought over it.

Real Chrome. On Murmur, whose two mesh views have 25 and 37 ports, check:
  - the mesh view "pebs" shows "+N" for its hidden inputs and is shorter than its full height;
  - selecting it shows every port; selecting something else hides them again;
  - a wire dragged from wind.out over pebs opens it, and dropping on its input s1 makes the connection.

usage: verify-compact-ports-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
work = Path(tempfile.mkdtemp(prefix="renat-compact-")) / "w"
subprocess.run(["node", "scripts/act-to-work.ts", str(repo / "scripts/pieces/murmur.act"), str(work)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", "src/host/server.ts", str(work), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})

INFO = """id => { const g = document.querySelector(`#graph g.gnode[data-node="${id}"]`); if (!g) return null
  return { h: Number(g.querySelector('rect').getAttribute('height')), ins: g.querySelectorAll('circle.port.in').length,
           more: [...g.querySelectorAll('text.pmore')].map(t => t.textContent) } }"""
PORT = """([id, port]) => { const c = document.querySelector(`#graph g.gnode[data-node="${id}"] circle[data-port="${port}"], #graph g.gnode[data-node="${id}"] circle[data-out-port="${port}"]`)
  if (!c) return null; const r = c.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }"""
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1200})
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(2000)
        c0 = pg.evaluate(INFO, "pebs")
        check("pebs is compact: '+N' for hidden inputs, fewer drawn", c0 and c0["more"] and c0["ins"] < 10, c0)
        pg.locator('#graph g.gnode[data-node="pebs"] rect').click(position={"x": 60, "y": 10}); pg.wait_for_timeout(600)
        c1 = pg.evaluate(INFO, "pebs")
        check("selected: every port shown, no '+N'", c1 and not c1["more"] and c1["ins"] > c0["ins"] and c1["h"] > c0["h"], c1)
        pg.locator('#graph g.gnode[data-node="wind"] rect').click(position={"x": 60, "y": 10}); pg.wait_for_timeout(600)
        c2 = pg.evaluate(INFO, "pebs")
        check("another node selected: compact again", c2 == c0, c2)
        a = pg.evaluate(PORT, ["wind", "out"])
        body = pg.locator('#graph g.gnode[data-node="pebs"] rect').bounding_box()
        pg.mouse.move(*a); pg.mouse.down(); pg.mouse.move(body["x"] + 80, body["y"] + 12, steps=10); pg.wait_for_timeout(300)
        z = pg.evaluate(PORT, ["pebs", "s1"])
        check("a wire over pebs opens it (s1 now drawn)", z is not None, z)
        if z: pg.mouse.move(*z, steps=6)
        pg.mouse.up(); pg.wait_for_timeout(1500)
        w = json.loads(pg.evaluate("async () => JSON.stringify(await (await fetch('/api/work')).json())"))
        edges = list(w["content"]["edges"].values()) if isinstance(w["content"]["edges"], dict) else w["content"]["edges"]
        check("dropping on a port that was hidden connects it", any(e["from"]["node"] == "wind" and e["to"] == {"node": "pebs", "port": "s1"} for e in edges))
        c3 = pg.evaluate(INFO, "pebs")
        check("after the drop: compact again, with s1 now shown as in use", c3 and c3["more"] and c3["ins"] == c0["ins"] + 1, c3)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
