"""Controls written by a model, measured in the real page (real Chrome): do they work in Table?

    python scripts/verify-generated-views.py <dir with view-*.html> [--origin ai:renat] [--sdk] [--chrome PATH] [--out e.json]

--sdk: the views are written against Table's copy of the MCP Apps SDK (window.McpApps; panel sdk "mcp-apps")

For each page: the fold module of scripts/trials/mcp-app-widget.ts carries it (bound to drive and mix) and is
proposed under --origin, so the capability report keeps it apart. In the page, measured from the outside only:
- accepted: Table validated the module with the page;
- handshake: the page sent ui/initialize and ui/notifications/initialized;
- drawn: its canvas has more than one colour after the values arrived;
- shows values: its text shows the current drive (1, as 1 or 1.0 or 1.00);
- works by hand: a drag across its canvas, the arrow keys on it, or its own slider changes drive or mix in the work,
  as one edit (which of these worked is kept in `works_by`; before V2-IMPL-118 only the drag was tried);
- Table's own reading of the view's use (GET /api/capabilities/report → views: handshake, calls, refused, errors);
- stays in range: every value it set is inside its range (Table clamps; this asks whether it needed to).
Nothing is fixed by hand: a page that fails is counted as failing, with what it got wrong.
"""
import json, os, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
src, origin, chrome, out = Path(sys.argv[1]), arg("--origin", "ai:renat"), arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
pages = sorted(src.glob("view-*.html"))
TAP = """(() => { window.__rpc = []; addEventListener('message', e => { const d = e.data; if (d && d.jsonrpc === '2.0') window.__rpc.push(d.method || ('reply ' + d.id)) }) })()"""
results = []
for page in pages:
    r = {"page": page.name, "chars": len(page.read_text(encoding="utf-8"))}
    work = Path(tempfile.mkdtemp(prefix="renat-genview-")) / "w"
    made = subprocess.run(["node", str(ROOT / "scripts/trials/mcp-app-widget.ts"), str(work)], env={**os.environ, "VIEW_HTML": str(page), "VIEW_ORIGIN": origin, **({"VIEW_SDK": "1"} if "--sdk" in sys.argv else {})}, capture_output=True, text=True)
    r["accepted"] = made.returncode == 0
    if not r["accepted"]:
        r["why"] = (made.stdout + made.stderr)[-300:]; results.append(r); continue
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
            pg = b.new_page(viewport={"width": 1500, "height": 950})
            errs = []
            pg.on("console", lambda m: errs.append(m.text[:120]) if m.type == "error" else None)
            pg.on("pageerror", lambda e: errs.append("ERR " + str(e)[:120]))
            pg.add_init_script(TAP)
            pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(1500)
            state = lambda: pg.evaluate("async () => { const w = await (await fetch('/api/work')).json(); return { rev: w.head.revision, drive: w.content.nodes.fx.params.drive, mix: w.content.nodes.fx.params.mix } }")
            pg.click("#layout"); pg.wait_for_timeout(1500)
            gn = pg.locator("#graph g.gnode")
            node = next(gn.nth(i) for i in range(gn.count()) if gn.nth(i).locator("text").first.text_content() == "Fold")
            node.locator("rect").first.click(position={"x": 40, "y": 12}); pg.wait_for_timeout(5000)
            fr = next((f for f in pg.frames if f != pg.main_frame and not f.is_detached()), None)
            if fr:
                r["drawn"] = fr.evaluate("""() => { const c = document.querySelector('canvas'); if (!c) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
                  const seen = new Set(); for (let i = 0; i < d.length; i += 4 * 97) seen.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2] + ',' + d[i + 3]); return seen.size > 1 }""")
                txt = fr.evaluate("document.body.innerText")
                r["shows_values"] = bool(re.search(r"(?<![\d.])1(\.0+)?(?![\d.])", txt or ""))
                w0 = state()
                ifr = pg.locator('.panel[data-panel=widget] iframe').first
                ifr.scroll_into_view_if_needed(); pg.wait_for_timeout(1500)
                cv = fr.evaluate("(() => { const c = document.querySelector('canvas'); if (!c) return null; const b = c.getBoundingClientRect(); return [b.x, b.y, b.width, b.height] })()")
                bb = ifr.bounding_box()
                if cv and bb:
                    x0, y0 = bb["x"] + cv[0] + cv[2] * 0.3, bb["y"] + cv[1] + cv[3] * 0.8
                    x1, y1 = bb["x"] + cv[0] + cv[2] * 0.8, bb["y"] + cv[1] + cv[3] * 0.2
                    pg.mouse.move(x0, y0); pg.mouse.down(); pg.mouse.move(x1, y1, steps=10); pg.wait_for_timeout(300); pg.mouse.up(); pg.wait_for_timeout(2500)
                w1 = state()
                changed = lambda a, b: (b["drive"] != a["drive"] or b["mix"] != a["mix"]) and b["rev"] == a["rev"] + 1
                ways = ["drag"] if changed(w0, w1) else []
                # the other ways a person works a control (V2-IMPL-118): the keyboard on the drawing, and the page's
                # own sliders, each with the hand in the view (a click gives the frame the focus first)
                if cv and bb:
                    pg.wait_for_timeout(800)
                    bb = pg.locator('.panel[data-panel=widget] iframe').first.bounding_box()
                    pg.mouse.click(bb["x"] + cv[0] + cv[2] * 0.5, bb["y"] + cv[1] + cv[3] * 0.5); pg.wait_for_timeout(300)
                    wa = state()   # (the click itself may already be an edit: count the keys from here)
                    for _ in range(5): pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(60)
                    pg.wait_for_timeout(1200); wk = state()
                    if changed(wa, wk): ways.append("keys")
                pg.wait_for_timeout(800)
                fr = next((f for f in pg.frames if f != pg.main_frame and not f.is_detached()), fr)   # (an edit redraws the inspector, and its frame)
                bb = pg.locator('.panel[data-panel=widget] iframe').first.bounding_box()
                rng = fr.evaluate("(() => { const i = document.querySelector('input[type=range]'); if (!i) return null; const b = i.getBoundingClientRect(); return [b.x, b.y, b.width, b.height] })()")
                if rng and bb:
                    wa = state()
                    pg.mouse.click(bb["x"] + rng[0] + rng[2] * 0.9, bb["y"] + rng[1] + rng[3] / 2); pg.wait_for_timeout(1500); ws = state()
                    if changed(wa, ws): ways.append("slider")
                w1 = state()
                r["works_by"] = ways
                r["works_by_hand"] = bool(ways)
                r["values"] = {"before": w0, "after": w1}
                r["in_range"] = 0 <= w1["drive"] <= 20 and 0 <= w1["mix"] <= 1
                # Table's own reading of the view's use, from the product (the capability report), not this script
                pg.wait_for_timeout(2500)
                rep = pg.evaluate("async () => (await (await fetch('/api/capabilities/report')).json()).views || []")
                r["table_verdict"] = rep[0]["verdict"] if rep else None
                r["table_observed"] = {k: rep[0].get(k) for k in ("handshake", "held", "calls", "applied", "refused", "errors")} if rep else None
            rpc = pg.evaluate("window.__rpc")  # everything the page sent, read after the drag
            r["handshake"] = "ui/initialize" in rpc and "ui/notifications/initialized" in rpc
            r["methods"] = sorted(set(rpc))
            r["page_errors"] = errs[:5]
            b.close()
    except Exception as e:
        r["error"] = str(e)[:200]
    finally:
        srv.terminate()
    results.append(r)
    print(json.dumps(r, ensure_ascii=False), flush=True)
