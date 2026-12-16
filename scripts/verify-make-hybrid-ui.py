"""USABLE_RELEASE §3, work type 6 (hard to classify), made in the page from an empty folder, with an agent.

    python scripts/verify-make-hybrid-ui.py [--chrome PATH] [--out evidence.json] [--wav-dir DIR]

*Murmur*: a drone, a slab and a heap of pebbles, written in the Act panel by the person → an agent (this script with
the work's agent token: no human cookie) proposes a capability Table does not have, a flock of birds on Mesa
(open source; the adapter from scripts/trials/lce-flock.ts, made by the development session) → it shows in the
page's proposals while the person keeps working → the person measures it before applying, then applies it (the
agent cannot) → in the Act text the person makes the flock's togetherness the drone's brightness and its crowding
push the pebbles → every node renders, the WAV is the piece → the person calms the flock into one body (alignment
0.08 → 0.3) and the sound changes → a new host reopens the folder: same work, same sound, nothing else running.
Neither artificial life nor a voice made of it nor stones pushed by a crowd is a kind of work Table was built for.
"""
import base64, json, os, re, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, shot, wav_dir = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--shot"), Path(arg("--wav-dir", tempfile.mkdtemp(prefix="renat-wav-")))
wav_dir.mkdir(parents=True, exist_ok=True)
tmp = Path(tempfile.mkdtemp(prefix="renat-make-")); work = tmp / "Murmur"
PIECE = (ROOT / "scripts/pieces/murmur.act").read_text()
t0 = time.time()
# the agent's material: the sealed bundle the development session made (its dependencies resolve on proposal)
subprocess.run(["node", str(ROOT / "scripts/trials/lce-flock.ts"), str(tmp / "bundle-work")], check=True, stdout=subprocess.DEVNULL,
               env={**os.environ, "BUNDLE_OUT": str(tmp / "bundle.json")})
bundle = json.loads((tmp / "bundle.json").read_text())

def host():
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    line = srv.stdout.readline()
    if "new work" in line: line = srv.stdout.readline()
    return srv, re.search(r"(http://\S+/\?k=[\w-]+)", line).group(1)

def agent(launch, path, body):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    rq = urllib.request.Request(launch.split("/?")[0] + path, data=json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
    try: return json.load(urllib.request.urlopen(rq, timeout=600))
    except urllib.error.HTTPError as e: return {"http": e.code, **json.loads(e.read() or b"{}")}

steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)

def wav(pg, name):
    data = pg.evaluate("async () => { const r = await fetch(document.getElementById('export').href); const a = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768)); return btoa(s) }")
    raw = base64.b64decode(data); (wav_dir / name).write_bytes(raw); return raw

def act(pg, edit):
    pg.click("#act-load"); pg.wait_for_timeout(800)
    pg.fill("#act-text", edit(pg.input_value("#act-text"))); pg.click("#act-apply"); pg.wait_for_timeout(6000)
    return pg.locator("#act-result").text_content()

nodes = lambda pg: pg.evaluate("async () => Object.keys((await (await fetch('/api/work')).json()).content.nodes)")
status = lambda pg: pg.evaluate("async () => { const r = await (await fetch('/api/render')).json(); return Object.fromEntries(Object.entries(r.nodes).map(([k, v]) => [k, v.status === 'ok' || v.status === 'cached' ? 'ok' : (v.error || v.status)])) }")

