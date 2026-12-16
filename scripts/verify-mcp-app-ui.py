"""A view written for MCP Apps hosts, with the official SDK, works in Table under Table's rules (real Chrome).

    python scripts/verify-mcp-app-ui.py [--chrome PATH] [--out evidence.json]

scripts/trials/mcp-app-widget.ts: the fold's transfer curve, written with @modelcontextprotocol/ext-apps (App,
ontoolresult, callServerTool), nothing Table-specific. In the page: the SDK's handshake (ui/initialize →
initialized) completes; the view receives the node's values as a tool result and draws them; a tool call while the
person's hand is not in the view is refused with an error the SDK surfaces; a drag (the hand in it) calls
`set_params` and the work records the person's edit (one revision); an undeclared tool is refused.
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-mcpapp-")) / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/mcp-app-widget.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
work_state = lambda pg: pg.evaluate("async () => { const w = await (await fetch('/api/work')).json(); return { rev: w.head.revision, drive: w.content.nodes.fx.params.drive } }")
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(1500)
        pg.click("#layout"); pg.wait_for_timeout(1500)
        gn = pg.locator("#graph g.gnode")
        node = next(gn.nth(i) for i in range(gn.count()) if gn.nth(i).locator("text").first.text_content() == "Fold")
        node.locator("rect").first.click(position={"x": 40, "y": 12})
        view = None
        for _ in range(30):
            view = next((f for f in pg.frames if f != pg.main_frame and not f.is_detached() and "drive" in (f.content() or "")), None)
            if view and view.evaluate("document.body.dataset.connected") == "1": break
            pg.wait_for_timeout(500)
        txt = view.evaluate("document.getElementById('t').textContent") if view else None
        check("the SDK's handshake completes and the view draws the node's values from the tool result", txt == "drive 1.00", txt)
        # the view keeps its own look where it sets one (this one colours its text), and what it leaves unstyled is drawn
        # in the page's tokens: a plain button in it looks like the page's buttons (V2-IMPL-106)
        page_btn = pg.evaluate("(() => { const b = document.createElement('button'); document.body.append(b); const s = getComputedStyle(b); const r = [s.backgroundColor, s.borderRadius]; b.remove(); return r })()")
        view_btn = view.evaluate("(() => { const b = document.createElement('button'); document.body.append(b); const s = getComputedStyle(b); const r = [s.backgroundColor, s.borderRadius]; b.remove(); return r })()") if view else None
        sv = view.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--color-text').trim()") if view else ""
        check("a generated view gets the page's tokens: its unstyled controls look like the page's, its own styles stay", view_btn == page_btn and sv != "" and view.evaluate("getComputedStyle(document.body).color") == "rgb(255, 221, 204)", {"page": page_btn, "view": view_btn, "--color-text": sv})
        w0 = work_state(pg)
        pg.locator("#act-text").focus()
        idle = view.evaluate("async () => { try { const r = await window.__app.callServerTool({ name: 'set_params', arguments: { values: { drive: 15 } } }); return JSON.stringify(r) } catch (e) { return 'error: ' + String(e && e.message || e) } }")
        other = view.evaluate("async () => { try { const r = await window.__app.callServerTool({ name: 'delete_everything', arguments: {} }); return JSON.stringify(r) } catch (e) { return 'error: ' + String(e && e.message || e) } }")
        pg.wait_for_timeout(800)
        check("without the person's hand the call is refused (an error the SDK hands the page) and nothing changes; an undeclared tool is refused",
              idle.startswith("error") and "hand" in idle and other.startswith("error") and work_state(pg) == w0, {"idle": idle[:160], "other_tool": other[:160]})
        ifr = pg.locator('.panel[data-panel=widget] iframe').first
        ifr.scroll_into_view_if_needed(); pg.wait_for_timeout(1500)
        bb = ifr.bounding_box(); x = bb["x"] + bb["width"] / 2
        pg.mouse.move(x, bb["y"] + 120); pg.mouse.down(); pg.mouse.move(x, bb["y"] + 30, steps=8); pg.wait_for_timeout(300); pg.mouse.up(); pg.wait_for_timeout(2500)
        w1 = work_state(pg)
        check("a drag in the view calls set_params and the work records it as the person's edit (one revision)", w1["drive"] > 5 and w1["rev"] == w0["rev"] + 1, {"before": w0, "after": w1})
        # the view's type is Table's (a data: font in its document; it loads nothing) (V2-IMPL-118)
        pg.wait_for_timeout(1500)
        view = next((f for f in pg.frames if f != pg.main_frame and not f.is_detached() and "drive" in (f.content() or "")), view)   # (the inspector may have redrawn it)
        # (this view sets its own body font, which stays its own: what Table gives is the variable and a loadable face)
        fam = view.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim()")
        loaded = view.evaluate("""document.fonts.load('14px "Table View Sans"').then(f => f.length > 0)""")
        check("the view gets Table's type (Table View Sans, inlined as data: — no network) as --font-sans", fam.startswith('"Table View Sans"') and loaded, {"--font-sans": fam[:60], "loaded": loaded})
        # what the view did in the person's hands is in the capability report, for whoever wrote it
        pg.wait_for_timeout(2600)
        rep = pg.evaluate("async () => (await (await fetch('/api/capabilities/report')).json()).views")
        v = rep[0] if rep else {}
        check("the capability report reads the view's use: handshake, the hand, calls applied, the refused undeclared tool, a verdict",
              v.get("handshake", 0) >= 1 and v.get("held", 0) >= 1 and v.get("applied", 0) >= 1 and any("unknown tool" in k for k in v.get("refused", {})) and str(v.get("verdict", "")).startswith("works"), v)
        g = pg.evaluate("async () => (await (await fetch('/api/views/guide')).json())")
        check("a view's author can read the guide: contract, rules, tokens, a skeleton", "values_in" in g.get("contract", {}) and len(g.get("rules", [])) >= 8 and "McpApps.App" in g.get("skeleton", ""), list(g.keys()))
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
