#!/bin/sh
# Restarts the app (new code, empty memory) and waits until it answers.
# Exits 1 and prints the end of the log if the new process does not come up.
PIDFILE=/tmp/ledgerly.pid
old="$(cat "$PIDFILE")" || exit 1
path=/
[ "${CAPSULE_MODE:-}" = replay ] && path=/__capsule/health

fail() {
  echo "ledgerly-restart: $1" >&2
  tail -n 30 /var/log/ledgerly.log >&2
  exit 1
}

touch /tmp/ledgerly.restart
kill "$old" 2>/dev/null

i=0
while [ "$i" -lt 300 ]; do
  i=$((i + 1))
  new="$(cat "$PIDFILE")"
  if [ "$new" != "$old" ]; then
    curl -sf -o /dev/null "http://127.0.0.1:${PORT:-8080}$path" && exit 0
    kill -0 "$new" 2>/dev/null || fail "the app exited during startup"
  elif [ "$i" -eq 30 ]; then
    kill -9 "$old" 2>/dev/null
  fi
  sleep 0.1
done
fail "the app did not answer within 30 s"
