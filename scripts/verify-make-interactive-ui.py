"""USABLE_RELEASE §3, work type 5 (interactive, sensor-driven), made in the page from an empty folder.

    python scripts/verify-make-interactive-ui.py [--chrome PATH] [--out evidence.json] [--wav-dir DIR]

*Listening Glass*: a glass form and a hum, written in the Act panel → the audience is recorded ("녹음": Chrome's
fake microphone, a beep each second) → in the Act text the person makes the take live, takes its level through a
hold into the glass's swell, and rings it through a narrow filter → sound on, live input on: the swell the view
reads from the audio thread rises with the room's sound, and falls away when it is off → to keep the performance,
the person puts the recorded audience into the piece (live 0, offset 0) → the WAV now rings, and the rendered
swell moves with it → a new host reopens the folder: same work, same sound.
A real microphone and camera are the owner's check (USABLE_RELEASE §4); this is the same path with Chrome's.
"""
import base64, hashlib, json, re, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, wav_dir = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), Path(arg("--wav-dir", tempfile.mkdtemp(prefix="renat-wav-")))
wav_dir.mkdir(parents=True, exist_ok=True)
work = Path(tempfile.mkdtemp(prefix="renat-make-")) / "Listening Glass"
PIECE = (ROOT / "scripts/pieces/lumen-drift.act").read_text().replace('"Lumen Drift"', '"Listening Glass"')
ARGS = ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"]
TAPS = """(() => { const post = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) {
  try { if (m && m.type === 'plan') window.__plan = m.plan; if (m && m.type === 'taps') window.__tapBuf = m.buffer } catch {} ; return post.call(this, m, ...r) } })()"""

def host():
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    line = srv.stdout.readline()
    if "new work" in line: line = srv.stdout.readline()
    return srv, re.search(r"(http://\S+/\?k=[\w-]+)", line).group(1)

steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)

def wav(pg, name):
    data = pg.evaluate("async () => { const r = await fetch(document.getElementById('export').href); const a = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return btoa(s) }")
    raw = base64.b64decode(data); (wav_dir / name).write_bytes(raw)
    return raw

