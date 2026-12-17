#!/usr/bin/env python3
"""The start page: a person opens RENAT, sees the seven examples, opens one, comes back, makes a new work and starts it.

Real Chrome, a fresh works folder:
  - the start page makes the seven examples (예제) on first run and shows them as cards (title, kind, a line about it);
  - a card opens its work in the workspace (its title in the header, its nodes in the graph), with a way back;
  - back on the start page the work is marked open; a new work by name opens empty, with the starters;
  - "소리가 형태를 움직이게" makes five connected nodes in one undo step, which every one of the examples also
    renders without a failed node (checked on the host, not only by looking);
  - the new work is listed under 내 작품, before the examples; closing the start page stops the hosts it started.

usage: verify-home-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
root = Path(tempfile.mkdtemp(prefix="renat-home-")) / "RENAT Works"
srv = subprocess.Popen(["node", "src/host/home.ts", str(root), "--port", "0"], cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
line = ""
t0 = time.time()
while "open http" not in line and time.time() - t0 < 120: line = srv.stdout.readline()
launch = re.search(r"(http://\S+/\?k=[\w-]+)", line).group(1)
first_s = round(time.time() - t0, 1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
EXAMPLES = ["Pulse Lattice", "Lumen Drift", "Struck Pile", "Murmur", "Listening Glass", "Shown Material", "Shaped by Goals"]
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1440, "height": 900})
        pg.goto(launch); pg.wait_for_selector(".card", timeout=20000)
        # the slow seventh is made after the page is up: a quiet card first, then the real one
        making = pg.locator(".card.making").count()
        pg.wait_for_function("() => document.querySelectorAll('.card.making').length === 0", timeout=240000)
        titles = pg.eval_on_selector_all(".card .title", "e => e.map(x => x.textContent)")
        check("the start page is up fast and shows the seven examples (the slow one as 'being made' until ready)", titles == EXAMPLES and first_s < 30 and making == 1, {"titles": titles, "first_run_s": first_s, "making_at_first": making})
        check("each card says what it is and what it is made of", all(pg.eval_on_selector_all(".card", "e => e.map(c => c.querySelector('.kind').textContent && c.querySelector('.about').textContent.length > 20)")))
        # every example renders on its host with no failed node
        fails = {}
        for t in EXAMPLES:
            pg.goto(launch.split("/?")[0] + "/"); pg.wait_for_selector(".card", timeout=20000)
            pg.locator(".card", has_text=t).click()
            pg.wait_for_selector("#graph g.gnode", timeout=90000)
            st = pg.evaluate("async () => { const r = await (await fetch('/api/render')).json(); return Object.entries(r.nodes).filter(([, v]) => v.status !== 'ok' && v.status !== 'cached').map(([k, v]) => k + ': ' + (v.error || v.status)) }")
            if st: fails[t] = st
            if t == "Murmur":
                check("a card opens its work: its title in the header, its nodes in the graph, a way back", pg.inner_text("#work-title") == "Murmur" and pg.is_visible("#home") and pg.locator("#graph g.gnode").count() == 7, pg.inner_text("#work-title"))
        pg.goto(launch.split("/?")[0] + "/"); pg.wait_for_selector(".card", timeout=20000)
        pg.locator(".card", has_text="Shaped by Goals").click(); pg.wait_for_selector("#graph g.gnode", timeout=90000); pg.wait_for_timeout(2500)
        check("the seventh opens with its three reached goals on the intention pad", pg.locator("#blend .blend-row").count() == 3 and pg.locator("#blend .blend-pad").is_visible(), pg.locator("#blend .blend-row").all_inner_texts())
        check("every example renders with no failed node", not fails, fails)
        pg.click("#home"); pg.wait_for_selector(".card", timeout=20000)
        check("back on the start page, the open works are marked", pg.locator(".card .on").count() == len(EXAMPLES), pg.locator(".card .on").count())
        pg.fill("#name", "밤의 소리"); pg.keyboard.press("Enter"); pg.wait_for_selector("[data-starter]", timeout=60000)
        check("a new work by name opens empty, with the starters", pg.inner_text("#work-title") == "밤의 소리" and pg.locator("[data-starter]").count() == 5)
        pg.click("[data-starter=both]"); pg.wait_for_selector("#graph g.gnode", timeout=30000); pg.wait_for_timeout(1500)
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
        st = pg.evaluate("async () => { const r = await (await fetch('/api/render')).json(); return Object.values(r.nodes).filter(v => v.status !== 'ok' && v.status !== 'cached').length }")
        check("a starter makes connected nodes in one undo step, all rendering", len(w["content"]["nodes"]) == 5 and len(w["content"]["edges"]) >= 5 and len(w["history"]["undo"]) == 1 and st == 0, {"nodes": len(w["content"]["nodes"]), "edges": len(w["content"]["edges"]), "undo": len(w["history"]["undo"]), "failed": st})
        pg.click("#undo"); pg.wait_for_timeout(1500)
        check("one undo takes it back to the starters", pg.locator("[data-starter]").count() == 5)
        pg.click("#home"); pg.wait_for_selector(".row", timeout=20000)
        order = pg.evaluate("[...document.querySelectorAll('section')].filter(s => !s.hidden).map(s => s.id)")
        check("the new work is listed under 내 작품, before the examples", pg.inner_text(".row .title") == "밤의 소리" and order[:2] == ["mine-sec", "ex-sec"], order)
        b.close()
finally:
    srv.terminate(); srv.wait(10); time.sleep(1.5)
left = subprocess.run(["pgrep", "-f", f"src/host/server.ts {root}"], capture_output=True, text=True).stdout.split()
check("closing the start page stops the hosts it started", not left, left)
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
