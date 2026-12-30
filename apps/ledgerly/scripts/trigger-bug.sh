#!/usr/bin/env bash
# Usage: trigger-bug.sh [BASE_URL] [TENANT_ID]
# Preview, downgrade, preview. Exits 0 if the last request returns a 500.
set -euo pipefail
base="${1:-http://localhost:8080}"
tenant="${2:-ten_kobe}"

call() {
  local label="$1"; shift
  local out
  out="$(curl -sS -w '\n%{http_code}' -H "x-tenant-id: ${tenant}" "$@")"
  status="${out##*$'\n'}"
  printf '%s -> %s\n%s\n\n' "$label" "$status" "${out%$'\n'*}"
}

call "1. GET  /api/invoice/preview" "${base}/api/invoice/preview"
call "2. POST /api/subscription/plan" -H 'content-type: application/json' -d '{"plan":"starter"}' "${base}/api/subscription/plan"
call "3. GET  /api/invoice/preview" "${base}/api/invoice/preview"

[[ "$status" == 500 ]] || { echo "bug NOT reproduced (restart and reseed, then retry)"; exit 1; }
echo "bug reproduced"
