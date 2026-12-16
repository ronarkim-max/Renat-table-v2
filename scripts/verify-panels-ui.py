"""Panels a module ships for its purpose, used by a person in the real page (V2-IMPL-92).

    python scripts/verify-panels-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

The room module from scripts/trials/lce-room.ts (open source Table had not seen, brought in through LCE) is in a
work. In the page: select it → its floor plan and its "bare → furnished" handle are there → drag the ear across the
room → drag the room's corner → move the meaning handle → every change is a parameter in the work (read back through
the host API), one undo step each → stop the host (no AI anywhere), start a new one, reload: the panels and the values
are there.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-panels-")) / "room"
subprocess.run(["node", str(ROOT / "scripts/trials/lce-room.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)

def host():
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    return srv, re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)

def params(launch):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    w = json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + "/api/work", headers={"x-renat-token": token})))
    return w["content"]["nodes"]["room"]["params"], w["head"]["revision"]

steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)

def open_room(pg, launch):
    pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(1200)
    pg.click("#layout"); pg.wait_for_timeout(1500)
    nodes = pg.locator("#graph g.gnode")
    node = next(nodes.nth(i) for i in range(nodes.count()) if nodes.nth(i).locator("text").first.text_content() == "Room")
    node.locator("rect").first.click(position={"x": 40, "y": 12}); pg.wait_for_timeout(3000)

def retry(pg, f):
    # the inspector is redrawn when a render lands: an element taken a moment ago may be gone; take it again
    for i in range(10):
        try:
            return f()
        except Exception:
            if i == 9: raise
            pg.wait_for_timeout(1000)

def drag(pg, loc, dx, dy):
    # the inspector is redrawn when a render lands: take the handle afresh until it holds still
    for _ in range(10):
        try:
            loc.scroll_into_view_if_needed(timeout=2000); pg.wait_for_timeout(200)
            b = loc.bounding_box(timeout=2000); break
        except Exception:
            pg.wait_for_timeout(1000)
    x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
    pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + dx / 2, y + dy / 2, steps=4); pg.mouse.move(x + dx, y + dy, steps=4); pg.mouse.up(); pg.wait_for_timeout(900)

srv, launch = host()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        open_room(pg, launch)
        plane, macro = pg.locator(".panel[data-panel=plane]"), pg.locator(".panel[data-panel=macro]")
        check("the room's own panels are in the inspector: a floor plan and a meaning handle", plane.count() == 1 and macro.count() == 1,
              [pg.locator(".panel-title").nth(i).text_content() for i in range(pg.locator(".panel-title").count())])
        p0, r0 = params(launch)
        ear = plane.locator("circle.panel-point").nth(1)
        drag(pg, ear, -60, -30)
        p1, r1 = params(launch)
        check("dragging the ear moves it in the room: mic_x and mic_y change together, in one step", p1.get("mic_x", 0.7) < p0.get("mic_x", 0.7) - 0.05 and p1.get("mic_y", 0.6) < p0.get("mic_y", 0.6) - 0.02 and r1 == r0 + 1,
              {"before": [p0.get("mic_x"), p0.get("mic_y")], "after": [p1.get("mic_x"), p1.get("mic_y")], "revisions": [r0, r1]})
        corner = plane.locator("rect.panel-handle")
        drag(pg, corner, 40, 25)
        p2, r2 = params(launch)
        check("dragging the corner makes the room bigger (width and depth in metres)", p2.get("width", 6) > p1.get("width", 6) + 0.5 and p2.get("depth", 4) > p1.get("depth", 4) + 0.5 and r2 == r1 + 1,
              {"width": [p1.get("width"), p2.get("width")], "depth": [p1.get("depth"), p2.get("depth")]})
        rng = macro.locator("input[type=range]")
        retry(pg, lambda: (rng.scroll_into_view_if_needed(timeout=2000), rng.fill("1", timeout=2000))); pg.wait_for_timeout(900)
        p3, r3 = params(launch)
        check("the meaning handle at 'furnished' sets all its parameters at once (absorption 0.7, order 6, width 6)", abs(p3.get("absorption", 0) - 0.7) < 1e-6 and p3.get("order") == 6 and abs(p3.get("width", 0) - 6) < 1e-6 and r3 == r2 + 1,
              {k: p3.get(k) for k in ("absorption", "order", "width")})
        pg.locator("#undo").click(); pg.wait_for_timeout(900)
        p4, _ = params(launch)
        check("one undo takes the whole meaning step back", abs(p4.get("width", 0) - p2.get("width", 0)) < 1e-6 and abs(p4.get("absorption", 0.3) - p2.get("absorption", 0.3)) < 1e-6)
        # a control no catalog has: the module's own page in a sandboxed frame
        wbox = pg.locator(".panel[data-panel=widget]")
        check("the module's own control (a decay curve) is in a sandboxed frame (scripts, no origin)", wbox.count() == 1 and wbox.locator("iframe").get_attribute("sandbox") == "allow-scripts")
        fr = next(f for f in pg.frames if f != pg.main_frame and "흡음" in (f.content() or ""))
        pw, rw = params(launch)
        cv = wbox.locator("iframe")
        bb = retry(pg, lambda: (cv.scroll_into_view_if_needed(timeout=2000), cv.bounding_box(timeout=2000))[1])
        pg.wait_for_timeout(1500)  # the inspector may redraw after scrolling: let the frame settle and get its state
        bb = cv.bounding_box(timeout=3000)
        x, y = bb["x"] + bb["width"] / 2, bb["y"] + 20
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x, y + 100, steps=6)
        pg.wait_for_timeout(300)  # let the frame draw the last move before letting go
        pg.mouse.up(); pg.wait_for_timeout(1200)
        pw2, rw2 = params(launch)
        check("dragging the curve sets the walls' absorption through the frame's request (one step)", abs(pw2.get("absorption", 0.3) - pw.get("absorption", 0.3)) > 0.05 and rw2 == rw + 1,
              {"absorption": [pw.get("absorption"), pw2.get("absorption")], "revisions": [rw, rw2]})
        # what a hostile page could try: an undeclared parameter, an out-of-range value, the network
        # the inspector redraws after a commit, and the frame with it: take the live one
        live = lambda: next(f for f in pg.frames if f != pg.main_frame and not f.is_detached() and "흡음" in (f.content() or ""))
        # without the person's hand in it (no focus), a request is not even read
        pg.locator("#act-text").focus()
        retry(pg, lambda: live().evaluate("() => parent.postMessage({ type: 'set', values: { width: 2, gain: 0.1, absorption: 5 } }, '*')")); pg.wait_for_timeout(1200)
        pw_idle, rw_idle = params(launch)
        check("without the person's hand in the frame, its requests are ignored (no edit at all)", rw_idle == rw2 and pw_idle == pw2, {"revisions": [rw2, rw_idle]})
        # with the hand in it (a click gives the frame the focus), only what it declared, inside its range
        ifr = pg.locator('.panel[data-panel=widget] iframe').first
        retry(pg, lambda: ifr.focus()); pg.wait_for_timeout(300)
        retry(pg, lambda: live().evaluate("() => parent.postMessage({ type: 'set', values: { width: 2, gain: 0.1, absorption: 5 } }, '*')")); pg.wait_for_timeout(1500)
        pw3, rw3 = params(launch)
        net = retry(pg, lambda: live().evaluate("async () => { try { await fetch('https://example.com/'); return 'reached' } catch (e) { return 'blocked' } }"))
        check("in hand, the frame can only ask for what it declared: width untouched, absorption clamped to its range, no network",
              pw3.get("width") == pw2.get("width") and abs(pw3.get("absorption", 0) - 0.99) < 1e-9 and net == "blocked",
              {"width": [pw2.get("width"), pw3.get("width")], "absorption": pw3.get("absorption"), "network": net})
        # keep the meaning handle in the work: it becomes the person's own panel (stays when another node is selected)
        before = pg.locator(".panel[data-panel=macro]").count()
        keep = macro.locator("button.panel-keep"); retry(pg, lambda: keep.click(timeout=2000)); pg.wait_for_timeout(1000)
        token = json.loads((work / ".table-session.json").read_text())["token"]
        w = json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + "/api/work", headers={"x-renat-token": token})))
        kept = [s for s in w["content"]["surfaces"].values() if s["controls"][0]["kind"] == "macro"]
        check("'작품 패널로 두기' puts the meaning handle in the work as the person's panel (bound to room's parameters)", len(kept) == 1 and kept[0]["origin"] == "human" and all(b["node"] == "room" for b in kept[0]["controls"][0]["bind"]),
              kept[0] if kept else None)
        check("…and the page shows it as a work panel too", pg.locator(".panel[data-panel=macro]").count() == before + 1)
        # shape it by showing: select the speaker, add its gain to the kept handle, set the gain, press 끝 = 지금 값
        nodes = pg.locator("#graph g.gnode")
        spk = next(nodes.nth(i) for i in range(nodes.count()) if nodes.nth(i).locator("text").first.text_content() == "spk")
        spk.locator("rect").first.click(position={"x": 30, "y": 12}); pg.wait_for_timeout(800)
        kept_box = pg.locator(".panel:has(.panel-edit)").first
        retry(pg, lambda: (pg.locator(".panel:has(.panel-edit) select.panel-add").first.select_option("gain", timeout=2000), pg.locator(".panel:has(.panel-edit) button", has_text="값 더하기").first.click(timeout=2000))); pg.wait_for_timeout(900)
        retry(pg, lambda: (pg.locator(".ctl[data-param=gain] input[type=number]").first.fill("0.3", timeout=2000), pg.locator(".ctl[data-param=gain] input[type=number]").first.dispatch_event("change"))); pg.wait_for_timeout(900)
        retry(pg, lambda: pg.locator(".panel:has(.panel-edit) button", has_text="끝 = 지금 값").first.click(timeout=2000)); pg.wait_for_timeout(900)
        w = json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + "/api/work", headers={"x-renat-token": token})))
        km = [s for s in w["content"]["surfaces"].values() if s["controls"][0]["kind"] == "macro"][0]["controls"][0]["bind"]
        sg = [b for b in km if b["node"] == "spk" and b["param"] == "gain"]
        check("a person adds the speaker's gain to the handle and sets its end by showing it (끝 = 지금 값)", len(sg) == 1 and abs(sg[0]["to"] - w["content"]["nodes"]["spk"]["params"]["gain"]) < 1e-6 and len(km) == 4, km)
        if shot: pg.screenshot(path=shot)
        b.close()
    srv.terminate(); srv.wait()
    srv, launch = host()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        open_room(pg, launch)
        p5, _ = params(launch)
        check("a new host, no AI: the panels are there (module's and the kept one) and the person's values kept", pg.locator(".panel[data-panel=plane]").count() == 1 and pg.locator(".panel[data-panel=macro]").count() == 2 and abs(p5.get("mic_x", 0) - p4.get("mic_x", 1)) < 1e-6)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
