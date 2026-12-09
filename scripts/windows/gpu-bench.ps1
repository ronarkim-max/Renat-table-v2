# Renat Table V2 — GPU (WebGPU) + realtime audio measurements in this PC's Chrome, with a throwaway profile.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = if ($env:RENAT_TABLE_TEST_CLONE) { $env:RENAT_TABLE_TEST_CLONE } else { Join-Path $env:USERPROFILE 'Documents\Codex\renat-table-v2-wsltest' }
$prof = Join-Path $env:TEMP 'renat-gpu-bench-profile'
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
& {
  git -C $repo fetch --quiet origin claude/v2-runtime-02 2>&1; git -C $repo checkout --quiet -B claude/v2-runtime-02 FETCH_HEAD 2>&1
  'commit:'; git -C $repo rev-parse --short HEAD
  'browser:'; $chrome
  Set-Location $repo
  if (-not (Test-Path node_modules)) { npm install --no-audit --no-fund 2>&1 | Select-Object -Last 2 }
  node scripts/build-ui.ts 2>&1
  foreach ($mode in @('headless', 'window')) {
    $out = Join-Path $dir "gpu-bench-$mode.json"
    if (Test-Path $out) { Remove-Item $out }
    $p = Start-Process node -ArgumentList @('scripts/gpu-bench.ts', '--out', $out) -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 2
    $flags = @("--user-data-dir=$prof", '--no-first-run', '--no-default-browser-check', 'http://127.0.0.1:4891/')
    if ($mode -eq 'headless') { $flags = @('--headless=new') + $flags } else { $flags = @('--window-size=1000,600') + $flags }
    $c = Start-Process $chrome -ArgumentList $flags -PassThru
    $p.WaitForExit(120000) | Out-Null
    Get-Process -Id $c.Id -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name like '%chrome%' or Name like '%msedge%'" | Where-Object { $_.CommandLine -like "*renat-gpu-bench-profile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    "$mode result:"; if (Test-Path $out) { Get-Content $out } else { 'no result' }
    if ((Test-Path $out) -and ((Get-Content $out -Raw) -match '"render"')) { break }
  }
  Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue
} *>&1 | Out-File -Encoding utf8 (Join-Path $dir 'gpu-bench.log')
'done' | Out-File -Encoding utf8 (Join-Path $dir 'gpu-bench.done')
