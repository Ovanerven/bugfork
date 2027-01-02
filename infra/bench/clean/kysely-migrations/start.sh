#!/bin/sh
# Starts the database in this container, then the deployment service.
set -e
gosu postgres pg_ctl -D "$PGDATA" -o "-c listen_addresses=127.0.0.1 -k /tmp" -l /tmp/pg.log -w start
exec node server.js
