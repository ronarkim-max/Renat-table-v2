"""WAV export and captured moments in the real workspace (real Chrome, no AI).

    python scripts/verify-sound-out-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

The drone trial work (scripts/trials/drone-piece.ts, 60 s) → "WAV" downloads the whole piece (checked:
RIFF/float32, 2 channels, 48 kHz, 60 s, not silent) → playhead at 30 s → "붙잡기" with a name → the host
lists the capture (22–30 s, this revision) → an agent changes the work through the API → the capture's WAV,
downloaded from the list, is byte-identical to the export of the same range taken before the change.
"""
import json, re, struct, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-sound-ui-")); work = tmp / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/drone-piece.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
base = launch.split("/?")[0]
def req(path, body=None):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    r = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
    return urllib.request.urlopen(r).read()
def wav_info(b):
    assert b[:4] == b"RIFF" and b[8:12] == b"WAVE"
    fmt, ch, rate = struct.unpack("<HHI", b[20:28]); bits = struct.unpack("<H", b[34:36])[0]; n = struct.unpack("<I", b[40:44])[0] // (ch * bits // 8)
    peak = max(abs(x) for x in struct.unpack(f"<{min(n * ch, 400000)}f", b[44:44 + min(n * ch, 400000) * 4])) if fmt == 3 else None
    return {"format": "float" if fmt == 3 else "pcm", "channels": ch, "rate": rate, "bits": bits, "seconds": n / rate, "peak_first_part": peak}
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1400, "height": 900}, accept_downloads=True)
        pg.on("dialog", lambda d: d.accept("drift moment"))
        pg.goto(launch); pg.wait_for_selector("#export", timeout=10000); pg.wait_for_timeout(1500)
        with pg.expect_download(timeout=60000) as dl:
            pg.click("#export")
        info = wav_info(Path(dl.value.path()).read_bytes())
        h0 = json.loads(req("/api/work"))["head"]["hash"]
        check("the file name says which revision it is", dl.value.suggested_filename == f"Drone trial-{h0[:8]}.wav", dl.value.suggested_filename)
        check("WAV downloads the whole piece: float32, 2 ch, 48 kHz, 60 s, not silent", info["format"] == "float" and info["channels"] == 2 and info["rate"] == 48000 and abs(info["seconds"] - 60) < 1e-6 and info["peak_first_part"] > 0.01, info)
        pg.evaluate("() => { const t = document.getElementById('time'); t.value = '500'; t.dispatchEvent(new Event('input', { bubbles: true })) }"); pg.wait_for_timeout(300)
        pg.click("#capture"); pg.wait_for_timeout(800)
        caps = json.loads(req("/api/captures"))
        c = caps[0] if caps else {}
        head = json.loads(req("/api/work"))["head"]
        check("capture: the 8 s before the playhead (22–30 s), this revision", len(caps) == 1 and c.get("label") == "drift moment" and abs(c["from_s"] - 22) < 1e-6 and abs(c["to_s"] - 30) < 1e-6 and c["hash"] == head["hash"], c)
        before = req("/api/export.wav?from=22&to=30")
        # change the work (an agent edit through the API; the agent token may not commit as a person)
        w = json.loads(req("/api/work"))
        r = json.loads(req("/api/commit", {"commandId": "snd-edit", "expectedRevision": w["head"]["revision"], "expectedHash": w["head"]["hash"], "origin": "ai:verify", "label": "detune", "ops": [{"op": "setParam", "node": "d3", "param": "freq", "value": 90}]}))
        check("the work changes after the capture", r.get("ok") is True and req("/api/export.wav?from=22&to=30") != before)
        pg.reload(); pg.wait_for_selector("#captures a.wav", timeout=10000)
        with pg.expect_download(timeout=60000) as dl2:
            pg.click("#captures a.wav")
        got = Path(dl2.value.path()).read_bytes()
        check("the capture's file name keeps its label and the captured revision", dl2.value.suggested_filename == f"drift moment-{c['hash'][:8]}.wav", dl2.value.suggested_filename)
        check("the capture's WAV from the list = the export of that range before the change (byte-identical)", got == before, {"bytes": len(got)})
        # how loud: the button measures on the host and says it (nothing changes)
        pg.click("#loudness"); pg.wait_for_selector("#toast:has-text('LUFS')", timeout=60000)
        t = pg.locator("#toast").text_content() or ""
        check("the loudness button says the LUFS, the true peak and a gain toward -16 LUFS", "LUFS" in t and "dBTP" in t and "출력 이득" in t, t)
        if shot: pg.screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
