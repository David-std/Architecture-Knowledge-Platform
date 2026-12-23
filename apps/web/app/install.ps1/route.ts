import { consoleAddress } from "../../lib/pass-through";

/** irm <console>/install.ps1 | iex */
export function GET(request: Request): Response {
  const address = consoleAddress(request.headers, request.url);
  // The .cmd files run whatever the script policy of the computer is.
  return new Response(
    `$ErrorActionPreference = 'Stop'
$server = '${address}'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node -or [int]((node --version).TrimStart('v').Split('.')[0]) -lt 20) {
  Write-Host 'AKP needs Node 20 or later. Install it from https://nodejs.org and run this again.'
  return
}
Write-Host "Installing akp from $server"
npm.cmd install --global --no-fund --no-audit "$server/cli/akp.tgz"
if ($LASTEXITCODE -ne 0) { throw 'akp could not be installed.' }
akp.cmd auth login --server $server
`,
    {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}
