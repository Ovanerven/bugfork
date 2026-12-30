#!/bin/sh
# Runs the built Umami. Used by the capture stacks and by the replay supervisor.
cd /app || exit 1
exec node node_modules/next/dist/bin/next start -p 3000 -H "${UMAMI_HOST:-0.0.0.0}"
