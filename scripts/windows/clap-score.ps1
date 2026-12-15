# CLAP audio embeddings for Table's timbre inverse design (V2-IMPL-67): its own venv (the AI team's Python untouched),
# CPU only (the GPU is the AI team's), laion/larger_clap_music via transformers; writes clap-scores.json
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $here 'clap-score.log'
"start $(Get-Date -Format o)" | Out-File $log
$py = (Get-Command python -ErrorAction SilentlyContinue).Source; if (-not $py) { $py = (Get-Command py).Source }
"python: $py" | Out-File $log -Append
$venv = Join-Path $here 'clap-venv'
if (-not (Test-Path $venv)) { & $py -m venv $venv *>> $log }
$vp = Join-Path $venv 'Scripts\python.exe'
& $vp -m pip install --quiet --upgrade pip *>> $log
& $vp -m pip install --quiet torch --index-url https://download.pytorch.org/whl/cpu *>> $log
& $vp -m pip install --quiet transformers soundfile numpy librosa *>> $log
& $vp (Join-Path $here 'clap-score.py') (Join-Path $here 'clap-in') (Join-Path $here 'clap-scores.json') *>> $log
"done $(Get-Date -Format o)" | Out-File $log -Append
