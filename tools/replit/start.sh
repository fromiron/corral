#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PWD/tools/replit/node_modules/.bin:$PATH"
unset CORRAL_SERVER
exec pnpm --filter @corral/studio exec vite --host 0.0.0.0 --port 5000 --strictPort
