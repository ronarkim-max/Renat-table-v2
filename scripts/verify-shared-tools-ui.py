"""A tool shared between works through the library (real Chrome, no AI).

    python scripts/verify-shared-tools-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

Work A has a registered tool (scripts/trials/make-tool-work.ts) → "share with other works" → the library
lists it → stop that host, open work B (one filter, oscillator not pinned) with the same library →
"take into this work" → the tool is registered there and marked as taken from work A → "run" on B's
filter → B has a new LFO wired to the filter cutoff and q = 6, in one revision → Ctrl+Z undoes the run.
Every step is read back through the host API (agent token), not from the page.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-shtool-ui-"))
lib, wa, wb = tmp / "library", tmp / "a", tmp / "b"
subprocess.run(["node", str(ROOT / "scripts/trials/make-tool-work.ts"), str(wa)], check=True)
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'b', 'Work B'); const H = s.registry.native('renat.prim.filter').manifest.module.hash
s.commit({{ commandId: 'b0', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [{{ op: 'pinModule', pin: s.registry.pinOf(H) }}, {{ op: 'addNode', node: {{ id: 'ff', module: H, label: 'ff', params: {{}}, seed: 0, protected: [], state: null, at: {{ x: 300, y: 60 }} }} }}] }}); s.close()""", str(wb)], check=True)

def host(work):
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0", "--library", str(lib)], stdout=subprocess.PIPE, text=True)
    return srv, re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(work, launch, path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
    srv, launch = host(wa)
    try:
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#tools button[data-share]", timeout=10000)
        pg.click("#tools button[data-share]"); pg.wait_for_timeout(800)
        lt = api(wa, launch, "/api/library/tools")
        check("share: the library lists the tool from work A", len(lt) == 1 and lt[0]["name"] == "wobble filter" and lt[0]["source"]["title"] == "Tool source", lt)
    finally:
        srv.terminate(); srv.wait()
    srv, launch = host(wb)
    try:
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#tools button[data-import]", timeout=10000)
        pg.click("#tools button[data-import]"); pg.wait_for_timeout(800)
        tl = api(wb, launch, "/api/tools")
        t = tl[0] if tl else {}
        check("take into work B: registered, marked as from work A", len(tl) == 1 and t.get("status") == "registered" and (t.get("imported") or {}).get("title") == "Tool source", {k: t.get(k) for k in ("status", "imported")})
        pg.wait_for_selector("#tools button[data-run]", timeout=5000)
        check("the role offers B's filter", pg.locator('#tools select[data-role="$1"] option').all_text_contents() == ["ff"])
        before = api(wb, launch)["head"]["revision"]
        pg.click("#tools button[data-run]"); pg.wait_for_timeout(1000)
        w = api(wb, launch)
        osc = [n for n in w["content"]["nodes"].values() if n["label"] == "lfo"]
        wired = bool(osc) and any(e["from"]["node"] == osc[0]["id"] and e["to"] == {"node": "ff", "port": "cutoff_mod"} for e in w["content"]["edges"].values())
        check("run on B's filter: new LFO wired to the cutoff, q = 6, oscillator pinned, one revision", wired and w["content"]["nodes"]["ff"]["params"]["q"] == 6 and w["head"]["revision"] == before + 1 and any(m["id"] == "renat.prim.oscillator" for m in w["content"]["modules"].values()), {"rev": w["head"]["revision"], "nodes": sorted(w["content"]["nodes"])})
        if shot: pg.screenshot(path=shot)
        pg.keyboard.press("Control+z"); pg.wait_for_timeout(900)
        w = api(wb, launch)
        check("Ctrl+Z undoes the run", sorted(w["content"]["nodes"]) == ["ff"] and w["content"]["nodes"]["ff"]["params"].get("q", 0.707) != 6)
    finally:
        srv.terminate(); srv.wait()
    b.close()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
