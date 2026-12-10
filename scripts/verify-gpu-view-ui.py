"""The workspace's GPU mesh view in a real Chrome with WebGPU (SwiftShader in the container; no AI).

    python scripts/verify-gpu-view-ui.py [--chrome PATH] [--out evidence.json] [--shot file.png]

The other UI checks run Chrome without WebGPU, so they only ever see the 2D fallback painter. This one
starts Chrome with a software WebGPU adapter: a sweep tube → mesh view work opens, the mesh lane says
GPU, the lane's renderer draws the mesh (offscreen read-back), and turning the sound on keeps it
GPU-drawn with the live inputs. Whether the canvas itself shows it is checked only where WebGPU canvases
can be read back (not headless SwiftShader; on the PC by gpu-bench render-pixels canvas_path). Pixel accuracy against the CPU reference is checked on
the PC by gpu-bench (render-pixels); this checks the workspace path itself uses the GPU and draws.
"""
import json, re, subprocess, sys, tempfile, hashlib, urllib.request, urllib.error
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
        if found:
            # a shape: the mesh moves along its normals by s1 (the LFO) — compiled by the host's Rust engine
            token = json.loads((work / ".table-session.json").read_text())["token"]
            base = launch.split("/?")[0]
            def commit(ops, cid, agent=False):
                # as the person at the workspace (the page's session), or as an agent (the session token)
                h = json.load(urllib.request.urlopen(urllib.request.Request(base + "/api/work", headers={"x-renat-token": token})))["head"]
                body = {"commandId": cid, "expectedRevision": h["revision"], "expectedHash": h["hash"], "label": "shape", "ops": ops}
                if not agent:
                    return pg.evaluate("""async b => { const r = await fetch('/api/commit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-renat-human': '1' }, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) } }""", body)
                req = urllib.request.Request(base + "/api/commit", method="POST", headers={"x-renat-token": token, "content-type": "application/json"}, data=json.dumps({**body, "origin": "tool:verify"}).encode())
                try: return {"status": 200, **json.load(urllib.request.urlopen(req))}
                except urllib.error.HTTPError as e: return {"status": e.code, **json.loads(e.read())}
            plain = lane.evaluate("""async el => { const r = el.__gpu; const px = await r.pixels(200, 100, 0.6, 0.5); let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i]) n++; return n }""")
            commit([{"op": "setParam", "node": "show", "param": "shape", "value": "p + n * 0.6 * (1 + s1)"}], "shape-1")
            pg.wait_for_function("document.querySelector('.lane .v') && [...document.querySelectorAll('.lane .v')].some(e => e.textContent.includes('모양 식') && !e.textContent.includes('준비'))", timeout=15000)
            t1 = lane.locator(".v").text_content()
            fat = lane.evaluate("""async el => { const r = el.__gpu; const f = await (await fetch('/api/field?src=' + encodeURIComponent('p + n * 0.6 * (1 + s1)'))).json();
              const px = await r.pixels(200, 100, 0.6, 0.5, undefined, 1, 0, { wgsl: f.wgsl, t: 0, s: [0.5, 0, 0, 0] }); let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i]) n++; return { n, wgsl: f.wgsl.length } }""")
            check("a shape expression is compiled by the host (Rust) and drawn by the GPU: the tube swells (more pixels covered)", "모양 식" in (t1 or "") and "오류" not in (t1 or "") and fat["n"] > plain * 1.3, {"lane": t1, "plain_px": plain, "shaped_px": fat["n"]})
            refused = commit([{"op": "setParam", "node": "show", "param": "shape", "value": "p + q"}], "shape-2a", agent=True)
            check("an agent's wrong shape is refused by the host (422, where), the work unchanged", refused["status"] == 422 and refused.get("code") == "bad-shape" and refused["shapes"][0]["at"] == 4, {k: refused.get(k) for k in ("status", "code", "message")})
            commit([{"op": "setParam", "node": "show", "param": "shape", "value": "p + q"}], "shape-2")
            pg.wait_for_function("[...document.querySelectorAll('.lane .v')].some(e => e.textContent.includes('모양 식 오류'))", timeout=15000)
            t2 = lane.locator(".v").text_content()
            check("a person's half-written shape goes in; the lane says where it is wrong (and the mesh is drawn as it is)", "5번째 글자" in (t2 or "") and "unknown name q" in (t2 or ""), t2)
            # a colour (mesh_view 0.1.2): rgb per vertex from the same kind of expression
            commit([{"op": "setParam", "node": "show", "param": "colour", "value": "vec3(1.0, 0.15 + 0.1 * s1, 0.1)"}], "colour-1")
            pg.wait_for_function("[...document.querySelectorAll('.lane .v')].some(e => e.textContent.includes('색 식') && !e.textContent.includes('색 식 준비') && !e.textContent.includes('색 식 오류'))", timeout=15000)
            t3 = lane.locator(".v").text_content()
            red = lane.evaluate("""async el => { const r = el.__gpu; const f = await (await fetch('/api/field?name=colour&src=' + encodeURIComponent('vec3(1.0, 0.15 + 0.1 * s1, 0.1)'))).json();
              const px = await r.pixels(200, 100, 0.6, 0.5, undefined, 1, 0, { wgsl: '', colour: f.wgsl, t: 0, s: [0, 0, 0, 0] }); let n = 0, red = 0; for (let i = 0; i < px.length; i += 4) if (px[i + 3]) { n++; if (px[i] > 2 * px[i + 1] && px[i] > 2 * px[i + 2]) red++ } return { n, red, fn: f.wgsl.includes('fn colour(') } }""")
            check("a colour expression is compiled (Rust) and drawn by the GPU: every covered pixel is red", "색 식" in (t3 or "") and red["fn"] and red["n"] > 500 and red["red"] == red["n"], {"lane": t3, **red})
            # a light (mesh_view 0.1.5): a point light per vertex; the shading changes
            commit([{"op": "setParam", "node": "show", "param": "light", "value": "normalize(vec3(3.0, 0.0, 0.0) - p)"}], "light-1")
            pg.wait_for_function("[...document.querySelectorAll('.lane .v')].some(e => e.textContent.includes('빛 식') && !e.textContent.includes('빛 식 준비') && !e.textContent.includes('빛 식 오류'))", timeout=15000)
            lit = lane.evaluate("""async el => { const r = el.__gpu; const f = await (await fetch('/api/field?name=light&src=' + encodeURIComponent('normalize(vec3(3.0, 0.0, 0.0) - p)'))).json();
              const sum = px => { let a = 0; for (let i = 0; i < px.length; i += 4) a += px[i] + px[i + 1] + px[i + 2]; return a }
              const fixed = await r.pixels(200, 100, 0.6, 0.5, undefined, 1, 0), lighted = await r.pixels(200, 100, 0.6, 0.5, undefined, 1, 0, { wgsl: '', light: f.wgsl, t: 0, s: [0, 0, 0, 0] })
              let diff = 0; for (let i = 0; i < fixed.length; i += 4) if (fixed[i + 3] && Math.abs(fixed[i] - lighted[i]) > 8) diff++
              return { fn: f.wgsl.includes('fn light('), changed_px: diff, fixed: sum(fixed), lighted: sum(lighted) } }""")
            check("a light expression (point light, Rust-compiled) changes the GPU's shading", lit["fn"] and lit["changed_px"] > 300, lit)
        if found:
            # the inspector's expression editor: checked as you type (the host's Rust compiler), committed by Ctrl+Enter
            pg.locator("#graph g.gnode").filter(has=pg.locator('circle.port.in[data-node="show"]')).first.click(); pg.wait_for_timeout(500)
            ed = pg.locator("#inspector .ctl", has=pg.locator("label[title^='colour ']")).locator("textarea")
            note = pg.locator("#inspector .ctl", has=pg.locator("label[title^='colour ']")).locator(".expr-note")
            ed.fill("vec3(1.0, s9, 0.0)"); pg.wait_for_timeout(900)
            bad_note = note.text_content() or ""
            ed.fill("vec3(0.2, 0.9, 0.3 * s1)"); pg.wait_for_timeout(900)
            good_note = note.text_content() or ""
            ed.press("Control+Enter"); pg.wait_for_timeout(900)
            saved = json.load(urllib.request.urlopen(urllib.request.Request(base + "/api/work", headers={"x-renat-token": token})))["content"]["nodes"]["show"]["params"].get("colour")
            check("the expression editor checks as you type (where it is wrong, marked) and Ctrl+Enter commits", "unknown name s9" in bad_note and "^" in bad_note and "식 맞음" in good_note and "s1" in good_note and saved == "vec3(0.2, 0.9, 0.3 * s1)", {"bad": bad_note, "good": good_note, "saved": saved})
            # a motion (mesh_view 0.1.3): the vertices fall toward the centre under a spring force; stepped up to the playhead
            commit([{"op": "setParam", "node": "show", "param": "shape", "value": "p"}, {"op": "setParam", "node": "show", "param": "motion", "value": "-p * 2.0 - v * 0.3"}], "motion-1")
            pg.wait_for_function("[...document.querySelectorAll('.lane .v')].some(e => e.textContent.includes('움직임 식') && !e.textContent.includes('움직임 식 준비'))", timeout=15000)
            t4 = lane.locator(".v").text_content()
        if cv is not None:
            pg.click("#sound"); pg.wait_for_timeout(2500)
            t2 = lane.locator(".v").text_content()
            check("with the sound on the lane stays GPU-drawn and takes the live input", "GPU" in (t2 or "") and "실시간 입력" in (t2 or ""), t2)
            if found:
                n_steps = int((re.search(r"(\d+)걸음", t2 or "") or [0, "0"])[1])
                moved = lane.evaluate("""async el => { const r = el.__gpu; const s = await r.motionState(); let m = 0; for (let i = 0; i < s.length; i += 8) m = Math.max(m, Math.abs(s[i + 4]) + Math.abs(s[i + 5]) + Math.abs(s[i + 6])); return m }""")
                check("a motion (force field, Rust kernel) steps the mesh's vertices on the GPU as the playhead moves", "움직임 식" in (t4 or "") and n_steps > 30 and moved > 0, {"before": t4, "playing": t2, "steps": n_steps, "max_speed": moved})
        check("no page errors", not errs, errs)
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
print(json.dumps(res, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(res, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
