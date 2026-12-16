#!/usr/bin/env python3
"""Selecting a node lights its chain: what it depends on and what depends on it; the rest of the graph steps back,
and the node's own lanes on the stage are marked (the same selection in both places).

Real Chrome, Pulse Lattice: selecting `echo` (hat → echo → mx → spk) lights hat, mx, spk and their wires, dims kick,
bass and sweep, and marks echo's lane; selecting nothing undoes it all.

usage: verify-chain-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
d = Path(tempfile.mkdtemp(prefix="renat-chain-")) / "w"
subprocess.run(["node", "scripts/act-to-work.ts", str(repo / "scripts/pieces/pulse-lattice.act"), str(d)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
STATE = """() => ({ chained: document.getElementById('graph').classList.contains('chained'),
  lit: [...document.querySelectorAll('#graph g.gnode.chain')].map(g => g.dataset.node).sort(),
  wires: document.querySelectorAll('#graph path.gedge.chain:not(.hit)').length,
  dim: [...document.querySelectorAll('#graph g.gnode')].filter(g => getComputedStyle(g).opacity < 0.9).map(g => g.dataset.node).sort(),
  lanes: [...document.querySelectorAll('#lanes .lane.sel')].map(l => l.dataset.key) })"""
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950}); pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1500)
        pg.locator('#graph g.gnode[data-node="echo"] rect').first.click(position={"x": 40, "y": 12}); pg.wait_for_timeout(600)
        s = pg.evaluate(STATE)
        check("selecting echo lights what it depends on and what depends on it", s["chained"] and s["lit"] == ["hat", "mx", "spk"] and s["wires"] == 4, s)   # hat→echo, echo→mx, mx→spk.left, mx→spk.right
        check("the rest of the graph steps back", s["dim"] == ["bass", "kick", "sweep"], s["dim"])
        check("echo's lane on the stage is marked", s["lanes"] == ["echo:out"], s["lanes"])
        gb = pg.locator(".graph-scroll").bounding_box()   # an empty place in the graph, bottom right
        pg.mouse.click(gb["x"] + gb["width"] - 20, gb["y"] + gb["height"] - 20); pg.wait_for_timeout(500)
        s = pg.evaluate(STATE)
        check("selecting nothing undoes it", not s["chained"] and not s["lit"] and not s["dim"] and not s["lanes"], s)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
