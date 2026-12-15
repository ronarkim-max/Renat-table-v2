# CLAP scores for Table's timbre inverse design (V2-IMPL-67, deduplicated in V2-IMPL-69).
# Weights: the AI team's one pinned copy (D:\renat-models\clap-music, laion/larger_clap_music @ a0b4534, verified by
# their REVISION.json + sha256) read-only; embeddings: their clap_embed.py, run as is. Table downloads no model.
# Libraries: Table's own venv (clap-venv: torch CPU + transformers only, no weights) - not the AI team's train-venv,
# whose processes their runner owns (stale-process cleanup, gpu-hold.json). CPU only; outside their job queue.
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $here 'clap-score.log'
"start $(Get-Date -Format o)" | Out-File $log
$model = 'D:\renat-models\clap-music'; $rev = 'a0b4534a14f58e20944452dff00a22a06ce629d1'
$embed = Join-Path $env:USERPROFILE 'AI-Work\renat-pc\renat-ai\scripts\pc\clap_embed.py'
if (-not (Test-Path (Join-Path $model 'REVISION.json')) -or -not (Test-Path $embed)) { "shared CLAP model or embedder missing: ask the AI team" | Out-File $log -Append; exit 1 }
$venv = Join-Path $here 'clap-venv'
if (-not (Test-Path $venv)) {
  $py = (Get-Command python -ErrorAction SilentlyContinue).Source; if (-not $py) { $py = (Get-Command py).Source }
  & $py -m venv $venv *>> $log
  & (Join-Path $venv 'Scripts\python.exe') -m pip install --quiet torch --index-url https://download.pytorch.org/whl/cpu *>> $log
  & (Join-Path $venv 'Scripts\python.exe') -m pip install --quiet transformers safetensors numpy *>> $log
}
$vp = Join-Path $venv 'Scripts\python.exe'
$list = Join-Path $here 'clap-list.txt'
Get-ChildItem (Join-Path $here 'clap-in') -Filter *.wav | ForEach-Object { $_.FullName } | Out-File -Encoding ascii $list
'["a bright metallic bell-like tone", "a warm soft tone", "a harsh buzzing distorted tone", "a noisy breathy sound", "a plucked string", "an electronic synthesizer tone"]' | Out-File -Encoding ascii (Join-Path $here 'clap-texts.json')
$env:CUDA_VISIBLE_DEVICES = ''
& $vp $embed --model $model --revision $rev --audio-list $list --texts (Join-Path $here 'clap-texts.json') --out (Join-Path $here 'clap-embeddings.json') *>> $log
& $vp (Join-Path $here 'clap-score.py') (Join-Path $here 'clap-embeddings.json') (Join-Path $here 'clap-scores.json') *>> $log
"done $(Get-Date -Format o)" | Out-File $log -Append
