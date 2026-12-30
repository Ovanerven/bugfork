#!/bin/sh
# Starts PostgreSQL, then supervises the app. The app migrates on start and seeds an empty
# database (never in replay mode, where the capsule provides the rows).
#
# App output goes to /var/log/ledgerly.log (and is mirrored to the container log).
# In replay mode an app that exits, e.g. because an edit broke startup, does NOT stop the
# machine: Postgres stays up and the supervisor waits for `ledgerly-restart`.
# Outside replay mode an unexpected exit ends the container.
set -e
LOG=/var/log/ledgerly.log
PIDFILE=/tmp/ledgerly.pid
RESTART=/tmp/ledgerly.restart

su postgres -c "$PGBIN/pg_ctl -D $PGDATA -o '-c listen_addresses=127.0.0.1 -k /tmp' -l /tmp/postgres.log -w start"
export DATABASE_URL="${DATABASE_URL:-postgres://postgres@127.0.0.1:5432/ledgerly}"

touch "$LOG"
rm -f "$RESTART"
tail -n 0 -F "$LOG" &

app=
trap 'kill $app 2>/dev/null || true; su postgres -c "$PGBIN/pg_ctl -D $PGDATA -m fast stop"; exit 0' TERM INT

while true; do
  rm -f "$RESTART"
  # In a subshell so that a missing or broken /app cannot end the supervisor.
  (cd /app && exec node --import tsx src/index.ts) >>"$LOG" 2>&1 &
  app=$!
  echo "$app" > "$PIDFILE"
  status=0
  wait "$app" || status=$?
  [ -f "$RESTART" ] && continue

  echo "[supervisor] app exited with status $status" >>"$LOG"
  [ "${CAPSULE_MODE:-}" = replay ] || exit "$status"
  echo "[supervisor] waiting for ledgerly-restart" >>"$LOG"
  while [ ! -f "$RESTART" ]; do sleep 0.2; done
done
