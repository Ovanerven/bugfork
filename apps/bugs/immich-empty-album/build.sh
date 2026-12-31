#!/bin/sh
# One image: the control changes the rows, not the environment. Extra arguments go to `docker build`.
set -e
cd "$(dirname "$0")/../../.."
docker build -f apps/bugs/immich-empty-album/Dockerfile -t bugfork-immich-empty-album:prod "$@" .
