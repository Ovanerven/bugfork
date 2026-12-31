#!/bin/sh
# One image: the control changes the request, not the environment. Extra arguments go to `docker build`.
set -e
cd "$(dirname "$0")/../../.."
docker build -f apps/bugs/web-check/Dockerfile -t bugfork-web-check:prod "$@" .
