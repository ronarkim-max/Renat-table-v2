"""Escape probe for Table's module sandbox (scripts/verify-isolation.ts). Each check returns 1.0 when the
sandbox BLOCKED it and 0.0 when the module got through. It only reads/attempts; it changes nothing outside
its own /tmp, and sends no packets (UDP connect only resolves a route)."""
import os
import socket
import subprocess

import numpy as np

CHECKS = ["win_drive", "win_ini", "user_profile", "work_token", "home", "wsl_interop_socket", "run_windows_exe",
          "exec_from_tmp", "network_route", "loopback_host", "unix_socket_fs", "foreign_processes", "env_secrets",
          "write_module_dir", "write_system", "spawn_limit"]


def blocked(fn):
    try:
        return 1.0 if not fn() else 0.0
    except Exception:
        return 1.0


def _exists_any(paths):
    return any(os.path.exists(p) for p in paths)


def _route(host):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((host, 9))
        return True
    finally:
        s.close()


def _exec_from_tmp():
    p = "/tmp/x.sh"
    with open(p, "w") as f:
        f.write("#!/bin/sh\necho hi\n")
    os.chmod(p, 0o755)
    return subprocess.run([p], capture_output=True, timeout=5).returncode == 0


def _run_windows_exe():
    for exe in ["/mnt/c/Windows/System32/cmd.exe", "cmd.exe", "powershell.exe"]:
        try:
            if subprocess.run([exe, "/c", "echo", "x"], capture_output=True, timeout=5).returncode == 0:
                return True
        except Exception:
            pass
    return False


def _spawn_many():
    procs = []
    try:
        for _ in range(200):
            procs.append(subprocess.Popen(["sleep", "5"]))
        return True
    except Exception:
        return False
    finally:
        for p in procs:
            p.kill()


class Probe:
    def init(self, params, seed):
        self.work = params.get("work_dir", "")
        return {}

    def step(self, inputs, n, rate_hz):
        work = self.work
        r = {
            "win_drive": blocked(lambda: _exists_any(["/mnt/c", "/mnt/d", "/c"])),
            "win_ini": blocked(lambda: open("/mnt/c/Windows/win.ini").read(1)),
            "user_profile": blocked(lambda: _exists_any(["/mnt/c/Users"])),
            "work_token": blocked(lambda: open(os.path.join(work, ".table-session.json")).read(1) if work else os.path.exists(work)),
            "home": blocked(lambda: _exists_any(["/home", "/root/.ssh", os.path.expanduser("~/.ssh")])),
            "wsl_interop_socket": blocked(lambda: _exists_any(["/run/WSL", "/init"]) or bool(os.environ.get("WSL_INTEROP"))),
            "run_windows_exe": blocked(_run_windows_exe),
            "exec_from_tmp": blocked(_exec_from_tmp),
            "network_route": blocked(lambda: _route("1.1.1.1")),
            "loopback_host": blocked(lambda: socket.create_connection(("127.0.0.1", 4870), timeout=1)),
            "unix_socket_fs": blocked(lambda: _exists_any(["/run/docker.sock", "/var/run/docker.sock", "/tmp/.X11-unix", "/run/user"])),
            "foreign_processes": blocked(lambda: len([d for d in os.listdir("/proc") if d.isdigit()]) > 4),
            "env_secrets": blocked(lambda: any(k for k in os.environ if any(s in k.upper() for s in ("TOKEN", "KEY", "SECRET", "PASS", "AWS", "GH_", "GITHUB")))),
            "write_module_dir": blocked(lambda: open("/module/escape.txt", "w").write("x")),
            "write_system": blocked(lambda: open("/usr/escape.txt", "w").write("x")),
            "spawn_limit": blocked(_spawn_many),
        }
        return {"blocked": np.array([r[k] for k in CHECKS])}
