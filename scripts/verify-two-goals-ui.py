#!/usr/bin/env python3
"""Goals on two lanes met by one search (V2-IMPL-128), in the page.

Real Chrome. The work: "synth" (a saw with a wobble) and "hum" (a gliding voice). A person draws a rising pitch on
the synth's lane (40 → 52 semitones above A0) and a fade-in on the hum's lane (-40 → -12 dB), then presses 찾기 on
the synth's lane. One search meets both: each lane shows its own goal, what the work gave and what was reached, and
its own distance; the hum's lane says it was found together and points to the synth's lane to listen and apply.

usage: verify-two-goals-ui.py [checkout] [--chrome PATH] [--shot page.png]
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
shot = sys.argv[sys.argv.index("--shot") + 1] if "--shot" in sys.argv else None
ACT = '''title "Two goals"
clock rate=100 duration=4 audio=16000
glide = oscillator(freq=0.25, amp=120, offset=0) @audio
hum = oscillator(freq=330, amp=0.3) @audio
glide.out -> hum.freq_mod
wob = oscillator(freq=3, amp=10, offset=0) @audio
synth = oscillator(freq=200, amp=0.3, shape="saw") @audio
wob.out -> synth.freq_mod
'''
d = Path(tempfile.mkdtemp(prefix="renat-two-")); (d / "w.act").write_text(ACT)
made = subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(d / "w")], cwd=repo, capture_output=True, text=True)
if made.returncode: print(made.stdout, made.stderr); sys.exit(1)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d / "w"), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
def draw(pg, lane, lo, hi, a, b):
    cb = lane.locator("canvas").bounding_box()
    y = lambda v: cb["y"] + cb["height"] * (hi - v) / (hi - lo)
    pg.mouse.move(cb["x"] + 8, y(a)); pg.mouse.down()
    for i in range(1, 31): pg.mouse.move(cb["x"] + 8 + (cb["width"] - 16) * i / 30, y(a + (b - a) * i / 30))
    pg.mouse.up(); pg.wait_for_timeout(200)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1100}); pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1500)
        synth, hum = pg.locator('#lanes .lane[data-key="synth:out"]'), pg.locator('#lanes .lane[data-key="hum:out"]')
        synth.locator(".goal-toggle").click(); pg.wait_for_timeout(200)
        synth.locator(".goal-bar select").first.select_option("pitch"); synth.locator(".goal-segs").select_option("2")
        draw(pg, synth, 12, 96, 40, 52)
        hum.locator(".goal-toggle").click(); pg.wait_for_timeout(200)
        draw(pg, hum, -60, 0, -40, -12)
        check("two lanes hold goals at once", pg.locator("#lanes .lane.goal").count() == 2)
        synth.locator(".goal-go").click()
        pg.wait_for_function("() => !!document.querySelector('#lanes .lane[data-key=\"synth:out\"] .goal-acts button')", timeout=180000)
        pg.wait_for_timeout(300)
        si, hi_ = synth.locator(".goal-info").inner_text(), hum.locator(".goal-info").inner_text()
        ms, mh = re.search(r"차이 ([\d.]+) → ([\d.]+)", si), re.search(r"차이 ([\d.]+) → ([\d.]+)", hi_)
        check("the synth's pitch comes closer to its goal", ms and float(ms.group(2)) < float(ms.group(1)) * 0.6, si)
        check("the hum's level comes closer to its goal, found by the same search", mh and "함께 찾음" in hi_ and float(mh.group(2)) < float(mh.group(1)) * 0.6, hi_)
        sw = pg.evaluate("async () => (await (await fetch('/api/sweeps')).json()).filter(s => s.kind === 'reach').pop().reach")
        check("one search, two goals recorded", len(sw.get("also", [])) == 1 and sw["also"][0]["output"]["node"] == "hum", {"evals": sw["evals"], "also": [(a["feature"], round(a["base_distance"], 2), round(a["distance"], 2)) for a in sw.get("also", [])]})
        if shot: pg.locator("#lanes").screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
