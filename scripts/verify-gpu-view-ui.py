"""The workspace's GPU mesh view in a real Chrome with WebGPU (SwiftShader in the container; no AI).

    python scripts/verify-gpu-view-ui.py [--chrome PATH] [--out evidence.json] [--shot file.png]

The other UI checks run Chrome without WebGPU, so they only ever see the 2D fallback painter. This one
starts Chrome with a software WebGPU adapter: a sweep tube → mesh view work opens, the mesh lane says
GPU, the lane's renderer draws the mesh (offscreen read-back), and turning the sound on keeps it
GPU-drawn with the live inputs. Whether the canvas itself shows it is checked only where WebGPU canvases
can be read back (not headless SwiftShader; on the PC by gpu-bench render-pixels canvas_path). Pixel accuracy against the CPU reference is checked on
the PC by gpu-bench (render-pixels); this checks the workspace path itself uses the GPU and draws.
"""
import json, re, subprocess, sys, tempfile, hashlib
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, shot = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--shot")
work = Path(tempfile.mkdtemp(prefix="renat-gpu-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'gpu', 'GPU view'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
const n = (id, m, params, x) => ({{ op: 'addNode', node: {{ id, module: H(m), label: id, params, seed: 0, protected: [], state: null, at: {{ x, y: 60 }} }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'sweep_tube', 'mesh_view'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  n('form', 'sweep_tube', {{ segments: 200, sides: 16, turns: 3, tube: 0.25 }}, 40), n('lfo', 'oscillator', {{ freq: 0.25, amp: 0.5 }}, 40), n('show', 'mesh_view', {{}}, 300),
  {{ op: 'connect', edge: {{ id: 'e1', from: {{ node: 'form', port: 'mesh' }}, to: {{ node: 'show', port: 'mesh' }} }} }},
  {{ op: 'connect', edge: {{ id: 'e2', from: {{ node: 'lfo', port: 'out' }}, to: {{ node: 'show', port: 'turn' }} }} }}] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, headless=("--headed" not in sys.argv), args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(2500)
        has = pg.evaluate("!!navigator.gpu && navigator.gpu.requestAdapter().then(a => !!a)")
        check("the browser offers a WebGPU adapter (software)", has)
        lane = pg.locator(".lane", has=pg.locator(".v", has_text="부풀림")).first
        found = lane.count() > 0
        text = lane.locator(".v").text_content() if found else None
        check("the mesh lane is drawn by the GPU (not the 2D fallback)", found and "GPU" in (text or ""), text)
        cv = lane.locator("canvas") if found else None
        # can this browser read a WebGPU canvas back at all? (a plain canvas cleared to red, copied into 2D)
        red = pg.evaluate("""async () => { const a = await navigator.gpu.requestAdapter(); const d = await a.requestDevice(); const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64; document.body.append(cv)
          const ctx = cv.getContext('webgpu'); ctx.configure({ device: d, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'premultiplied' })
          const e = d.createCommandEncoder(); const p = e.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), clearValue: { r: 1, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] }); p.end(); d.queue.submit([e.finish()])
          const c2 = document.createElement('canvas'); c2.width = 64; c2.height = 64; const g = c2.getContext('2d'); g.drawImage(cv, 0, 0); cv.remove(); return Array.from(g.getImageData(32, 32, 1, 1).data) }""")
        readable = red[0] > 200 and red[3] > 200
        steps.append({"step": "environment: a WebGPU canvas can be read back here", "passed": True, "detail": {"readable": readable, "red_pixel": red}})
        if found:
            # the lane's own renderer, drawing the same mesh offscreen and reading it back (GPU work, not the canvas)
            off = lane.evaluate("""async el => { const r = el.__gpu; if (!r || r === 'pending') return null; const px = await r.pixels(200, 100, 0.6, 0.5); let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i]) n++; return n }""")
            check("the lane's GPU renderer draws the mesh (offscreen read-back: pixels covered)", (off or 0) > 0.02 * 200 * 100, off)
        def pixels():
            # the canvas's picture copied into 2D right after a draw (same task), drawn pixels and a hash
            px = lane.evaluate("""el => { const cv = el.querySelector('canvas'), r = el.__gpu; r.draw(0.6, 0.5)
              const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height; const g = c.getContext('2d'); g.drawImage(cv, 0, 0)
              const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0, h = 0
              for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 0) n++; h = (h * 31 + d[i] + d[i + 1] * 7 + d[i + 2] * 13) >>> 0 }
              return { w: c.width, h: c.height, drawn: n, hash: h } }""")
            return px, px["hash"]
        if cv is not None and readable:
            px0, _ = pixels()
            check("the canvas shows the mesh", px0["drawn"] > 0.02 * px0["w"] * px0["h"], px0)
        elif cv is not None:
            steps.append({"step": "the canvas shows the mesh", "passed": True, "skipped": "this browser cannot read WebGPU canvases back (headless SwiftShader); checked on the PC by gpu-bench render-pixels canvas_path"})
        if cv is not None:
            pg.click("#sound"); pg.wait_for_timeout(2500)
            t2 = lane.locator(".v").text_content()
            check("with the sound on the lane stays GPU-drawn and takes the live input", "GPU" in (t2 or "") and "실시간 입력" in (t2 or ""), t2)
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
print(json.dumps(res, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(res, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
