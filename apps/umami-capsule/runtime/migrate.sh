#!/bin/sh
set -eu
for migration in /migrations/*/migration.sql; do
  psql -X -q -v ON_ERROR_STOP=1 -U postgres -d umami -f "$migration"
done
