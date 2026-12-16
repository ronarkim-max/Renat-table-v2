"""A person edits the work as text in the real workspace (Act panel), in a real browser.

    python scripts/verify-act-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

Empty work → type a small piece in the text panel → apply → the graph has it (read back through the host
API) → select the filter, read its neighbourhood as text, change a value and delete the LFO line → apply →
only that changed; one Ctrl+Z brings it back.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-act-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e",
                f"import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'; WorkStore.create(process.argv[1], 'actui', 'Act UI').close()", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))

steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)

PIECE = """osc = oscillator(freq=110, amp=0.6, shape=saw)
lfo = oscillator(freq=0.5)
lp = filter(freq=800)
spk = audio_out(gain=0.4)
osc -> lp.in
lfo.out -> lp.cutoff_mod
lp.out -> spk.left, spk.right
"""
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1000})
        pg.goto(launch); pg.wait_for_selector("#act-text")
        pg.fill("#act-text", PIECE); pg.click("#act-apply")
        pg.wait_for_function("document.querySelector('#act-result').textContent.length > 0", timeout=120000)
        w = api()
        nodes = w["content"]["nodes"] if "content" in w else w["nodes"]
        check("typed piece is in the graph", set(nodes) == {"osc", "lfo", "lp", "spk"}, sorted(nodes))
        check("osc runs at audio rate (it feeds the speaker)", nodes.get("osc", {}).get("domain") == "audio")
        r0 = (w.get("head") or {}).get("revision")
        # the neighbourhood of the filter, as text (what the panel shows with the filter selected)
        txt = urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + "/api/act?around=lp&depth=1", headers={"x-renat-token": json.loads((work / ".table-session.json").read_text())["token"]})).read().decode()
        check("the filter's neighbourhood reads back as text", "lp = filter(freq=800)" in txt, txt)
        edited = "\n".join(l for l in pg.input_value("#act-text").splitlines() if not l.startswith("lfo")).replace("freq=800", "freq=520")
        pg.fill("#act-text", edited); pg.click("#act-apply")
        pg.wait_for_function("document.querySelector('#act-result').textContent.startsWith('바뀜')", timeout=120000)
        res = pg.text_content("#act-result")
        w2 = api(); n2 = w2["content"]["nodes"] if "content" in w2 else w2["nodes"]
        check("only the edit: lfo gone, lp.freq 520, the rest kept", "lfo" not in n2 and n2["lp"]["params"]["freq"] == 520 and n2["osc"]["params"]["freq"] == 110, res)
        pg.keyboard.press("Control+z")
        for _ in range(25):   # the undo lands in its own time (a render may be running): look for up to 5 s
            pg.wait_for_timeout(200)
            n3 = (lambda w: w["content"]["nodes"] if "content" in w else w["nodes"])(api())
            if "lfo" in n3: break
        check("one undo brings it back", "lfo" in n3 and n3["lp"]["params"]["freq"] == 800, {"toast": pg.locator("#toast").text_content(), "nodes": sorted(n3)})
        if shot: pg.screenshot(path=shot, full_page=False)
        b.close()
finally:
    srv.terminate()
rep = {"passed": ok, "steps": steps}
print(json.dumps(rep, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
