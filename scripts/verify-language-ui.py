#!/usr/bin/env python3
"""The page in English on the person's choice, Korean by default, and the choice kept.

Real Chrome, a fresh work:
  - opened plainly: Korean (재생), html lang="ko";
  - opened with ?lang=en: English (Play, Undo, the hint of the record button), html lang="en";
  - in English, editing still works (a value set in the inspector lands in the work);
  - "한국어" from the palette switches back, and the choice is remembered on the next visit.

usage: verify-language-ui.py [checkout] [--chrome PATH]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
ACT = 'title "Lang"\nclock rate=100 duration=2 audio=48000\nosc = oscillator(freq=220)\nspk = audio_out(gain=0.5)\nosc.out -> spk.left\n'
d = Path(tempfile.mkdtemp(prefix="renat-lang-")); (d / "w.act").write_text(ACT)
subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(d / "w")], cwd=repo, check=True, stdout=subprocess.DEVNULL)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})

def serve():
    srv = subprocess.Popen(["node", "src/host/server.ts", str(d / "w"), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
    return srv, re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1400, "height": 900})
    srv, launch = serve()
    try:
        pg = ctx.new_page(); pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(800)
        check("Korean by default", pg.inner_text("#play") == "재생" and pg.get_attribute("html", "lang") == "ko", pg.inner_text("#play"))
        pg.close()
    finally:
        srv.terminate()
    srv, launch = serve()
    try:
        pg = ctx.new_page(); pg.goto(launch + "&lang=en"); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1000)
        check("English when chosen", pg.inner_text("#play") == "Play" and pg.inner_text("#undo") == "Undo" and pg.get_attribute("html", "lang") == "en", [pg.inner_text("#play"), pg.inner_text("#undo")])
        check("hints in English too", (pg.get_attribute("#record", "title") or "").startswith("Records the microphone"), pg.get_attribute("#record", "title"))
        pg.locator('#graph g.gnode[data-node="osc"] rect').click(position={"x": 60, "y": 10}); pg.wait_for_timeout(600)
        f = pg.locator("#inspector .ctl", has=pg.locator("label[title^='freq ']")).locator("input[type=number]")
        f.fill("330"); f.press("Enter"); pg.wait_for_timeout(1200)
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
        check("editing works in English", w["content"]["nodes"]["osc"]["params"].get("freq") == 330, w["content"]["nodes"]["osc"]["params"].get("freq"))
        pg.close()
        pg = ctx.new_page(); pg.goto(launch.split("?")[0]); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(800)
        check("English is remembered on the next visit", pg.inner_text("#play") == "Play", pg.inner_text("#play"))
        pg.keyboard.press("Control+k"); pg.fill(".cmdk-input", "한국어"); pg.wait_for_timeout(150); pg.keyboard.press("Enter")
        pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(800)
        check("the palette switches back to Korean", pg.inner_text("#play") == "재생", pg.inner_text("#play"))
        pg.close()
        pg = ctx.new_page(); pg.goto(launch.split("?")[0]); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(600)
        check("Korean is remembered after switching back", pg.inner_text("#play") == "재생")
    finally:
        srv.terminate()
    b.close()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
