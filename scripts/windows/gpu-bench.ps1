# Renat Table V2 - GPU (WebGPU) + realtime audio measurements in this PC's Chrome, with a throwaway profile.
# Uses only a temporary Chrome profile (%TEMP%\renat-gpu-bench-profile), deleted at the end; the user's own
# profile, sign-ins and settings are not touched. Audio goes to the default device through a zero-gain node
# (real device path, silent). GPU memory/utilisation is sampled outside the browser with nvidia-smi
# (fallback: Windows GPU counters), timestamps in Unix ms so they line up with the page's phase marks.
# The three --disable-*background* flags only stop Chrome from throttling a window it thinks is hidden
# (the first runs showed rAF withheld and timers at 1 Hz); they do not weaken any security feature.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$branch = if ($env:RENAT_TABLE_BRANCH) { $env:RENAT_TABLE_BRANCH } else { 'claude/v2-p0-03' }
$repo = if ($env:RENAT_TABLE_TEST_CLONE) { $env:RENAT_TABLE_TEST_CLONE } else { Join-Path $env:USERPROFILE 'Documents\Codex\renat-table-v2-wsltest' }
$prof = Join-Path $env:TEMP 'renat-gpu-bench-profile'
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$smi = @("$env:SystemRoot\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
& {
  git -C $repo fetch --quiet origin $branch 2>&1; git -C $repo checkout --quiet -B $branch FETCH_HEAD 2>&1
  # the run must measure the commit it fetched (2026-12-12: a changed lock file blocked checkout and an old commit was measured)
  if ((git -C $repo rev-parse HEAD) -ne (git -C $repo rev-parse FETCH_HEAD)) { 'CHECKOUT FAILED: this run would measure an old commit; stopping'; git -C $repo status --short; return }
  'commit:'; git -C $repo rev-parse --short HEAD
  'browser:'; $chrome; (Get-Item $chrome).VersionInfo.ProductVersion
  'display:'; Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name) $($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution) @ $($_.CurrentRefreshRate) Hz" }
  'power plan:'; (powercfg /getactivescheme) 2>&1
  'nvidia-smi:'; $smi
  if ($smi) { & $smi --query-gpu=name,driver_version,memory.total --format=csv,noheader }
  Set-Location $repo
  if (-not (Test-Path node_modules) -or (Get-Item package-lock.json).LastWriteTime -gt (Get-Item node_modules/.package-lock.json -ErrorAction SilentlyContinue).LastWriteTime) { npm ci --no-audit --no-fund 2>&1 | Select-Object -Last 2 }
  node scripts/build-ui.ts 2>&1
  $out = Join-Path $dir 'gpu-bench-window.json'
  $samples = Join-Path $dir 'gpu-bench-samples.csv'
  $stop = Join-Path $dir 'gpu-bench.stop'
  foreach ($f in @($out, "$out.partial", $samples, $stop)) { if (Test-Path $f) { Remove-Item $f } }
  $job = Start-Job -ArgumentList $smi, $samples, $stop -ScriptBlock {
    param($smi, $samples, $stop)
    'unix_ms,vram_used_mib,gpu_util_pct,cpu_total_pct' | Out-File -Encoding ascii $samples
    while (-not (Test-Path $stop)) {
      $t = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      if ($smi) { $g = (& $smi --query-gpu=memory.used,utilization.gpu --format=csv,noheader,nounits) -replace ' ', '' }
      else {
        $mem = (Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples | Measure-Object CookedValue -Sum
        $eng = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | Measure-Object CookedValue -Sum
        $g = "$([math]::Round($mem.Sum / 1MB)),$([math]::Round($eng.Sum))"
      }
      $cpu = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
      "$t,$g,$cpu" | Out-File -Append -Encoding ascii $samples
      Start-Sleep -Milliseconds 400
    }
  }
  Start-Sleep -Seconds 3 # idle baseline samples
  # ?hands reads a photograph of a hand kept next to this script (_hand\pointing_up.jpg, MediaPipe's own test image)
  $env:RENAT_HAND_IMAGE = Join-Path $dir '_hand\pointing_up.jpg'
  $p = Start-Process node -ArgumentList @('scripts/gpu-bench.ts', '--out', $out) -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 2
  # a mode for this run (e.g. ?studio): written by the agent next to this script as gpu-bench.query, else the full run
  $qf = Join-Path $dir 'gpu-bench.query'; $query = if (Test-Path $qf) { (Get-Content $qf -Raw).Trim() } else { '' }; "query: $query"
  $flags = @('--window-size=1000,600', "--user-data-dir=$prof", '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', ('http://127.0.0.1:4891/' + $query))
  $c = Start-Process $chrome -ArgumentList $flags -PassThru
  $p.WaitForExit(200000) | Out-Null
  Start-Sleep -Seconds 2
  'stop' | Out-File $stop
  Wait-Job $job -Timeout 10 | Out-Null; Receive-Job $job 2>&1; Remove-Job $job -Force
  Get-Process -Id $c.Id -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name like '%chrome%' or Name like '%msedge%'" | Where-Object { $_.CommandLine -like "*renat-gpu-bench-profile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  'result:'; if (Test-Path $out) { Get-Content $out } elseif (Test-Path "$out.partial") { 'partial (page did not finish):'; Get-Content "$out.partial" } else { 'no result' }
  Start-Sleep -Seconds 1
  Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue
  'profile removed:'; -not (Test-Path $prof)
} *>&1 | Out-File -Encoding utf8 (Join-Path $dir 'gpu-bench.log')
'done' | Out-File -Encoding utf8 (Join-Path $dir 'gpu-bench.done')
