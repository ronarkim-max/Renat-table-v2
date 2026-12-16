# Build rust/renat-law (renat-ir's laws over signals) for wasm32 on this PC (V2-IMPL-77): this host has the target;
# the container does not. Writes scripts\windows\law-out\renat_law.wasm with its sha256 and the commit it came from.
# Run through run-branch.ps1 (fresh checkout).
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $dir)
$out = Join-Path $dir 'law-out'; New-Item -ItemType Directory -Force $out | Out-Null
& {
  "commit: $(git -C $repo rev-parse HEAD)"
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  rustup target add wasm32-unknown-unknown 2>&1 | Select-Object -Last 1
  Push-Location (Join-Path $repo 'rust\renat-law'); cargo build --release --target wasm32-unknown-unknown 2>&1; "build exit: $LASTEXITCODE"; Pop-Location
  $w = Join-Path $repo 'rust\renat-law\target\wasm32-unknown-unknown\release\renat_law.wasm'
  if (Test-Path $w) { Copy-Item $w (Join-Path $out 'renat_law.wasm') -Force; "bytes $((Get-Item $w).Length)"; "sha256 $((Get-FileHash $w -Algorithm SHA256).Hash)" }
} *>&1 | Out-File -Encoding utf8 (Join-Path $out 'build.log')
'done' | Out-File -Encoding utf8 (Join-Path $out 'build.done')
