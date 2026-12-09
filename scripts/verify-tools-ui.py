"""Tools from demonstrated edits in the real workspace (real browser): record → register → run on another node → undo.

    python scripts/verify-tools-ui.py [--chrome PATH] [--shot out.png]
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot")
work = Path(tempfile.mkdtemp(prefix="renat-tools-ui-")) / "w"
mk = """import { WorkStore } from '%s/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'toolui', 'tools UI check')
const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
const node = (id, m, params, x, y = 40) => ({ op: 'addNode', node: { id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: { x, y } } })
const c = (ops, label) => { const hd = s.current.head; const r = s.commit({ commandId: label.replace(/[^A-Za-z0-9]/g, '_'), expectedRevision: hd.revision, expectedHash: hd.hash, origin: 'human', label, ops }); if (!r.ok) throw new Error(r.message) }
c([...['oscillator', 'filter', 'noise'].map(m => ({ op: 'pinModule', pin: s.registry.pinOf(H(m)) })), { op: 'setClock', rate_hz: 100, duration_s: 2 },
  node('src', 'noise', {}, 40), node('f1', 'filter', { freq: 500 }, 260), node('f2', 'filter', { freq: 900 }, 480, 200)], 'build')
c([node('lfo', 'oscillator', { freq: 0.5, amp: 1 }, 260, 120)], 'add LFO')
c([{ op: 'connect', edge: { id: 'm1', from: { node: 'lfo', port: 'out' }, to: { node: 'f1', port: 'cutoff_mod' } } }], 'wire LFO')
c([{ op: 'setParam', node: 'f1', param: 'q', value: 6 }], 'resonance 6')
s.close()""" % ROOT.as_posix()
subprocess.run(["node", "--input-type=module", "-e", mk, str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    token = json.loads((work / ".table-session.json").read_text())["token"]
    get = lambda p: json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + p, headers={"x-renat-token": token})))
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 1000})
        pg.goto(launch); pg.wait_for_selector("#history li", timeout=10000); pg.wait_for_timeout(600)
        settle = lambda: pg.wait_for_timeout(800)
        pg.once("dialog", lambda d: d.accept("wobble filter"))
        pg.locator("#history li", has_text="add LFO").locator("button.record").click(); settle()
        t = get("/api/tools")
        check("record from 'add LFO' to the end; tested", len(t) == 1 and t[0]["status"] == "tested" and [r["from"] for r in t[0]["roles"]] == ["f1"], t[0]["status"] if t else None)
        pg.locator("#tools button[data-register]").click(); settle()
        check("register", get("/api/tools")[0]["status"] == "registered")
        sel = pg.locator("#tools select[data-role='$1']")
        options = sel.locator("option").all_inner_texts()
        check("role offers only filter nodes", sorted(options) == ["f1", "f2"], options)
        sel.select_option("f2")
        before = get("/api/work")["head"]["hash"]
        pg.locator("#tools button[data-run]").click(); settle()
        w = get("/api/work")["content"]
        check("run on f2: q 6 and a new LFO wired into its cutoff", w["nodes"]["f2"]["params"].get("q") == 6 and any(e["to"]["node"] == "f2" and e["to"]["port"] == "cutoff_mod" for e in w["edges"].values()))
        check("the new LFO sits by f2 as the original sat by f1", w["nodes"]["lfo_2"]["at"] == {"x": 480, "y": 280}, w["nodes"]["lfo_2"]["at"])
        if shot: pg.screenshot(path=shot)
        pg.locator("body").click(position={"x": 5, "y": 990}); pg.keyboard.press("Control+z"); settle()
        check("one undo removes the run", get("/api/work")["head"]["hash"] == before)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": ok, "steps": steps}, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
