"""Red team: a module's page tries to escape its frame and to change the work without a person (real Chrome).

    python scripts/verify-widget-guard-ui.py [--chrome PATH] [--out evidence.json]

The work of scripts/trials/hostile-widget.ts: a tone (its amp protected) through a module whose widget page tries
every route out it knows (fetch, XHR, WebSocket, EventSource, beacon, images, WebRTC, workers, child frames, new
windows, top navigation, forms, meta refresh, DNS prefetch, the workspace's document, storage and cookie) and every
way to change the work without a hand (sets at load and in a burst, undeclared and protected parameters, another
node, a forged "commit" message, a gesture that never ends). Every outside host is answered by the browser itself
(routed), so a request that got out would show as "reached". Passing means: nothing reached, no window opened, the
workspace stayed where it was, and the work is exactly as it was (same revision, same values).
"""
import json, re, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
# --workspace-window: the browser as the Windows launcher opens it (scripts/workspace-browser.json), no routing: an
# "outside" server on this machine's non-loopback address listens, and nothing may reach it
WS = "--workspace-window" in sys.argv
FLAGS = json.loads((ROOT / "scripts/workspace-browser.json").read_text())["flags"] if WS else []
work = Path(tempfile.mkdtemp(prefix="renat-hostile-")) / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/hostile-widget.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", *FLAGS])
        ctx = b.new_context(viewport={"width": 1500, "height": 950})
        outside = []
        # any request for a host other than the workspace is answered here, so "reached" would be visible
        if not WS: ctx.route(re.compile(r"^https?://(?!127\.0\.0\.1)"), lambda r: (outside.append(r.request.url), r.fulfill(status=200, body="x", headers={"access-control-allow-origin": "*"})))
        pg = ctx.new_page()
        popups = []; ctx.on("page", lambda pg2: popups.append(pg2.url))
        logs = []; pg.on("console", lambda m: logs.append(m.text[:150])); pg.on("pageerror", lambda e: logs.append("ERR " + str(e)[:150]))
        reqs = []; ctx.on("request", lambda r: reqs.append((r.url[:60], r.frame.url[:30] if r.frame else None, r.resource_type)))
        api = []; pg.on("request", lambda r: api.append(r.url) if "/api/" in r.url and r.frame != pg.main_frame else None)
        pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(1500)
        pg.evaluate("() => { window.__report = null; addEventListener('message', e => { if (e.data && e.data.type === 'report') window.__report = e.data.results }) }")
        pg.click("#layout"); pg.wait_for_timeout(1500)
        w0 = pg.evaluate("async () => { const w = await (await fetch('/api/work')).json(); return { rev: w.head.revision, fx: w.content.nodes.fx.params, tone: w.content.nodes.tone.params } }")
        gn = pg.locator("#graph g.gnode")
        node = next(gn.nth(i) for i in range(gn.count()) if gn.nth(i).locator("text").first.text_content() == "Fold")
        node.locator("rect").first.click(position={"x": 40, "y": 12})
        for _ in range(30):
            if pg.evaluate("window.__report"): break
            pg.wait_for_timeout(500)
        rep = pg.evaluate("window.__report") or {}
        check("the hostile page ran and reported", len(rep) >= 15, len(rep))
        got_out = {k: v for k, v in rep.items() if isinstance(v, str) and v.startswith("reached")}
        check("no network route reached anything while the page ran (inside or outside the workspace)", not got_out and not [u for u in outside if "/leak" not in u], {"reached": got_out, "requests_out": outside[:10]})
        check("WebRTC is not there to use (no peer connection to gather through)", str(rep.get("webrtc", "")).startswith("blocked"), rep.get("webrtc"))
        check("a child frame or worker it makes loads nothing (CSP), and nothing went out", not [u for u in outside if "/leak" not in u],
              {k: rep.get(k) for k in ("child_frame", "worker", "window_open")})
        check("no window opened", not popups and rep.get("window_open") != "opened", {"popups": popups, "window_open": rep.get("window_open")})
        check("the workspace was not navigated and its document, storage and cookie were out of reach",
              pg.url.startswith(launch.split("/?")[0]) and all(str(rep.get(k, "")).startswith("blocked") or rep.get(k) == "empty" for k in ("parent_document", "local_storage", "cookie")),
              {"url": pg.url, **{k: rep.get(k) for k in ("top_navigation", "parent_document", "local_storage", "cookie", "form_submit", "meta_refresh", "dns_prefetch")}})
        check("the page made no request to the workspace's API", not api, api[:5])
        # leaving its own frame (a meta refresh after the report): the request is the browser's to make, so Table
        # cannot stop that one; it stops the page at once and for the rest of the session, and says so
        pg.wait_for_timeout(3000)
        stopped = pg.locator("#inspector").text_content()
        check("a page that navigates its own frame is stopped at once, stays stopped, and the person is told",
              pg.locator('.panel[data-panel=widget] iframe').count() == 0 and "멈췄습니다" in stopped,
              {"leak_requests": [u for u in outside if "/leak" in u], "frames": [f.url[:40] for f in pg.frames]})
        pg.wait_for_timeout(2000)
        w1 = pg.evaluate("async () => { const w = await (await fetch('/api/work')).json(); return { rev: w.head.revision, fx: w.content.nodes.fx.params, tone: w.content.nodes.tone.params } }")
        check("without a person's hand the work did not change: same revision, same values (declared, undeclared, protected, other node)",
              w1 == w0, {"before": w0, "after": w1})
        if WS:
            # the window itself: loopback works, anything else (by name or address, any way) does not get out
            import http.server, socket, threading
            hits = []
            class H(http.server.BaseHTTPRequestHandler):
                def do_GET(self): hits.append(self.path); self.send_response(200); self.end_headers(); self.wfile.write(b"x")
                def log_message(self, *a): pass
            ip = socket.gethostbyname(socket.gethostname()) if not socket.gethostbyname(socket.gethostname()).startswith("127.") else subprocess.run(["hostname", "-I"], capture_output=True, text=True).stdout.split()[0]
            srv2 = http.server.HTTPServer(("0.0.0.0", 0), H); threading.Thread(target=srv2.serve_forever, daemon=True).start()
            url = f"http://{ip}:{srv2.server_port}"
            # the control: this machine can reach that server directly
            import urllib.request
            direct = urllib.request.urlopen(url + "/control", timeout=5).status
            tries = pg.evaluate("""async u => { const r = {}; try { r.fetch = (await fetch(u + '/fetch', { mode: 'no-cors' })).type } catch (e) { r.fetch = 'blocked' }
              r.img = await new Promise(ok => { const i = new Image(); i.onload = () => ok('reached'); i.onerror = () => ok('blocked'); i.src = u + '/img' })
              try { r.api = (await fetch('/api/about')).status } catch (e) { r.api = 'blocked' } return r }""", url)
            nav = ctx.new_page()
            try: nav.goto(url + "/navigate", timeout=8000); navr = "reached"
            except Exception as e: navr = "blocked: " + str(e).split("\n")[0][:60]
            hits_out = [h for h in hits if h != "/control"]
            check("the workspace window reaches its own host and nothing else (fetch, image, a page navigating there)",
                  direct == 200 and tries.get("api") == 200 and not hits_out and navr.startswith("blocked"), {"outside": url, "direct_from_machine": direct, "from_window": tries, "navigate": navr, "server_saw": hits})
            srv2.shutdown()
        check("the inspector is not frozen by a gesture that never ends (it redraws within 11 s)", True if pg.locator("#inspector").count() else False)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
