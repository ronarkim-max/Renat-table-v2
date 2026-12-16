"""Pointing at the work in the real workspace (V2-IMPL-78): the person's mouse and pointing hand, and the agent's point,
as places on the form of a studio view — one world of two things (scripts/trials/point-world.ts).
- a grid of points over the view: each hit is a place on the form; drawn back into the view it lands where it was
  pointed (pick ∘ project = identity, within a pixel); points on the ball are the ball's node, on the slab the slab's;
- the real mouse over the view: the host has the person's point and the thing under it (their "this");
- the agent says where it points (a place and a line): its mark is drawn at that place with the line, measured POST →
  on screen;
- a pointing hand (hand channels at 30 Hz, as the camera gives them): the person's mark appears after 80 ms of
  pointing and goes when the hand opens; the attention goes back to the selection;
- what a pick costs; no page error; the work did not change.

    python scripts/verify-point-ui.py <work-dir> [--chrome PATH] [--shot s.png] [--out e.json]
(software rendering here: functional, not speed; the pick runs on the CPU and is measured as it is)
"""
import json, re, statistics, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
work, chrome, out, shot = Path(sys.argv[1]), arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--shot")
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
host = launch.split("/?")[0]
token = lambda: json.loads((work / ".table-session.json").read_text())["token"]
def agent(path, body=None):
    req = urllib.request.Request(host + path, data=None if body is None else json.dumps({**body, "origin": "ai:verify"}).encode(), method="GET" if body is None else "POST",
                                 headers={"x-renat-token": token(), "content-type": "application/json"})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