srv, launch = host()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#act-text", timeout=15000)
        pg.fill("#act-text", PIECE); pg.click("#act-apply"); pg.wait_for_timeout(6000)
        check("the drone, the slab and the pebbles, written in the Act panel, are the work (7 nodes)", len(nodes(pg)) == 7, nodes(pg))
        ta = time.time()
        pr = agent(launch, "/api/proposals", {"intent": "a flock I can calm into one body or scatter; its togetherness is the brightness; crowding pushes the pebbles",
                                              "origin": "ai:dev-session", "files": bundle["files"],
                                              "suggest": {"node": {"id": "flock", "label": "Flock", "params": {}}, "connect": [{"from": {"node": "wind", "port": "out"}, "to": {"node": "$new", "port": "wind"}}]}})
        check("an agent proposes the flock (Mesa, open source) and Table validates it in isolation", pr.get("status") == "validated",
              {"status": pr.get("status"), "error": pr.get("error"), "seconds": round(time.time() - ta, 1), "dependencies": (pr.get("evidence") or {}).get("dependencies")})
        pid = pr.get("id")
        pg.wait_for_selector(f'#proposals [data-apply="{pid}"]', timeout=20000)
        check("it shows in the page's proposals while the person works (no reload)", pg.locator(f'#proposals [data-apply="{pid}"]').count() == 1)
        denied = agent(launch, f"/api/proposals/{pid}/apply", {"by": "ai"})
        check("the agent cannot apply it: applying is the person's decision", denied.get("http") == 403, denied)
        pg.click(f'#proposals [data-trial="{pid}"]'); pg.wait_for_timeout(15000)
        trial = pg.locator("#proposals .prop").first.text_content()
        check("the person measures it before applying (a copy of the work; nothing changes)", len(nodes(pg)) == 7 and ("together" in trial or "crowd" in trial or "출력" in trial), trial[-300:])
        pg.click(f'#proposals [data-apply="{pid}"]'); pg.wait_for_timeout(8000)
        check("the person applies it: the flock is a node of the work", "flock" in nodes(pg), nodes(pg))
        res = act(pg, lambda t: t + "\nflock.together -> drone.k1\nflock.crowd -> show.s1\n")
        w = pg.evaluate("async () => (await (await fetch('/api/work')).json()).content.edges")
        es = list(w.values()) if isinstance(w, dict) else w
        wired = {(e["from"]["node"], e["from"]["port"], e["to"]["node"], e["to"]["port"]) for e in es}
        check("in the Act text the person makes togetherness the brightness and crowding the push",
              ("flock", "together", "drone", "k1") in wired and ("flock", "crowd", "show", "s1") in wired, res)
        st = status(pg)
        check("every node renders, the flock in its sandbox included", all(v == "ok" for v in st.values()), {k: v for k, v in st.items() if v != "ok"} or len(st))
        raw1 = wav(pg, "murmur-1.wav")
        check("the WAV link gives the whole piece (8 s)", raw1[:4] == b"RIFF" and len(raw1) >= 8 * 48000 * 2 * 4, {"bytes": len(raw1)})
        # the flock's own view, drawn in its sandboxed page from its outputs; dragging it up asks for one body
        pg.click("#layout"); pg.wait_for_timeout(1500)
        gn = pg.locator("#graph g.gnode")
        node = next(gn.nth(i) for i in range(gn.count()) if gn.nth(i).locator("text").first.text_content() == "Flock")
        node.locator("rect").first.click(position={"x": 40, "y": 12}); pg.wait_for_timeout(3000)
        live = lambda: next(f for f in pg.frames if f != pg.main_frame and not f.is_detached() and "뭉침" in (f.content() or ""))
        seen = None
        for _ in range(15):
            try: seen = live().evaluate("() => document.getElementById('t').textContent"); break
            except Exception: pg.wait_for_timeout(1000)
        check("the flock's own view (a page it ships) draws its togetherness and crowding over time, read-only", seen is not None and "붐빔" in seen, seen)
        a0 = pg.evaluate("async () => (await (await fetch('/api/work')).json()).content.nodes.flock.params.alignment ?? null")
        cv = pg.locator('.panel[data-panel=widget] iframe').first
        cv.scroll_into_view_if_needed(timeout=5000); pg.wait_for_timeout(1500)
        # wait until the inspector holds still (no frame has been rebuilt for 2 s)
        pg.evaluate("() => { window.__ready = Date.now(); addEventListener('message', e => { if (e.data && e.data.type === 'ready') window.__ready = Date.now() }) }")
        for _ in range(30):
            if pg.evaluate("Date.now() - window.__ready") > 2000: break
            pg.wait_for_timeout(500)
        bb = cv.bounding_box(timeout=3000); x, y = bb["x"] + bb["width"] / 2, bb["y"] + 130  # low on the drawing (150 px tall)
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x, bb["y"] + 15, steps=8); pg.wait_for_timeout(300); pg.mouse.up(); pg.wait_for_timeout(3000)
        a1 = pg.evaluate("async () => (await (await fetch('/api/work')).json()).content.nodes.flock.params.alignment ?? null")
        check("dragging the view up asks for a more aligned flock, and the work records it", a1 is not None and a1 > (a0 if a0 is not None else 0.08) + 0.1, {"alignment": [a0, a1]})
        if shot: pg.screenshot(path=shot)
        res2 = act(pg, lambda t: re.sub(r"^(flock = \w+\()", r"\1alignment=0.3, ", re.sub(r"(^flock = [^\n]*?)alignment=[\d.]+, ?", r"\1", t, flags=re.M), flags=re.M))
        al = pg.evaluate("async () => (await (await fetch('/api/work')).json()).content.nodes.flock.params.alignment")
        raw2 = wav(pg, "murmur-2-one-body.wav")
        check("the person sets the flock exactly in the Act text (alignment 0.3) and the sound differs from before the flock was aligned", al == 0.3 and raw2 != raw1, {"alignment": al, "result": res2})
        b.close()
    srv.terminate(); srv.wait()
    srv, launch = host()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#act-text", timeout=15000); pg.wait_for_timeout(4000)
        raw3 = wav(pg, "murmur-3-reopened.wav")
        check("reopened by a new host with no agent: same nodes, same sound", len(nodes(pg)) == 8 and raw3 == raw2)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps, "seconds": round(time.time() - t0, 1), "wavs": str(wav_dir)}
print(json.dumps(res, indent=1, ensure_ascii=False))
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False))
sys.exit(0 if ok else 1)
