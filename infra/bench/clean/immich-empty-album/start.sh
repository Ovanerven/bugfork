#!/bin/sh
# Starts the database and Redis in this container, then Immich's API.
set -e
gosu postgres pg_ctl -D "$PGDATA" -o "-c listen_addresses=127.0.0.1 -k /tmp" -l /tmp/pg.log -w start
gosu redis redis-server --bind 127.0.0.1 --daemonize yes --save "" --dir /tmp >/dev/null
exec node dist/workers/api.js
