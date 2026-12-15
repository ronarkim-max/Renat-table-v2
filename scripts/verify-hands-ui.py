"""Hands in the real workspace (V2-IMPL-75): MediaPipe Hand Landmarker served with the page (runtime + pinned model),
run in a browser on still photographs of hands with known poses, through the same tracker the camera uses. Checks the
model loads from the page (no other host), finds the hands, and that the channels mean what they say: in "pointing
up" the index is straight and the others folded; in "victory" index and middle straight, ring and pinky folded; in
"thumb up" the four fingers folded. Software rendering: a functional check; speed is measured on the PC.

    python scripts/verify-hands-ui.py <work-dir> <image-dir with pointing_up.jpg victory.jpg thumb_up.jpg> [--out e.json]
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
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"])
        pg = b.new_page()
        requests, errors = [], []
        pg.on("request", lambda r: requests.append(r.url))
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#time", timeout=120000)
        urls = ["data:image/jpeg;base64," + base64.b64encode((imgs / f"{n}.jpg").read_bytes()).decode() for n in names]
        r = pg.evaluate("urls => window.__renatHands(urls, ['CPU'])", urls)  # software GPU: the CPU delegate (the PC uses its GPU)
        check("the hand model loads from the page and runs", r is not None, r and r.get("delegate"))
        res = dict(zip(names, r["results"])) if r else {}
        check("each photograph: one hand found", all(res[n]["hands"] == 1 for n in names), {n: res[n]["hands"] for n in names} if res else None)
        def fingers(n):
            c = res[n]["channels"]; side = "l" if c["l.present"] > c["r.present"] else "r"
            return {f: round(c[f"{side}.{f}"], 2) for f in ["thumb", "index", "middle", "ring", "pinky", "open", "pinch"]}
        F = {n: fingers(n) for n in names} if res else {}
        if F:
            pu, vi, tu = F["pointing_up"], F["victory"], F["thumb_up"]
            check("pointing up: the index straight, middle/ring/pinky folded", pu["index"] < 0.3 and min(pu["middle"], pu["ring"], pu["pinky"]) > pu["index"] + 0.25, pu)
            check("victory: index and middle straight, ring and pinky folded", max(vi["index"], vi["middle"]) < 0.3 and min(vi["ring"], vi["pinky"]) > max(vi["index"], vi["middle"]) + 0.25, vi)
            check("thumb up: the four fingers folded, the hand closed", min(tu["index"], tu["middle"], tu["ring"], tu["pinky"]) > 0.35 and tu["open"] < pu["open"] + 0.2, tu)
        check("nothing fetched from another host (runtime and model served with the page)", all(u.startswith(host) or u.startswith("data:") for u in requests), [u for u in requests if not (u.startswith(host) or u.startswith("data:"))][:5])
        check("no page error", not errors, errors[:3])
        steps.append({"step": "milliseconds per photograph (software: not a speed measurement)", "passed": True, "detail": {n: round(res[n]["ms"]) for n in names} if res else None})
        b.close()
finally:
    srv.terminate()
res_ = {"ok": ok, "steps": steps}
print(json.dumps(res_, indent=1))
if out: Path(out).parent.mkdir(parents=True, exist_ok=True); Path(out).write_text(json.dumps(res_, indent=1))
sys.exit(0 if ok else 1)
