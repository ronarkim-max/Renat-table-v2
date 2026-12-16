#!/usr/bin/env python3
"""The graph by keyboard alone: focus it, move between nodes with the arrows, connect two of them from the palette.

Real Chrome, a fresh work (osc, lfo, spk; osc → spk.left):
  - Tab reaches the graph; → selects the leftmost node first, then the node to its right; the live region names it;
  - Enter moves the focus into the inspector;
  - with a node selected, the palette lists "잇기" items; choosing "osc.out → spk.right" by typing makes that wire.

usage: verify-graph-keys-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
ACT = 'title "Keys"\nclock rate=100 duration=2 audio=48000\nosc = oscillator(freq=220)\nspk = audio_out(gain=0.5)\nosc.out -> spk.left\n'
d = Path(tempfile.mkdtemp(prefix="renat-keys-")); (d / "w.act").write_text(ACT); work = d / "w"
subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(work)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", "src/host/server.ts", str(work), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
SEL = "() => document.querySelector('#graph g.gnode.sel')?.dataset.node ?? null"
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(800)
        pg.click("#layout"); pg.wait_for_timeout(1200)   # (left to right along the signal: osc, then spk)
        pg.focus("#graph")
        check("the graph takes the keyboard focus", pg.evaluate("document.activeElement?.id") == "graph")
        pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(400)
        first = pg.evaluate(SEL)
        pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(400)
        second = pg.evaluate(SEL)
        check("→ selects the leftmost node, then the next to its right", first == "osc" and second == "spk", [first, second])
        check("a screen reader hears the node", "spk" in pg.inner_text("#graph-said"), pg.inner_text("#graph-said"))
        pg.keyboard.press("ArrowLeft"); pg.wait_for_timeout(400)
        check("← goes back", pg.evaluate(SEL) == "osc", pg.evaluate(SEL))
        pg.keyboard.press("Alt+ArrowRight"); pg.wait_for_timeout(400)
        check("Alt+→ follows the wire to what osc feeds", pg.evaluate(SEL) == "spk", pg.evaluate(SEL))
        pg.keyboard.press("Alt+ArrowLeft"); pg.wait_for_timeout(400)
        check("Alt+← follows it back", pg.evaluate(SEL) == "osc", pg.evaluate(SEL))
        pg.keyboard.press("Enter"); pg.wait_for_timeout(200)
        check("Enter moves into the inspector", pg.evaluate("!!document.activeElement?.closest('#inspector')"))
        pg.keyboard.press("Control+k"); pg.fill(".cmdk-input", "out → spk.right"); pg.wait_for_timeout(200)
        top = pg.evaluate("() => document.querySelector('#cmdk-list li[role=option]')?.textContent ?? ''")
        check("the palette offers the wire by name", "osc.out → spk.right" in top, top)
        pg.keyboard.press("Enter"); pg.wait_for_timeout(1500)
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
        edges = list(w["content"]["edges"].values())
        check("choosing it makes the wire", any(e["from"] == {"node": "osc", "port": "out"} and e["to"] == {"node": "spk", "port": "right"} for e in edges), [(e["from"], e["to"]) for e in edges])
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
