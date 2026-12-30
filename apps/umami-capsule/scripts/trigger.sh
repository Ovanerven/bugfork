#!/usr/bin/env bash
# Usage: trigger.sh [prod|dev]   The dashboard's chart request as the demo user in America/Buenos_Aires.
# Umami has no timezone column: the browser keeps it in localStorage and sends it as ?timezone=.
set -euo pipefail
stack=${1:-prod}
case $stack in prod) port=3471 ;; dev) port=3472 ;; *) echo "usage: trigger.sh [prod|dev]" >&2; exit 2 ;; esac
base=http://127.0.0.1:$port
site=c3e8a2f4-9d1b-4a67-b0c5-7f2e9a4d6b1e

for _ in $(seq 60); do curl -sf -o /dev/null "$base/api/heartbeat" && break; sleep 0.5; done
token=$(curl -sf "$base/api/auth/login" -H 'content-type: application/json' \
  -d '{"username":"demo","password":"capsule-demo"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
# The SDK's card-number filter also drops a 13-digit timestamp that happens to pass the Luhn check,
# so step past those values or the bundle loses its time range.
read -r start end < <(node -e '
const luhn=n=>[...String(n)].reverse().reduce((s,c,i)=>s+(i%2?(c*2>9?c*2-9:c*2):+c),0)%10===0;
let e=Date.now(); while(luhn(e)) e++; let s=e-7*864e5; while(luhn(s)) s--; console.log(s,e)')
curl -sS -w '\nHTTP %{http_code}\n' -H "authorization: Bearer $token" \
  "$base/api/websites/$site/pageviews?startAt=$start&endAt=$end&unit=day&timezone=America%2FBuenos_Aires" | cut -c1-300
