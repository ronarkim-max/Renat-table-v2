"""A field living on a form, in the real workspace on WebGPU (V2-IMPL-70): the view draws the skin from the field's own
state frames (3 per vertex), and its surface and emission laws read that same state as r. Checks, at a few points of
the piece: the GPU's motion state equals rest + normal·height·r.x of the host's frame and its field buffer equals r
(the same numbers); the studio drew from the shared buffers ('GPU'); the picture changes as the field lives; no page
or shader error; the work did not change.

    python scripts/verify-field-state-ui.py <work-dir> [--node skin] [--chrome PATH] [--out e.json]

Software WebGPU (SwiftShader) checks function only; speed is measured on a hardware GPU.
"""
import io, json, re, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image, ImageChops, ImageStat

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
work, chrome, out, node = Path(sys.argv[1]), arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--node", "skin")
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def head():
    token = json.loads((work / ".table-session.json").read_text())["token"]
    return json.load(urllib.request.urlopen(urllib.request.Request(launch.split("/?")[0] + "/api/work", headers={"x-renat-token": token})))["head"]["hash"]
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})})
    ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu",
                                                            "--enable-features=Vulkan,WebGPU", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--disable-vulkan-surface"])
        pg = b.new_page(viewport={"width": 1500, "height": 1100})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        pg.goto(launch); pg.wait_for_selector(".lane.mesh", timeout=120000)
        before = head()
        adapter = pg.evaluate("async () => { const a = await navigator.gpu?.requestAdapter(); return a ? (a.info?.description || a.info?.vendor || 'adapter') : null }")
        check("software WebGPU is there (a functional check, not a speed one)", adapter is not None, adapter)
        lane = f"[...document.querySelectorAll('.lane.mesh')].find(l => l.__data?.node === {json.dumps(node)})"
        shots, results = [], []
        for frac in (0.15, 0.5, 0.85):
            pg.evaluate(f"() => {{ const t = document.getElementById('time'); t.value = '{int(frac * 1000)}'; t.dispatchEvent(new Event('input', {{ bubbles: true }})); t.dispatchEvent(new Event('change', {{ bubbles: true }})) }}")
            r, t0 = None, time.time()
            while time.time() - t0 < 120:
                r = pg.evaluate(f"() => window.__renatFieldCheck({json.dumps(node)})")
                if r and r.get("path") == "GPU" and r["step"] > 1: break
                time.sleep(1)
            time.sleep(2)
            r = pg.evaluate(f"() => window.__renatFieldCheck({json.dumps(node)})")
            results.append({"at": frac, **(r or {})})
            png = pg.evaluate(f"() => {{ const c = {lane}?.querySelector('.studio-canvas'); return c ? c.toDataURL('image/png') : null }}")
            shots.append(Image.open(io.BytesIO(__import__('base64').b64decode(png.split(',')[1]))).convert("RGB") if png else None)
        check("the GPU made the form from the host's state frame: position = rest + normal·height·r.x (largest difference < 1e-5 m, while the skin lifts by more)",
              all(x.get("position_err", 1) < 1e-5 and x.get("lift", 0) > 1e-3 for x in results), results)
        check("the field buffer the surface and emission laws read is r itself (largest difference < 1e-6)", all(x.get("state_err", 1) < 1e-6 for x in results))
        check("the studio drew from the shared buffers (no read-back)", all(x.get("path") == "GPU" for x in results))
        d = [ImageStat.Stat(ImageChops.difference(shots[k], shots[k + 1])).mean for k in range(len(shots) - 1)] if all(shots) else None
        check("the picture changes as the field lives (mean channel difference between the points > 0.5)", d is not None and all(sum(x) / 3 > 0.5 for x in d), d)
        if all(shots):
            if out: Path(out).parent.mkdir(parents=True, exist_ok=True)
            for k, im in enumerate(shots): im.save(Path(out).with_name(f"field-state-{k}.png") if out else f"/tmp/field-state-{k}.png")
        if "--trace" in sys.argv:
            # a path traced frame of the same instant reads the same state and laws (V2-IMPL-71): its picture follows
            # the raster's (luminance correlation over a coarse grid; before, a law of r.y traced as if r.y = 0)
            t0 = time.time()
            tr = pg.evaluate(f"() => window.__renatTraceCheck({json.dumps(node)}, 240, 160, 8)")
            ims = {k: Image.open(io.BytesIO(__import__('base64').b64decode(tr[k].split(',')[1]))).convert("L").resize((48, 32)) for k in ("raster", "traced")} if tr else None
            def corr(a, b):
                A, B = list(a.getdata()), list(b.getdata()); ma, mb = sum(A) / len(A), sum(B) / len(B)
                num = sum((x - ma) * (y - mb) for x, y in zip(A, B)); den = (sum((x - ma) ** 2 for x in A) * sum((y - mb) ** 2 for y in B)) ** 0.5
                return num / den if den else 0.0
            c = corr(ims["raster"], ims["traced"]) if ims else None
            check("a path traced frame of the same instant follows the raster frame (the same r, the same laws): luminance correlation > 0.6",
                  c is not None and c > 0.6, {"correlation": c, "seconds": round(time.time() - t0, 1), "times": tr and tr.get("times")})
            if tr:
                for k in ("raster", "traced"):
                    Image.open(io.BytesIO(__import__('base64').b64decode(tr[k].split(',')[1]))).save(Path(out).with_name(f"trace-{k}.png") if out else f"/tmp/trace-{k}.png")
        why = pg.evaluate(f"() => {lane}?.querySelector('.why')?.textContent ?? ''")
        bad = [e for e in errors if re.search(r"WGSL|shader|GPUValidation|Error", e)]
        check("no page, shader or validation error", not bad and not why, {"errors": bad[:5], "lane": why})
        check("the work did not change", head() == before)
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, indent=1))
if out: Path(out).write_text(json.dumps(res, indent=1))
sys.exit(0 if ok else 1)
