"""A film of a mesh lane from the real workspace (the studio view drawn frame by frame, sent to the host, written
with the work's sound and an MP4 where ffmpeg is installed). Checks: the frames are there, in order, not empty,
they change over time as the work does, the MP4 has the frames and the sound, and the work did not change.

    python scripts/verify-film-ui.py <work-dir> [--node show] [--fps 12] [--blur 1] [--via-form] [--size 640x360] [--chrome PATH] [--webgpu] [--out e.json]

--webgpu: Chrome's software WebGPU (SwiftShader Vulkan), so the studio runs as on a GPU (surface laws, shared buffers)
"""
import json, re, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image, ImageChops, ImageStat

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
work, chrome, out = Path(sys.argv[1]), arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
fps = int(arg("--fps", "12")); w, h = map(int, arg("--size", "640x360").split("x"))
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
        gpu = ["--enable-unsafe-webgpu", "--enable-features=Vulkan,WebGPU", "--use-vulkan=swiftshader", "--use-webgpu-adapter=swiftshader", "--disable-vulkan-surface"] if "--webgpu" in sys.argv else []
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", *gpu])
        pg = b.new_page(viewport={"width": 1500, "height": 1100})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector(".lane.mesh .film-button", timeout=int(arg("--wait-ms", "60000")))
        before = head(); time.sleep(3)
        t0 = time.time()
        node = arg("--node", "show")
        blur = int(arg("--blur", "1"))
        if "--via-form" in sys.argv:
            # as a person: the lane's film button, then size, rate and blur in its form, then 찍기
            lane = pg.locator(".lane.mesh.studio").first
            lane.locator(".film-button").click()
            check("the film form opens", lane.locator(".film-form").is_visible())
            lane.locator(".film-form select[name='크기']").select_option(f"{w}x{h}")
            lane.locator(".film-form select[name='fps']").select_option(str(fps))
            lane.locator(".film-form select[name='흐림']").select_option(str(blur))
            lane.locator(".film-form input[name='프레임 보관']").check()  # the frames are what this check looks at
            lane.locator(".film-go").click()
        else:
            pg.evaluate(f"window.__renatFilm({json.dumps(node)}, {fps}, {w}, {h}, {blur})")
        pg.wait_for_function("[...document.querySelectorAll('.lane.mesh .why')].some(v => /영상:|실패/.test(v.textContent))", timeout=900000)
        secs = time.time() - t0
        msg = " ".join(t for t in pg.locator(".lane.mesh .why").all_text_contents() if t)
        check("the film finished", "영상:" in msg, msg)
        films = sorted((work / "films").glob("*/film.json"))
        check("a film folder with its record", bool(films), [str(f) for f in films])
        if films:
            d = films[-1].parent; meta = json.loads(films[-1].read_text())
            frames = sorted(d.glob("frame-*.png"))
            check("every frame, in order", len(frames) == meta["frames"] and [f.name for f in frames] == [f"frame-{i:05d}.png" for i in range(meta["frames"])], len(frames))
            ims = [Image.open(f).convert("RGB") for f in frames]
            check("frames at the film's size", all(im.size == (w, h) for im in ims), ims[0].size if ims else None)
            check("the film's record has the chosen rate and blur", meta["fps"] == fps and meta.get("blur", 1) == blur, {"fps": meta["fps"], "blur": meta.get("blur")})
            lit = [sum(1 for px in im.resize((64, 36)).getdata() if sum(px) > 60) for im in ims]
            check("no empty frame (each has a lit form)", min(lit) > 40, {"min_lit": min(lit), "max_lit": max(lit)})
            diffs = [ImageStat.Stat(ImageChops.difference(ims[i], ims[i + 1])).mean[0] for i in range(len(ims) - 1)]
            check("the picture changes over time as the work does (turn ramp)", sum(1 for x in diffs if x > 0.3) >= len(diffs) // 2, [round(x, 2) for x in diffs])
            check("the sound is written", (d / "sound.wav").exists())
            if meta["mp4"]:
                pr = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,nb_frames,width,height", "-of", "json", str(d / "film.mp4")], capture_output=True, text=True).stdout)
                v = [s for s in pr["streams"] if s["codec_type"] == "video"]
                check("the MP4 has every frame and the sound", v and int(v[0]["nb_frames"]) == meta["frames"] and any(s["codec_type"] == "audio" for s in pr["streams"]), pr["streams"])
            steps.append({"step": "time", "passed": None, "detail": {"seconds": round(secs, 1), "frames": meta["frames"], "ms_per_frame": round(secs * 1000 / max(1, meta["frames"]))}})
        check("no page errors", not errors, errors[:3])
        check("the work did not change", head() == before)
        b.close()
finally:
    srv.terminate()
rep = {"passed": ok, "steps": steps}
print(json.dumps(rep, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(rep, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
