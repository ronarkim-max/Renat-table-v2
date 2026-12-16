"""Working together in the real workspace (V2-IMPL-76): a scripted agent beside the open page, over the host's HTTP API.
- the agent says what it attends to (nodes, a stretch of time, a line): the page shows it — measured, POST → on screen;
- the person selects a node: the agent reads it as the person's attention (what "this" means);
- the person presses "AI 멈춤": the agent's command made before is refused; after reading the fence it goes on;
- side by side: the person changes one node in the page while the agent changes another from an older read: both stand.

    python scripts/verify-together-ui.py <work-dir> <node-a> <node-b> [--out e.json]
(node-a: the person's, node-b: the agent's; each needs a numeric parameter; the work is changed — use a copy)
"""
import json, re, statistics, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
work, A, B = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
host = launch.split("/?")[0]
token = lambda: json.loads((work / ".table-session.json").read_text())["token"]
def agent(path, body=None):
    req = urllib.request.Request(host + path, data=None if body is None else json.dumps(body).encode(), method="GET" if body is None else "POST",
                                 headers={"x-renat-token": token(), "content-type": "application/json"})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
def num_param(node):
    c = agent("/api/work")["content"]["nodes"][node]["params"]
    return next(k for k, v in c.items() if isinstance(v, (int, float)) and not isinstance(v, bool) and k not in ("live",))
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1000}); errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#graph .gnode", timeout=120000); time.sleep(1)
        # 1. the agent's attention on screen: POST → the page shows its line and marks its node (10 times)
        lat = []
        for k in range(10):
            say = f"{B}의 소리를 조금 바꿔 볼게요 {k}"
            t0 = time.perf_counter()
            agent("/api/presence", {"nodes": [B], "say": say, "doing": "trying", "time": [0.2, 0.6]})
            pg.wait_for_function("s => document.getElementById('agent-presence')?.textContent.includes(s)", arg=say, timeout=5000)
            lat.append((time.perf_counter() - t0) * 1000)
        marked = pg.evaluate("b => [...document.querySelectorAll('#graph .gnode.agentfocus')].length", B)
        band = pg.evaluate("() => !document.getElementById('agent-time').hidden")
        check("the agent's attention reaches the screen: its line, its node marked, its stretch of time on the timeline", marked >= 1 and band, {"marked": marked, "time_band": band})
        check("…within 150 ms at p95 (this host and page)", sorted(lat)[int(0.95 * len(lat)) - 1] < 150, {"ms_p50": round(statistics.median(lat), 1), "ms_p95": round(sorted(lat)[int(0.95 * len(lat)) - 1], 1)})
        # 2. the person selects a node: the agent reads it as their attention
        pg.evaluate("a => { const g = [...document.querySelectorAll('#graph .gnode')].find(x => x.textContent.includes(a)); g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); g.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })) }", A)
        t0 = time.time(); seen = None
        while time.time() - t0 < 3:
            seen = agent("/api/presence").get("human")
            if seen and A in (seen.get("nodes") or []): break
            time.sleep(0.05)
        check("the person's selection reaches the agent as their attention", seen and A in (seen.get("nodes") or []), seen)
        # 3. stop: the agent's command made before is refused; after reading the fence, it goes on
        before = agent("/api/work")["head"]
        pa, pb = num_param(A), num_param(B)
        t0 = time.perf_counter(); pg.click("#stop-agent")
        while agent("/api/presence")["fence"] == 0 and time.perf_counter() - t0 < 3: time.sleep(0.01)
        stop_ms = (time.perf_counter() - t0) * 1000
        r = agent("/api/commit", {"commandId": "agent-after-stop", "expectedRevision": before["revision"], "expectedHash": before["hash"], "origin": "ai:verify", "label": "after stop", "ops": [{"op": "setParam", "node": B, "param": pb, "value": 0.123}]})
        check("after the person presses stop, the agent's command made before is refused", r.get("code") == "interrupted", {"code": r.get("code"), "click_to_fence_ms": round(stop_ms, 1)})
        fence = agent("/api/presence")["fence"]
        pg.wait_for_function("() => document.getElementById('agent-presence').hidden", timeout=3000)
        check("the agent's line is cleared on the page", pg.evaluate("() => document.getElementById('agent-presence').hidden"))
        # 4. side by side: the person changes A in the page's own way (a commit as the page makes it), the agent B from its older read
        old = agent("/api/work")["head"]
        pg.evaluate("([a, p]) => fetch('/api/commit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify({ commandId: 'person-a', expectedRevision: %d, expectedHash: '%s', origin: 'human', label: 'person', ops: [{ op: 'setParam', node: a, param: p, value: 0.321 }] }) }).then(r => r.json())" % (old["revision"], old["hash"]), [A, pa])
        r2 = agent("/api/commit", {"commandId": "agent-b", "expectedRevision": old["revision"], "expectedHash": old["hash"], "origin": "ai:verify", "label": "agent", "fence": fence, "rebase": True, "ops": [{"op": "setParam", "node": B, "param": pb, "value": 0.456}]})
        nodes = agent("/api/work")["content"]["nodes"]
        check("side by side: the person's change and the agent's (made on the older read) both stand", r2.get("ok") and nodes[A]["params"][pa] == 0.321 and nodes[B]["params"][pb] == 0.456, {"agent": {k: r2.get(k) for k in ("ok", "code", "rebased")}, A: nodes[A]["params"][pa], B: nodes[B]["params"][pb]})
        check("no page error", not errors, errors[:3])
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, indent=1))
if out: Path(out).parent.mkdir(parents=True, exist_ok=True); Path(out).write_text(json.dumps(res, indent=1))
sys.exit(0 if ok else 1)
