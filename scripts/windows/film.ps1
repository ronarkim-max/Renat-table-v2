# Film a work on this PC's GPU (WebGPU: motion and grains as the workspace draws them), unattended.
# Builds the work from a trial script into a temporary folder, starts the host, opens the workspace in a temporary
# Chrome profile with #film=<node>,<fps>,<w>x<h>, waits for the film, copies it to scripts\windows\film-out, and
# removes the profile. The user's own Chrome profile is not used. Run through run-branch.ps1 (fresh checkout).
# Settings (optional) in scripts\windows\film.query: "<trial script> <node> <fps> <w>x<h> [blur=<n>]"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $dir)
$prof = Join-Path $env:TEMP 'renat-film-profile'
$work = Join-Path $env:TEMP 'renat-film-work'
$outDir = Join-Path $dir 'film-out'
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
& {
  'commit:'; git -C $repo rev-parse --short HEAD
  $qf = Join-Path $dir 'film.query'
  $q = if (Test-Path $qf) { (Get-Content $qf -Raw).Trim() -split '\s+' } else { @('scripts/trials/struck-pile-film.ts', 'show', '30', '1280x720') }
  "settings: $q"
  Set-Location $repo
  $lockStamp = Get-Item node_modules/.package-lock.json -ErrorAction SilentlyContinue
  if (-not (Test-Path node_modules) -or -not $lockStamp -or (Get-Item package-lock.json).LastWriteTime -gt $lockStamp.LastWriteTime) { npm ci --no-audit --no-fund 2>&1 | Select-Object -Last 2 } # as rust-native.ps1: the lock as it is, when it changed
  node scripts/build-ui.ts 2>&1
  # the host's engine from this commit too (its store checks the work's rules: an older engine refuses newer works)
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  Push-Location (Join-Path $repo 'rust'); cargo build --release --quiet 2>&1; "engine build: exit $LASTEXITCODE"; Pop-Location
  foreach ($p in @($prof, $work, $outDir)) { if (Test-Path $p) { Remove-Item -Recurse -Force $p } }
  # a trial script, or a piece written as Act (the text a person types in the page's Act panel)
  if ($q[0] -like '*.act') { node scripts/act-to-work.ts $q[0] $work 2>&1 } else { node $q[0] $work 2>&1 }
  $si = New-Object System.Diagnostics.ProcessStartInfo 'node', "src/host/server.ts `"$work`" --port 0"
  $si.WorkingDirectory = $repo; $si.RedirectStandardOutput = $true; $si.UseShellExecute = $false; $si.CreateNoWindow = $true
  $srv = [System.Diagnostics.Process]::Start($si)
  $line = $srv.StandardOutput.ReadLine()
  $launch = [regex]::Match($line, 'http://\S+/\?k=[\w-]+').Value
  "host: $($launch -replace 'k=[\w-]+', 'k=(hidden)')"
  $url = $launch + "#film=$($q[1]),$($q[2]),$($q[3])"
  if ($q.Count -gt 4) { $url += ',' + ($q[4..($q.Count - 1)] -join ',') } # e.g. blur=8 (instants averaged per frame), tracer=kernel:mega
  # GPU time-sharing with RENAT AI (its runner on this PC, tested 12-15): pause its queue and free its VRAM before
  # filming; its running job is never killed (acquire waits for it). The hold is released however filming ends (a
  # forgotten hold would stop their queue for 6 h). No script = no AI runner here: film as before. (AI team's
  # proposal 5ac3e7b on claude/ai-gpu-hold, with the release made unconditional.)
  $hold = 'C:\Users\User\AI-Work\renat-pc\gpu-hold.ps1'
  if (Test-Path $hold) { 'gpu-hold:'; & powershell -NoProfile -ExecutionPolicy Bypass -File $hold acquire -WaitMinutes 300 -FreeMiB 4000; $acq = $LASTEXITCODE; "gpu-hold acquire exit: $acq" } else { $acq = 0 }
  # (12-16) acquire timed out with no report from the runner: the GPU is NOT taken because a heartbeat is old. It is
  # taken only if this machine shows, twice 30 s apart with the hold in place throughout (a runner that starts meanwhile
  # sees the hold and pauses before any job): no runner process (by its command line), no process started from
  # AI-Work\renat-pc, no GPU compute process, at least 4000 MiB free. A runner present but silent is not grounds: no
  # film, the hold released so their queue is not stopped for hours. Nothing of theirs is stopped either way.
  if ($acq -ne 0) {
    $aiRoot = 'C:\Users\User\AI-Work\renat-pc'
    $look = {
      $r = @(Get-CimInstance Win32_Process -Filter "Name like 'powershell%' or Name like 'pwsh%'" | Where-Object { $_.CommandLine -like '*renat-pc*runner.ps1*' -or $_.CommandLine -like '*start-runner*' } | ForEach-Object { $_.ProcessId })
      $u = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$aiRoot\*" -or $_.CommandLine -like "*$aiRoot*" } | Where-Object { $_.CommandLine -notlike '*gpu-hold.ps1*' } | ForEach-Object { "$($_.ProcessId) $($_.Name)" })
      $a = @(& nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits 2>$null | Where-Object { $_ })
      $m = (& nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits | Select-Object -First 1) -split ','
      $free = [int]$m[1].Trim() - [int]$m[0].Trim()
      @{ runner = $r; ai_processes = $u; compute = $a; free_mib = $free; clear = ($r.Count -eq 0 -and $u.Count -eq 0 -and $a.Count -eq 0 -and $free -ge 4000) }
    }
    $c1 = & $look; Start-Sleep -Seconds 30; (Get-Item 'C:\Users\User\AI-Work\renat-pc\GPU-HOLD').LastWriteTime = Get-Date; $c2 = & $look
    'process check 1:'; $c1 | ConvertTo-Json -Compress; 'process check 2:'; $c2 | ConvertTo-Json -Compress
    if (-not ($c1.clear -and $c2.clear)) {
      'not filming: the AI side may still be running or holding the GPU; hold released'
      & powershell -NoProfile -ExecutionPolicy Bypass -File $hold release
      if (-not $srv.HasExited) { $srv.Kill() }
      return
    }
    'taken by the process check (no runner, no AI process, no GPU compute, VRAM free, twice)'
  }
  try {
  # the hardware state filmed under (a speed measurement on the real GPU, not the software check)
  try { 'gpu at start:'; & nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader } catch {}
  $t0 = Get-Date
  $c = Start-Process $chrome -ArgumentList @('--window-size=1600,1000', "--user-data-dir=$prof", '--no-first-run', '--no-default-browser-check', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', $url) -PassThru
  $film = $null
  # how long to wait: film.minutes beside this script if there (a path traced film takes far longer), else 25
  $mf = Join-Path $dir 'film.minutes'; $minutes = if (Test-Path $mf) { [double]((Get-Content $mf -Raw).Trim()) } else { 25 }
  while (((Get-Date) - $t0).TotalMinutes -lt $minutes) {
    $film = Get-ChildItem (Join-Path $work 'films') -Filter film.json -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($film) { break }
    Start-Sleep -Seconds 3
  }
  "seconds: $([math]::Round(((Get-Date) - $t0).TotalSeconds, 1))"
  # what the page says it did (its title: 'film done' or 'film failed: <reason>')
  Get-Process chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like 'film*' } | ForEach-Object { "page: $($_.MainWindowTitle)" }
  Get-CimInstance Win32_Process -Filter "Name like '%chrome%'" | Where-Object { $_.CommandLine -like "*renat-film-profile*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (-not $srv.HasExited) { $srv.Kill() }
  if ($film) {
    Copy-Item -Recurse $film.Directory.FullName $outDir
    'film:'; Get-Content $film.FullName
  } else {
    'no film (timed out)'
    Get-ChildItem (Join-Path $work 'films') -Recurse -ErrorAction SilentlyContinue | Select-Object -Last 3 | ForEach-Object { $_.FullName }
  }
  Start-Sleep -Seconds 1
  Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue
  'profile removed:'; -not (Test-Path $prof)
  } finally {
    if (Test-Path $hold) { & powershell -NoProfile -ExecutionPolicy Bypass -File $hold release }
  }
} *>&1 | Out-File -Encoding utf8 (Join-Path $dir 'film.log')
'done' | Out-File -Encoding utf8 (Join-Path $dir 'film.done')
