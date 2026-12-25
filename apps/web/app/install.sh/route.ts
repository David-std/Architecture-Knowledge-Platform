import { consoleAddress } from "../../lib/pass-through";

/** curl -fsSL <console>/install.sh | sh */
export function GET(request: Request): Response {
  const address = consoleAddress(request.headers, request.url);
  return new Response(
    `#!/bin/sh
set -eu
server='${address}'
major=$(node --version 2>/dev/null | sed 's/^v//; s/\\..*//' || true)
if [ "\${major:-0}" -lt 20 ]; then
  echo 'AKP needs Node 20 or later. Install it from https://nodejs.org and run this again.'
  exit 1
fi
echo "Installing akp from $server"
if ! npm install --global --no-fund --no-audit "$server/cli/akp.tgz"; then
  echo 'akp could not be installed. If it was for lack of permission, see https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally'
  exit 1
fi
akp auth login --server "$server"
`,
    {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}
