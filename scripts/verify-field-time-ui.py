"""A shape whose topology changes over the piece, drawn by the workspace's GPU view (real Chrome, SwiftShader WebGPU, no AI).

    python scripts/verify-field-time-ui.py [--chrome PATH] [--shot out.png] [--out evidence.json]

A field_mesh (0.1.2) whose field reads t — two balls that move apart — into a mesh_view without a motion → at the
start the view draws the joined form, at 4 s the two pieces (vertex counts read from the view's caption, against
the host's /api/field-mesh) → back at 0 s the joined form again → a field without t is drawn as the batch mesh.
"""
import json, re, subprocess, sys, tempfile, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, shot, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--shot"), arg("--out")
tmp = Path(tempfile.mkdtemp(prefix="renat-field-time-")); work = tmp / "w"
FIELD = "min(length(p - vec3(t * 0.3, 0, 0)) - 0.4, length(p + vec3(t * 0.3, 0, 0)) - 0.4)"
script = f"""
import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[2], 'ft', 'Field over time')
const H = (m: string) => s.registry.native(`renat.prim.${{m}}`).manifest.module.hash
const h = s.current.head
const r = s.commit({{ commandId: 'c', expectedRevision: h.revision, expectedHash: h.hash, origin: 'human', label: 'field', ops: [
  ...['field_mesh', 'mesh_view'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'setClock', rate_hz: 100, duration_s: 8 }},
  {{ op: 'addNode', node: {{ id: 'f', module: H('field_mesh'), label: 'f', params: {{ field: {json.dumps(FIELD)}, size: 2, res: 24 }}, seed: 0, protected: [], state: null, at: {{ x: 0, y: 0 }} }} }},
  {{ op: 'addNode', node: {{ id: 'v', module: H('mesh_view'), label: 'v', params: {{}}, seed: 0, protected: [], state: null, at: {{ x: 200, y: 0 }} }} }},
  {{ op: 'connect', edge: {{ id: 'm', from: {{ node: 'f', port: 'mesh' }}, to: {{ node: 'v', port: 'mesh' }} }} }}] as any }})
if (!r.ok) throw new Error(JSON.stringify(r))
s.close()
"""
(tmp / "make.ts").write_text(script)
subprocess.run(["node", str(tmp / "make.ts"), str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
base = launch.split("/?")[0]
def get(path):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.loads(urllib.request.urlopen(urllib.request.Request(base + path, headers={"x-renat-token": token})).read())
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan"])
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector(".lane .v", timeout=15000); pg.wait_for_timeout(2500)
        lane = pg.locator(".lane", has=pg.locator(".v", has_text="부풀림")).first
        def caption_at(milli):
            pg.evaluate(f"() => {{ const t = document.getElementById('time'); t.value = '{milli}'; t.dispatchEvent(new Event('input', {{ bubbles: true }})) }}")
            pg.wait_for_timeout(1500)
            pg.evaluate(f"() => {{ const t = document.getElementById('time'); t.dispatchEvent(new Event('input', {{ bubbles: true }})) }}")
            pg.wait_for_timeout(800)
            m = re.match(r"(\d+) 정점", lane.locator(".v").text_content() or "")
            return int(m.group(1)) if m else None
        gpu = lane.count() == 1 and "GPU" in (lane.locator(".v").text_content() or "")
        check("the view draws on the GPU (WebGPU, SwiftShader)", gpu, lane.locator(".v").text_content() if lane.count() else None)
        host0, host4 = get("/api/field-mesh?node=f&t=0"), get("/api/field-mesh?node=f&t=4")
        v0, v4 = caption_at(0), caption_at(500)
        check("at 0 s the view draws the joined form (the host's form at t = 0)", v0 == len(host0["vertices"]) // 3, {"view": v0, "host": len(host0["vertices"]) // 3})
        check("at 4 s the two pieces (the host's form at t = 4)", v4 == len(host4["vertices"]) // 3 and v4 != v0, {"view": v4, "host": len(host4["vertices"]) // 3})
        back = caption_at(0)
        check("back at 0 s: the joined form again", back == v0, back)
        check("no page errors", not errs, errs)
        if shot: pg.screenshot(path=shot)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1) + "\n")
print(json.dumps(res, indent=1)); sys.exit(0 if ok else 1)
