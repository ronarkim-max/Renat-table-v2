# Renat Table V2 - the Rust build on this PC and native playback (user approval 2026-12-10).
# In the test clone only (not the user's other work folders): fetch the branch, build the Rust workspace in
# release, run its tests, add the official wasm32 target (rustup) and build the DSP core for it, build the
# native player (cpal, WASAPI), play a short realtime plan on the default output at a quiet level (gain 0.1,
# 5 s, the speaker guard on), and run the TS = Rust parity check (npm run check:rust). Writes
# rust-native.log and rust-native.done next to this script. Changes nothing outside the clone and Cargo's caches.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$branch = if ($env:RENAT_TABLE_BRANCH) { $env:RENAT_TABLE_BRANCH } else { 'claude/v2-p0-03' }
$repo = if ($env:RENAT_TABLE_TEST_CLONE) { $env:RENAT_TABLE_TEST_CLONE } else { Join-Path $env:USERPROFILE 'Documents\Codex\renat-table-v2-wsltest' }
$log = Join-Path $dir 'rust-native.log'
$done = Join-Path $dir 'rust-native.done'
foreach ($f in @($log, $done)) { if (Test-Path $f) { Remove-Item $f } }
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
function Step($name, [scriptblock]$b) {
  "== $name"
  $t = [Diagnostics.Stopwatch]::StartNew()
  & $b 2>&1 | ForEach-Object { "$_" }
  "== ${name}: exit $LASTEXITCODE, $([math]::Round($t.Elapsed.TotalSeconds, 1)) s"
}
& {
  git -C $repo fetch --quiet origin $branch 2>&1; git -C $repo checkout --quiet -B $branch FETCH_HEAD 2>&1
  # a checkout that did not happen (a file changed in the clone) must not pass as a run of the new commit
  # (2026-12-12: npm install had changed package-lock.json, checkout refused, and the old commit was tested)
  if ((git -C $repo rev-parse HEAD) -ne (git -C $repo rev-parse FETCH_HEAD)) { 'CHECKOUT FAILED: this run would test an old commit; stopping'; git -C $repo status --short; '== checkout: exit 2'; return }
  'commit:'; git -C $repo rev-parse --short HEAD
  'cpu:'; (Get-CimInstance Win32_Processor | Select-Object -First 1).Name; "logical cores: $([Environment]::ProcessorCount)"
  Set-Location $repo
  Step 'toolchain' { rustc --version; cargo --version; rustup show active-toolchain }
  Set-Location (Join-Path $repo 'rust')
  Step 'build release' { cargo build --release --quiet }
  Step 'rust tests' { cargo test --release --quiet -p renat-core -p renat-ir -p renat-dsp }
  Step 'wasm32 target' { rustup target add wasm32-unknown-unknown }
  Step 'wasm32 build (DSP core)' { cargo build --release --quiet --target wasm32-unknown-unknown -p renat-dsp --lib; Get-ChildItem target\wasm32-unknown-unknown\release\*.rlib | ForEach-Object { "$($_.Name) $([math]::Round($_.Length / 1KB)) KB" } }
  # the math module Faust programs link (renat-fmath, outside the workspace): built here because the container has no
  # wasm32 standard library; the bytes are copied next to this script and compared with the committed copy
  Step 'faust math module (renat-fmath, wasm32)' { Push-Location renat-fmath; cargo build --release --quiet --target wasm32-unknown-unknown; Pop-Location; $w = 'renat-fmath\target\wasm32-unknown-unknown\release\renat_fmath.wasm'; Copy-Item $w (Join-Path $dir 'fmath.wasm') -Force; $h = (Get-FileHash $w -Algorithm SHA256).Hash.ToLower(); "built $((Get-Item $w).Length) bytes sha256 $h"; if (Test-Path renat-fmath\fmath.wasm) { "committed sha256 $((Get-FileHash renat-fmath\fmath.wasm -Algorithm SHA256).Hash.ToLower())" } }
  # Faust compiled by Cranelift (wasmtime, feature jit; the player has it): its own target folder, then the TS = Rust
  # Faust tests against that engine (the same samples as the interpreter's)
  Step 'faust jit engine build (wasmtime)' { cargo build --release --quiet -p renat-dsp --features jit --bin renat-engine --target-dir target\jit; "$([math]::Round((Get-Item target\jit\release\renat-engine.exe).Length / 1MB, 1)) MB" }
  Step 'native player build' { cargo build --release --quiet --features play -p renat-dsp --bin renat-play }
  Set-Location $repo
  # the test clone's own packages: installed when missing or when package-lock.json changed (2026-12-12: @grame/faustwasm, approved)
  $lockStamp = Get-Item node_modules/.package-lock.json -ErrorAction SilentlyContinue
  if (-not (Test-Path node_modules) -or -not $lockStamp -or (Get-Item package-lock.json).LastWriteTime -gt $lockStamp.LastWriteTime) { npm ci --no-audit --no-fund 2>&1 | Select-Object -Last 2 } # ci: installs the lock as it is (install rewrote it, which then blocked the next checkout)
  $plan = Join-Path $env:TEMP 'renat-native-plan.json'
  $play = Join-Path $repo 'rust\target\release\renat-play.exe'
  $rate = if (Test-Path $play) { (& $play --device-rate) } else { 48000 }
  "device rate: $rate"
  Step 'plan' { node scripts/export-plan.ts 4 $plan $rate }
  Step 'bench (no device)' { & (Join-Path $repo 'rust\target\release\renat-bench.exe') $plan 4 }
  Step 'native playback (5 s, gain 0.1)' { & (Join-Path $repo 'rust\target\release\renat-play.exe') $plan 5 0.1 }
  Remove-Item $plan -ErrorAction SilentlyContinue
  Step 'far jump: from the start vs from a checkpoint (64 voices, 120 s piece, to 100 s)' { node scripts/seek-engine-bench.ts 64 120 100 }
  Step 'crowd collision step (trial 17 pile, 2880 points)' { Push-Location (Join-Path $repo 'rust'); cargo test --release --quiet -p renat-ir pile_speed -- --ignored --nocapture 2>&1 | Select-String -Pattern 'pile:' | ForEach-Object { $_.Line }; Pop-Location }
  Step 'faust TS = Rust with the jit engine' { $env:RENAT_ENGINE = (Resolve-Path rust\target\jit\release\renat-engine.exe).Path; node --test test/faust.test.ts test/silent-failures.test.ts 2>&1 | Select-String -Pattern '^# (pass|fail|skipped)|^not ok'; Remove-Item Env:RENAT_ENGINE }
  Step 'parity TS = Rust (npm run check:rust)' { node scripts/rust-check.ts 2>&1 | Select-Object -Last 40 }
  # the whole test output beside the log (TAP: the failures by name), a summary here
  $tl = Join-Path $dir 'rust-native-tests.log'
  Step 'TS tests with the Rust store (node --test)' { node --test --test-concurrency=1 --test-reporter=tap "test/**/*.test.ts" *> $tl; Select-String -Path $tl -Pattern '^# (pass|fail)|^not ok' | ForEach-Object { $_.Line } }
  Step 'contract tools (pytest)' { python -m pytest -q contracts/lce-01/tools 2>&1 | Select-Object -Last 15 }
} *>&1 | Out-File -Encoding utf8 $log
'done' | Out-File $done