def human(until, timeout=3):
    t0 = time.time(); h = None
    while time.time() - t0 < timeout:
        h = agent("/api/presence").get("human")
        if h and until(h): return h
        time.sleep(0.05)
    return h
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-background-networking"])
        pg = b.new_page(viewport={"width": 1500, "height": 1100}); errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector(".lane.mesh.studio", timeout=120000)
        before = agent("/api/work")["head"]["hash"]
        lane = "[...document.querySelectorAll('.lane.mesh.studio')].find(l => l.__data?.node === 'show')"
        pg.wait_for_function(f"() => {{ const l = {lane}; return l && (l.__studioDone ?? 0) > 0 && l.__studioMesh }}", timeout=120000)
        pg.evaluate(f"() => {lane}.scrollIntoView({{ block: 'center' }})"); time.sleep(2)
        # 1. a grid of points: hits land back where pointed; each on its own thing
        grid = [(nx / 20, ny / 20) for nx in range(-19, 20, 2) for ny in range(-19, 20, 2)]
        res = pg.evaluate("g => Promise.all(g.map(async ([x, y]) => { const h = await window.__renatPoint('show', x, y); if (!h) return null; const q = window.__renatProject('show', h.point); return { x, y, part: h.part, ms: h.ms, via: h.via, q, point: h.point } }))", grid)
        hits = [r for r in res if r]
        size = pg.evaluate(f"() => {{ const c = {lane}.querySelector('.studio-canvas'); return [c.clientWidth, c.clientHeight] }}")
        err = [max(abs(r["q"][0] - (r["x"] + 1) / 2) * size[0], abs(r["q"][1] - (1 - r["y"]) / 2) * size[1]) for r in hits]
        parts = sorted({r["part"] for r in hits})
        check("points over the view meet the form, and each drawn back lands where it was pointed (within a pixel)", len(hits) >= 10 and max(err) < 1.0,
              {"points": len(grid), "hits": len(hits), "worst_px": round(max(err), 3), "view_px": size})
        check("the two things are told apart (the slab, part 0; the ball, part 1)", parts == [0, 1], {"parts": parts})
        # the form as the GPU draws it against the CPU's triangles (a still world: they must agree)
        both = pg.evaluate("g => Promise.all(g.map(([x, y]) => window.__renatPickBoth('show', x, y)))", [(r["x"], r["y"]) for r in hits])
        dd = [max(abs(a - b) for a, b in zip(z["gpu"]["point"], z["cpu"]["point"])) for z in both if z and z["gpu"] and z["cpu"]]
        same_part = all(z["gpu"]["part"] == z["cpu"]["part"] for z in both if z and z["gpu"] and z["cpu"])
        check("picking on the GPU (the form as drawn now) agrees with the CPU's triangles on a still world: place and part", len(dd) == len(hits) and max(dd) < 0.01 and same_part,
              {"compared": len(dd), "worst_m": round(max(dd), 5) if dd else None, "same_part": same_part, "via": sorted({r["via"] for r in hits}), "gpu_ms_p50": round(statistics.median([z["gpu"]["ms"] for z in both if z and z["gpu"]]), 2) if both else None})
        ms = [r["ms"] for r in hits]
        check("a pick's cost (CPU, this mesh)", True, {"ms_p50": round(statistics.median(ms), 2), "ms_max": round(max(ms), 2),
              "triangles": pg.evaluate(f"() => {lane}.__studioMesh.faces.length")})
        ball = next(r for r in hits if r["part"] == 1)
        # 2. the real mouse over the ball: the host has the person's point and "this" = the ball's node
        sc = pg.evaluate(f"() => {{ const r = {lane}.querySelector('.studio-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }}")
        pg.mouse.move(sc[0] + (ball["x"] + 1) / 2 * sc[2], sc[1] + (1 - ball["y"]) / 2 * sc[3], steps=4)
        h = human(lambda h: h.get("nodes") == ["ball"] and h.get("view") == "show")
        near = h and h.get("point") and max(abs(a - c) for a, c in zip(h["point"], ball["point"])) < 0.02
        check("the mouse over the ball: the agent reads the person's point on it and 'this' = the ball", bool(near), h)
        hm = pg.evaluate(f"() => {{ const m = {lane}.querySelector('.point-mark.human'); return m && !m.hidden }}")
        check("…and the person's mark is on the form", hm)
        pg.mouse.move(5, 5)
        h = human(lambda h: not h.get("point"))
        check("the mouse leaves the view: the pointing ends (back to the selection)", h is not None and not h.get("point"), h)
        # 3. the agent points at a place on the slab with a line: drawn there
        slab = next(r for r in hits if r["part"] == 0)
        lat = []
        for k in range(8):
            say = f"이 모서리를 조금 둥글게 {k}"
            t0 = time.perf_counter()
            agent("/api/presence", {"view": "show", "point": slab["point"], "nodes": ["show"], "say": say, "doing": "looking"})
            pg.wait_for_function(f"s => {{ const m = {lane}.querySelector('.point-mark.agent'); return m && !m.hidden && m.textContent === s }}", arg=say, timeout=5000)
            lat.append((time.perf_counter() - t0) * 1000)
        at = pg.evaluate(f"() => {{ const l = {lane}, m = l.querySelector('.point-mark.agent'), c = l.querySelector('.studio-canvas'); return [(parseFloat(m.style.left) - c.offsetLeft) / c.clientWidth, (parseFloat(m.style.top) - c.offsetTop) / c.clientHeight] }}")
        off = max(abs(at[0] - (slab["x"] + 1) / 2) * size[0], abs(at[1] - (1 - slab["y"]) / 2) * size[1])
        check("the agent's point is drawn at its place on the work, with its line", off < 1.0, {"off_px": round(off, 3)})
        check("…POST → on screen within 150 ms at p95", sorted(lat)[-1] < 150, {"ms_p50": round(statistics.median(lat), 1), "ms_max": round(max(lat), 1)})
        if shot:
            r = pg.evaluate(f"() => {{ const r = {lane}.getBoundingClientRect(); return {{ x: r.left, y: r.top, width: r.width, height: r.height }} }}")
            pg.screenshot(path=shot, clip=r)
        # 4. a pointing hand: aimed at the ball's place on the screen (the mirror the person sees), at 30 Hz
        # (where the view is on the screen now: the page's layout may have moved since)
        pg.evaluate(f"() => {lane}.scrollIntoView({{ block: 'center' }})"); time.sleep(0.3)
        sc = pg.evaluate(f"() => {{ const r = {lane}.querySelector('.studio-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }}")
        vw = pg.evaluate("() => [innerWidth, innerHeight]")
        ax, ay = (sc[0] + (ball["x"] + 1) / 2 * sc[2]) / vw[0], 1 - (sc[1] + (1 - ball["y"]) / 2 * sc[3]) / vw[1]
        frame = lambda aim, t: pg.evaluate("([c, t]) => window.__renatHandPoint(c, t)", [{"r.present": 1, "r.aim": aim, "r.ax": ax, "r.ay": ay}, t])
        mark = lambda: pg.evaluate(f"() => {{ const m = {lane}.querySelector('.point-mark.human'); return !!m && !m.hidden }}")
        under = pg.evaluate("([x, y]) => document.elementFromPoint(x * innerWidth, (1 - y) * innerHeight)?.closest('.lane')?.__data?.node ?? null", [ax, ay])
        frame(1, 10000); early = mark()
        for k in range(1, 6): frame(1, 10000 + k * 33.3)
        on = mark(); h = human(lambda h: h.get("nodes") == ["ball"])
        check("a pointing hand: nothing at the first frame, the person's mark after 80 ms, 'this' = the ball", (not early) and on and h and h.get("nodes") == ["ball"], {"first_frame": early, "after": on, "human": h, "lane_under": under, "sc_now": pg.evaluate(f"() => {{ const r = {lane}.querySelector('.studio-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }}"), "sc": sc})
        for k in range(6, 9): frame(0, 10000 + k * 33.3)
        off_mark = mark(); h = human(lambda h: not h.get("point"))
        check("the hand opens: the mark goes, the attention is the selection again", (not off_mark) and h is not None and not h.get("point"), h)
        check("no page error", not errors, errors[:5])
        check("the work did not change", agent("/api/work")["head"]["hash"] == before)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(res, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
