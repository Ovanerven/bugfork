#!/bin/sh
# Restarts Umami with the code on disk, rebuilding first if the sources changed.
# Exits 1 with the end of the log if the build or the start fails.
. /opt/capsule/common.sh
old="$(cat "$PIDFILE")" || exit 1
lines=$(wc -l <"$LOG")

fail() {
  echo "capsule-restart: $1" >&2
  tail -n +"$((lines + 1))" "$LOG" | tail -n 40 >&2
  exit 1
}

echo restarting >"$PIDFILE"
touch "$RESTART"
[ "$old" != failed ] && [ "$old" != restarting ] && kill "$old" 2>/dev/null

i=0
while [ "$i" -lt 3000 ]; do
  i=$((i + 1))
  new="$(cat "$PIDFILE")"
  case "$new" in
    restarting) ;;
    failed) fail "the build failed" ;;
    "$old") ;;
    *)
      curl -sf -o /dev/null --max-time 2 http://127.0.0.1:3000/api/heartbeat && exit 0
      kill -0 "$new" 2>/dev/null || fail "umami exited during startup"
      ;;
  esac
  sleep 0.1
done
fail "umami did not answer within 300 s"
