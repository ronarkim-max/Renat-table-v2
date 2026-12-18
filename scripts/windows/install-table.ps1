# Install (or update) RENAT Table V2 on this PC for the person to use: no admin rights, nothing outside the user's
# own folders. It leaves RENAT Table V1 ("Renat Table", Electron) exactly as it is.
#   install-table.ps1 -Source <a clone of renat-table-v2> [-Ref claude/v2-p0-03] [-Dest ...] [-CargoTarget <dir>]
# What it makes, in %LOCALAPPDATA%\Programs\RENAT Table V2:
#   app\            the source at one commit (git archive), its packages, the built page, the Rust engine, its own
#                   Node (runtime\node.exe), and .installed (so start-table.ps1 starts at once, builds nothing)
#   install.log     what happened;  install-table.ps1 / uninstall-table.ps1 copies for the Start-menu entries
# and shortcuts: Desktop "RENAT Table V2"; Start menu folder "RENAT Table V2" (open, works folder, update, remove).
# Works stay in Documents\RENAT Works and are never touched by installing, updating or removing.
param([Parameter(Mandatory = $true)][string]$Source, [string]$Ref = 'claude/v2-p0-03',
      [string]$Dest = (Join-Path $env:LOCALAPPDATA 'Programs\RENAT Table V2'), [string]$CargoTarget = '', [switch]$NoCheck)
