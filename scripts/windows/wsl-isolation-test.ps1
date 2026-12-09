# Renat Table V2 — real isolation test on this Windows PC (WSL2 path). Writes results next to this script.
$ErrorActionPreference = 'Continue'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $dir 'wsl-isolation-test.log'
$repo = if ($env:RENAT_TABLE_TEST_CLONE) { $env:RENAT_TABLE_TEST_CLONE } else { Join-Path $env:USERPROFILE 'Documents\Codex\renat-table-v2-wsltest' }
$env:WSL_UTF8 = '1'
& {
  # only ever delete the throwaway test clone (name must end in -wsltest)
  if ((Test-Path $repo) -and ((Split-Path -Leaf $repo) -like '*-wsltest')) { Remove-Item -Recurse -Force $repo }
  if (-not (Test-Path $repo)) { git clone --quiet --branch claude/v2-runtime-02 --single-branch https://github.com/ronarkim-max/renat-table-v2 $repo 2>&1 }
  else { git -C $repo fetch --quiet origin claude/v2-runtime-02 2>&1; git -C $repo checkout --quiet -B claude/v2-runtime-02 FETCH_HEAD 2>&1 }
  'commit:'; git -C $repo rev-parse --short HEAD
  $wrepo = (wsl.exe -e wslpath -a ($repo -replace '\\','/')).Trim()
  'setup venv:'; wsl.exe -e sh "$wrepo/scripts/setup-wsl-python.sh" 2>&1
  Set-Location $repo
  'verify:'; node scripts/verify-isolation.ts --out (Join-Path $dir 'isolation-windows-wsl2.json') 2>&1
  'exit:' + $LASTEXITCODE
} *>&1 | Out-File -Encoding utf8 $log
'done' | Out-File -Encoding utf8 (Join-Path $dir 'wsl-isolation-test.done')
