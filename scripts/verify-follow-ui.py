#!/usr/bin/env python3
"""Follow another lane (V2-IMPL-127), in the page: a synth's pitch is made to follow a hummed take's pitch contour.

Real Chrome. The work: "hum", a voice gliding 330 ± 120 Hz (standing in for a sung take), and "synth", a saw at
200 Hz with a wobble. On the synth's lane: 목표 → 음높이 → "hum out 따라가기" → 네 구간 → 찾기. Table measures the
hum's pitch at 48 times as the goal and searches the synth's values and ramps; the goal (from the hum) is drawn
dashed on the synth's lane, and the distance falls.

usage: verify-follow-ui.py [checkout] [--chrome PATH] [--shot lane.png]
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
shot = sys.argv[sys.argv.index("--shot") + 1] if "--shot" in sys.argv else None
ACT = '''title "Follow"
clock rate=100 duration=4 audio=16000
glide = oscillator(freq=0.25, amp=120, offset=0) @audio
hum = oscillator(freq=330, amp=0.3) @audio
glide.out -> hum.freq_mod
wob = oscillator(freq=3, amp=10, offset=0) @audio
synth = oscillator(freq=200, amp=0.3, shape="saw") @audio
wob.out -> synth.freq_mod
'''
d = Path(tempfile.mkdtemp(prefix="renat-follow-")); (d / "w.act").write_text(ACT)
made = subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(d / "w")], cwd=repo, capture_output=True, text=True)
if made.returncode: print(made.stdout, made.stderr); sys.exit(1)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d / "w"), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1000}); pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1500)
        lane = pg.locator('#lanes .lane[data-key="synth:out"]')
        lane.locator(".goal-toggle").click(); pg.wait_for_timeout(300)
        lane.locator(".goal-bar select").first.select_option("pitch")
        opts = lane.locator(".goal-follow option").all_inner_texts()
        check("the other sound lanes are offered as goals", any("hum" in o for o in opts), opts)
        lane.locator(".goal-follow").select_option(label=next(o for o in opts if o.startswith("hum")))
        lane.locator(".goal-segs").select_option("4")
        lane.locator(".goal-go").click()
        pg.wait_for_function("() => !!document.querySelector('#lanes .lane[data-key=\"synth:out\"] .goal-acts button')", timeout=180000)
        info = lane.locator(".goal-info").inner_text()
        m = re.search(r"차이 ([\d.]+) → ([\d.]+)", info)
        base, best = (float(m.group(1)), float(m.group(2))) if m else (None, None)
        check("the synth now follows the hum's pitch much more closely (semitones RMS)", m and best < base * 0.3 and best < 2.5, info)
        n = pg.evaluate("() => (document.querySelector('#lanes .lane[data-key=\"synth:out\"]').__goal?.pts ?? []).length")
        check("the goal taken from the hum is drawn on the synth's lane", n >= 24, n)
        if shot: lane.screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
