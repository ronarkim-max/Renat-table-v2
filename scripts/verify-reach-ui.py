#!/usr/bin/env python3
"""Reach a drawn goal, in the page (V2-IMPL-121): a person draws how loud a voice should be over time on its lane,
presses 찾기, and Table finds values (and curves) of the work that make it so; the result is drawn over the goal,
listened to, applied as one edit, and undone.

Real Chrome, a small work: a slow swing (lfo) drives a voice's level (a Faust hslider, through k1); the speakers.
The goal: from about -42 dB at the start rising to about -14 dB at the end of the voice's output.

usage: verify-reach-ui.py [checkout] [--chrome PATH] [--shot lane.png]   (checkout: this one by default)
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
shot = sys.argv[sys.argv.index("--shot") + 1] if "--shot" in sys.argv else None
ACT = '''title "Reach"
clock rate=100 duration=4 audio=48000
lfo = oscillator(freq=1.5, amp=0.3, offset=0.5) @control
voice = faust(code="import(\\"stdfaust.lib\\");\\nv = hslider(\\"level\\",0.5,0,1,0.0001) : si.smooth(0.99);\\nprocess = os.osc(220) * v * v * 0.5;")
spk = audio_out(gain=0.5)
lfo.out -> voice.k1
voice.out1 -> spk.left; voice.out1 -> spk.right
'''
d = Path(tempfile.mkdtemp(prefix="renat-reach-")); (d / "w.act").write_text(ACT)
made = subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(d / "w")], cwd=repo, capture_output=True, text=True)
if made.returncode: print(made.stdout, made.stderr); sys.exit(1)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d / "w"), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 1000})
        pg.add_init_script("(() => { window.__msgs = []; const o = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && m.type) window.__msgs.push(m.type === 'param' ? `param:${m.node}.${m.id}=${m.value}` : m.type) } catch {} ; return o.call(this, m, ...r) } })()")
        pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1500)
        lane = pg.locator('#lanes .lane[data-key="voice:out1"]')
        lane.locator(".goal-toggle").click(); pg.wait_for_timeout(300)
        check("the lane offers a goal, as level for a sound", lane.locator(".goal-bar select").first.input_value() == "level")
        cb = lane.locator("canvas").bounding_box()
        # level range on the lane: -60 dB (bottom) to 0 dB (top); draw from -42 dB to -14 dB, left to right
        y = lambda db: cb["y"] + cb["height"] * (0 - db) / 60
        pg.mouse.move(cb["x"] + 8, y(-42)); pg.mouse.down()
        for i in range(1, 41): pg.mouse.move(cb["x"] + 8 + (cb["width"] - 16) * i / 40, y(-42 + 28 * i / 40))
        pg.mouse.up(); pg.wait_for_timeout(300)
        info = lane.locator(".goal-info").inner_text()
        check("the drawn goal is taken", "점" in info, info)
        lane.locator(".goal-go").click()
        pg.wait_for_function("() => !!document.querySelector('#lanes .lane[data-key=\"voice:out1\"] .goal-acts button')", timeout=120000)
        info = lane.locator(".goal-info").inner_text()
        m = re.search(r"차이 ([\d.]+) → ([\d.]+)", info)
        base, best = (float(m.group(1)), float(m.group(2))) if m else (None, None)
        check("Table reaches the goal much closer than the work was (level, dB RMS over the goal)", m and best < base * 0.35 and best < 4, info)
        # is the miss the search's or the work's? a self-check on a goal the work can reach (V2-IMPL-140)
        lane.locator(".goal-check").click()
        pg.wait_for_selector('#lanes .lane[data-key="voice:out1"] .goal-selfcheck', timeout=180000)
        sc = lane.locator(".goal-selfcheck").inner_text()
        m3 = re.search(r"차이 ([\d.]+) → ([\d.]+)", sc)
        check("the self-check runs on a goal the work can reach, and says whose the miss is", m3 and float(m3.group(2)) < float(m3.group(1)) and ("탐색은 충분" in sc or "탐색이 부족" in sc), sc)
        # the goal as a control (V2-IMPL-125): 0% = the work as it was, 50% between, 100% = found
        def amount(v):
            lane.locator(".goal-amount input").evaluate("(e, v) => { e.value = String(v); e.dispatchEvent(new Event('input')) }", v)
            pg.wait_for_timeout(900)
            m2 = re.search(r"→ ([\d.]+)", lane.locator(".goal-info").inner_text()); return float(m2.group(1))
        d0, d50, d100 = amount(0), amount(50), amount(100)
        check("one slider takes all found values from the work (0%) to the found (100%)", abs(d0 - base) < 0.05 and abs(d100 - best) < 0.05 and best < d50 < base, {"0%": d0, "50%": d50, "100%": d100})
        sid = pg.evaluate("async () => (await (await fetch('/api/sweeps')).json()).filter(s => s.kind === 'reach').pop().id")
        plan = pg.evaluate("async id => { const r = await fetch(`/api/reach/${id}/morph-plan?t=0.5`); return r.status === 200 && !!(await r.json()).nodes }", sid)
        check("part of the way can be listened to (a realtime plan)", plan)
        amount(60)
        if shot: lane.screenshot(path=shot)
        rev0 = pg.evaluate("async () => (await (await fetch('/api/work')).json()).head.revision")
        lane.locator(".goal-acts button.primary").click(); pg.wait_for_timeout(1500)
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
        check("applying (at 60%) makes one edit, by the person", w["head"]["revision"] == rev0 + 1 and w["history"]["undo"][-1].get("origin") == "human" and "60%" in w["history"]["undo"][-1].get("label", ""), w["history"]["undo"][-1])
        pg.click("#undo"); pg.wait_for_timeout(1200)
        check("one undo takes it back", pg.evaluate("async () => (await (await fetch('/api/work')).json()).head.revision") == rev0 + 2)
        # heard while dragging (constant values: 값만): the found live values move on the audio thread at once
        lane = pg.locator('#lanes .lane[data-key="voice:out1"]')
        if not lane.locator(".goal-bar").count(): lane.locator(".goal-toggle").click(); pg.wait_for_timeout(300)
        lane.locator(".goal-segs").select_option("0")
        cb = lane.locator("canvas").bounding_box()
        pg.mouse.move(cb["x"] + 8, y(-30)); pg.mouse.down()
        for i in range(1, 21): pg.mouse.move(cb["x"] + 8 + (cb["width"] - 16) * i / 20, y(-30))
        pg.mouse.up(); lane.locator(".goal-go").click()
        pg.wait_for_function("() => !!document.querySelector('#lanes .lane[data-key=\"voice:out1\"] .goal-acts button')", timeout=120000)
        pg.click("#sound"); pg.wait_for_function("window.__msgs.includes('plan')", timeout=15000)
        lane.locator(".goal-acts button", has_text="듣기").click(); pg.wait_for_timeout(2000)
        hearing = pg.locator("#version-off").inner_text()
        pg.evaluate("window.__msgs = []")
        lane.locator(".goal-amount input").evaluate("e => { for (const v of [70, 75, 80]) { e.value = String(v); e.dispatchEvent(new Event('input')) } }")
        sent = pg.evaluate("window.__msgs.filter(m => m.startsWith('param:lfo.'))")
        check("dragging while hearing moves the found values on the audio thread at once (3 positions)", len(sent) >= 3, {"hearing": hearing, "sent": sent[:6], "ops": pg.evaluate("async () => (await (await fetch('/api/sweeps')).json()).filter(s => s.kind === 'reach').pop().candidates[1].ops")})
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
