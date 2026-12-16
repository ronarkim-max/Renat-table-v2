"""Talking with the agent in the real workspace, locally (V2-IMPL-80): sherpa-onnx in workers (Silero VAD, SenseVoice,
Supertonic 3) from vendor/voice (node scripts/fetch-voice.ts), nothing sent anywhere.
A. Without a microphone: Korean sentences spoken by the speaking worker and fed back as microphone frames to the
   listening worker — what is heard is what was said; when speech begins vs when the detector says so; the cost of
   making and of recognising speech. The agent's voice cut by the person: the synthesis stops mid-sentence and what was
   scheduled is cut — measured.
B. With a microphone (Chrome's fake capture playing a Korean sentence made in A): the person has selected a node; the
   agent says it is at work; the person presses 말로 and speaks — the host's fence rises (the agent is interrupted), the
   agent's command prepared before is refused, and the host gets the person's line with "this" = the selected node.

    python scripts/verify-voice-ui.py <work-dir> <node> [--out e.json]
(this machine: 2 CPU cores, no GPU — the speeds are a floor; the PC is measured separately)
"""
import difflib, json, re, statistics, struct, subprocess, sys, tempfile, time, urllib.request, wave
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
work, NODE = Path(sys.argv[1]), sys.argv[2]
out = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
steps, ok = [], True
def check(name, cond, detail=None):
    global ok
    steps.append({"step": name, "passed": bool(cond), **({"detail": detail} if detail is not None else {})}); ok = ok and bool(cond)
norm = lambda t: re.sub(r"[\s.,!?·]", "", t)
SENTENCES = ["이 모서리를 조금 더 둥글게 만들어 줘.", "저 빨간 구슬이 떨어질 때 소리를 더 밝게 해 봐."]
LONG = "지금 조명의 색을 바꾸고 있어요. 먼저 왼쪽 등을 조금 더 따뜻하게 하고, 그다음에 오른쪽 등을 낮출게요. 마지막으로 바닥의 반사를 줄여서 전체를 차분하게 만들겠습니다."
def serve():
    srv = subprocess.Popen(["node", str(ROOT / "src/host/server.ts"), str(work), "--port", "0"], stdout=subprocess.PIPE, text=True)
    launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
    return srv, launch, launch.split("/?")[0]
def agent(host, path, body=None):
    token = json.loads((work / ".table-session.json").read_text())["token"]
    req = urllib.request.Request(host + path, data=None if body is None else json.dumps({**body, "origin": "ai:verify"}).encode(), method="GET" if body is None else "POST",
                                 headers={"x-renat-token": token, "content-type": "application/json"})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
wav_path = Path(tempfile.mkdtemp()) / "said.wav"
# ---------------------------------------------------------------- A
srv, launch, host = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox", "--disable-background-networking", "--autoplay-policy=no-user-gesture-required"])
        pg = b.new_page(); errors, requests = [], []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.context.on("request", lambda r: requests.append(r.url))
        pg.goto(launch); pg.wait_for_selector("#graph", timeout=120000)
        trips = [pg.evaluate("([t, k]) => window.__renatVoiceRoundTrip(t, 'ko', k)", [s, i == 0]) for i, s in enumerate(SENTENCES)]
        pcm = trips[0].pop("pcm")
        sims = [round(difflib.SequenceMatcher(None, norm(s), norm(next((h["text"] for h in r["heard"] if h["final"]), ""))).ratio(), 3) for s, r in zip(SENTENCES, trips)]
        check("said and heard back (Korean, no microphone): what is heard is what was said", min(sims) >= 0.9,
              {"said": SENTENCES, "heard": [[h["text"] for h in r["heard"] if h["final"]] for r in trips], "similarity_without_spaces": sims})
        check("the detector hears speech begin within 300 ms of the sound", all(r["vad_onset_after_sound_ms"] is not None and r["vad_onset_after_sound_ms"] < 300 for r in trips),
              [r["vad_onset_after_sound_ms"] for r in trips])
        check("costs here (2 cores): making speech, recognising an utterance", True,
              [{"speech_s": round(r["sound_s"], 2), "made_ms": round(r["made"]["ms"]), "first_audio_ms": round(r["made"]["first_ms"]), "recognise_ms": round(next(h["ms"] for h in r["heard"] if h["final"])),
                "speak_ready_ms": r["speak_ready_ms"], "listen_ready_ms": r["listen_ready_ms"]} for r in trips])
        cut = pg.evaluate("t => window.__renatVoiceBargeIn(t, 'ko')", LONG)
        check("the person cuts in while the agent speaks and more is being made: silent at once, the making ended (the worker with it), a fresh speaker after",
              cut["scheduled_ahead_s"] > 0.3 and cut["cut_s"] > 0.3 and cut["silent_ms"] < 20 and cut["sources_left"] == 0 and cut["worker_ended"] and cut["synthesis_ended_ms"] < 20,
              {k: cut[k] for k in ("hushed_after_s", "scheduled_ahead_s", "cut_s", "silent_ms", "worker_ended", "synthesis_ended_ms", "sources_left", "speaker_ready_again_ms")})
        others = sorted({u.split("/")[2] for u in requests if u.startswith("http") and not u.startswith(host)})
        check("A: nothing asked of any other host; no page error", not others and not errors, {"hosts": others, "errors": errors[:3]})
        b.close()
