#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PWD/tools/replit/node_modules/.bin:$PATH"
if [[ "${1:-}" == "--live" ]]; then
  if [[ "$#" -ne 1 ]]; then
    echo "Usage: bash tools/replit/start.sh [--live]" >&2
    exit 2
  fi
  if [[ "${XDG_CONFIG_HOME:-}" == "$PWD" || "${XDG_CONFIG_HOME:-}" == "$PWD/"* ]]; then
    export XDG_CONFIG_HOME="${HOME:?}/.config"
  fi
  export CORRAL_REPLIT_LIVE=1
  exec pnpm dev --live
fi
if [[ "$#" -ne 0 ]]; then
  echo "Usage: bash tools/replit/start.sh [--live]" >&2
  exit 2
fi
unset CORRAL_SERVER
exec pnpm --filter @corral/studio exec vite --host 0.0.0.0 --port 5000 --strictPort