# (native tools write progress to stderr: errors are judged by exit codes and results, not by stderr)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Dest | Out-Null
$log = Join-Path $Dest 'install.log'
function Say($m) { $l = "$(Get-Date -Format 'HH:mm:ss') $m"; Write-Host $l; Add-Content -Encoding utf8 $log $l }
Say "install from $Source ($Ref) to $Dest"
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
foreach ($t in 'git', 'node', 'npm', 'cargo') { if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { Say "missing: $t"; throw "$t is needed to install" } }
# 1. the source at one commit
git -C $Source fetch --quiet origin $Ref 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Say "fetch failed ($LASTEXITCODE)"; throw 'fetch failed' }
$sha = (git -C $Source rev-parse FETCH_HEAD).Trim()
Say "commit $sha"
$new = Join-Path $Dest 'app.new'
if (Test-Path $new) { Rename-Item $new "app.new-left-$(Get-Date -Format yyyyMMdd-HHmmss)" }
$zip = Join-Path $Dest 'source.zip'
git -C $Source archive --format=zip -o $zip $sha
if (-not (Test-Path $zip)) { throw 'git archive failed' }
Expand-Archive -Path $zip -DestinationPath $new
Remove-Item $zip
# 2. its own Node (so a change of PATH later cannot break it)
New-Item -ItemType Directory -Force (Join-Path $new 'runtime') | Out-Null
Copy-Item (Get-Command node).Source (Join-Path $new 'runtime\node.exe')
Say "node $(& (Join-Path $new 'runtime\node.exe') --version)"
# 3. packages and the page
Push-Location $new
try {
  Say 'packages'; npm ci --no-audit --no-fund --loglevel=error 2>&1 | ForEach-Object { Add-Content -Encoding utf8 $log "  $_" }
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
  Say 'page'; & .\runtime\node.exe scripts/build-ui.ts 2>&1 | ForEach-Object { Add-Content -Encoding utf8 $log "  $_" }
  # 4. the engine: built where cargo keeps its work (reused between updates), only the program is kept here
  if ($CargoTarget) { $env:CARGO_TARGET_DIR = $CargoTarget } else { $env:CARGO_TARGET_DIR = Join-Path $Dest 'build-cache' }
  Say "engine (cargo, target $env:CARGO_TARGET_DIR)"
  Push-Location rust; cargo build --release --quiet --bin renat-engine 2>&1 | ForEach-Object { Add-Content -Encoding utf8 $log "  $_" }; $rc = $LASTEXITCODE; Pop-Location
  $exe = Get-Item (Join-Path $env:CARGO_TARGET_DIR 'release\renat-engine.exe') -ErrorAction SilentlyContinue
  if (-not $exe) { throw "engine not built (cargo exit $rc)" }
  New-Item -ItemType Directory -Force 'rust\target\release' | Out-Null
  Copy-Item $exe.FullName 'rust\target\release\renat-engine.exe'
  Say "engine $([math]::Round($exe.Length / 1MB, 1)) MB"
  Set-Content -Encoding utf8 '.installed' "commit $sha`ninstalled $(Get-Date -Format o)"
} finally { Pop-Location }
# 5. it starts: a new empty work answers its page (in TEMP, so the person's works are not touched)
if (-not $NoCheck) {
  $check = Join-Path $env:TEMP "renat-table-v2-check-$(Get-Date -Format yyyyMMdd-HHmmss)\work"
  $r = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $new 'scripts\windows\start-table.ps1') -Work $check -NoBrowser -StopAfter 25 2>&1 | Out-String
  Add-Content -Encoding utf8 $log $r
  if ($r -notmatch 'page: 200') { throw 'the installed copy did not start (see install.log)' }
  Say 'check: the page answers'
}
# 6. in place: the old copy is moved aside, not deleted
$app = Join-Path $Dest 'app'
if (Test-Path $app) { $old = "app.old-$(Get-Date -Format yyyyMMdd-HHmmss)"; Rename-Item $app $old; Say "previous copy kept as $old" }
Rename-Item $new 'app'
Copy-Item (Join-Path $app 'scripts\windows\install-table.ps1') (Join-Path $Dest 'install-table.ps1') -Force
Copy-Item (Join-Path $app 'scripts\windows\uninstall-table.ps1') (Join-Path $Dest 'uninstall-table.ps1') -Force
# 7. shortcuts (the console stays minimized; closing it stops Table)
$works = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'RENAT Works'
New-Item -ItemType Directory -Force $works | Out-Null
$sh = New-Object -ComObject WScript.Shell
$icon = Join-Path $app 'assets\icons\renat-table.ico'
function Link($path, $target, $arguments, $dir, $desc, $style = 1) {
  $s = $sh.CreateShortcut($path); $s.TargetPath = $target; $s.Arguments = $arguments; $s.WorkingDirectory = $dir
  $s.IconLocation = "$icon,0"; $s.Description = $desc; $s.WindowStyle = $style; $s.Save()
}
$cmd = Join-Path $env:SystemRoot 'System32\cmd.exe'
$start = "/c `"`"$(Join-Path $app 'scripts\windows\start-table.cmd')`"`""
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'RENAT Table V2'
New-Item -ItemType Directory -Force $menu | Out-Null
Link (Join-Path ([Environment]::GetFolderPath('Desktop')) 'RENAT Table V2.lnk') $cmd $start $app 'RENAT Table V2: 작품 목록과 예제를 엽니다' 7
Link (Join-Path $menu 'RENAT Table V2.lnk') $cmd $start $app 'RENAT Table V2: 작품 목록과 예제를 엽니다' 7
Link (Join-Path $menu 'RENAT 작품 폴더.lnk') (Join-Path $env:SystemRoot 'explorer.exe') "`"$works`"" $works 'RENAT Table V2의 작품이 저장되는 폴더'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$upd = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Dest 'install-table.ps1') + '" -Source "' + $Source + '" -Ref "' + $Ref + '"'
if ($CargoTarget) { $upd += ' -CargoTarget "' + $CargoTarget + '"' }
Link (Join-Path $menu 'RENAT Table V2 업데이트.lnk') $ps $upd $Dest '최신 RENAT Table V2로 바꿉니다(작품은 그대로)'
Link (Join-Path $menu 'RENAT Table V2 지우기.lnk') $ps "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $Dest 'uninstall-table.ps1')`"" $Dest 'RENAT Table V2 프로그램을 지웁니다(작품은 그대로)'
Say "done: $sha"
