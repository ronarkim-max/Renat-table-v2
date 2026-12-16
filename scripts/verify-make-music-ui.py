"""USABLE_RELEASE §3: a piece made in the page from an empty folder (default: work type 1, electronic music).

    python scripts/verify-make-music-ui.py [--piece scripts/pieces/X.act --nodes N --edit OLD NEW --look NODE]
                                           [--chrome PATH] [--out evidence.json] [--wav-dir DIR]

A new folder → the host makes a new work → in the page: the piece written in the Act panel and applied → sound on,
play (the audio thread runs it) → the WAV link gives the whole piece → the person changes the echo's feedback in the
Act text → a new WAV differs → the host stops, a new one opens the folder → the work and its sound are the same.
The WAVs are kept for a person to listen to (nobody has listened yet: the measures are not a judgement of taste).
"""
import hashlib, json, re, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, wav_dir = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), Path(arg("--wav-dir", tempfile.mkdtemp(prefix="renat-wav-")))
wav_dir.mkdir(parents=True, exist_ok=True)
PIECE_FILE = ROOT / arg("--piece", "scripts/pieces/pulse-lattice.act")
PIECE = PIECE_FILE.read_text()
TITLE = re.search(r'^title "([^"]+)"', PIECE, re.M).group(1)
NODES = int(arg("--nodes", "7"))
EDIT = (sys.argv[sys.argv.index("--edit") + 1], sys.argv[sys.argv.index("--edit") + 2]) if "--edit" in sys.argv else ("feedback=0.55", "feedback=0.8")
LOOK = arg("--look")  # a moving node to look at (its points over time), for works with motion
STEM = PIECE_FILE.stem
work = Path(tempfile.mkdtemp(prefix="renat-make-")) / TITLE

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
    b = pg.evaluate("async () => { const r = await fetch(document.getElementById('export').href); const a = new Uint8Array(await r.arrayBuffer()); return Array.from(a.slice(0, 44)).concat([a.length]) }")
    n = b[-1]
    data = pg.evaluate("async () => { const r = await fetch(document.getElementById('export').href); const a = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return btoa(s) }")
    import base64
    raw = base64.b64decode(data); (wav_dir / name).write_bytes(raw)
    return raw, n

t0 = time.time()
srv, launch = host()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#act-text", timeout=15000)
        check("an empty folder opens as a new, empty work", "new work" not in launch and pg.locator("#graph g.gnode").count() == 0)
        pg.fill("#act-text", PIECE); pg.click("#act-apply"); pg.wait_for_timeout(6000)
        n = pg.locator("#graph g.gnode").count()
        check(f"the piece written in the Act panel is in the work ({NODES} nodes)", n == NODES, n)
        st = pg.evaluate("async () => { const r = await (await fetch('/api/render')).json(); return Object.fromEntries(Object.entries(r.nodes).map(([k, v]) => [k, v.status === 'ok' || v.status === 'cached' ? 'ok' : (v.error || v.status)])) }")
        check("every node renders (no node failed)", all(v == "ok" for v in st.values()), {k: v for k, v in st.items() if v != "ok"} or len(st))
        if LOOK:
            png = pg.evaluate("async n => { const r = await fetch('/api/look?view=motion&frames=6&node=' + n); const a = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return [r.status, btoa(s)] }", LOOK)
            import base64
            raw = base64.b64decode(png[1]); (wav_dir / f"{STEM}-motion.png").write_bytes(raw)
            check(f"the moving form ({LOOK}) can be seen over time (its points at six times)", png[0] == 200 and raw[:4] == b"\x89PNG", {"bytes": len(raw)})
        pg.click("#sound"); pg.wait_for_timeout(3000); pg.click("#play"); pg.wait_for_timeout(1500)
        perf = pg.evaluate("window.__renatPerf(4)")
        check("sound on and playing: the audio thread runs the piece", perf["audio_state"] == "running", perf)
        raw1, n1 = wav(pg, f"{STEM}-1.wav")
        dur = float(re.search(r"duration=([\d.]+)", PIECE).group(1))
        check(f"the WAV link gives the whole piece (RIFF, {dur:g} s stereo float)", raw1[:4] == b"RIFF" and n1 >= dur * 48000 * 2 * 4, {"bytes": n1})
        text = pg.input_value("#act-text")
        check(f"the Act panel shows the work as text, with the value to edit ({EDIT[0]})", EDIT[0] in text)
        pg.fill("#act-text", text.replace(EDIT[0], EDIT[1])); pg.click("#act-apply"); pg.wait_for_timeout(5000)
        raw2, _ = wav(pg, f"{STEM}-2-edited.wav")
        check(f"the person's edit ({EDIT[0]} → {EDIT[1]}) changes the sound", hashlib.sha256(raw1).digest() != hashlib.sha256(raw2).digest())
        b.close()
    srv.terminate(); srv.wait()
    srv, launch = host()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#act-text", timeout=15000); pg.wait_for_timeout(4000)
        raw3, _ = wav(pg, f"{STEM}-3-reopened.wav")
        check("reopened by a new host: same nodes, same sound as before closing", pg.locator("#graph g.gnode").count() == NODES and raw3 == raw2)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps, "seconds": round(time.time() - t0, 1), "wavs": str(wav_dir), "work": str(work)}
print(json.dumps(res, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
