"""A feedback loop made by hand in the real workspace (real Chrome, no AI).

    python scripts/verify-feedback-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

saw → sum → gain → speaker (audio). Drag a wire from gain's output back to sum's second input: a zero-delay
loop, refused by the work → the page offers the same connection with a delay (one audio block, 128 samples)
→ accept → the loop exists with that delay and the wire says so → select the connection, type 480 → one
connection with delay 480 → Ctrl+Z → back to 128. Read back through the host API.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
work = Path(tempfile.mkdtemp(prefix="renat-fb-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'fb', 'Feedback'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
const n = (id, m, params, x, y, audio) => ({{ op: 'addNode', node: {{ id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: {{ x, y }}, ...(audio ? {{ domain: 'audio' }} : {{}}) }} }})
const e = (id, a, ap, b, bp) => ({{ op: 'connect', edge: {{ id, from: {{ node: a, port: ap }}, to: {{ node: b, port: bp }} }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'math', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  n('saw', 'oscillator', {{ freq: 110, shape: 'saw' }}, 40, 60, true), n('sum', 'math', {{ op: 'add' }}, 260, 60, true), n('gain', 'math', {{ op: 'mul', b: 0.5 }}, 480, 60, true), n('spk', 'audio_out', {{}}, 700, 60),
  e('e1', 'saw', 'out', 'sum', 'a'), e('e2', 'sum', 'out', 'gain', 'a'), e('e3', 'gain', 'out', 'spk', 'left')] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work"):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + path, headers={"x-renat-token": token})))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
fb = lambda c: [e for e in c["edges"].values() if e["from"]["node"] == "gain" and e["to"] == {"node": "sum", "port": "b"}]
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        asked = []
        pg.on("dialog", lambda d: (asked.append(d.message), d.accept()))
        pg.goto(launch); pg.wait_for_selector('#graph circle.port.in[data-node="sum"][data-port="b"]', timeout=10000); pg.wait_for_timeout(600)
        outs = pg.locator("#graph g.gnode").filter(has=pg.locator('circle.port.in[data-node="gain"]')).locator("circle.port.out")
        src, dst = outs.first.bounding_box(), pg.locator('#graph circle.port.in[data-node="sum"][data-port="b"]').bounding_box()
        pg.mouse.move(src["x"] + 5, src["y"] + 5); pg.mouse.down(); pg.mouse.move(dst["x"] + 5, dst["y"] + 5, steps=10); pg.mouse.up(); pg.wait_for_timeout(1500)
        c = api()["content"]
        check("a zero-delay loop is offered with a delay instead (asked once)", len(asked) == 1 and "되먹임" in asked[0] and "128" in asked[0], asked)
        check("accepted: the loop exists with a 128-sample delay", [e.get("delay") for e in fb(c)] == [128], fb(c))
        check("the wire says so", pg.locator("#graph text.edelay").first.text_content() == "지연 128")
        rev = api()["head"]["revision"]
        pg.locator("#graph text.edelay").first.evaluate("t => t.getBBox()")
        # select the connection by clicking its wire (the wide hit path)
        hit = pg.locator("#graph path.gedge.hit").nth(3)
        bb = pg.locator("#graph text.edelay").first.bounding_box()
        pg.mouse.click(bb["x"] + bb["width"] / 2, bb["y"] + bb["height"] + 4); pg.wait_for_timeout(600)
        f = pg.locator("#inspector input[data-edge-delay]")
        check("selecting the connection shows its delay", f.count() == 1 and f.input_value() == "128")
        inloop = pg.evaluate("() => [...document.querySelectorAll('#graph g.gnode.inloop')].map(g => g.querySelector('text').textContent).sort()")
        check("the loop it closes is highlighted (sum, gain; not saw or speaker)", inloop == ["gain", "sum"], inloop)
        f.fill("480"); f.press("Enter"); pg.wait_for_timeout(1000)
        w = api(); c = w["content"]
        check("delay 480, still one connection, one revision", [e.get("delay") for e in fb(c)] == [480] and w["head"]["revision"] == rev + 1, fb(c))
        if shot: pg.screenshot(path=shot)
        pg.locator("#graph").evaluate("g => g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); pg.keyboard.press("Control+z"); pg.wait_for_timeout(1000)
        check("Ctrl+Z → back to 128", [e.get("delay") for e in fb(api()["content"])] == [128])
        # by keyboard: a node's inspector lists its connections as buttons
        pg.locator("#graph g.gnode").filter(has_text="sum").first.locator("rect").first.click(position={"x": 60, "y": 15}); pg.wait_for_timeout(400)
        pick = pg.locator("#inspector button.edge-pick").filter(has_text="지연 128")
        ok_list = pick.count() == 1
        if ok_list: pick.focus(); pg.keyboard.press("Enter"); pg.wait_for_timeout(400)
        check("keyboard: the node's connection list opens the delayed connection", ok_list and pg.locator("#inspector input[data-edge-delay]").input_value() == "128")
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
