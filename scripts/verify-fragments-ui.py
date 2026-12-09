"""Fragments across works in the real workspace (real Chrome, no AI).

    python scripts/verify-fragments-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

Work A (scripts/trials/make-mixer-work.ts) → Shift-click three nodes → "save as fragment" (name typed in
the prompt) → the shared library holds it (3 nodes, runnable, the cut input m.in8 listed) and work A is
unchanged → stop that host, open an empty work B with the same library → the panel lists the fragment →
"insert" → work B has the three nodes and their two edges in one revision → Ctrl+Z removes them →
work C (one oscillator): bind the cut input m.in8 to it in the panel, insert → the wire is there.
Every step is read back through the host API (agent token), not from the page.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-frag-ui-"))
lib, wa, wb, wc = tmp / "library", tmp / "a", tmp / "b", tmp / "c"
subprocess.run(["node", str(ROOT / "scripts/trials/make-mixer-work.ts"), str(wa)], check=True)
subprocess.run(["node", "--input-type=module", "-e", f"import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'; WorkStore.create(process.argv[1], 'b', 'Work B').close()", str(wb)], check=True)
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'c', 'Work C'); const H = s.registry.native('renat.prim.oscillator').manifest.module.hash
s.commit({{ commandId: 'c0', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'lfo', ops: [{{ op: 'pinModule', pin: s.registry.pinOf(H) }}, {{ op: 'addNode', node: {{ id: 'lfo', module: H, label: 'lfo', params: {{}}, seed: 0, protected: [], state: null, at: {{ x: 40, y: 40 }} }} }}] }}); s.close()""", str(wc)], check=True)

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
        pg.on("dialog", lambda d: d.accept("three voices"))
        pg.goto(launch); pg.wait_for_selector('#graph circle.port.in[data-node="m"]', timeout=10000); pg.wait_for_timeout(700)
        head_a = api(wa, launch)["head"]
        nodes = pg.locator("#graph g.gnode")
        by = {nodes.nth(i).locator("text").first.text_content(): nodes.nth(i) for i in range(nodes.count())}
        for name in ["a", "b", "m"]:
            bb = by[name].locator("rect").bounding_box(); pg.mouse.move(bb["x"] + 80, bb["y"] + 20)
            pg.keyboard.down("Shift"); pg.mouse.down(); pg.mouse.up(); pg.keyboard.up("Shift"); pg.wait_for_timeout(250)
        check("Shift-click marks three nodes", pg.locator("#graph g.gnode.picked").count() == 3, pg.locator("#graph g.gnode.picked").count())
        pg.click("#save-fragment"); pg.wait_for_timeout(900)
        fl = api(wa, launch, "/api/fragments")
        f = fl[0] if fl else {}
        check("library holds the fragment: 3 nodes, runnable, cut input m.in8", len(fl) == 1 and f.get("title") == "three voices" and f.get("nodes") == 3 and f.get("verdict") == "runnable" and f.get("cut_inputs") == ["m.in8"], f)
        check("work A unchanged by saving a fragment", api(wa, launch)["head"] == head_a)
    finally:
        srv.terminate(); srv.wait()
    srv, launch = host(wb)
    try:
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#fragments li button", timeout=10000); pg.wait_for_timeout(500)
        check("work B lists the fragment from the shared library", "three voices" in pg.locator("#fragments li").first.text_content())
        pg.click("#fragments li button"); pg.wait_for_timeout(1200)
        w = api(wb, launch)
        edges = sorted((e["from"]["node"], e["to"]["node"], e["to"]["port"]) for e in w["content"]["edges"].values())
        check("insert: three nodes and their two edges, one revision", sorted(w["content"]["nodes"]) == ["a", "b", "m"] and edges == [("a", "m", "in1"), ("b", "m", "in4")] and w["head"]["revision"] == 1, {"nodes": sorted(w["content"]["nodes"]), "edges": edges, "rev": w["head"]["revision"]})
        check("the graph shows them", pg.locator("#graph g.gnode").count() == 3)
        if shot: pg.screenshot(path=shot)
        pg.keyboard.press("Control+z"); pg.wait_for_timeout(900)
        check("Ctrl+Z removes the whole fragment", api(wb, launch)["content"]["nodes"] == {})
    finally:
        srv.terminate(); srv.wait()
    srv, launch = host(wc)
    try:
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        pg.goto(launch); pg.wait_for_selector('#fragments select[data-bind="m.in8"]', timeout=10000); pg.wait_for_timeout(500)
        pg.select_option('#fragments select[data-bind="m.in8"]', value="lfo.out")
        pg.click("#fragments li button"); pg.wait_for_timeout(1200)
        c = api(wc, launch)["content"]
        check("work C: the cut input m.in8 is fed from this work's lfo when the fragment goes in", any(e["from"] == {"node": "lfo", "port": "out"} and e["to"] == {"node": "m", "port": "in8"} for e in c["edges"].values()), sorted(c["nodes"]))
    finally:
        srv.terminate(); srv.wait()
    b.close()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
