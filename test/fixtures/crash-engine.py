#!/usr/bin/env python3
# A stand-in for renat-engine (tests): passes every request to the real engine ($RENAT_REAL_ENGINE). When the
# file $RENAT_CRASH_ARM names the store call of a request, the real engine finishes it (its write is on disk),
# then both stop before the reply is passed on: a crash after a durable write. Adapted from the independent
# review of 2026-12-10 (F6).
import json, os, subprocess, sys
p = subprocess.Popen([os.environ['RENAT_REAL_ENGINE']], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
arm = os.environ['RENAT_CRASH_ARM']
for line in sys.stdin:
    p.stdin.write(line); p.stdin.flush()
    out = p.stdout.readline()
    if os.path.exists(arm):
        try: req = json.loads(line)
        except Exception: req = {}
        if req.get('call') == open(arm).read().strip():
            os.remove(arm); p.kill(); p.wait(); os._exit(9)
    sys.stdout.write(out); sys.stdout.flush()
