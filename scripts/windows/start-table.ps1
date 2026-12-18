# Start RENAT Table on this PC and open it: one double-click (start-table.cmd), no flags.
#   start-table.cmd                      → the start page: the works in Documents\RENAT Works, the seven examples first
#                                          time (made in RENAT Works\예제), a new work by name (src/host/home.ts)
#   start-table.cmd "D:\works\Night"     → that folder's work directly (an empty or new folder becomes a new work)
# First run (or after an update) it installs the packages, builds the page and the engine; later runs start at once.
# The page opens in its own window (Edge or Chrome, a Table-only profile, no way out to the network; with neither,
# the default browser). Close this window to stop Table (the work is saved as you go).
param([string]$Work = '', [switch]$NoBrowser, [switch]$DefaultBrowser, [int]$StopAfter = 0)  # the last two: for an unattended check
$ErrorActionPreference = 'Stop'
$pause = { param($m) Write-Host $m; if (-not $NoBrowser) { Read-Host '엔터로 닫기' | Out-Null } }  # no waiting for a key when unattended
$repo = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))
$works = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'RENAT Works'
Set-Location $repo
# an installed copy (scripts/windows/install-table.ps1) is ready as it is: its own Node, packages, page and engine
$installed = Test-Path (Join-Path $repo '.installed')
$node = if (Test-Path (Join-Path $repo 'runtime\node.exe')) { Join-Path $repo 'runtime\node.exe' } else { 'node' }
if (-not $installed) {
  foreach ($tool in 'node', 'npm') { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { & $pause 'Node.js가 필요합니다: https://nodejs.org (LTS) 설치 후 다시 실행하세요.'; exit 1 } }
  $stamp = Get-Item node_modules/.package-lock.json -ErrorAction SilentlyContinue
  if (-not (Test-Path node_modules) -or -not $stamp -or (Get-Item package-lock.json).LastWriteTime -gt $stamp.LastWriteTime) { Write-Host '패키지 설치 중…'; npm ci --no-audit --no-fund }
  Write-Host '화면 만드는 중…'; node scripts/build-ui.ts | Out-Null
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  if (Get-Command cargo -ErrorAction SilentlyContinue) {
    Write-Host '엔진 확인 중… (처음에는 몇 분 걸립니다)'; Push-Location rust; cargo build --release --quiet; Pop-Location
  } else { Write-Host 'Rust가 없어 TypeScript 엔진으로 실행합니다(느릴 수 있음). 설치: https://rustup.rs' }
}
if ($Work) {
  New-Item -ItemType Directory -Force (Split-Path -Parent $Work) | Out-Null
  $si = New-Object System.Diagnostics.ProcessStartInfo $node, "src/host/server.ts `"$Work`" --port 0"
} else {
  Write-Host '작품 목록을 여는 중… (처음에는 예제 일곱 개를 만듭니다)'
  $si = New-Object System.Diagnostics.ProcessStartInfo $node, "src/host/home.ts `"$works`" --port 0"
}
$si.WorkingDirectory = $repo; $si.RedirectStandardOutput = $true; $si.UseShellExecute = $false
$srv = [System.Diagnostics.Process]::Start($si)
$link = $null
while (-not $link -and -not $srv.HasExited) { $line = $srv.StandardOutput.ReadLine(); if ($line -eq $null) { break }; Write-Host $line; $m = [regex]::Match($line, 'http://\S+/\?k=[\w-]+'); if ($m.Success) { $link = $m.Value } }
if (-not $link) { & $pause 'Table을 시작하지 못했습니다(위 메시지 참조).'; exit 1 }
if (-not $NoBrowser) {
  # the workspace window: a Table-only profile whose only network is this PC (scripts/workspace-browser.json)
  $browser = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($browser -and -not $DefaultBrowser) {
    $flags = (Get-Content (Join-Path $repo 'scripts\workspace-browser.json') -Raw -Encoding UTF8 | ConvertFrom-Json).flags
    $profile = Join-Path $env:LOCALAPPDATA 'RENAT Table\browser'
    New-Item -ItemType Directory -Force $profile | Out-Null
    Start-Process $browser -ArgumentList (@("--user-data-dir=`"$profile`"", "--app=$link") + $flags)
  } else { Start-Process $link }
}
if ($StopAfter -gt 0) { Start-Sleep $StopAfter; try { "page: $((Invoke-WebRequest -UseBasicParsing $link -TimeoutSec 10).StatusCode)" } catch { "health: $($_.Exception.Message)" }; $srv.Kill(); exit 0 }
if ($Work) { Write-Host "작품: $Work" } else { Write-Host "작품 폴더: $works" }
Write-Host '이 창을 닫으면 Table이 멈춥니다(작품은 계속 저장되어 있습니다).'
while (-not $srv.HasExited) { $line = $srv.StandardOutput.ReadLine(); if ($line -ne $null) { Write-Host $line } }
