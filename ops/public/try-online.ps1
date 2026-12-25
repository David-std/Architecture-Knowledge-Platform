# Puts the AKP that runs in this computer on the internet for a while, for
# free and without an account: pwsh ops/public/try-online.ps1
# Whoever has the address reaches the sign-in page. Ctrl+C takes it down.
param([int]$Port = 3000)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command cloudflared -ErrorAction SilentlyContinue)) {
  throw 'cloudflared is needed: winget install Cloudflare.cloudflared'
}
try { $null = Invoke-WebRequest "http://127.0.0.1:$Port/login" -TimeoutSec 15 }
catch { throw "AKP does not answer at http://127.0.0.1:$Port. Start it first." }
Write-Host 'Asking for a temporary address...'
$told = $false
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$Port" 2>&1 | ForEach-Object {
  if (-not $told -and "$_" -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
    $told = $true
    Write-Host ''
    Write-Host "  AKP is at $($Matches[0])"
    Write-Host "  For an assistant: $($Matches[0])/mcp"
    Write-Host ''
    Write-Host 'The address changes each time. Press Ctrl+C to take it down.'
  }
}
