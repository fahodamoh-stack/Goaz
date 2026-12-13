# Glory Music - Lavalink installer (run once).
# Downloads the latest Lavalink v4 jar into .\lavalink\ next to the
# committed application.yml. Safe to re-run: an existing jar is kept.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'lavalink'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$jar = Join-Path $dir 'Lavalink.jar'

if (-not (Get-Command java -ErrorAction SilentlyContinue)) {
  Write-Host 'Java not found. Install Java 17+ (21 recommended) first, then re-run.' -ForegroundColor Red
  exit 1
}
& java -version

if (Test-Path $jar) {
  Write-Host "Lavalink.jar already present ($([math]::Round((Get-Item $jar).Length / 1MB, 1)) MB) - keeping it." -ForegroundColor Green
} else {
  Write-Host 'Downloading the latest Lavalink release from GitHub...'
  $headers = @{ 'User-Agent' = 'GloryBot-Setup' }
  $rel = Invoke-RestMethod -Headers $headers -Uri 'https://api.github.com/repos/lavalink-devs/Lavalink/releases/latest'
  $asset = $rel.assets | Where-Object { $_.name -eq 'Lavalink.jar' }
  if (-not $asset) { throw 'Lavalink.jar asset not found in the latest release.' }
  Write-Host "Version $($rel.tag_name): $($asset.browser_download_url)"
  curl.exe -L -o $jar $asset.browser_download_url
  Write-Host "Downloaded $((Get-Item $jar).Length) bytes."
}

$yml = Join-Path $dir 'application.yml'
if (-not (Test-Path $yml)) {
  Write-Host 'application.yml missing - restoring the committed template from git is recommended:' -ForegroundColor Yellow
  Write-Host '  git checkout -- lavalink/application.yml'
} else {
  Write-Host 'application.yml OK (password must match lavalink.nodes[0].auth in config.json).'
}

Write-Host ''
Write-Host 'Done. Start the music server with scripts\start-lavalink.ps1,' -ForegroundColor Green
Write-Host 'or simply start the bot - config.json has lavalink.autoStart: true and the bot launches it for you.'
