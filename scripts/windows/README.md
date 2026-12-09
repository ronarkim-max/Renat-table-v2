# Windows measurement helpers (owner PC)

Used on 2026-12-05 to run real checks on the owner's Windows 11 PC through the agent-desktop MCP
(`wscript run-hidden.vbs <script.ps1>` runs a script without a window; the argument is a file name in the vbs's own folder, not a full path; results are written next to it).
Each script clones/updates a throwaway test clone of this repository (default
`%USERPROFILE%\Documents\Codex\renat-table-v2-wsltest`, override with `RENAT_TABLE_TEST_CLONE`).

| Script | What it does | Status |
|---|---|---|
| `wsl-isolation-test.ps1` | Table venv in WSL (`scripts/setup-wsl-python.sh`) + `scripts/verify-isolation.ts` | ran: 16/16 blocked (evidence/isolation-windows-wsl2*.json) |
| `windows-smoke.ps1` | isolation + `scripts/smoke-session.ts` product path | ran: passed (evidence/smoke-windows-wsl2.json) |
| `gpu-bench.ps1` | `scripts/gpu-bench.ts` in Chrome (windowed, temporary profile): WebGPU compute/render, production-worklet DSP load, realtime audio on the default device (zero gain), audio + saturating GPU draws; nvidia-smi samples | ran 2026-12-09 (evidence/pc-2026-12-09) |

`gpu-bench.ps1` must not touch the owner's Chrome profile: it uses `%TEMP%\renat-gpu-bench-profile` and
deletes it afterwards. Review it before running.
