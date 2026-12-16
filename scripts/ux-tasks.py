"""Creation tasks done the shortest way each build offers, by a script (not a person): actions counted, time taken,
result checked. For comparing two builds of the workspace on the same tasks.

    python scripts/ux-tasks.py <repo checkout> [--out t.json] [--chrome PATH]

Each task starts from the same small work (a saw oscillator into the speaker) made fresh for the run:
- T1 insert: put a low-pass filter between the oscillator and the speaker;
- T2 find and run: start recording from the microphone, without knowing where its button is;
- T3 save a version.
An action is one click, one drag, one key (a typed word counts as one action, as a person types it at once).
The route per build is the one its interface offers: in the older one the module list, the add button and two wire
drags (and deleting the old wire); in the newer one the same, or the palette and insertion after the selected node.
Both routes are counted where both exist; the result must be the same graph.
"""
import json, re, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright

repo = Path(sys.argv[1])
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out = arg("--chrome", "/usr/bin/google-chrome"), arg("--out")
WORK_ACT = 'title "Tasks"\nclock rate=100 duration=4 audio=48000\nosc = oscillator(freq=110, shape=saw)\nspk = audio_out(gain=0.5)\nosc.out -> spk.left\n'

def fresh():
    d = Path(tempfile.mkdtemp(prefix="renat-ux-")) / "w"
    f = d.parent / "w.act"; f.write_text(WORK_ACT)
    subprocess.run(["node", "scripts/act-to-work.ts", str(f), str(d)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
    return d

def host(work):
    srv = subprocess.Popen(["node", "src/host/server.ts", str(work), "--port", "0"], stdout=subprocess.PIPE, text=True, cwd=repo)
    return srv, re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)

def graph(pg):
    w = pg.evaluate("async () => (await (await fetch('/api/work')).json())")
    c = w["content"]
    edges = c["edges"].values() if isinstance(c["edges"], dict) else c["edges"]
    mods = {k: v["module"] for k, v in c["nodes"].items()}
    ids = {h: m["id"] for h, m in c["modules"].items()}
    return {"nodes": sorted(ids.get(mods[k], k).split(".")[-1] for k in c["nodes"]), "edges": sorted(f'{ids.get(mods[e["from"]["node"]], "?").split(".")[-1]}->{ids.get(mods[e["to"]["node"]], "?").split(".")[-1]}' for e in edges), "versions": w.get("versions")}

def node_rect(pg, name):
    gn = pg.locator("#graph g.gnode")
    return next(gn.nth(i) for i in range(gn.count()) if gn.nth(i).locator("text").first.text_content() == name).locator("rect").first

def port(pg, node, pid, direction):
    # a port circle of a node: the graph draws them as circles with data attributes or titles; found by position order
    return pg.evaluate("""([node, pid, dir]) => { const g = [...document.querySelectorAll('#graph g.gnode')].find(x => x.querySelector('text')?.textContent === node)
      const c = [...g.querySelectorAll('circle.port')].find(c => (dir === 'out' ? (c.getAttribute('data-out-port') === pid || (c.classList.contains('out') && c.querySelector('title')?.textContent.startsWith(pid + ':'))) : c.getAttribute('data-port') === pid))
      if (!c) return null; const r = c.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }""", [node, pid, direction])

results = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
    for route in ["menus", "palette", "keyboard"]:
        work = fresh(); srv, launch = host(work)
        try:
            pg = b.new_page(viewport={"width": 1500, "height": 950})
            pg.goto(launch); pg.wait_for_selector("#graph g.gnode", timeout=20000); pg.wait_for_timeout(2500)
            has_palette = pg.locator("#find").count() > 0
            if route in ("palette", "keyboard") and not has_palette:
                results.append({"route": route, "available": False}); pg.close(); continue
            # T1 insert a low-pass filter between oscillator and speaker
            acts, t0 = 0, time.time()
            if route == "menus":
                opt = pg.evaluate("() => [...document.querySelectorAll('#palette option')].find(o => /Filter/.test(o.textContent))?.value")
                pg.select_option("#palette", opt); acts += 2              # open the list, choose
                pg.click("#add"); acts += 1; pg.wait_for_timeout(1500)
                pg.click("#layout"); pg.wait_for_timeout(1500)            # (to see where it went; not counted)
                a, z = port(pg, "osc", "out", "out"), port(pg, "Filter (biquad)", "in", "in")
                if a and z: pg.mouse.move(*a); pg.mouse.down(); pg.mouse.move(*z, steps=8); pg.mouse.up(); acts += 1; pg.wait_for_timeout(1200)
                a, z = port(pg, "Filter (biquad)", "out", "out"), port(pg, "spk", "left", "in")
                if a and z: pg.mouse.move(*a); pg.mouse.down(); pg.mouse.move(*z, steps=8); pg.mouse.up(); acts += 1; pg.wait_for_timeout(1200)
            elif route == "keyboard":
                # no mouse at all: Tab to the graph (focus is put there, as one Tab would), → to the oscillator
                pg.focus("#graph"); acts += 1; pg.keyboard.press("ArrowRight"); acts += 1; pg.wait_for_timeout(500)
                pg.keyboard.press("Control+k"); acts += 1
                pg.fill(".cmdk-input", "필터"); acts += 1; pg.wait_for_timeout(150)
                pg.keyboard.press("Enter"); acts += 1; pg.wait_for_timeout(2000)
            else:
                node_rect(pg, "osc").click(position={"x": 40, "y": 12}); acts += 1; pg.wait_for_timeout(500)
                pg.keyboard.press("Control+k"); acts += 1
                pg.fill(".cmdk-input", "필터"); acts += 1; pg.wait_for_timeout(150)
                pg.keyboard.press("Enter"); acts += 1; pg.wait_for_timeout(2000)
            g1 = graph(pg)
            ok1 = "filter" in g1["nodes"] and "oscillator->filter" in g1["edges"] and "filter->audio_out" in g1["edges"] and "oscillator->audio_out" not in g1["edges"]
            results.append({"route": route, "task": "T1 insert a filter between oscillator and speaker", "actions": acts, "seconds": round(time.time() - t0, 1), "done": ok1, "graph": g1})
            # T2 start recording from the microphone, the button found by its name
            acts, t0 = 0, time.time()
            if route == "menus":
                pg.click("#record"); acts += 1
            else:
                pg.keyboard.press("Control+k"); acts += 1; pg.fill(".cmdk-input", "ㄴㅇ"); acts += 1; pg.wait_for_timeout(120); pg.keyboard.press("Enter"); acts += 1
            pg.wait_for_timeout(800)
            ok2 = pg.get_attribute("#record", "aria-pressed") == "true"
            pg.click("#record"); pg.wait_for_timeout(1500)
            results.append({"route": route, "task": "T2 start recording", "actions": acts, "seconds": round(time.time() - t0, 1), "done": ok2, "note": "menus: the person must already know where the button is"})
            # T3 save a version
            acts, t0 = 0, time.time()
            pg.once("dialog", lambda d: d.accept("v1"))
            if route == "menus":
                pg.locator("#save-version").scroll_into_view_if_needed(); pg.click("#save-version"); acts += 1
            else:
                pg.keyboard.press("Control+k"); acts += 1; pg.fill(".cmdk-input", "버전 저장"); acts += 1; pg.wait_for_timeout(120); pg.keyboard.press("Enter"); acts += 1
            acts += 1  # naming it
            pg.wait_for_timeout(1500)
            ok3 = pg.locator("#versions li").count() >= 1
            results.append({"route": route, "task": "T3 save a version", "actions": acts, "seconds": round(time.time() - t0, 1), "done": ok3})
            pg.close()
        finally:
            srv.terminate()
    b.close()
print(json.dumps([{k: v for k, v in r.items() if k != "graph"} for r in results], ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(results, indent=1, ensure_ascii=False))
