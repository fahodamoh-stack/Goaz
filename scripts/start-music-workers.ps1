# Glory Music Workers — launch one lightweight music-only bot per token.
# Put one token per line in data\worker-tokens.txt (gitignored with data/).
# See MUSIC-WORKERS.md for the full setup.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$tokensFile = Join-Path $root 'data\worker-tokens.txt'
if (-not (Test-Path $tokensFile)) {
  Write-Host 'worker-tokens.txt not found.' -ForegroundColor Yellow
  Write-Host 'Create data\worker-tokens.txt with one music-bot token per line (see MUSIC-WORKERS.md).'
  exit 1
}

$tokens = @(Get-Content $tokensFile | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' -and -not $_.StartsWith('#') })
if (-not $tokens.Count) {
  Write-Host 'No tokens found in data\worker-tokens.txt.' -ForegroundColor Yellow
  exit 1
}

$pids = @{}
for ($i = 0; $i -lt $tokens.Count; $i++) {
  $n = $i + 1
  $env:GLORY_MUSIC_WORKER = '1'
  $env:GLORY_BOT_TOKEN = $tokens[$i]
  $env:GLORY_DISABLE_MUSIC = '0'
  $env:GLORY_WORKER_TAG = "music$n"
  $env:GLORY_DATA_FILE = "data/music-worker$n.json"
  $p = Start-Process -FilePath 'node' -ArgumentList 'index.js' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput "$env:TEMP\glory-worker$n.out.log" -RedirectStandardError "$env:TEMP\glory-worker$n.err.log" -PassThru
  $pids["music$n"] = $p.Id
  Write-Host "worker music$n started (pid $($p.Id)) - logs: %TEMP%\glory-worker$n.out.log"
}

$pids | ConvertTo-Json | Set-Content (Join-Path $root 'data\worker-pids.json')
Write-Host "Started $($tokens.Count) music worker(s). All share the same Lavalink server as the main bot."
