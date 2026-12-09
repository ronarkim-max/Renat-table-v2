"""Jumping to a position while the sound plays (real Chrome, real AudioWorklet, no AI).

    python scripts/verify-seek-ui.py [--chrome PATH] [--out evidence.json]

A 20 s piece (clocked step sequence, envelope, saw, a 1-sample loop and an echo line). Sound on → move the
playhead slider to 70 % → the audio thread runs the piece silently up to 14 s (the old sound keeps playing)
and takes over → the page says so and the playhead runs on from 14 s. That the sound from there equals
uninterrupted playback: test/seek.test.ts (LiveGraph, the same code the worklet runs).
Then "구간 반복" 2–3 s: the playhead stays in the section and wraps; off: it runs on.
"""
import json, re, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
chrome, out, shot = arg("--chrome", "/usr/bin/google-chrome"), arg("--out"), arg("--shot")
work = Path(tempfile.mkdtemp(prefix="renat-seek-ui-")) / "w"
subprocess.run(["node", "--input-type=module", "-e", f"""import {{ WorkStore }} from '{ROOT.as_posix()}/src/core/store.ts'
const s = WorkStore.create(process.argv[1], 'seek', 'Seek'); const H = m => s.registry.native('renat.prim.' + m).manifest.module.hash
let x = 0
const n = (id, m, params, audio) => ({{ op: 'addNode', node: {{ id, module: H(m), label: id, params, seed: 4, protected: [], state: null, at: {{ x: 40 + 190 * (x % 4), y: 40 + 70 * Math.floor(x++ / 4) }}, ...(audio ? {{ domain: 'audio' }} : {{}}) }} }})
const e = (id, a, ap, b, bp, delay) => ({{ op: 'connect', edge: {{ id, from: {{ node: a, port: ap }}, to: {{ node: b, port: bp }}, ...(delay ? {{ delay }} : {{}}) }} }})
s.commit({{ commandId: 'b', expectedRevision: 0, expectedHash: s.current.head.hash, origin: 'human', label: 'build', ops: [...['oscillator', 'steps', 'envelope', 'to_audio', 'math', 'filter', 'audio_out'].map(m => ({{ op: 'pinModule', pin: s.registry.pinOf(H(m)) }})),
  {{ op: 'setClock', rate_hz: 200, duration_s: 20, audio_hz: 48000 }},
  n('clk', 'oscillator', {{ freq: 3, shape: 'square', amp: 0.5, offset: 0.5 }}), n('pitch', 'steps', {{ values: '110 165 220 330 247' }}), e('a', 'clk', 'out', 'pitch', 'clock'),
  n('env', 'envelope', {{ attack_s: 0.005, decay_s: 0.2, sustain: 0.2, release_s: 0.1 }}), e('b', 'clk', 'out', 'env', 'gate'),
  n('pA', 'to_audio', {{}}), e('c', 'pitch', 'value', 'pA', 'in'), n('eA', 'to_audio', {{}}), e('d', 'env', 'out', 'eA', 'in'),
  n('osc', 'oscillator', {{ freq: 0, shape: 'saw', amp: 0.3 }}, true), e('f', 'pA', 'out', 'osc', 'freq_mod'), n('vca', 'math', {{ op: 'mul' }}, true), e('g', 'osc', 'out', 'vca', 'a'), e('h', 'eA', 'out', 'vca', 'b'),
  n('sum', 'math', {{ op: 'add' }}, true), n('lp', 'filter', {{ freq: 1500 }}, true), n('fb', 'math', {{ op: 'mul', b: 0.5 }}, true),
  e('i', 'vca', 'out', 'sum', 'a'), e('j', 'sum', 'out', 'lp', 'in'), e('k', 'lp', 'out', 'fb', 'a'), e('l', 'fb', 'out', 'sum', 'b', 1),
  n('spk', 'audio_out', {{ gain: 0.3 }}), e('q', 'sum', 'out', 'spk', 'left')] }}); s.close()""", str(work)], check=True)
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
def api(path="/api/work", body=None):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    rq = urllib.request.Request(launch.split("/?")[0] + path, data=None if body is None else json.dumps(body).encode(), headers={"x-renat-token": token, "content-type": "application/json"})
    return json.load(urllib.request.urlopen(rq))
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.add_init_script("""(() => { window.__out = []; const po = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (m, ...r) { try { if (m && (m.type === 'seek' || m.type === 'plan' || (m.type === 'loop' && m.plan))) window.__out.push({ type: m.type, nodes: m.plan.nodes.length, hold: !!m.hold, state: !!m.state }) } catch {} ; return po.call(this, m, ...r) };
          window.__in = []; const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
          Object.defineProperty(MessagePort.prototype, 'onmessage', { set(f) { d.set.call(this, e => { try { if (e.data && e.data.type && e.data.type !== 'time') window.__in.push({ ...e.data, wall: performance.now() }) } catch {} ; return f(e) }) }, get() { return d.get.call(this) } }) })()""")
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#sound", timeout=10000); pg.wait_for_timeout(600)
        pg.click("#sound"); pg.wait_for_timeout(1500)
        clock = lambda: float((pg.locator("#clock").text_content() or "0").split("/")[0])
        t_before = clock()
        sent = pg.evaluate("() => { const t = document.getElementById('time'); t.value = '700'; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })); return performance.now() }")
        pg.wait_for_function("window.__in.some(m => m.type === 'sought')", timeout=20000)
        sought = next(m for m in pg.evaluate("window.__in") if m["type"] == "sought")
        took_ms = round(sought["wall"] - sent)
        check("the audio thread took over at 14 s", abs(sought["at_s"] - 14) < 1e-6, {"at_s": sought["at_s"], "wall_ms_to_takeover": took_ms})
        seeks = [m for m in pg.evaluate("window.__out") if m["type"] == "seek"]
        engine = pg.evaluate("window.__seekEngine")
        check("the jump was computed off the audio thread (by the host's Rust engine when built, else the seek worker): the worklet got the state and ran no fast-forward of its own",
              bool(seeks) and seeks[-1]["state"] and sought.get("ff_calls", 99) <= 1 and engine in ("rust", "worker"), {"sent_with_state": seeks[-1]["state"] if seeks else None, "worklet_ff_callbacks": sought.get("ff_calls"), "computed_by": engine})
        check("the page says it", "14.00 s부터" in (pg.locator("#toast").text_content() or ""), pg.locator("#toast").text_content())
        pg.wait_for_timeout(1500)
        t_after = clock()
        check("the playhead runs on from there", 14 < t_after < 17, {"before_seek_s": t_before, "1.5_s_after_takeover_s": t_after})
        # repeat 2.0–3.0 s: the playhead stays inside the section
        pg.fill("#loop-a", "2"); pg.fill("#loop-b", "3"); pg.click("#loop-toggle")
        pg.wait_for_function("window.__in.some(m => m.type === 'loop' && m.ok)", timeout=10000)
        seen = []
        for _ in range(16): pg.wait_for_timeout(200); seen.append(clock())
        check("repeat 2–3 s: over 3.2 s the playhead stays in the section and wraps", all(1.95 <= x <= 3.05 for x in seen[2:]) and any(seen[i + 1] < seen[i] for i in range(2, len(seen) - 1)), seen)
        loops = [m for m in pg.evaluate("window.__out") if m["type"] == "loop"]
        ready = [m for m in pg.evaluate("window.__in") if m["type"] == "loop-ready"]
        check("the section start was computed off the audio thread too", bool(loops) and loops[-1]["state"] and (not ready or ready[-1].get("ff_calls", 99) <= 1), {"loop_sent_with_state": loops[-1]["state"] if loops else None, "loop_ready": ready[-1] if ready else None})
        ex = pg.locator("#export")
        check("with repeat on, the WAV link takes the section", ex.text_content() == "구간 WAV" and (ex.get_attribute("href") or "").endswith("from=2&to=3"), {"text": ex.text_content(), "href": ex.get_attribute("href")})
        if shot: pg.screenshot(path=shot)
        pg.click("#loop-toggle"); pg.wait_for_timeout(1500)
        check("repeat off: playback runs on past 3 s", clock() > 3.05, clock())
        # a held structural change, then a jump: the jump plays what was sounding; the change stays held
        pg.select_option("#apply-at", "hold"); pg.wait_for_timeout(200)
        w = api()
        H = w["content"]["nodes"]["osc"]["module"]
        r = api("/api/commit", {"commandId": "hold-edit", "expectedRevision": w["head"]["revision"], "expectedHash": w["head"]["hash"], "origin": "ai:verify", "label": "extra", "ops": [{"op": "addNode", "node": {"id": "extra", "module": H, "label": "extra", "params": {"freq": 3}, "seed": 0, "protected": [], "state": None, "at": {"x": 40, "y": 400}}}]})
        pg.wait_for_function("window.__in.some(m => m.type === 'held')", timeout=10000)
        n_old = len(w["content"]["nodes"])
        pg.evaluate("window.__out = []; window.__in = []")
        pg.evaluate("() => { const t = document.getElementById('time'); t.value = '300'; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })) }")
        pg.wait_for_function("window.__in.some(m => m.type === 'sought')", timeout=15000); pg.wait_for_timeout(500)
        o = pg.evaluate("window.__out")
        check("held change + jump: the jump uses the sounding plan, then the change is held again", r.get("ok") and len(o) == 2 and o[0]["type"] == "seek" and o[0]["nodes"] == n_old and o[1]["type"] == "plan" and o[1]["hold"] and o[1]["nodes"] == n_old + 1 and pg.locator("#fire").is_visible(), {"sent": o, "fire_visible": pg.locator("#fire").is_visible()})
        # Shift + drag on a signal lane chooses the section (25 % → 50 % of 20 s)
        cv = pg.locator(".lane canvas").first; bb = cv.bounding_box()
        pg.keyboard.down("Shift"); pg.mouse.move(bb["x"] + bb["width"] * 0.25, bb["y"] + bb["height"] / 2); pg.mouse.down()
        pg.mouse.move(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] / 2, steps=8); pg.mouse.up(); pg.keyboard.up("Shift"); pg.wait_for_timeout(400)
        a, b2 = pg.input_value("#loop-a"), pg.input_value("#loop-b")
        check("Shift + drag on a lane sets the section and turns repeat on", abs(float(a) - 5) <= 0.2 and abs(float(b2) - 10) <= 0.2 and pg.get_attribute("#loop-toggle", "aria-pressed") == "true", {"a": a, "b": b2})
        check("no page errors", not errs, errs)
        steps.append({"step": "time from the slider release to the takeover (14 s of piece fast-forwarded)", "passed": True, "detail": {"ms": took_ms}})
        b.close()
finally:
    srv.terminate()
res = {"passed": ok, "steps": steps}
if out: Path(out).write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
print(json.dumps(res, indent=1, ensure_ascii=False)); sys.exit(0 if ok else 1)
