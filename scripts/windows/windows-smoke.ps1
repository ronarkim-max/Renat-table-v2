# Renat Table V2 — product-path smoke on this PC (WSL2 isolation). Results next to this script.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = if ($env:RENAT_TABLE_TEST_CLONE) { $env:RENAT_TABLE_TEST_CLONE } else { Join-Path $env:USERPROFILE 'Documents\Codex\renat-table-v2-wsltest' }
$env:WSL_UTF8 = '1'
& {
  git -C $repo fetch --quiet origin claude/v2-runtime-02 2>&1; git -C $repo checkout --quiet -B claude/v2-runtime-02 FETCH_HEAD 2>&1
  'commit:'; git -C $repo rev-parse --short HEAD
  $wrepo = (wsl.exe -e wslpath -a ($repo -replace '\\','/')).Trim()
  'setup:'; wsl.exe -e sh "$wrepo/scripts/setup-wsl-python.sh" 2>&1
  Set-Location $repo
  'isolation:'; node scripts/verify-isolation.ts --out (Join-Path $dir 'isolation-windows-wsl2-2.json') 2>&1 | Select-String '"passed"|ESCAPED|isolation"'
  'smoke:'; node scripts/smoke-session.ts --out (Join-Path $dir 'smoke-windows.json') 2>&1
  'exit:' + $LASTEXITCODE
} *>&1 | Out-File -Encoding utf8 (Join-Path $dir 'windows-smoke.log')
'done' | Out-File -Encoding utf8 (Join-Path $dir 'windows-smoke.done')
