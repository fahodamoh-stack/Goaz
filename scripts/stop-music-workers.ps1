# Glory Music Workers — stop the worker processes started by
# scripts\start-music-workers.ps1 (tracked in data\worker-pids.json).
# The main bot and the shared Lavalink server are NOT touched.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root 'data\worker-pids.json'
if (-not (Test-Path $file)) {
  Write-Host 'No data\worker-pids.json found - no tracked workers to stop.'
  exit 0
}

$pids = Get-Content $file -Raw | ConvertFrom-Json
foreach ($prop in $pids.PSObject.Properties) {
  $workerPid = [int]$prop.Value
  if (Get-Process -Id $workerPid -ErrorAction SilentlyContinue) {
    Stop-Process -Id $workerPid -Force
    Write-Host "stopped $($prop.Name) (pid $workerPid)"
  } else {
    Write-Host "$($prop.Name) (pid $workerPid) already gone"
  }
}
Remove-Item $file -Force -ErrorAction SilentlyContinue
Write-Host 'Music workers stopped.'
