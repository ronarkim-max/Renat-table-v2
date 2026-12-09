"""Run Table's realtime DSP path in a real browser AudioWorklet and compare with the RtGraph in Node.

    python scripts/verify_worklet.py <workDir> [--out evidence.json] [--chrome PATH]

Starts the Table host on the work, opens the workspace through the launch link in headless Chrome,
renders the realtime plan in an OfflineAudioContext with the production worklet (dist/ui/worklet.js)
and compares sample-by-sample with the same plan stepped by Node (scripts/rt-render.ts).
Needs: python playwright and a Chrome/Chromium binary. Reports offline render speed as a load figure.
"""
import json, re, subprocess, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
work = sys.argv[1]
out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
chrome = sys.argv[sys.argv.index("--chrome") + 1] if "--chrome" in sys.argv else "/usr/bin/google-chrome"
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), work, "--port", "0"], stdout=subprocess.PIPE, text=True)
try:
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page()
        pg.goto(launch)
        pg.wait_for_timeout(800)
        res = pg.evaluate("""async () => {
          const plan = await (await fetch('/api/realtime-plan')).json()
          const secs = 2, N = plan.audio_hz * secs
          plan.loop = false
          const ctx = new OfflineAudioContext(2, N, plan.audio_hz)
          await ctx.audioWorklet.addModule('worklet.js')
          const node = new AudioWorkletNode(ctx, 'renat-graph', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
          node.connect(ctx.destination)
          node.port.postMessage({ type: 'noramp' }) // the page's 5 ms fade-in is device output; compare the graph itself
          node.port.postMessage({ type: 'plan', plan })
          await new Promise(r => setTimeout(r, 50))
          const t0 = performance.now()
          const buf = await ctx.startRendering()
          const ms = performance.now() - t0
          return { ms, secs, rate: plan.audio_hz, nodes: plan.nodes.length, plan, left: Array.from(buf.getChannelData(0)) }
        }""")
        b.close()
    ref = json.loads(subprocess.run(["node", str(ROOT / "scripts/rt-render.ts")], input=json.dumps({"plan": res["plan"], "frames": len(res["left"])}),
                                    capture_output=True, text=True, check=True).stdout)
    err = max(abs(a - b) for a, b in zip(res["left"], ref["left"]))
    peak = max(abs(a) for a in res["left"])
    report = {"browser_render_ms": round(res["ms"], 1), "audio_seconds": res["secs"], "rate": res["rate"], "nodes": res["nodes"],
              "browser_load_pct": round(res["ms"] / (res["secs"] * 1000) * 100, 2), "max_abs_diff_vs_node": err, "peak": peak,
              "passed": err < 1e-6 and peak > 0.01}
    print(json.dumps(report, indent=1))
    if out:
        Path(out).write_text(json.dumps(report, indent=1))
    sys.exit(0 if report["passed"] else 1)
finally:
    srv.terminate()
