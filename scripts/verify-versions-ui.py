"""Versions in the real workspace: save → change → compare → bring back part of it (real browser).

    python scripts/verify-versions-ui.py [--chrome PATH] [--shot out.png]
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot")
work = Path(tempfile.mkdtemp(prefix="renat-versions-ui-")) / "w"
mk = """import { WorkStore } from '%s/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'verui', 'versions UI check')
const o = s.registry.native('renat.prim.oscillator').manifest.module.hash, m = s.registry.native('renat.prim.math').manifest.module.hash
const hd = s.current.head
const r = s.commit({ commandId: 'b', expectedRevision: hd.revision, expectedHash: hd.hash, origin: 'human', label: 'build', ops: [
  { op: 'pinModule', pin: s.registry.pinOf(o) }, { op: 'pinModule', pin: s.registry.pinOf(m) }, { op: 'setClock', rate_hz: 100, duration_s: 2 },
  { op: 'addNode', node: { id: 'o', module: o, label: 'Wobble', params: { freq: 1 }, seed: 0, protected: [], state: null, at: { x: 40, y: 40 } } },
  { op: 'addNode', node: { id: 'm', module: m, label: 'Scale', params: { op: 'mul', b: 2 }, seed: 0, protected: [], state: null, at: { x: 260, y: 40 } } },
  { op: 'connect', edge: { id: 'e', from: { node: 'o', port: 'out' }, to: { node: 'm', port: 'a' } } }] })
if (!r.ok) throw new Error(r.message); s.close()""" % ROOT.as_posix()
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
    params = lambda: {k: v["params"] for k, v in get("/api/work")["content"]["nodes"].items()}
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=10000); pg.wait_for_timeout(600)
        settle = lambda: pg.wait_for_timeout(800)
        pg.once("dialog", lambda d: d.accept("calm"))
        pg.click("#save-version"); settle()
        check("save a version", [v["label"] for v in get("/api/versions")] == ["calm"])
        # change both nodes by hand
        pg.locator("#graph g.gnode", has_text="Wobble").click(); settle()
        row = pg.locator("#inspector .ctl", has=pg.locator("label[title^='freq ']")).locator("input[type=number]")
        row.fill("4"); row.press("Enter"); settle()
        pg.locator("#graph g.gnode", has_text="Scale").click(); settle()
        row = pg.locator("#inspector .ctl", has=pg.locator("label[title^='b ']")).locator("input[type=number]")
        row.fill("5"); row.press("Enter"); settle()
        check("change freq and b by hand", params()["o"]["freq"] == 4 and params()["m"]["b"] == 5, params())
        pg.click("#versions li [data-cmp]"); pg.wait_for_function("document.querySelector('#versions .cmp').textContent.includes('최대 차')", timeout=10000)
        cmp = pg.inner_text("#versions .cmp")
        check("compare shows what differs, without a score", "Wobble" in cmp and "Scale" in cmp and "점수 없음" in cmp, cmp)
        pg.click("#versions li [data-offer]"); pg.wait_for_selector("#pending .prop", timeout=10000)
        ops = pg.locator("#pending input[data-op]")
        texts = pg.locator("#pending .ops li").all_inner_texts()
        check("bringing it back is a candidate, nothing changed yet", params()["o"]["freq"] == 4 and len(texts) == 2, texts)
        for i in range(ops.count()):
            if "Scale" in texts[i]: ops.nth(i).uncheck()
        pg.click("#pending [data-adopt]"); settle()
        pr = params()
        check("adopt only the freq part", pr["o"]["freq"] == 1 and pr["m"]["b"] == 5, pr)
        if shot: pg.screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
print(json.dumps({"passed": ok, "steps": steps}, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
