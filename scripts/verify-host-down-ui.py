"""The workspace when its host stops (real Chrome): no page errors, and a message that stays and says what to do.

    python scripts/verify-host-down-ui.py
"""
import tempfile
import re, subprocess, json, sys
from playwright.sync_api import sync_playwright
from pathlib import Path
ROOT = str(Path(__file__).resolve().parent.parent)
work = tempfile.mkdtemp(prefix="renat-down-") + "/w"
subprocess.run(["node", f"{ROOT}/scripts/make-example-work.ts", work], check=True, stdout=subprocess.DEVNULL)
srv = subprocess.Popen(["node", f"{ROOT}/src/host/server.ts", work, "--port", "0"], stdout=subprocess.PIPE, text=True)
launch = re.search(r"(http://\S+/\?k=[\w-]+)", srv.stdout.readline()).group(1)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1500, "height": 950})
    errs=[]; pg.on("pageerror", lambda e: errs.append(str(e)[:200]))
    pg.goto(launch); pg.wait_for_timeout(2000)
    srv.terminate(); srv.wait(); pg.wait_for_timeout(3000)
    pg.click("#layout"); pg.wait_for_timeout(1500)
    t = pg.locator("#toast").text_content()
    ok = not errs and "호스트에 연결할 수 없습니다" in t and "다시 시작" in t and pg.locator("#toast.show").count() == 1
    print(json.dumps({"passed": ok, "page_errors": errs, "message": t}, ensure_ascii=False, indent=1))
    b.close()
    sys.exit(0 if ok else 1)
