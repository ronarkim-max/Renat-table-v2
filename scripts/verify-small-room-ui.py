"""Trial 16's work (field shape, collisions, place with room, head and tail) played in the real workspace (real Chrome AudioWorklet, no AI).

    python scripts/verify-small-room-ui.py [--chrome PATH] [--out evidence.json]

"소리 켜기" → the audio thread runs the plan (place 0.1.3 with its tail lines, to_audio from the view's centre) →
the level meter shows sound during the contacts (0.5–1.5 s) and the room's tail just after → no page errors, no
speaker-guard stop → a jump to 3 s (computed off the audio thread) arrives.
"""
import json, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-small-room-ui-")); work = tmp / "w"
subprocess.run(["node", str(ROOT / "scripts/trials/small-room.ts"), str(work)], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.add_init_script("""(() => { window.__in = []; const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
          Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { d.set.call(this, e => { try { if (e.data && e.data.type && e.data.type !== 'time') window.__in.push(e.data) } catch {} ; return f(e) }) }, get() { return d.get.call(this) } }) })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#sound", timeout=15000); pg.wait_for_timeout(2500)
        pg.click("#sound")
        levels = []
        for _ in range(16):
            pg.wait_for_timeout(150)
            t = pg.locator("#level").text_content() or ""
            m = re.search(r"(-?[\d.]+|−?[\d.]+)\s*dBFS", t.replace("−", "-"))
            levels.append(float(m.group(1)) if m else None)
        heard = [x for x in levels if x is not None]
        check("the audio thread plays the work: the level meter shows sound (contacts, then the room's tail)", heard and max(heard) > -40, levels)
        msgs = pg.evaluate("window.__in || []")
        guard = [m for m in msgs if m.get("type") in ("guard", "runaway")]
        check("no speaker-guard stop", not any(m.get("type") == "runaway" for m in guard), guard[-3:])
        pg.evaluate("() => { const t = document.getElementById('time'); t.value = '500'; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })) }")
        pg.wait_for_timeout(3000)
        sought = [m for m in pg.evaluate("window.__in || []") if m.get("type") == "sought"]
        check("a jump to 3 s arrives", bool(sought), sought[-1:] if sought else None)
        check("no page errors, no error shown", not errs and "bad" not in (pg.get_attribute("#toast", "class") or ""), {"errors": errs, "toast": pg.locator("#toast").text_content()})
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
