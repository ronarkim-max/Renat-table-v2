#!/usr/bin/env python3
"""The intention pad (V2-IMPL-129), in the page: two reach results kept and blended by dragging on a pad.

Real Chrome. The work: a saw synth with a wobble. On its lane the person draws a rising pitch (A: 36 → 54 semitones),
finds it and keeps it on the pad; then a falling one (B: 54 → 36), finds it and keeps it. The pad appears. Dragging to
the A corner brings the synth close to A and far from B, the B corner the other way round; the middle lies between.
Applying makes one human edit; one undo takes it back.

usage: verify-intent-pad-ui.py [checkout] [--chrome PATH] [--shot page.png]
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
shot = sys.argv[sys.argv.index("--shot") + 1] if "--shot" in sys.argv else None
ACT = '''title "Pad"
clock rate=100 duration=4 audio=16000
wob = oscillator(freq=3, amp=10, offset=0) @audio
synth = oscillator(freq=200, amp=0.3, shape="saw") @audio
wob.out -> synth.freq_mod
'''
d = Path(tempfile.mkdtemp(prefix="renat-pad-")); (d / "w.act").write_text(ACT)
made = subprocess.run(["node", "scripts/act-to-work.ts", str(d / "w.act"), str(d / "w")], cwd=repo, capture_output=True, text=True)
if made.returncode: print(made.stdout, made.stderr); sys.exit(1)
srv = subprocess.Popen(["node", "src/host/server.ts", str(d / "w"), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
url = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
checks = []
def check(name, ok, detail=None): checks.append({"name": name, "ok": bool(ok), **({"detail": detail} if detail is not None else {})})
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 1100}); pg.goto(url); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(1500)
        lane = pg.locator('#lanes .lane[data-key="synth:out"]')
        lane.locator(".goal-toggle").click(); pg.wait_for_timeout(200)
        lane.locator(".goal-bar select").first.select_option("pitch"); lane.locator(".goal-segs").select_option("1")
        def reach(a, z):
            lane.locator(".goal-bar button", has_text="지우기").click()
            cb = lane.locator("canvas").bounding_box(); y = lambda v: cb["y"] + cb["height"] * (96 - v) / 84
            pg.mouse.move(cb["x"] + 8, y(a)); pg.mouse.down()
            for i in range(1, 31): pg.mouse.move(cb["x"] + 8 + (cb["width"] - 16) * i / 30, y(a + (z - a) * i / 30))
            pg.mouse.up(); lane.locator(".goal-go").click()
            pg.wait_for_function("() => !!document.querySelector('#lanes .lane[data-key=\"synth:out\"] .goal-keep')", timeout=180000)
            lane.locator(".goal-keep").click(); pg.wait_for_timeout(300)
        reach(36, 54); reach(54, 36)
        check("two kept results make a pad", pg.locator("#blend").is_visible() and pg.locator("#blend .blend-pad").is_visible() and pg.locator("#blend .blend-row").count() == 2)
        pad = pg.locator("#blend .blend-pad").bounding_box()
        def at(fx, fy):
            pg.mouse.move(pad["x"] + pad["width"] * fx, pad["y"] + pad["height"] * (1 - fy)); pg.mouse.down(); pg.mouse.up(); pg.wait_for_timeout(1500)
            ts = pg.locator("#blend .blend-row span.quiet").all_inner_texts()
            return [float(re.search(r"차이 ([\d.]+)", t).group(1)) if "차이" in t else -1 for t in ts]
        a_corner, b_corner, mid = at(0.8, 0.22), at(0.22, 0.8), at(0.5, 0.5)
        check("near A on the pad: close to A, far from B", a_corner[0] < a_corner[1] / 3, a_corner)
        check("near B on the pad: close to B, far from A", b_corner[1] < b_corner[0] / 3, b_corner)
        check("between: between", mid[0] < b_corner[0] and mid[1] < a_corner[1], mid)
        # played by a hand: with 손으로 on, a seen hand moves the ring (fed as the camera's tracker would)
        pg.locator("#blend .blend-hand").click()
        def hand(x, y):
            pg.evaluate("h => window.__renatPadHand(h)", {"r.present": 1, "r.x": x, "r.y": y}); pg.wait_for_timeout(1500)
            return [float(re.search(r"차이 ([\d.]+)", t).group(1)) for t in pg.locator("#blend .blend-row span.quiet").all_inner_texts()]
        by_a, by_b = hand(0.8, 0.78), hand(0.22, 0.2)
        check("a hand moves the ring: toward A, then toward B", by_a[0] < by_a[1] / 3 and by_b[1] < by_b[0] / 3, {"hand at A": by_a, "hand at B": by_b})
        pg.locator("#blend .blend-hand").click()
        at(0.5, 0.5)
        # arranging the pad: dragging B's point next to the ring makes the blend lean to B
        bx, by = pad["x"] + pad["width"] * 0.15, pad["y"] + pad["height"] * (1 - 0.85)
        pg.mouse.move(bx, by); pg.mouse.down(); pg.mouse.move(pad["x"] + pad["width"] * 0.56, pad["y"] + pad["height"] * 0.44, steps=6); pg.mouse.up(); pg.wait_for_timeout(1500)
        moved = [float(re.search(r"차이 ([\d.]+)", t).group(1)) for t in pg.locator("#blend .blend-row span.quiet").all_inner_texts()]
        check("moving B's point next to the ring leans the blend to B", moved[1] < mid[1] and moved[0] > mid[0], {"mid": mid, "after": moved})
        # hearing the blend, the lanes show it too; back to the work, they show the work again
        lane_px = lambda: pg.evaluate("() => { const c = document.querySelector('#lanes .lane[data-key=\"synth:out\"] canvas'); return c.toDataURL().length + ':' + c.toDataURL().slice(-64) }")
        before = lane_px()
        pg.click("#sound"); pg.wait_for_timeout(1500)
        pg.locator("#blend .blend-hear").click(); pg.wait_for_timeout(3000)
        during, info = lane_px(), pg.inner_text("#render-info")
        check("while the blend is heard, the lanes show the blend (marked)", during != before and pg.evaluate("document.body.classList.contains('previewing')") and "의도 패드" in info, info)
        pg.click("#version-off"); pg.wait_for_timeout(3000)
        info2 = pg.inner_text("#render-info")
        check("back to the work, the lanes show the work again", not pg.evaluate("document.body.classList.contains('previewing')") and "의도 패드" not in info2, info2)
        # an agent proposes a third intention onto the same pad (its own reach, its token); the page shows it at once
        import urllib.request
        token = json.loads((d / "w" / ".table-session.json").read_text())["token"]
        def agent(path, body):
            rq = urllib.request.Request(url.split("/?")[0] + path, data=json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"}, method="POST")
            return json.load(urllib.request.urlopen(rq, timeout=300))
        ar = agent("/api/reach", {"output": {"node": "synth"}, "feature": "pitch", "goal": [[0.2, 45], [3.8, 45]], "over_time": 0, "origin": "ai:renat-ai"})
        added = agent("/api/pad", {"add": {"id": ar["sweep"]["id"], "label": "steady pitch"}, "origin": "ai:renat-ai"})
        pg.wait_for_timeout(2000)
        rows = pg.locator("#blend .blend-row").all_inner_texts()
        check("an agent's proposal lands on the person's pad, marked as the AI's", len(rows) == 3 and "AI 제안" in rows[2], {"rows": rows, "pad": [(e["label"], e["by"]) for e in added.get("pad", [])]})
        if shot: pg.locator("#blend").screenshot(path=shot)
        # the person takes the AI's proposal off the pad (one row), the rest stays
        pg.locator("#blend .blend-row", has_text="AI 제안").locator(".blend-remove").click(); pg.wait_for_timeout(1500)
        left = pg.locator("#blend .blend-row").all_inner_texts()
        check("the person can take one proposal off the pad", len(left) == 2 and not any("AI 제안" in t for t in left), left)
        # a performance kept as automation: while the sound plays, the ring goes A → B; it ends when the playhead comes
        # round (one pass) or on stop, and is kept over time
        r0 = pg.evaluate("async () => (await (await fetch('/api/work')).json()).head.revision")
        pg.evaluate("() => window.__renatPadRec.start()")
        at(0.8, 0.22); pg.wait_for_timeout(800); at(0.22, 0.8); pg.wait_for_timeout(800)
        n_pts = pg.evaluate("() => window.__renatPadRec.path()")
        pg.evaluate("() => window.__renatPadRec.stop()"); pg.wait_for_timeout(2500)
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
        regs = w["content"]["nodes"]["synth"].get("regions", {}) if isinstance(w["content"]["nodes"]["synth"].get("regions"), dict) else {}
        last = w["history"]["undo"][-1]
        check("a performance on the pad becomes the work's curves over time, as one human edit", w["head"]["revision"] == r0 + 1 and last.get("origin") == "human" and "연주" in last.get("label", "") and len(regs.get("freq", [])) >= 5, {"points while recording": n_pts, "label": last.get("label"), "regions": {k: len(v) for k, v in regs.items()}})
        pg.click("#undo"); pg.wait_for_timeout(1200)
        rev0 = pg.evaluate("async () => (await (await fetch('/api/work')).json()).head.revision")
        pg.locator("#blend .blend-apply").click(); pg.wait_for_timeout(1500)
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
        check("applying the blend makes one human edit", w["head"]["revision"] == rev0 + 1 and w["history"]["undo"][-1].get("origin") == "human" and "의도 패드" in w["history"]["undo"][-1].get("label", ""), w["history"]["undo"][-1].get("label"))
        pg.click("#undo"); pg.wait_for_timeout(1200)
        check("one undo takes it back", pg.evaluate("async () => (await (await fetch('/api/work')).json()).head.revision") == rev0 + 2)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": all(c["ok"] for c in checks), "checks": checks}, ensure_ascii=False, indent=1))
sys.exit(0 if all(c["ok"] for c in checks) else 1)
