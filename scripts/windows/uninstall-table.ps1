# Remove RENAT Table V2 (the program and its shortcuts). The works in Documents\RENAT Works stay, and RENAT Table V1
# ("Renat Table") is not touched. Asks before removing.
$Dest = Join-Path $env:LOCALAPPDATA 'Programs\RENAT Table V2'
Write-Host "지울 것: $Dest 와 바로가기(바탕화면, 시작 메뉴 'RENAT Table V2')"
Write-Host "남는 것: 문서\RENAT Works 의 작품 전부, RENAT Table V1"
if ((Read-Host '지우려면 y 를 입력하세요') -ne 'y') { Write-Host '취소했습니다.'; exit 0 }
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Desktop')) 'RENAT Table V2.lnk')
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path ([Environment]::GetFolderPath('Programs')) 'RENAT Table V2')
Set-Location $env:TEMP
Remove-Item -Recurse -Force $Dest
Write-Host 'RENAT Table V2를 지웠습니다. 작품은 문서\RENAT Works 에 그대로 있습니다.'; Read-Host '엔터로 닫기' | Out-Null
