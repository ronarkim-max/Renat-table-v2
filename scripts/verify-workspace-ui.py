"""The human editing loop in the real workspace, without AI, in a real browser.

    python scripts/verify-workspace-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

Empty throwaway work → add an oscillator and a math node from the palette → drag a wire from the
oscillator's output to the math node's input → type a frequency → nudge the phase slider with the
keyboard → protect freq → Ctrl+Z / Ctrl+Shift+Z → pin the node (an agent's change to it waits as a
candidate) → stop the host, start a new one on the same folder,
open the new launch link: same head, same nodes, edges, values and protection. Every step is read
back through the host API (agent token), not from the page.
"""
import json, re, subprocess, sys, tempfile, time, urllib.request, urllib.error
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-ui-loop-")) / "w"
subprocess.run(["node", "--input-type=module", "-e",
                f"import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'; WorkStore.create(process.argv[1], 'uiloop', 'UI loop').close()", str(work)], check=True)

def host():
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    return srv, launch

def api(launch, path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))

steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)

srv, launch = host()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#palette option", state="attached", timeout=10000)
        settle = lambda: pg.wait_for_timeout(700)
        # 1. add two nodes from the palette
        pg.select_option("#palette", label="Oscillator (native)"); pg.click("#add"); settle()
        pg.select_option("#palette", label="Math (native)"); pg.click("#add"); settle()
        w = api(launch); ids = list(w["content"]["nodes"])
        check("add oscillator and math from the palette", len(ids) == 2, ids)
        osc = next(i for i in ids if w["content"]["nodes"][i]["label"] == "Oscillator")
        mth = next(i for i in ids if i != osc)
        # 2. drag a wire: oscillator out → math input a
        src = pg.locator(f"#graph circle.port.out").first
        dst = pg.locator(f'#graph circle.port.in[data-node="{mth}"][data-port="a"]')
        sb, db = src.bounding_box(), dst.bounding_box()
        pg.mouse.move(sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2); pg.mouse.down()
        pg.mouse.move(db["x"] + db["width"] / 2, db["y"] + db["height"] / 2, steps=8); pg.mouse.up(); settle()
        edges = list(api(launch)["content"]["edges"].values())
        check("drag a wire out → a", any(e["from"]["node"] == osc and e["to"]["node"] == mth and e["to"]["port"] == "a" for e in edges), edges)
        # 3. select the oscillator, type a frequency
        pg.locator("#graph g.gnode").first.click(); settle()
        freq_row = pg.locator("#inspector .ctl", has=pg.locator("label[title^='freq ']"))
        freq_row.locator("input[type=number]").fill("3"); freq_row.locator("input[type=number]").press("Enter"); settle()
        check("type freq = 3", api(launch)["content"]["nodes"][osc]["params"].get("freq") == 3)
        # 4. keyboard on the phase slider (live value, then the command)
        phase = pg.locator("#inspector .ctl", has=pg.locator("label[title^='phase ']")).locator("input[type=range]")
        phase.focus(); [phase.press("ArrowRight") for _ in range(50)]; pg.wait_for_timeout(1200)
        ph = api(launch)["content"]["nodes"][osc]["params"].get("phase")
        check("phase slider moves the value", isinstance(ph, (int, float)) and ph > 0, ph)
        # 5. protect freq
        pg.locator("#inspector .ctl", has=pg.locator("label[title^='freq ']")).locator("button.lock").click(); settle()
        check("protect freq", api(launch)["content"]["nodes"][osc]["protected"] == ["freq"])
        # 6. undo / redo with the keyboard
        pg.locator("body").click(position={"x": 5, "y": 900}); pg.keyboard.press("Control+z"); settle()
        check("Ctrl+Z removes the protection", api(launch)["content"]["nodes"][osc]["protected"] == [])
        pg.keyboard.press("Control+Shift+z"); settle()
        w = api(launch)
        check("Ctrl+Shift+Z brings it back", w["content"]["nodes"][osc]["protected"] == ["freq"])
        # 7. relative override: amp × 2 on top of the base value (freq is protected: its button is off)
        pg.locator("#graph g.gnode").first.click(); settle()
        rel = lambda param: pg.locator("#inspector .ctl", has=pg.locator(f"label[title^='{param} ']")).locator("button.rel")
        check("a protected value takes no override until unprotected", rel("freq").is_disabled())
        pg.once("dialog", lambda d: d.accept("x2"))
        rel("amp").click(); settle()
        n = api(launch)["content"]["nodes"][osc]
        check("relative override amp × 2 (base unchanged)", n.get("overrides", {}).get("amp") == {"mode": "mul", "amount": 2} and n["params"].get("amp", 1) == 1 and rel("amp").inner_text() == "×2", rel("amp").inner_text())
        # 7b. time-range override: offset = 0.5 between 0.2 s and 0.4 s
        pg.once("dialog", lambda d: d.accept("0.2-0.4=0.5"))
        pg.locator("#inspector .ctl", has=pg.locator("label[title^='offset ']")).locator("button.reg").click(); settle()
        n = api(launch)["content"]["nodes"][osc]
        check("time-range override offset=0.5 in 0.2–0.4 s", n.get("regions", {}).get("offset") == [{"from_s": 0.2, "to_s": 0.4, "mode": "set", "amount": 0.5}], n.get("regions"))
        # 7c. automation: a ramp from 0 to 0.8 over 0.5–0.9 s, kept with the set range
        pg.once("dialog", lambda d: d.accept("0.2-0.4=0.5; 0.5-0.9=0~0.8"))
        pg.locator("#inspector .ctl", has=pg.locator("label[title^='offset ']")).locator("button.reg").click(); settle()
        n = api(launch)["content"]["nodes"][osc]
        check("ramp (automation) offset 0 → 0.8 in 0.5–0.9 s", n.get("regions", {}).get("offset") == [{"from_s": 0.2, "to_s": 0.4, "mode": "set", "amount": 0.5}, {"from_s": 0.5, "to_s": 0.9, "mode": "ramp", "amount": 0, "to": 0.8}], n.get("regions"))
        # 7d. the curve drawn under the control: drag the ramp's end point (0.9 s, 0.8) later and higher
        cv = pg.locator("#inspector .ctl", has=pg.locator("label[title^='offset ']")).locator("canvas.curve")
        cv.scroll_into_view_if_needed(); pg.wait_for_timeout(200)
        geo = cv.evaluate("""c => { const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, cw: c.width, ch: c.height } }""")
        dur = api(launch)["content"]["clock"]["duration_s"]
        # the end point in page coordinates: same mapping as the editor (value range from the drawn labels)
        def page_xy(t, v, lo, hi): return (geo["x"] + t / dur * geo["w"], geo["y"] + (geo["ch"] - 6 - (v - lo) / (hi - lo) * (geo["ch"] - 12)) * geo["h"] / geo["ch"])
        # the editor's range: base 0 and values 0, 0.5, 0.8 → pad max(0.16, 0, 0.5) = 0.5 → [-0.5, 1.3]
        x0, y0 = page_xy(0.9, 0.8, -0.5, 1.3)
        pg.mouse.move(x0, y0); pg.mouse.down(); pg.mouse.move(x0 + geo["w"] * 0.02, y0 - 6, steps=4); pg.mouse.move(x0 + geo["w"] * 0.05, y0 - 12, steps=4); pg.mouse.up(); settle()
        n = api(launch)["content"]["nodes"][osc]
        ramp = [r for r in n.get("regions", {}).get("offset", []) if r["mode"] == "ramp"]
        check("drag on the curve: the ramp's end point moves later and higher (one command)", len(ramp) == 1 and ramp[0]["to_s"] > 0.9 and ramp[0]["to"] > 0.8 and ramp[0]["from_s"] == 0.5 and ramp[0]["amount"] == 0, n.get("regions"))
        # Alt+click removes the set range (0.2–0.4)
        xs, ys = page_xy(0.3, 0.5, -0.5, 1.3)
        pg.keyboard.down("Alt"); pg.mouse.click(xs, ys); pg.keyboard.up("Alt"); settle()
        n = api(launch)["content"]["nodes"][osc]
        check("Alt+click on the curve removes a range", [r["mode"] for r in n.get("regions", {}).get("offset", [])] == ["ramp"], n.get("regions"))
        pg.locator("body").click(position={"x": 5, "y": 900}); pg.keyboard.press("Control+z"); settle()
        n = api(launch)["content"]["nodes"][osc]
        check("undo brings the range back", [r["mode"] for r in n.get("regions", {}).get("offset", [])] == ["set", "ramp"], n.get("regions"))
        pg.locator("#graph g.gnode").first.click(); settle()
        # double-click inside the ramp: its curve (0 → x cannot be exp, so linear → smooth)
        cv = pg.locator("#inspector .ctl", has=pg.locator("label[title^='offset ']")).locator("canvas.curve")
        cv.scroll_into_view_if_needed(); pg.wait_for_timeout(200)
        geo = cv.evaluate("""c => { const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height } }""")
        pg.mouse.dblclick(geo["x"] + 0.7 / dur * geo["w"], geo["y"] + geo["h"] * 0.9); settle()
        n = api(launch)["content"]["nodes"][osc]
        ramp = [r for r in n.get("regions", {}).get("offset", []) if r["mode"] == "ramp"]
        check("double-click on a ramp changes its curve (linear → smooth)", len(ramp) == 1 and ramp[0].get("curve") == "smooth", n.get("regions"))
        # 8. pin the node; an agent's change to it becomes a candidate, not an edit
        pg.locator("#inspector button.pin").click(); settle()
        check("pin the node", api(launch)["content"]["nodes"][osc].get("pinned") is True)
        h = api(launch)["head"]
        token = json.loads((work / ".table-session.json").read_text())["token"]
        req = urllib.request.Request(launch.split("/?")[0] + "/api/commit", method="POST", headers={"x-renat-token": token, "content-type": "application/json"},
            data=json.dumps({"commandId": "ai-amp", "expectedRevision": h["revision"], "expectedHash": h["hash"], "origin": "ai:test", "label": "AI amp", "ops": [{"op": "setParam", "node": osc, "param": "amp", "value": 0.1}]}).encode())
        try: res = json.load(urllib.request.urlopen(req))
        except urllib.error.HTTPError as e: res = json.load(e)
        pg.wait_for_selector("#pending .prop", timeout=10000)
        # 9. pin a relation: math.b stays (current) × oscillator.freq; an agent changing math.b alone waits
        pg.locator("#graph g.gnode").first.click(); settle()
        blk = pg.locator("#inspector .constraints .new-constraint")
        blk.locator("select").nth(0).select_option("freq"); blk.locator("select").nth(1).select_option("ratio")
        blk.locator("select").nth(2).select_option(mth); blk.locator("select").nth(3).select_option("b")
        blk.locator("button").click(); settle()
        ks = list((api(launch)["content"].get("constraints") or {}).values())
        check("pin the relation math.b = freq × k", len(ks) == 1 and ks[0]["rel"] == "ratio" and ks[0]["a"] == {"node": osc, "param": "freq"} and ks[0]["b"]["param"] == "b", ks)
        h = api(launch)["head"]
        req = urllib.request.Request(launch.split("/?")[0] + "/api/commit", method="POST", headers={"x-renat-token": token, "content-type": "application/json"},
            data=json.dumps({"commandId": "ai-b", "expectedRevision": h["revision"], "expectedHash": h["hash"], "origin": "ai:test", "label": "AI b", "ops": [{"op": "setParam", "node": mth, "param": "b", "value": 42}]}).encode())
        try: res2 = json.load(urllib.request.urlopen(req))
        except urllib.error.HTTPError as e: res2 = json.load(e)
        check("an agent's change that breaks it waits as a candidate", res2.get("code") == "conflict-pending" and res2["reason"]["code"] == "constraint", res2.get("reason"))
        w = api(launch); before = {"head": w["head"]["hash"], "content": w["content"]}
        check("an agent's change to the pinned node waits as a candidate", res.get("code") == "conflict-pending" and res["reason"]["code"] == "pinned" and api(launch)["content"]["nodes"][osc]["params"].get("amp", 1) != 0.1, res.get("reason"))
        if shot: pg.screenshot(path=shot)
        b.close()
    # 7. stop the host, start a new one on the same folder, open the new launch link
    srv.terminate(); srv.wait(10)
    srv, launch = host()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=10000); pg.wait_for_timeout(800)
        nodes_on_page = pg.locator("#graph g.gnode").count()
        b.close()
    w = api(launch)
    check("reopen after host restart: same head and content", w["head"]["hash"] == before["head"] and w["content"] == before["content"])
    check("reopened page shows both nodes", nodes_on_page == 2, nodes_on_page)
finally:
    srv.terminate()
report = {"browser": "real Chrome (headless), workspace UI, no AI", "passed": ok, "steps": steps}
print(json.dumps(report, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(report, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