def feedback(r):
    """What Table saw, in words a page's author can act on (observations, not a fix)."""
    f = []
    if not r.get("accepted"): f.append("Table did not accept the module with this page: " + r.get("why", "")[:200])
    for e in r.get("page_errors", []): f.append(f"the page threw: {e}")
    m = r.get("methods", [])
    if "ui/initialize" not in m: f.append("the page never sent ui/initialize (with the SDK: app.connect() was not reached)")
    elif "ui/notifications/initialized" not in m: f.append("the page sent ui/initialize but never ui/notifications/initialized after Table answered")
    if r.get("drawn") is False: f.append("its canvas stayed one colour after the values arrived")
    if r.get("shows_values") is False: f.append("its text did not show the current value of drive (1)")
    if not r.get("works_by_hand"):
        f.append("a person dragged across its canvas, pressed the arrow keys on it and clicked its slider: " + ("the page sent tools/call but the work did not change (was it sent while the hand was in the view, with numbers inside their ranges?)" if "tools/call" in m else "no tools/call set_params was sent"))
    elif "drag" not in r.get("works_by", []):
        f.append(f"it works by {', '.join(r['works_by'])}, but a drag across its drawing changed nothing: make the gesture the edit")
    if r.get("table_verdict"): f.append(f"Table's own reading: {r['table_verdict']}")
    return f
for r in results: r["feedback"] = feedback(r)
keys = ["accepted", "handshake", "drawn", "shows_values", "works_by_hand"]
summary = {"origin": origin, "pages": len(results), **{k: sum(1 for r in results if r.get(k)) for k in keys}}
res = {"summary": summary, "results": results}
print(json.dumps(summary, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
