#!/usr/bin/env bash
# Usage: e2e-local.sh [bundle.json]   (default: the newest bundle captured from the prod stack)
# Boots the replay image offline at 2 CPU / 2 GiB and runs the service's own seed/replay code against it.
set -euo pipefail
cd "$(dirname "$0")/.."
bundle=${1:-$(ls -t .local/prod/cap_*.json | head -1)}
exec ../../node_modules/.bin/tsx scripts/e2e-local.ts "$(cd "$(dirname "$bundle")" && pwd)/$(basename "$bundle")"
