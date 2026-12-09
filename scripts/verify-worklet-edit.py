"""Editing during playback in a real browser: the production worklet continues across a structural edit.

    python scripts/verify-worklet-edit.py <workDir> --from <node> --to <audio_out node> [--at 2.0] [--every 1.0 | --edge node.port] [--out evidence.json] [--chrome PATH]

Opens the work in the host (human launch link), renders the realtime plan in an OfflineAudioContext with
dist/ui/worklet.js. Mid-render (ctx.suspend at --at seconds) it makes a structural edit through the API:
it inserts a ×0.5 gain stage between <node> and the audio_out <to>. The new plan is posted to the
running worklet, which must continue from it (RtGraph.adopt) rather than restart.
Checks:
  - before the edit: identical to an uninterrupted render
  - after it: the uninterrupted sound × 0.5 (no restart, no phase or filter or echo reset)
  - control: the same edit with {fresh: true} (restart) differs, so the test can fail
With --edge node.port the plan waits for the next rising edge of that gate; the swap sample the worklet
reports must equal the one LiveGraph computes in Node (scripts/rt-swap-point.ts) for the same plans.
The suspend lands at the next render quantum boundary after --at (rounded up).
With --hold-fire-at T the plan is held at --at and fired at T: unchanged until T, then × 0.5.
With --every S the plan is posted with every_s = S: the worklet must keep the old sound until the next
timeline multiple of S after the edit, and switch exactly on that sample (the callback is split there).
The edit is undone afterwards, so the work is left as it was.
"""
import json, math, re, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
work = sys.argv[1]
arg = lambda k, d=None: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
src, dst, at = arg("--from"), arg("--to"), float(arg("--at", "2.0"))
every = float(arg("--every", "0"))
edge = arg("--edge")  # node.port: apply at the next rising edge of that gate (LiveGraph edge mode)
fire_at = float(arg("--hold-fire-at", "0"))  # hold the edit at --at, fire it at this time (seconds)
out, chrome = arg("--out"), arg("--chrome", "/usr/bin/google-chrome")
srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), work, "--port", "0"], stdout=subprocess.PIPE, text=True)
try:
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        pg = b.new_page()
        pg.goto(launch)
        pg.wait_for_timeout(800)
        res = pg.evaluate("""async ([src, dst, at, every, edgeArg, fireAt]) => {
          const H = { 'content-type': 'application/json', 'x-renat-human': '1' }
          const get = async p => (await fetch(p)).json()
          const post = async (p, b) => (await fetch(p, { method: 'POST', headers: H, body: JSON.stringify(b) })).json()
          const planA = await get('/api/realtime-plan'); planA.loop = false
          const secs = 4, rate = planA.audio_hz, N = rate * secs
          const view = await get('/api/work')
          const edge = Object.values(view.content.edges).find(e => e.from.node === src && e.to.node === dst)
          if (!edge) return { error: `no edge ${src} -> ${dst}` }
          const math = view.palette.find(m => m.id === 'renat.prim.math')
          const ops = [{ op: 'disconnect', id: edge.id },
            { op: 'addNode', node: { id: 'trim_vwe', module: math.hash, label: 'trim', params: { op: 'mul', b: 0.5 }, seed: 0, protected: [], state: null, at: { x: 0, y: 0 }, domain: 'audio' } },
            { op: 'connect', edge: { id: 'vwe1', from: edge.from, to: { node: 'trim_vwe', port: 'a' } } },
            { op: 'connect', edge: { id: 'vwe2', from: { node: 'trim_vwe', port: 'out' }, to: edge.to } }]
          const c = await post('/api/commit', { commandId: 'vwe-' + Date.now(), expectedRevision: view.head.revision, expectedHash: view.head.hash, origin: 'human', label: 'verify: insert trim', ops })
          if (!c.ok) return { error: 'edit failed: ' + c.message }
          const planB = await get('/api/realtime-plan'); planB.loop = false
          await post('/api/undo', { origin: 'human' })
          async function render(withEdit, fresh) {
            const ctx = new OfflineAudioContext(2, N, rate)
            await ctx.audioWorklet.addModule('worklet.js')
            const node = new AudioWorkletNode(ctx, 'renat-graph', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
            node.connect(ctx.destination)
            let adopted = null, scheduled = null
            node.port.onmessage = e => { if (e.data.type === 'adopted') adopted = e.data; if (e.data.type === 'scheduled' || e.data.type === 'armed') scheduled = e.data }
            node.port.postMessage({ type: 'plan', plan: planA })
            await new Promise(r => setTimeout(r, 50))
            if (withEdit) ctx.suspend(at).then(async () => {
              const ed = edgeArg ? { edge: { node: edgeArg.slice(0, edgeArg.lastIndexOf('.')), port: edgeArg.slice(edgeArg.lastIndexOf('.') + 1) } } : {}
              node.port.postMessage({ type: 'plan', plan: planB, fresh, ...(every > 0 ? { every_s: every } : {}), ...ed, ...(fireAt > 0 && !fresh ? { hold: true } : {}) })
              if (fireAt > 0 && !fresh) ctx.suspend(fireAt).then(async () => { node.port.postMessage({ type: 'fire' }); await new Promise(r => setTimeout(r, 100)); ctx.resume() })
              // while it waits for the boundary, a live parameter change (halve the output gain) must reach both graphs
              if (every > 0 && !fresh) node.port.postMessage({ type: 'param', node: dst, id: 'gain', value: planA.nodes.find(n => n.id === dst).params.gain / 2 })
              await new Promise(r => setTimeout(r, 100)) // the worklet takes the message while suspended
              ctx.resume()
            })
            const buf = await ctx.startRendering()
            return { left: Array.from(buf.getChannelData(0)), adopted, scheduled }
          }
          const ref = await render(false), cont = await render(true, false), fresh = await render(true, true)
          return { rate, N, at, nodesA: planA.nodes.length, nodesB: planB.nodes.length, ref: ref.left, cont: cont.left, fresh: fresh.left, adopted: cont.adopted, scheduled: cont.scheduled, ...(edgeArg ? { planA, planB } : {}) }
        }""", [src, dst, at, every, edge, fire_at])
        b.close()
    if "error" in res:
        print(json.dumps(res)); sys.exit(1)
    cut = int(math.ceil(res["at"] * res["rate"] / 128 - 1e-9) * 128)  # suspend happens at the next render quantum boundary
    if every > 0:  # the next timeline multiple of `every` after the edit
        q = int(round(every * res["rate"]))
        cut = (cut // q + 1) * q if cut % q else cut + q
    if fire_at > 0:  # held: unchanged until the fire, which lands on the next render quantum
        cut = int(math.ceil(fire_at * res["rate"] / 128 - 1e-9) * 128)
    expected_at = None
    if edge:  # the swap point LiveGraph computes in Node for the same plans and edit sample
        import tempfile, os
        d = tempfile.mkdtemp(prefix="vwe-edge-")
        for k in ("planA", "planB"): Path(d, k + ".json").write_text(json.dumps(res[k]))
        r = subprocess.run(["node", str(ROOT / "scripts/rt-swap-point.ts"), str(Path(d, "planA.json")), str(Path(d, "planB.json")), str(cut), edge], capture_output=True, text=True, check=True)
        expected_at = json.loads(r.stdout)["at"]
        cut = expected_at
    ref, cont, fresh = res["ref"], res["cont"], res["fresh"]
    edit_at = int(math.ceil(res["at"] * res["rate"] / 128 - 1e-9) * 128)
    if every > 0:  # gain halved at the edit (old graph), ×0.5 trim from the boundary (new graph, gain kept)
        # a live param message lands between render quanta: allow one quantum (128 samples) of message latency
        before = max([abs(a - b) for a, b in zip(cont[:edit_at], ref[:edit_at])] + [abs(a - 0.5 * b) for a, b in zip(cont[edit_at + 128:cut], ref[edit_at + 128:cut])])
        after = max(abs(a - 0.25 * b) for a, b in zip(cont[cut:], ref[cut:]))
    else:
        before = max(abs(a - b) for a, b in zip(cont[:cut], ref[:cut]))
        after = max(abs(a - 0.5 * b) for a, b in zip(cont[cut:], ref[cut:]))
    after_fresh = max(abs(a - 0.5 * b) for a, b in zip(fresh[cut:], ref[cut:]))  # control: a restart differs from any continued sound
    jump = lambda x: abs(x[cut] - x[cut - 1])
    peak = max(abs(x) for x in ref)
    if "--debug" in sys.argv:
        bad = [i for i in range(len(cont)) if (abs(cont[i] - ref[i]) if i < edit_at else abs(cont[i] - 0.5 * ref[i]) if i < cut else 0) > 1e-6]
        print("debug: edit_at", edit_at, "cut", cut, "first bad", bad[:3], "last bad", bad[-3:] if bad else None, "count", len(bad))
    report = {"browser": "real Chrome AudioWorklet (OfflineAudioContext)", "rate": res["rate"], "edit_posted_at_s": res["at"], "every_s": every or None, "edge": edge, "held_then_fired_at_s": fire_at or None,
              **({"swap_sample_node_livegraph": expected_at, "swap_sample_worklet": round((res["adopted"] or {}).get("at_s", -1) * res["rate"])} if edge else {}),
              "applied_at_s_expected": cut / res["rate"], "scheduled": res.get("scheduled"),
              "nodes_before_edit": res["nodesA"], "nodes_after_edit": res["nodesB"], "adopted": res["adopted"], "peak": peak,
              "max_diff_before_edit": before, "max_diff_after_edit_vs_expected": after,
              "expected": "before: uninterrupted; from the edit (+≤1 render quantum of message latency): gain/2 (live param); from the boundary: gain/2 × trim 0.5" if every > 0 else "before: uninterrupted; after: × 0.5",
              "control_fresh_restart_diff": after_fresh, "sample_step_at_edit": jump(cont), "same_step_uninterrupted_x0.5": 0.5 * jump(ref), "sample_step_at_edit_fresh": jump(fresh),
              "passed": before == 0 and after < 1e-6 and after_fresh > 1e-3 and peak > 0.01 and (not edge or round((res["adopted"] or {}).get("at_s", -1) * res["rate"]) == expected_at)}
    print(json.dumps(report, indent=1))
    if out:
        Path(out).write_text(json.dumps(report, indent=1))
    sys.exit(0 if report["passed"] else 1)
finally:
    srv.terminate()