def peak(raw):  # the WAV's loudest sample (float32 stereo after a 44-byte header)
    import array
    a = array.array("f"); a.frombytes(raw[44:44 + (len(raw) - 44) // 4 * 4])
    return max((abs(x) for x in a), default=0)

def act(pg, edit):
    pg.click("#act-load"); pg.wait_for_timeout(800)
    text = edit(pg.input_value("#act-text"))
    pg.fill("#act-text", text); pg.click("#act-apply"); pg.wait_for_timeout(5000)
    return pg.locator("#act-result").text_content()

def nodes(pg):
    return pg.evaluate("async () => Object.keys((await (await fetch('/api/work')).json()).content.nodes)")

t0 = time.time()
srv, launch = host()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=ARGS)
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.add_init_script(TAPS)
        pg.goto(launch); pg.wait_for_selector("#act-text", timeout=15000)
        pg.fill("#act-text", PIECE); pg.click("#act-apply"); pg.wait_for_timeout(5000)
        check("the glass and its hum, written in the Act panel, are the work (7 nodes)", len(nodes(pg)) == 7, nodes(pg))
        before = set(nodes(pg))
        pg.click("#record"); pg.wait_for_timeout(2300); pg.click("#record"); pg.wait_for_timeout(2500)
        new = [k for k in nodes(pg) if k not in before]
        check("the audience is recorded from the microphone (a take)", len(new) == 1, new)
        take = new[0] if new else "take"

        def wire(t):
            t = re.sub(rf'^({take} = take\(.*?)\) @audio$', r'\1, live=1, offset_s=3600) @audio', t, flags=re.M)
            t = t.replace("breath.out -> form.swell\n", "").replace("hum.out1 -> spk.left\n", "").replace("hum.out1 -> spk.right\n", "")
            return t + f"""
lvl = to_control(mode="peak")
hold = slew(time_s=0.005, fall_s=1.5) @control
ring = filter(type="bandpass", freq=1320, q=30)
{take}.out -> lvl.in; lvl.out -> hold.in; hold.out -> form.swell
both = mix(g2=4)
{take}.out -> ring.in; hum.out1 -> both.in1; ring.out -> both.in2
both.out -> spk.left; both.out -> spk.right
"""
        res = act(pg, wire)
        n = nodes(pg)
        check("the person wires the audience in the Act text: live take → level → hold → the glass's swell, and a ring mixed with the hum", {"lvl", "hold", "ring", "both"} <= set(n) and len(n) == 12, {"nodes": n, "result": res})
        st = pg.evaluate("async () => { const r = await (await fetch('/api/render')).json(); return Object.fromEntries(Object.entries(r.nodes).map(([k, v]) => [k, v.status === 'ok' || v.status === 'cached' ? 'ok' : (v.error || v.status)])) }")
        check("every node renders (no node failed)", all(v == "ok" for v in st.values()), {k_: v for k_, v in st.items() if v != "ok"} or len(st))
        raw0 = wav(pg, "listening-glass-0-unplayed.wav")
        check("the WAV has the hum before the audience is in the piece", peak(raw0) > 0.02, {"peak": round(peak(raw0), 4)})
        pg.goto(launch.split("/?")[0] + "/"); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(1500)
        pg.click("#sound"); pg.wait_for_timeout(1500); pg.click("#play"); pg.wait_for_timeout(800)
        taps = pg.evaluate("(window.__plan && window.__plan.taps) || []")
        k = next((i for i, t in enumerate(taps) if t.get("view") == "form" and t.get("input") == "swell"), -1)
        check("the live view reads the glass's swell from the audio thread", k >= 0 and pg.evaluate("!!window.__tapBuf"), [(t.get("view"), t.get("input")) for t in taps])
        def swell(ms):
            vals = []
            for _ in range(ms // 100):
                pg.wait_for_timeout(100); vals.append(pg.evaluate("i => new Float64Array(window.__tapBuf)[4 + i]", k))
            return vals
        s0 = swell(1000)
        pg.click("#live-in"); pg.wait_for_timeout(600)
        s1 = swell(2500)
        perf = pg.evaluate("window.__renatPerf(2)")
        pg.click("#live-in"); pg.wait_for_timeout(600)
        s2 = swell(3000)
        check("without the live input the glass does not swell", s0 and max(s0) < 1e-6, {"max": max(s0, default=None)})
        check("with the live input the glass swells with the room's sound", s1 and max(s1) > 0.05, {"max": round(max(s1, default=0), 3), "values": [round(v, 3) for v in s1], "perf": perf})
        check("live input off: the swell falls away (the hold's fall)", s2 and s2[-1] < 0.1 * max(s1, default=1), {"values": [round(v, 3) for v in s2]})
        # keep the performance: the recorded audience goes into the piece
        res = act(pg, lambda t: re.sub(r", live=1, offset_s=3600\)", ")", re.sub(r"(live=1|offset_s=3600)(, )?", "", t)))
        w = pg.evaluate("async n => (await (await fetch('/api/work')).json()).content.nodes[n].params", take)
        check("the person keeps the performance: the recorded audience is in the piece (live 0, offset 0)", w.get("live") == 0 and w.get("offset_s") == 0, {"params": {k_: w.get(k_) for k_ in ("live", "offset_s")}, "result": res})
        raw1 = wav(pg, "listening-glass-1-kept.wav")
        lane = pg.evaluate("async () => (await (await fetch('/api/lane?node=hold&port=out&points=200')).json())")
        vals = [lane.get("max", 0)]
        check("the final WAV rings with the audience (louder than without it), and the rendered swell moves with it",
              raw1[:4] == b"RIFF" and raw1 != raw0 and peak(raw1) > peak(raw0) and vals and max(vals) > 0.05,
              {"peak_without": round(peak(raw0), 4), "peak_with": round(peak(raw1), 4), "swell_max": round(max(vals, default=0), 3), "lane_keys": list(lane)[:5]})
        b.close()
    srv.terminate(); srv.wait()
    srv, launch = host()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=ARGS)
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#act-text", timeout=15000); pg.wait_for_timeout(4000)
        raw2 = wav(pg, "listening-glass-2-reopened.wav")
        check("reopened by a new host: same nodes, same sound", len(nodes(pg)) == 12 and raw2 == raw1)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps, "seconds": round(time.time() - t0, 1), "wavs": str(wav_dir)}
print(json.dumps(res, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