finally:
    srv.terminate()
print(json.dumps(steps, ensure_ascii=False)[:3000], flush=True)
lead, tail, rate = 6.0, 6.0, int(trips[0]["rate"])
with wave.open(str(wav_path), "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
    body = [0] * int(lead * rate) + pcm[int(0.8 * rate):] + [0] * int(tail * rate)
    w.writeframes(struct.pack(f"<{len(body)}h", *[max(-32767, min(32767, int(x or 0))) for x in body]))
# ---------------------------------------------------------------- B
srv, launch, host = serve()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox", "--disable-background-networking", "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream",
                                    "--use-fake-device-for-media-stream", f"--use-file-for-fake-audio-capture={wav_path}"])
        ctx = b.new_context(permissions=["microphone"]); pg = ctx.new_page(); errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(launch); pg.wait_for_selector("#graph .gnode", timeout=120000); time.sleep(1)
        before = agent(host, "/api/work")["head"]
        pg.evaluate("a => { const g = [...document.querySelectorAll('#graph .gnode')].find(x => x.dataset.node === a); g.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); g.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })) }", NODE)
        f0 = agent(host, "/api/presence")["fence"]
        agent(host, "/api/presence", {"nodes": [NODE], "doing": "trying", "say": "조명을 바꾸는 중"})
        pg.click("#voice")
        pg.wait_for_function("() => document.getElementById('voice').getAttribute('aria-pressed') === 'true'", timeout=300000)
        t_on = time.time(); fence = f0
        while time.time() - t_on < 60:
            fence = agent(host, "/api/presence")["fence"]
            if fence > f0: break
            time.sleep(0.05)
        check("the person begins to speak: the agent is interrupted (the host's fence rises)", fence > f0, {"fence_before": f0, "fence_after": fence})
        # the agent's command prepared before (it read fence f0): refused
        num = next(k for k, v in agent(host, "/api/work")["content"]["nodes"][NODE]["params"].items() if isinstance(v, (int, float)) and not isinstance(v, bool))
        stale = agent(host, "/api/commit", {"commandId": f"stale-{time.time()}", "expectedRevision": before["revision"], "expectedHash": before["hash"], "fence": f0, "label": "stale",
                                              "ops": [{"op": "setParam", "node": NODE, "param": num, "value": 0.123}]})
        check("…its command prepared before is refused", stale.get("code") == "interrupted", stale.get("code") or stale)
        u, t1 = None, time.time()
        while time.time() - t1 < 120:
            us = [x for x in agent(host, "/api/utterances")["utterances"] if x["who"] == "human"]
            if us: u = us[-1]; break
            time.sleep(0.2)
        sim = round(difflib.SequenceMatcher(None, norm(SENTENCES[0]), norm(u["text"] if u else "")).ratio(), 3)
        check("the host gets what the person said, recognised on this machine", u is not None and sim >= 0.9, {"utterance": u, "similarity": sim})
        check("…with 'this' = what they had selected when they began", u is not None and u.get("nodes") == [NODE], u and u.get("nodes"))
        cap = pg.evaluate("() => document.getElementById('voice-caption').textContent")
        check("the page shows what was heard", bool(cap) and norm(cap) and difflib.SequenceMatcher(None, norm(SENTENCES[0]), norm(cap)).ratio() > 0.8, cap)
        pg.click("#voice")
        check("B: no page error; the work unchanged", not errors and agent(host, "/api/work")["head"]["hash"] == before["hash"], errors[:3])
        b.close()
finally:
    srv.terminate()
res = {"ok": ok, "steps": steps}
print(json.dumps(res, ensure_ascii=False, indent=1))
if out: Path(out).write_text(json.dumps(res, ensure_ascii=False, indent=1))
sys.exit(0 if ok else 1)
