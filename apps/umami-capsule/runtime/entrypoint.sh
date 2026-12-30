#!/bin/sh
# Replay machine: PostgreSQL, Umami and the capsule shim. Umami exiting never stops the machine.
# App log: /var/log/capsule/umami.log
set -u
. /opt/capsule/common.sh

su postgres -c "$PGBIN/pg_ctl -D $PGDATA -o '-c listen_addresses=127.0.0.1 -k /tmp' -l /tmp/postgres.log -w start" || exit 1
touch "$LOG"
rm -f "$RESTART"
export UMAMI_HOST=127.0.0.1 DATABASE_URL="postgresql://postgres@127.0.0.1:5432/umami"

node /opt/capsule/shim.mjs &
shim=$!
app=
trap 'kill $app $shim 2>/dev/null; su postgres -c "$PGBIN/pg_ctl -D $PGDATA -m fast stop"; exit 0' TERM INT

while true; do
  if [ -f "$RESTART" ]; then
    rm -f "$RESTART"
    if [ "$(src_hash)" != "$(cat "$STAMP" 2>/dev/null)" ]; then
      echo "[supervisor] sources changed, rebuilding" >>"$LOG"
      # A failed build leaves no usable .next, so even reverted sources must be built again.
      rm -f "$STAMP"
      # Next starts one page-data worker per host CPU and gets OOM-killed in 2 GiB. This caps it at two.
      if (cd /app && CIRCLE_NODE_TOTAL=3 node node_modules/next/dist/bin/next build --turbo) >>"$LOG" 2>&1; then
        src_hash >"$STAMP"
      else
        echo "[supervisor] build failed" >>"$LOG"
        echo failed >"$PIDFILE"
        while [ ! -f "$RESTART" ]; do sleep 0.2; done
        continue
      fi
    fi
  fi
  /opt/capsule/app.sh >>"$LOG" 2>&1 &
  app=$!
  echo "$app" >"$PIDFILE"
  wait "$app"
  status=$?
  [ -f "$RESTART" ] && continue
  echo "[supervisor] umami exited with status $status, waiting for capsule-restart" >>"$LOG"
  while [ ! -f "$RESTART" ]; do sleep 0.2; done
done
