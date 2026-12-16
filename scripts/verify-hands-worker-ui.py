"""Hands off the page's thread (V2-IMPL-79), in the real workspace: MediaPipe Hand Landmarker in a worker
(src/ui/hand-worker.ts) against the same model on the page's own thread.
- the same photographs give the same landmarks in the worker as on the page (same delegate);
- pointing is told from other poses on real photographs (`aim`: pointing up high; victory and thumb up low);
- what reading hands costs the page's thread, from a moving picture of a hand as a camera stream at display rate:
  inline (detectForVideo on the page) vs worker (an ImageBitmap handed over) — this thread's time per frame, the
  display frames' intervals, frames with hands, the worker's latency;
- the model and runtime come from the page's own host only.

    python scripts/verify-hands-worker-ui.py <work-dir> <image-dir with pointing_up.jpg victory.jpg thumb_up.jpg> [--out e.json]
(software rendering here: the comparison is the point; absolute speeds are measured on the PC)
"""
import base64, json, re, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
work, imgs = Path(sys.argv[1]), Path(sys.argv[2])
out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
host = launch.split("/?")[0]
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
names = ["pointing_up", "victory", "thumb_up"]
urls = ["data:image/jpeg;base64," + base64.b64encode((imgs / f"{n}.jpg").read_bytes()).decode() for n in names]
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-background-networking"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        requests, errors = [], []
        pg.on("request", lambda r: requests.append(r.url))
        pg.context.on("request", lambda r: requests.append(r.url))
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#graph", timeout=120000)
        here = pg.evaluate("u => window.__renatHands(u, ['CPU'])", urls)
        there = pg.evaluate("u => window.__renatHandsWorker(u, ['CPU'])", urls)
        diff = max((abs(a - c) for r1, r2 in zip(here["results"], there["results"]) for l1, l2 in zip(r1["landmarks"], r2["landmarks"]) for a, c in zip(l1, l2)), default=None)
        same_n = [r["hands"] for r in here["results"]] == [r["hands"] for r in there["results"]]
        check("the worker finds the same hands with the same landmarks as the page (CPU both)", there["delegate"] == "CPU" and same_n and diff is not None and diff < 1e-4,
              {"delegates": [here["delegate"], there["delegate"]], "hands": [r["hands"] for r in there["results"]], "max_landmark_diff": diff})
        aim = {n: max(r["channels"]["l.aim"], r["channels"]["r.aim"]) for n, r in zip(names, there["results"])}
        check("pointing is told on real photographs: pointing up aims, victory and thumb up do not", aim["pointing_up"] > 0.55 and aim["victory"] < 0.35 and aim["thumb_up"] < 0.35, aim)
        cost = {how: pg.evaluate("([u, h]) => window.__renatHandCost(u, h, 5)", [urls[0], how]) for how in ("inline", "worker")}
        i, w = cost["inline"], cost["worker"]
        check("reading hands in the worker takes far less of the page's thread than inline", w["main_ms_p95"] < i["main_ms_p50"] / 5 and w["with_hands"] > 0, cost)
        print(json.dumps(cost)); check("…and the display frames come more evenly", (w["frame_gap_ms_p95"] or 1e9) <= (i["frame_gap_ms_p95"] or 0), {"inline_gap_p95": i["frame_gap_ms_p95"], "worker_gap_p95": w["frame_gap_ms_p95"]})
        others = sorted({u.split("/")[2] for u in requests if u.startswith("http") and not u.startswith(host)})
        check("nothing asked of any other host", not others, others)
        check("no page error", not errors, errors[:5])
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(res, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
