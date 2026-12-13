# Glory Music - start the Lavalink v4 server in the foreground.
# Usually unnecessary: start the bot and its lavalink.autoStart boots this
# for you. Use this only if you want Lavalink managed separately.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'lavalink'
$jar = Join-Path $dir 'Lavalink.jar'

if (-not (Test-Path $jar)) {
  Write-Host 'Lavalink.jar not found. Run scripts\setup-lavalink.ps1 first.' -ForegroundColor Red
  exit 1
}

Push-Location $dir
try {
  Write-Host 'Starting Lavalink on 127.0.0.1:2333 (Ctrl+C to stop)...' -ForegroundColor Green
  & java -jar Lavalink.jar
} finally {
  Pop-Location
}
