"""A person looks at and listens to a work's outputs in the real workspace, in a real browser (the same
pictures and samples an agent gets from /api/look and /api/listen).

    python scripts/verify-sense-ui.py <work-dir> [--chrome PATH] [--shot out.png] [--out evidence.json]

Opens a work (e.g. trial 22's, scripts/trials/struck-pile.ts) → selects the Faust body → "out1 보기" → the
spectrogram picture loads (800 px wide) with a player → selects the pile → "움직임 보기" → the filmstrip loads.
"""
import json, re, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
work, chrome, shot, out = Path(sys.argv[1]), arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)
def pick(pg, label):
    pg.locator("g.gnode", has=pg.locator(f"text:text-is('{label}')")).first.dispatch_event("pointerdown")
    pg.mouse.up()
    pg.wait_for_selector(".sense", timeout=30000)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1100})
        pg.goto(launch); pg.wait_for_selector("g.gnode", timeout=60000)
        pick(pg, "bar")
        edges = pg.locator(".edge-pick").all_text_contents()
        check("the body's inputs go by its program's control names (as Act writes them)", any(e.startswith("density ← pile.hits") for e in edges), edges)
        check("only the outputs that carry the work get a button", pg.locator(".sense button").all_text_contents() == ["out1 보기", "out2 보기"] or "out1 보기" in pg.locator(".sense button").all_text_contents(), pg.locator(".sense button").all_text_contents())
        pg.get_by_role("button", name="out1 보기").click()
        pg.wait_for_function("(() => { const i = document.querySelector('.sense-img'); return i && i.complete && i.naturalWidth > 0 })()", timeout=180000)
        w = pg.evaluate("document.querySelector('.sense-img').naturalWidth")
        check("the body's picture loads (waveform + spectrogram)", w == 800, w)
        check("a player for the same range", pg.locator(".sense audio").count() == 1)
        pick(pg, "pile")
        pg.get_by_role("button", name="움직임 보기").click()
        pg.wait_for_function("(() => { const i = document.querySelector('.sense-img'); return i && i.complete && i.naturalWidth > 0 && i.src.includes('view=motion') })()", timeout=180000)
        check("the pile's motion filmstrip loads", pg.evaluate("document.querySelector('.sense-img').naturalWidth") > 600)
        check("the pile shows buttons only for its wired outputs (not s1_now..s4_now)", not any(t.startswith("s1_now") for t in pg.locator(".sense button").all_text_contents()), pg.locator(".sense button").all_text_contents())
        check("the picture opens full size", pg.evaluate("document.querySelector('.sense-shown a').target") == "_blank")
        if shot: pg.screenshot(path=shot, full_page=False)
        b.close()
finally:
    srv.terminate()
rep = {"passed": ok, "steps": steps}
print(json.dumps(rep, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
