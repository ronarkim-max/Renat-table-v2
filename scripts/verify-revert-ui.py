"""Workspace check for selective revert in a real browser.

    python scripts/verify-revert-ui.py [--chrome PATH] [--shot out.png]

Throwaway work: an AI step sets freq, a human step sets amp, a human step sets freq again. In the history
panel the human reverts the AI step alone → conflict (the later freq step) → declines → nothing changes →
reverts the amp step alone → amp back, freq kept → then the AI step accepting to include the later one.
"""
import json, re, subprocess, sys, tempfile, urllib.request, urllib.error
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
shot = sys.argv[sys.argv.index("--shot") + 1] if "--shot" in sys.argv else None
work = Path(tempfile.mkdtemp(prefix="renat-revert-ui-")) / "w"
mk = """import { WorkStore } from '%s/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'rvui', 'revert UI check')
const h = s.registry.native('renat.prim.oscillator').manifest.module.hash
const c = (ops, label, origin = 'human') => { const hd = s.current.head; const r = s.commit({ commandId: label.replace(/[^A-Za-z0-9]/g, '_'), expectedRevision: hd.revision, expectedHash: hd.hash, origin, label, ops }); if (!r.ok) throw new Error(r.message) }
c([{ op: 'pinModule', pin: s.registry.pinOf(h) }, { op: 'addNode', node: { id: 'o', module: h, label: 'Wobble', params: { freq: 1, amp: 1 }, seed: 0, protected: [], state: null, at: { x: 40, y: 40 } } }], 'build')
c([{ op: 'setParam', node: 'o', param: 'freq', value: 3 }], 'AI freq 3', 'ai:renat')
c([{ op: 'setParam', node: 'o', param: 'amp', value: 0.4 }], 'amp 0.4')
c([{ op: 'setParam', node: 'o', param: 'freq', value: 5 }], 'freq 5')
c([{ op: 'setTitle', title: 'revert UI check' }], 'title')
s.close()""" % ROOT.as_posix()
subprocess.run(["node", "--input-type=module", "-e", mk, str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
try:
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    base = launch.split("/?")[0]
    token = json.loads((work / ".table-session.json").read_text())["token"]
    def params():
        req = urllib.request.Request(base + "/api/work", headers={"x-renat-token": token})
        return json.load(urllib.request.urlopen(req))["content"]["nodes"]["o"]["params"]
    steps = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 900})
        pg.goto(launch); pg.wait_for_selector("#history button.revert", timeout=10000)
        btn = lambda label: pg.locator("#history li", has_text=label).locator("button.revert:not(.record)")
        pg.once("dialog", lambda d: (steps.append(("dialog", d.message[:80])), d.dismiss()))
        btn("AI freq 3").click(); pg.wait_for_timeout(700)
        steps.append(("declined", params()))
        btn("amp 0.4").click(); pg.wait_for_timeout(900)
        steps.append(("amp reverted", params()))
        pg.once("dialog", lambda d: d.accept())
        btn("AI freq 3").click(); pg.wait_for_timeout(900)
        steps.append(("AI step + later freq reverted", params()))
        if shot: pg.screenshot(path=shot)
        b.close()
    ok = (steps[0][0] == "dialog" and steps[1][1]["freq"] == 5 and steps[1][1]["amp"] == 0.4
          and steps[2][1]["amp"] == 1 and steps[2][1]["freq"] == 5 and steps[3][1]["freq"] == 1 and steps[3][1]["amp"] == 1)
    print(json.dumps({"passed": ok, "steps": steps}, ensure_ascii=False))
    sys.exit(0 if ok else 1)
finally:
    srv.terminate()
