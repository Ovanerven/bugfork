#!/bin/bash
# film.sh <out.mp4>   records one real iTerm window with two panes that start the race together
# Needs a finished `race.sh setup`, and Screen Recording permission. Records only the area of that window. PANES=1: only the pane with Bugfork.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); race=${RACE_DIR:-$HOME/bugfork-race}; out=$1
export RACE_DIR=$race
"$here/../race/race.sh" fresh; rm -f "$race"/without.time "$race"/with.time
"$here/window.sh" "$race" >/dev/null
sleep 5
screen=$({ ffmpeg -hide_banner -f avfoundation -list_devices true -i "" 2>&1 || true; } | sed -n 's/.*\[\([0-9]*\)\] Capture screen 0.*/\1/p')
mkfifo "$race/keys.$$"; exec 9<>"$race/keys.$$"; rm "$race/keys.$$"
ffmpeg -hide_banner -loglevel error -y -f avfoundation -framerate 30 -capture_cursor 0 -pixel_format nv12 -i "$screen:none" \
  -vf "crop=${CROP:-3420:1924:0:76}" -c:v h264_videotoolbox -b:v 14M -pix_fmt yuv420p "$out" <&9 &
sleep 2; touch "$race/go"
until=$((SECONDS + ${LIMIT:-1500}))
while [ $SECONDS -lt $until ] && ! { { [ "${PANES:-2}" = 1 ] || [ -e "$race/without.time" ]; } && [ -e "$race/with.time" ]; }; do sleep 1; done
sleep 4; printf q >&9; wait
tail "$race"/*.time
