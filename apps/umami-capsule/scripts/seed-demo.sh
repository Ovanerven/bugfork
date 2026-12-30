#!/usr/bin/env bash
# Usage: seed-demo.sh [prod|dev]...   (default: both). Starts each stack and puts the synthetic demo data in it:
# user demo / capsule-demo, one website, 2000 events over the last 7 days.
set -euo pipefail
cd "$(dirname "$0")/.."
user=5f0c9a1e-7b3d-4c8a-9e2f-1a6b4d8c2e9f
site=c3e8a2f4-9d1b-4a67-b0c5-7f2e9a4d6b1e
hash='$2b$10$tiyFEIOsn40keYHmBe/XLuJslFFAWjYGcZShhYA5DsClb17RTpYTO' # capsule-demo
start=$(node -e 'const d=new Date(Date.now()-7*864e5);d.setUTCMinutes(0,0,0);console.log(d.toISOString())')

for stack in "${@:-prod dev}"; do
  for s in $stack; do
    compose=(docker compose -f "docker-compose.$s.yml")
    mkdir -p ".local/$s"
    "${compose[@]}" up -d --wait db
    "${compose[@]}" up -d app
    sql=("${compose[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d umami)
    "${sql[@]}" -v user="$user" -v site="$site" -v hash="$hash" <<'SQL'
DELETE FROM website_event WHERE website_id = :'site';
DELETE FROM session WHERE website_id = :'site';
DELETE FROM website WHERE website_id = :'site';
DELETE FROM "user" WHERE user_id = :'user';
INSERT INTO "user" (user_id, username, password, role) VALUES (:'user', 'demo', :'hash', 'user');
INSERT INTO website (website_id, name, domain, user_id, created_by)
  VALUES (:'site', 'Demo Shop', 'shop.example.com', :'user', :'user');
SQL
    "${sql[@]}" -v site="$site" -v seed=4739 -v count=2000 -v start="$start" < runtime/events.sql
    echo "$s: $("${sql[@]}" -At -c 'select version()')"
    echo "$s: $("${sql[@]}" -At -c "select count(*) || ' events' from website_event")"
  done
done
