# Measure a real work as a person uses it on this PC (USABLE_RELEASE §5): the workspace page in Chrome (a throwaway
# profile, deleted at the end; the user's own profile is not touched), sound on and playing, the views drawing.
# The page measures its frames and audio itself (#perf=<seconds>) and leaves perf.json with the host; this script
# samples GPU (nvidia-smi), CPU and memory of the page's and the host's processes meanwhile. The GPU is taken through
# the AI team's hold (scripts/windows/film.ps1's rule) and released however the run ends.
#   work-perf.ps1 [-Trial scripts/trials/shown-material.ts] [-Seconds 20]
param([string]$Trial = 'scripts/trials/shown-material.ts', [int]$Seconds = 20)
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $dir)
$prof = Join-Path $env:TEMP 'renat-perf-profile'
$work = Join-Path $env:TEMP "renat-perf-work-$(Get-Date -Format HHmmss)"
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$hold = 'C:\Users\User\AI-Work\renat-pc\gpu-hold.ps1'; $held = $false
& {
  Set-Location $repo
  'commit:'; git rev-parse --short HEAD
  node scripts/build-ui.ts 2>&1 | Out-Null
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  Push-Location rust; cargo build --release --quiet 2>&1 | Select-Object -Last 3; Pop-Location
  node $Trial $work 2>&1 | Select-Object -Last 2
  if (Test-Path $hold) { & powershell -NoProfile -ExecutionPolicy Bypass -File $hold acquire -WaitMinutes 5 -FreeMiB 3000; "gpu-hold acquire exit: $LASTEXITCODE"; $script:held = ($LASTEXITCODE -eq 0) }
  # no hold, no run: the GPU is the AI team's while their job runs (measuring beside it would also be wrong)
  if ((Test-Path $hold) -and -not $script:held) { 'not measured: the GPU hold was not given (an AI job is running); try later'; return }
  $si = New-Object System.Diagnostics.ProcessStartInfo 'node', "src/host/server.ts `"$work`" --port 0"
  $si.WorkingDirectory = $repo; $si.RedirectStandardOutput = $true; $si.UseShellExecute = $false; $si.CreateNoWindow = $true
  $srv = [System.Diagnostics.Process]::Start($si)
  $launch = [regex]::Match($srv.StandardOutput.ReadLine(), 'http://\S+/\?k=[\w-]+').Value
  if (Test-Path $prof) { Remove-Item -Recurse -Force $prof }
  $c = Start-Process $chrome -ArgumentList @('--window-size=1600,1000', "--user-data-dir=$prof", '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', "$launch#perf=$Seconds") -PassThru
  $samples = @(); $t0 = Get-Date; $prev = @{}
  while (((Get-Date) - $t0).TotalSeconds -lt ($Seconds + 90) -and -not (Test-Path (Join-Path $work 'perf.json'))) {
    $g = (& nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader,nounits) -split ','
    $procs = Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*renat-perf-profile*') -or $_.ProcessId -eq $srv.Id -or $_.ParentProcessId -eq $srv.Id }
    $cpu = 0.0; $mem = 0.0
    foreach ($p in $procs) { $pp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if ($pp) { $k = $p.ProcessId; $tt = $pp.TotalProcessorTime.TotalSeconds; if ($prev.ContainsKey($k)) { $cpu += $tt - $prev[$k] }; $prev[$k] = $tt; $mem += $pp.WorkingSet64 / 1MB } }
    $samples += [pscustomobject]@{ t = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1); gpu_util = [int]$g[0]; vram_mib = [int]$g[1]; cpu_cores = [math]::Round($cpu, 2); ram_mb = [math]::Round($mem) }
    Start-Sleep -Seconds 1
  }
  'perf (page):'; if (Test-Path (Join-Path $work 'perf.json')) { Get-Content (Join-Path $work 'perf.json') } else { 'no result' }
  'samples (1 s apart: gpu %, vram MiB, cpu cores used over the second, ram MB of page + host):'
  $samples | ConvertTo-Json -Compress
  Get-CimInstance Win32_Process -Filter "Name like '%chrome%'" | Where-Object { $_.CommandLine -like '*renat-perf-profile*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (-not $srv.HasExited) { $srv.Kill() }
  Start-Sleep 1; Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue
} *>&1 | Out-File -Encoding utf8 (Join-Path $dir 'work-perf.log')
# released whether or not it was given: an acquire that timed out leaves its request in place, which would pause
# the AI team's queue
if (Test-Path $hold) { & powershell -NoProfile -ExecutionPolicy Bypass -File $hold release *>&1 | Out-File -Append -Encoding utf8 (Join-Path $dir 'work-perf.log') }
'done' | Out-File -Encoding utf8 (Join-Path $dir 'work-perf.done')
