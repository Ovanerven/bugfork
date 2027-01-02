#!/bin/sh
# Starts the database in this container, then the built Umami.
set -e
gosu postgres pg_ctl -D "$PGDATA" -o "-c listen_addresses=127.0.0.1 -k /tmp" -l /tmp/pg.log -w start
exec node node_modules/next/dist/bin/next start -p "$PORT" -H 0.0.0.0
