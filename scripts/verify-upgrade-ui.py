"""Upgrading a node to a newer native module version in the real workspace (real Chrome, no AI).

    python scripts/verify-upgrade-ui.py [--chrome PATH] [--out evidence.json]

A work whose oscillator is pinned to the archived 0.1.1 (no phase_mod). Its inspector offers "새 버전으로 올리기:
0.1.1 → 0.1.2"; pressing it keeps the values and the connection, the node gets the phase_mod input, one revision;
Ctrl+Z goes back to 0.1.1. A node already on the newest version offers nothing.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-upg-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'upg', 'Upgrade')
const osc = v => s.registry.list().find(e => e.manifest.module.id === 'renat.prim.oscillator' && e.manifest.module.version === v).manifest.module.hash
const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
const n = (id, mod, params, x) => ({{ op: 'addNode', node: {{ id, module: mod, label: id, params, seed: 0, protected: [], state: null, at: {{ x, y: 60 }}, domain: 'audio' }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [s.registry.pinOf(osc('0.1.1')), s.registry.pinOf(H('oscillator')), s.registry.pinOf(H('audio_out'))].map(pin => ({{ op: 'pinModule', pin }})).concat([
  n('old', osc('0.1.1'), {{ freq: 330, shape: 'saw', amp: 0.2 }}, 40), n('new', H('oscillator'), {{ freq: 220 }}, 40),
  {{ op: 'addNode', node: {{ id: 'spk', module: H('audio_out'), label: 'spk', params: {{ gain: 0.5 }}, seed: 0, protected: [], state: null, at: {{ x: 480, y: 60 }} }} }},
  {{ op: 'connect', edge: {{ id: 'e1', from: {{ node: 'old', port: 'out' }}, to: {{ node: 'spk', port: 'left' }} }} }}]) }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
ver = lambda w, nid: w["content"]["modules"][w["content"]["nodes"][nid]["module"]]["version"]
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#layout", timeout=10000); pg.wait_for_timeout(600)
        pg.click("#layout"); pg.wait_for_timeout(1200)
        pick = lambda name: pg.locator("#graph g.gnode").filter(has=pg.locator("text", has_text=re.compile(f"^{name}$"))).first.locator("rect").first.click(position={"x": 60, "y": 15})
        pick("new"); pg.wait_for_timeout(300)
        check("a node on the newest version offers no upgrade", pg.locator("#inspector button.upgrade").count() == 0)
        pick("old"); pg.wait_for_timeout(300)
        up = pg.locator("#inspector button.upgrade")
        # the newest oscillator, whatever it is now (0.1.2 when this was written; 0.1.3 since)
        newest = __import__("re").search(r"0\.1\.1 → (0\.1\.\d+)", up.text_content() or "")
        newest = newest.group(1) if newest else None
        check("the 0.1.1 node offers the newest version", up.count() == 1 and newest is not None and newest != "0.1.1", up.text_content() if up.count() else None)
        w0 = api(); rev = w0["head"]["revision"]
        up.click(); pg.wait_for_timeout(1200)
        w = api(); nd = w["content"]["nodes"]["old"]
        check("upgraded in one revision, values and connection kept", ver(w, "old") == newest and w["head"]["revision"] == rev + 1 and nd["params"]["freq"] == 330 and nd["params"]["shape"] == "saw" and "e1" in w["content"]["edges"], {"version": ver(w, "old"), "params": nd["params"]})
        check("the node now has the phase_mod input", pg.locator('#graph circle.port.in[data-node="old"][data-port="phase_mod"]').count() == 1)
        check("no upgrade offered any more", pg.locator("#inspector button.upgrade").count() == 0)
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); pg.keyboard.press("Control+z"); pg.wait_for_timeout(1000)
        check("Ctrl+Z → back to 0.1.1", ver(api(), "old") == "0.1.1")
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
