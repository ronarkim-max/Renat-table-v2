"""A sensor take in the real workspace (real Chrome with its fake microphone, no AI).

    python scripts/verify-record-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

The drone trial work → "녹음" (Chrome's fake microphone: a test tone) for ~1.5 s → "녹음 멈춤" → the take is kept
beside the work (assets/<sha256>.f32, byte-identical when fetched back, not silent) and a `take` node holding only
its hash is committed as the person's edit → the host renders it (a lane with sound in it) → the agent token may
not record → undo removes the node, the take file stays → realtime playback can listen to the take alone → the camera gives two control takes (brightness, movement)
in one command, undone in one step → reopening the host keeps it all.
"""
import hashlib, json, re, struct, subprocess, sys, tempfile, urllib.error, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-record-ui-")); work = tmp / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/drone-piece.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
def host():
    s = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    l = re.search(r"(http://\S+/\?k=[\w-]+)", s.stdout.readline()).group(1)
    return s, l, l.split("/?")[0]
srv, launch, base = host()
def req(path, body=None, raw=None, ctype="application/json"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
    r = urllib.request.Request(base + path, data=data, headers={"x-renat-token": token, "content-type": ctype})
    try:
        with urllib.request.urlopen(r) as x: return x.status, x.read()
    except urllib.error.HTTPError as e: return e.code, e.read()
def get(path):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return urllib.request.urlopen(urllib.request.Request(base + path, headers={"x-renat-token": token})).read()
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        # what the audio thread says back (as verify-monitor-ui.py)
        pg.add_init_script("""(() => { window.__in = []; const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
          Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { d.set.call(this, e => { try { if (e.data && e.data.type && e.data.type !== 'time') window.__in.push(e.data) } catch {} ; return f(e) }) }, get() { return d.get.call(this) } }) })()""")
        pg.goto(launch); pg.wait_for_selector("#record", timeout=10000); pg.wait_for_timeout(1500)
        before = set(json.loads(get("/api/work"))["content"]["nodes"])
        pg.click("#record"); pg.wait_for_timeout(1600)
        check("recording shows it is on", pg.get_attribute("#record", "aria-pressed") == "true")
        pg.click("#record"); pg.wait_for_timeout(1500)
        w = json.loads(get("/api/work")); nodes = w["content"]["nodes"]
        new = [k for k in nodes if k not in before]
        n = nodes[new[0]] if len(new) == 1 else {}
        h = (n.get("params") or {}).get("asset", "")
        check("one take node committed, holding only the take's hash, in the audio domain", len(new) == 1 and re.fullmatch(r"[0-9a-f]{64}", h) and n.get("domain") == "audio", {"new": new, "params": n.get("params")})
        f = work / "assets" / f"{h}.f32"
        data = f.read_bytes() if f.exists() else b""
        rate = (n.get("params") or {}).get("rate_hz", 0)
        xs = struct.unpack(f"<{len(data) // 4}f", data) if data else ()
        check("the take is kept beside the work, named by its sha256, ~1.5 s long, not silent",
              data and hashlib.sha256(data).hexdigest() == h and 0.8 < len(xs) / rate < 3 and max(abs(x) for x in xs) > 0.01,
              {"seconds": len(xs) / rate if rate else None, "rate": rate, "peak": max((abs(x) for x in xs), default=0)})
        check("fetched back byte-identical", get(f"/api/assets/{h}") == data)
        lane = json.loads(get(f"/api/lane?node={new[0]}&port=out&points=50")) if new else {}
        check("the host renders the take: sound in its lane", lane.get("max", 0) > 0.01, {"min": lane.get("min"), "max": lane.get("max")})
        code, body = req("/api/assets", raw=b"\0\0\0\0", ctype="application/octet-stream")
        check("the agent token may not record a take (403)", code == 403, code)
        pg.click("#undo"); pg.wait_for_timeout(800)
        check("undo removes the node; the take file stays", new and new[0] not in json.loads(get("/api/work"))["content"]["nodes"] and f.exists())
        pg.click("#redo"); pg.wait_for_timeout(800)
        # realtime: the worklet plays the take from the batch side (it is an external there); listen to just it
        pg.click("#sound"); pg.wait_for_timeout(1500)
        pg.locator("#graph g.gnode").filter(has=pg.locator("text", has_text=re.compile(r"^녹음 ")) ).first.locator("rect").first.click(position={"x": 60, "y": 15}); pg.wait_for_timeout(300)
        pg.locator("#inspector button.listen").click(); pg.wait_for_timeout(1000)
        mon = [m for m in pg.evaluate("window.__in || []") if m.get("type") == "monitor"]
        check("realtime playback: the audio thread confirms listening to the take", bool(mon) and mon[-1].get("ok") and mon[-1].get("node") == new[0], mon[-1:] if mon else None)
        check("no error shown", "bad" not in (pg.get_attribute("#toast", "class") or ""), pg.locator("#toast").text_content())
        # the camera: brightness and movement as two control takes (60/s), one command
        pg.click("#sound")  # sound off (back to the editing state)
        before2 = set(json.loads(get("/api/work"))["content"]["nodes"])
        pg.click("#camera"); pg.wait_for_timeout(2200)
        check("camera shows it is on", pg.get_attribute("#camera", "aria-pressed") == "true")
        pg.click("#camera"); pg.wait_for_timeout(1500)
        w2 = json.loads(get("/api/work")); n2 = w2["content"]["nodes"]
        cams = [n2[k] for k in n2 if k not in before2]
        series = {}
        for c in cams:
            h2 = c["params"]["asset"]; b2 = (work / "assets" / f"{h2}.f32").read_bytes()
            series[c["label"].rsplit(" ", 1)[0]] = struct.unpack(f"<{len(b2) // 4}f", b2)
        # (the camera's channels grew from brightness and movement to the body's: 8 takes since; these two are among them)
        lum = next((v for k, v in series.items() if k.endswith("밝기")), ())
        mov = next((v for k, v in series.items() if "움직임" in k and not k.endswith("확실도")), ())
        check("camera: control takes at 60/s in one command, brightness and movement among them",
              len(cams) >= 2 and all(c.get("domain") == "control" and c["params"]["rate_hz"] == 60 for c in cams) and 60 < len(lum) < 200 and len(mov) == len(lum),
              {"labels": [c["label"] for c in cams], "samples": len(lum)})
        check("brightness in 0..1, the fake camera's picture moves (movement > 0)", lum and 0 < min(lum) <= max(lum) <= 1 and max(mov) > 0.001,
              {"brightness": [round(min(lum), 4), round(max(lum), 4)] if lum else None, "movement_max": round(max(mov), 4) if mov else None})
        pg.click("#undo"); pg.wait_for_timeout(800)
        check("one undo removes both camera nodes", not (set(json.loads(get("/api/work"))["content"]["nodes"]) - before2))
        pg.click("#redo"); pg.wait_for_timeout(800)
        if shot: pg.screenshot(path=shot)
        b.close()
    srv.terminate(); srv.wait()
    srv, launch, base = host()
    lane2 = json.loads(get(f"/api/lane?node={new[0]}&port=out&points=50")) if new else {}
    check("after reopening the host: the take node renders the same", lane2.get("max") == lane.get("max") and lane2.get("min") == lane.get("min"))
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
